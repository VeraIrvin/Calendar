#!/usr/bin/env python3
"""Install the tested main revision of the bot on the machine that runs it. Run after the planner itself is released."""

import fcntl
import os
import sys
import time
from pathlib import Path

import release

CURRENT = "localhost/planner-bot:current"


def running():
    return release.subprocess.run(
        ("systemctl", "--user", "is-active", "--quiet", "planner-bot.service")).returncode == 0


def main():
    release.ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (release.ROOT / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        sha = release.main_head()
        if not release.ci_passed(sha):
            sys.exit(f"CI has not passed for {sha}.")
        image = release.import_app(Path(sha))
        release.command("podman", "tag", image, CURRENT)
        release.command("systemctl", "--user", "restart", "planner-bot.service")
        time.sleep(15)
        if not running():
            sys.exit("The bot did not stay up. See: journalctl --user -u planner-bot")
        release.prune({sha})
        print(f"The bot runs {sha}.", flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    main()
