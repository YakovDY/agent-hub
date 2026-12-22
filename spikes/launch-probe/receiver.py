#!/usr/bin/env python3
"""Hook receiver for the launch probe spike (2026-12-01).

Listens on 127.0.0.1:PORT for Claude Code `http` hooks and logs metadata only:
event name, short session id, agent id/type, tool name, notification type and
the *names* of payload fields. Never logs tool input or prompt text.

Payloads whose cwd is outside agent-hub are ignored (empty 200).

A PermissionRequest whose tool input contains AGENT_HUB_PROBE is held for
HOLD seconds and then answered "allow", to observe how a background session
reports the wait. Any other request gets an empty 200 (no decision).
"""
import json
import os
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("PROBE_PORT", "47811"))
HOLD = int(os.environ.get("PROBE_HOLD", "15"))
HUB = __file__.rsplit("/spikes/", 1)[0] if "/spikes/" in __file__ else "."
HERE = os.path.dirname(os.path.abspath(__file__))
LOG = os.path.join(HERE, "events.jsonl")


def log(rec):
    rec["t"] = round(time.time(), 2)
    with open(LOG, "a") as f:
        f.write(json.dumps(rec) + "\n")


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_POST(self):
        n = int(self.headers.get("content-length", "0"))
        try:
            d = json.loads(self.rfile.read(n) or b"{}")
        except Exception:
            d = {}
        ev = d.get("hook_event_name")
        cwd = d.get("cwd", "")
        if not (cwd == HUB or cwd.startswith(HUB + "/")):
            self.send_response(200); self.send_header("content-length", "2"); self.end_headers(); self.wfile.write(b"{}")
            return
        log({
            "event": ev,
            "path": self.path,
            "session": (d.get("session_id") or "")[:8],
            "agent_id": d.get("agent_id"),
            "agent_type": d.get("agent_type"),
            "tool": d.get("tool_name"),
            "ntype": d.get("notification_type"),
            "source": d.get("source"),
            "reason": d.get("reason"),
            "perm_mode": d.get("permission_mode"),
            "has_tool_use_id": "tool_use_id" in d,
            "fields": sorted(d.keys()),
            "auth_header": bool(self.headers.get("authorization")),
        })
        body = b"{}"
        if ev == "PermissionRequest" and "AGENT_HUB_PROBE" in json.dumps(d.get("tool_input", {})):
            time.sleep(HOLD)
            log({"event": "probe-decision-sent", "session": (d.get("session_id") or "")[:8]})
            body = json.dumps({"hookSpecificOutput": {
                "hookEventName": "PermissionRequest",
                "decision": {"behavior": "allow"}}}).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    log({"event": "receiver-start", "port": PORT})
    ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
