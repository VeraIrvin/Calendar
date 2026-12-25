#!/usr/bin/env python3
"""Poll GitHub and deploy the tested main revision on the Planner VPS."""

import fcntl
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path


ROOT = Path.home() / ".local/share/planner-release"
REMOTE = "https://github.com/VeraIrvin/Calendar.git"
API = "https://api.github.com/repos/VeraIrvin/Calendar/actions/workflows/ci.yml/runs"
ASSETS = "https://github.com/VeraIrvin/Calendar/releases/download"
BRANCH = "refs/heads/main"
MANIFEST = "compose.prod.yaml"
READINESS = "http://172.18.0.1:18080/health/ready"
ROUTE_COMMAND = "/usr/local/sbin/planner-route"


def command(*args, capture=False, env=None):
    return subprocess.run(
        args, check=True, text=True, stdout=subprocess.PIPE if capture else None, env=env
    ).stdout


def main_head():
    response = command("git", "ls-remote", "--exit-code", REMOTE, BRANCH, capture=True)
    sha, ref = response.strip().split("\t")
    if ref != BRANCH or not re.fullmatch(r"[a-f0-9]{40}", sha):
        raise ValueError("Unexpected response from the Calendar repository.")
    return sha


def ci_passed(sha):
    url = f"{API}?branch=main&event=push&head_sha={sha}&per_page=1"
    request = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(request, timeout=15) as response:
        runs = json.load(response)["workflow_runs"]
    return bool(runs) and (
        runs[0]["head_sha"] == sha
        and runs[0]["head_branch"] == "main"
        and runs[0]["event"] == "push"
        and runs[0]["conclusion"] == "success"
        and runs[0]["head_repository"]["full_name"] == "VeraIrvin/Calendar"
    )


def stage(sha):
    mirror = ROOT / "source.git"
    if not mirror.exists():
        command("git", "init", "--bare", str(mirror))
    git = ("git", f"--git-dir={mirror}")
    releases = ROOT / "releases"
    releases.mkdir(exist_ok=True)
    release = releases / sha
    if release.is_dir():
        if command("git", "-C", str(release), "rev-parse", "HEAD", capture=True).strip() != sha:
            raise RuntimeError(f"Staged revision does not match {sha}.")
        if command("git", "-C", str(release), "status", "--porcelain", capture=True):
            raise RuntimeError(f"Staged revision {sha} has local changes.")
        return release
    command(*git, "fetch", "--no-tags", REMOTE, BRANCH)
    if command(*git, "rev-parse", "FETCH_HEAD", capture=True).strip() != sha:
        return None
    command(*git, "worktree", "add", "--detach", str(release), sha)
    return release


def compose(release, *args, capture=False):
    env = {**os.environ, "DOCKER_HOST": f"unix:///run/user/{os.getuid()}/podman/podman.sock"}
    image = ROOT / "images" / release.name
    if image.is_file():
        env["PLANNER_APP_IMAGE"] = image.read_text().strip()
    return command(
        "docker", "compose", "--project-name", "planner-production",
        "--env-file", "/dev/null", "-f", str(release / MANIFEST), *args,
        capture=capture, env=env,
    )


def import_app(release):
    base = f"{ASSETS}/planner-{release.name}"
    download = ("curl", "--fail", "--silent", "--show-error", "--location", "--retry", "2")
    image = command(*download, "--max-time", "30", "--max-filesize", "1024",
                    f"{base}/planner-image-id.txt", capture=True).strip()
    if not re.fullmatch(r"sha256:[a-f0-9]{64}", image):
        raise ValueError("The release asset did not specify a valid image ID.")
    if subprocess.run(("podman", "image", "exists", image)).returncode != 0:
        with tempfile.TemporaryDirectory(dir=ROOT) as folder:
            archive = Path(folder) / "planner.tar.gz"
            command(*download, "--max-time", "360", "--max-filesize", "536870912",
                    "--output", str(archive), f"{base}/planner-image.tar.gz")
            command("podman", "load", "--input", str(archive))
            command("podman", "image", "inspect", "--format", "{{.Id}}", image)
    images = ROOT / "images"
    images.mkdir(exist_ok=True)
    (images / release.name).write_text(image + "\n")
    return image


