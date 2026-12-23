#!/bin/sh
# Copy of the E01 agent-hub-hook shim (AD-27) for the E03 spike, plus an x-hook-pid header.
# Args: <Event> <maxTimeSec> <home>. Exits 0 silently when the receiver is down.
ev="$1"; mt="${2:-3}"; home="${3:-$HOME/.agent-hub}"
if [ ! -r "$home/hook.token" ] || [ ! -r "$home/hook.url" ]; then cat >/dev/null 2>&1; exit 0; fi
read -r url < "$home/hook.url" || exit 0
curl -s --fail --connect-timeout 1 --max-time "$mt" -X POST \
  -H @"$home/hook.token" -H 'content-type: application/json' -H "x-agent-hub-pid: $PPID" -H "x-hook-pid: $$" \
  --data-binary @- "$url/$ev" 2>/dev/null || exit 0
exit 0
