#!/usr/bin/env python3
"""Temporary hook probe for agent-hub spike (2026-12-01).

Logs minimal metadata (event name, short session id, agent id/type, tool name,
notification type) for sessions whose cwd is inside agent-hub only. Never logs
tool input or prompts, and ignores every other project.

For a PermissionRequest whose tool input contains AGENT_HUB_PROBE, it waits
PROBE_DELAY seconds and then answers "allow", to test whether a hook decision
races and closes the IDE plugin's approval card.
"""
import json
import os
import sys
import time

HUB = __file__.rsplit("/spikes/", 1)[0] if "/spikes/" in __file__ else "."
LOG = os.path.join(os.path.dirname(os.path.abspath(__file__)), "events.jsonl")
PROBE_DELAY = 20


def log(rec):
    rec["t"] = round(time.time(), 2)
    with open(LOG, "a") as f:
        f.write(json.dumps(rec) + "\n")


def main():
    try:
        d = json.load(sys.stdin)
    except Exception:
        return
    cwd = d.get("cwd", "")
    if not (cwd == HUB or cwd.startswith(HUB + "/")):
        return
    ev = d.get("hook_event_name")
    log({
        "event": ev,
        "session": (d.get("session_id") or "")[:8],
        "agent_id": d.get("agent_id"),
        "agent_type": d.get("agent_type"),
        "tool": d.get("tool_name"),
        "ntype": d.get("notification_type"),
        "hook_ppid": os.getppid(),
    })
    if ev == "PermissionRequest" and "AGENT_HUB_PROBE" in json.dumps(d.get("tool_input", {})):
        time.sleep(PROBE_DELAY)
        log({"event": "probe-decision-sent", "session": (d.get("session_id") or "")[:8]})
        print(json.dumps({
            "hookSpecificOutput": {
                "hookEventName": "PermissionRequest",
                "decision": {"behavior": "allow"},
            }
        }))


if __name__ == "__main__":
    main()
