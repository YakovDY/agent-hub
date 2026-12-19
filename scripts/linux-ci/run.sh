#!/bin/bash
# FB-82 X11: the Linux CI steps on this Mac, in a throwaway container (docs/environment.md).
# Usage: scripts/linux-ci/run.sh [label]   (run from anywhere; uses the checkout this file is in)
# A `git archive` of HEAD (committed files only) is the Docker context; nothing from the host is mounted.
# The static checks build without the lock; the test target waits for the machine-wide e2e lock.
set -u
umask 022
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
N=${1:-$(date +%Y%m%d-%H%M%S)}
case $N in *[!A-Za-z0-9_-]*) echo "label: letters, digits, - and _ only" >&2; exit 2 ;; esac
LOGS=${AGENT_HUB_LINUX_LOGS:-$HOME/Library/Logs/agent-hub-overnight}
LOCK=${AGENT_HUB_E2E_LOCK:-$LOGS/e2e.lock}
D=$LOGS/linux-run-$N
mkdir -p "$LOGS"
mkdir "$D" || { echo "$D exists: choose another label" >&2; exit 2; }
mkdir "$D/src" && cp "$HERE/Dockerfile" "$D/Dockerfile" || exit 1
git -C "$REPO" archive HEAD | tar -x -C "$D/src"
cd "$D" || exit 1
docker build --progress=plain --target built -t "agent-hub-linux-built:$N" . > built.log 2>&1 || { echo "static checks FAILED: $D/built.log"; exit 1; }
mkdir -p "$(dirname "$LOCK")"
until mkdir "$LOCK" 2>/dev/null; do sleep 3; done
trap 'rmdir "$LOCK"' EXIT
docker build --progress=plain --target test --build-arg "RUN=$N" -t "agent-hub-linux-test:$N" . > test.log 2>&1
status=$?
sed 's/\x1b\[[0-9;]*m//g' test.log | grep -E "Test Files|Tests |FAIL|ERROR" | head -30
echo "container run $N exit $status (logs: $D)"
exit $status
