import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, call, patch

import release


class ContainerStartTests(unittest.TestCase):
    def test_app_update_keeps_the_existing_database_container(self):
        path = Path("/release")
        with patch.object(release, "compose") as compose, patch.object(release, "ready", return_value=True):
            release.start(path)
        self.assertEqual(compose.call_args_list, [
            call(path, "up", "-d", "--no-build", "--pull", "never", "--no-recreate", "db"),
            call(path, "up", "-d", "--no-build", "--pull", "never", "--no-deps", "--wait", "--wait-timeout", "90", "app"),
        ])


class ReleaseTests(unittest.TestCase):
    head = "b" * 40
    active = "a" * 40

    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(directory)
        self.path = self.root / "releases" / self.head
        self.path.mkdir(parents=True)
        self.enterContext(patch.object(release, "ROOT", self.root))
        self.enterContext(patch.object(release, "main_head", return_value=self.head))
        self.ci_passed = self.enterContext(patch.object(release, "ci_passed", return_value=True))
        self.stage = self.enterContext(patch.object(release, "stage", return_value=self.path))
        self.prepare = self.enterContext(patch.object(release, "prepare"))
        self.start = self.enterContext(patch.object(release, "start"))
        self.command = self.enterContext(patch.object(release, "command"))
        self.compose = self.enterContext(patch.object(release, "compose"))

    def state(self):
        return json.loads((self.root / "state.json").read_text())

    def test_waits_until_ci_passes(self):
        self.ci_passed.return_value = False
        release.release_main()
        self.stage.assert_not_called()
        self.command.assert_not_called()

    def test_stages_setup_without_starting_containers_or_enabling_routes(self):
        release.release_main()
        self.assertEqual(self.state(), {"handled": self.head, "result": "staged"})
        self.prepare.assert_not_called()
        self.start.assert_not_called()
        self.command.assert_not_called()

    def test_deploys_only_after_readiness(self):
        (self.path / release.MANIFEST).touch()
        self.start.side_effect = lambda _: self.command.assert_not_called()
        release.release_main()
        self.start.assert_called_once_with(self.path)
        self.command.assert_called_once_with("sudo", "-n", release.ROUTE_COMMAND, "calendar-on")
        self.assertEqual(self.state()["active"], self.head)

    def test_failed_release_restores_previous_version(self):
        (self.path / release.MANIFEST).touch()
        release.save({"active": self.active, "handled": self.active})
        self.start.side_effect = [RuntimeError("unhealthy"), None]
        with self.assertRaisesRegex(RuntimeError, "unhealthy"):
            release.release_main()
        self.start.assert_called_with(self.root / "releases" / self.active)
        self.command.assert_not_called()
        self.assertEqual(self.state()["active"], self.active)
        self.assertEqual(self.state()["result"], "rolled_back")
        self.assertEqual(self.state()["handled"], self.head)

    def images(self, *names):
        folder = self.root / "images"
        folder.mkdir()
        for name in names:
            (folder / name).write_text("sha256:" + "0" * 64 + "\n")
        return folder

    def test_deploy_keeps_only_the_new_and_previous_images(self):
        (self.path / release.MANIFEST).touch()
        release.save({"active": self.active, "handled": self.active})
        folder = self.images(self.head, self.active, "c" * 40, "d" * 40)
        with patch.object(release.subprocess, "run") as run:
            run.side_effect = lambda args, **_: Mock(returncode=int(args[-1].endswith("d" * 40)))
            release.release_main()
        self.assertEqual([item.args[0] for item in run.call_args_list], [
            ("podman", "rmi", "--ignore", "localhost/planner:" + name * 40) for name in "cd"])
        self.assertEqual({item.name for item in folder.iterdir()}, {self.head, self.active, "d" * 40})
        self.assertEqual(self.state()["result"], "deployed")

    def test_failed_release_removes_no_images(self):
        (self.path / release.MANIFEST).touch()
        release.save({"active": self.active, "handled": self.active})
        self.images(self.head, self.active, "c" * 40)
        self.start.side_effect = [RuntimeError("unhealthy"), None]
        with patch.object(release.subprocess, "run") as run, self.assertRaises(RuntimeError):
            release.release_main()
        run.assert_not_called()

    def test_recovers_interrupted_first_deploy(self):
        release.save({"pending": self.head})
        release.release_main()
        self.command.assert_called_once_with("sudo", "-n", release.ROUTE_COMMAND, "calendar-off")
        self.compose.assert_called_once_with(self.path, "down", "--remove-orphans")
        self.assertIsNone(self.state()["pending"])
        self.ci_passed.assert_not_called()


if __name__ == "__main__":
    unittest.main()
