#!/usr/bin/env python3
# FB-98 rehearsal, inside the container: waits until update.json's run reaches a step, then
# SIGKILLs the run's process (the detached `update-run`). Usage: kill-run.py <state dir> <step[,step]> <seconds>
import json, os, signal, sys, time

state, steps, seconds = sys.argv[1], sys.argv[2].split(","), float(sys.argv[3])
path = os.path.join(state, "update.json")
end = time.time() + seconds
while time.time() < end:
    try:
        run = json.load(open(path)).get("run")
    except Exception:
        run = None
    if run and run.get("step") in steps:
        os.kill(run["pid"], signal.SIGKILL)
        print(json.dumps({"killed": run["pid"], "step": run["step"], "from": run["from"], "to": run["to"]}))
        sys.exit(0)
    time.sleep(0.02)
print(json.dumps({"killed": None}))
sys.exit(1)
