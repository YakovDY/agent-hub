# Read-only: asks each live Swttch backend for `capabilities` (the only call this probe makes).
# Prints the registry entry's keys and the reply; never prints the token.
import glob
import json
import os
import urllib.request

seen = set()
for path in glob.glob(os.path.expanduser("~/.claude-code-gui/cli-registry/*.json")):
    entry = json.load(open(path))
    control = entry.get("control")
    print("entry keys", sorted(entry.keys()), "has_control", bool(control))
    if not control or control["port"] in seen:
        continue
    seen.add(control["port"])
    req = urllib.request.Request(
        f"http://127.0.0.1:{control['port']}/internal/session-control",
        data=json.dumps({"sessionId": entry["sessionId"], "action": "capabilities"}).encode(),
        headers={"content-type": "application/json", "x-ccg-token": control["token"]},
        method="POST",
    )
    print("capabilities", urllib.request.urlopen(req, timeout=3).read().decode())
