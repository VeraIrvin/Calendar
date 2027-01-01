#!/usr/bin/env python3
"""Install the tested main revision of the bot on its own server. Run after the planner itself is released.

Usage: bot_release.py <ssh config> <host>
"""

import subprocess
import sys

import release

INSTALL = r"""
set -eu
sha=$1
image=localhost/planner:$sha
if ! docker image inspect "$image" >/dev/null 2>&1; then
  archive=$(mktemp -p /var/tmp)
  trap 'rm -f "$archive"' EXIT
  wget -q -O "$archive" "$2/planner-$sha/planner-image.tar.gz"
  docker load -q -i "$archive"
fi
docker rm -f planner-bot-old >/dev/null 2>&1 || true
# The old container stops first: only one process may read messages from Telegram.
if docker container inspect planner-bot >/dev/null 2>&1; then
  docker stop -t 40 planner-bot >/dev/null
  docker rename planner-bot planner-bot-old
fi
docker run -d --name planner-bot --restart unless-stopped --network host --read-only --memory 512m \
  --cap-drop ALL --security-opt no-new-privileges --log-opt max-size=5m --log-opt max-file=3 \
  --env-file /etc/planner-bot/bot.env "$image" node dist/server/apps/server/bot.js >/dev/null
sleep 20
if [ "$(docker inspect -f '{{.State.Status}} {{.RestartCount}}' planner-bot)" != 'running 0' ]; then
  docker logs --tail 20 planner-bot >&2
  docker rm -f planner-bot >/dev/null
  if docker container inspect planner-bot-old >/dev/null 2>&1; then
    docker rename planner-bot-old planner-bot
    docker start planner-bot >/dev/null
  fi
  echo 'The bot did not stay up.' >&2
  exit 1
fi
docker rm -f planner-bot-old >/dev/null 2>&1 || true
docker images --format '{{.Repository}}:{{.Tag}}' localhost/planner | grep -vF "$image" | xargs -r docker rmi >/dev/null
docker logs --tail 5 planner-bot
"""


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    sha = release.main_head()
    if not release.ci_passed(sha):
        sys.exit(f"CI has not passed for {sha}.")
    subprocess.run(("ssh", "-F", sys.argv[1], sys.argv[2], "sh", "-s", "--", sha, release.ASSETS),
                   input=INSTALL, text=True, check=True)
    print(f"The bot runs {sha}.")


if __name__ == "__main__":
    main()
