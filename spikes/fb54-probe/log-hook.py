#!/usr/bin/env python3
"""Append every hook payload (stdin JSON) to $FB54_LOG as one JSON line with receive time."""
import json, os, sys, time
raw = sys.stdin.read()
try: d = json.loads(raw)
except Exception: d = {"_raw": raw}
d["_t"] = round(time.time(), 2)
with open(os.environ.get("FB54_LOG", os.path.join(os.path.dirname(os.path.abspath(__file__)), "out", "events.jsonl")), "a") as f:
    f.write(json.dumps(d) + "\n")