def prepare(release):
    manifest = release / MANIFEST
    app_image = None
    if "${PLANNER_APP_IMAGE:" in manifest.read_text():
        config_dir = Path.home() / ".config/planner"
        if not all((config_dir / name).is_file() for name in ("app.env", "db.env")):
            raise RuntimeError("Production owner and database configuration are pending.")
        app_image = import_app(release)
    config = json.loads(compose(release, "config", "--no-env-resolution", "--format", "json", capture=True))
    external = []
    for name, service in config["services"].items():
        image = service.get("image", "")
        if "build" in service:
            raise ValueError("Production Compose services must use prebuilt images.")
        if name == "app" and app_image is not None and image == app_image:
            continue
        if not re.fullmatch(r"[^@\s]+@sha256:[a-f0-9]{64}", image):
            raise ValueError("Production Compose services must use prebuilt images pinned by digest.")
        external.append(name)
    if external:
        compose(release, "pull", "--policy", "missing", *external)


def ready():
    result = subprocess.run(
        ("curl", "--noproxy", "*", "--silent", "--max-time", "3",
         "--output", "/dev/null", "--write-out", "%{http_code}", READINESS),
        text=True, stdout=subprocess.PIPE,
    )
    return result.returncode == 0 and result.stdout == "200"


def start(release):
    # The app shares the database container's network. Podman cannot replace
    # the database container while the app still depends on it.
    compose(release, "up", "-d", "--no-build", "--pull", "never", "--no-recreate", "db")
    compose(release, "up", "-d", "--no-build", "--pull", "never", "--no-deps", "--wait",
            "--wait-timeout", "90", "app")
    for _ in range(15):
        if ready():
            return
        time.sleep(2)
    raise RuntimeError("Planner readiness endpoint did not return HTTP 200.")


def save(state):
    temporary = ROOT / "state.tmp"
    temporary.write_text(json.dumps(state) + "\n")
    temporary.replace(ROOT / "state.json")


def rollback(state):
    failed = state["pending"]
    if state.get("active"):
        start(ROOT / "releases" / state["active"])
    else:
        command("sudo", "-n", ROUTE_COMMAND, "calendar-off")
        compose(ROOT / "releases" / failed, "down", "--remove-orphans")
    save({**state, "pending": None, "handled": failed, "result": "rolled_back"})
    print(f"Rolled back {failed}.", flush=True)


def prune(keep):
    """Remove images of superseded releases. A removed one is downloaded again if it is ever redeployed."""
    for record in sorted((ROOT / "images").glob("*")):
        if record.name in keep or not re.fullmatch(r"[a-f0-9]{40}", record.name):
            continue
        # Without --force Podman refuses to remove an image that a container uses.
        result = subprocess.run(("podman", "rmi", "--ignore", f"localhost/planner:{record.name}"),
                                stdout=subprocess.DEVNULL)
        if result.returncode == 0:
            record.unlink()
        else:
            print(f"Kept the image of {record.name}: Podman could not remove it.", flush=True)


def release_main():
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (ROOT / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        path = ROOT / "state.json"
        state = json.loads(path.read_text()) if path.exists() else {}
        if state.get("pending"):
            rollback(state)
            return
        sha = main_head()
        if sha == state.get("handled"):
            if state.get("active") and not ready():
                start(ROOT / "releases" / state["active"])
            return
        if not ci_passed(sha):
            return
        release = stage(sha)
        if release is None:
            return
        if not (release / MANIFEST).is_file():
            save({**state, "handled": sha, "result": "staged"})
            print(f"Staged tested revision {sha}; waiting for {MANIFEST}.", flush=True)
            return

        prepare(release)
        if main_head() != sha:
            return
        in_progress = {**state, "pending": sha}
        save(in_progress)
        try:
            start(release)
            command("sudo", "-n", ROUTE_COMMAND, "calendar-on")
        except (RuntimeError, subprocess.CalledProcessError):
            rollback(in_progress)
            raise
        save({"active": sha, "handled": sha, "pending": None, "result": "deployed"})
        print(f"Deployed {sha}.", flush=True)
        prune({sha, state.get("active")})


if __name__ == "__main__":
    os.umask(0o077)
    try:
        release_main()
    except BlockingIOError:
        sys.exit("Another Planner release is already running.")
