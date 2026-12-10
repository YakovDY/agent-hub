#!/bin/sh
# Forward a hook payload (stdin) to the hub; stay silent and exit 0 if the hub is down.
# Arg 1: max seconds to wait for the hub's answer.
exec curl -s --connect-timeout 1 --max-time "${1:-5}" -X POST \
  -H 'content-type: application/json' -H "authorization: Bearer ${HUB_PROBE_TOKEN:-}" \
  --data-binary @- "http://127.0.0.1:47811/hook" 2>/dev/null || exit 0
