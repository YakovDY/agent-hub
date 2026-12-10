#!/usr/bin/env python3
"""FB-44 probe: launch one client, wait, and sum the memory of the processes it started.

Attribution is by difference: every process whose name matches the client's pattern and that
did not exist before the launch belongs to the client (Chrome and Safari must not be running
already; WebKit XPC services are children of launchd, so the parent pid cannot be used).
Per process it reads phys_footprint (`footprint`, the figure Activity Monitor shows as Memory)
and RSS (`ps`). Prints one JSON line and kills nothing it did not start.

  python3 measure.py <label> <settle_s> <pattern_regex> -- <command...>
"""
import json, re, subprocess, sys, time


def procs():
    out = subprocess.run(["ps", "-axo", "pid=,rss=,args="], capture_output=True, text=True).stdout
    rows = {}
    for line in out.splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) == 3:
            rows[int(parts[0])] = (int(parts[1]), parts[2])
    return rows


def footprint(pid):
    out = subprocess.run(["footprint", "-p", str(pid), "--noCategories", "-f", "bytes"],
                         capture_output=True, text=True).stdout
    m = re.search(r"phys_footprint:\s*([\d,]+)", out)
    return int(m.group(1).replace(",", "")) if m else None


def kind(args):
    m = re.search(r"--type=([\w-]+)", args)
    if m:
        sub = re.search(r"--utility-sub-type=([\w.]+)", args)
        return m.group(1) + (":" + sub.group(1).split(".")[-1] if sub else "")
    for k in ("WebContent", "GPU", "Networking"):
        if "com.apple.WebKit." + k in args or ("Safari" in args and k in args):
            return "webkit-" + k
    return args.split("/")[-1][:40]


def main():
    sep = sys.argv.index("--")
    label, settle, pattern = sys.argv[1], float(sys.argv[2]), re.compile(sys.argv[3])
    cmd = sys.argv[sep + 1:]
    before = set(procs())
    child = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(settle)
    now = procs()
    mine = {p: v for p, v in now.items() if p not in before and pattern.search(v[1])}
    rows, total_fp, total_rss = [], 0, 0
    for pid, (rss, args) in sorted(mine.items()):
        fp = footprint(pid) or 0
        total_fp += fp
        total_rss += rss * 1024
        rows.append({"pid": pid, "kind": kind(args), "footprintMB": round(fp / 1e6, 1),
                     "rssMB": round(rss / 1024 * 1.048576, 1)})
    print(json.dumps({"label": label, "settle_s": settle, "processes": len(rows),
                      "footprintMB": round(total_fp / 1e6, 1), "rssMB": round(total_rss / 1e6, 1),
                      "byProcess": rows}))
    sys.stdout.flush()
    # Leave the client running when asked (the caller quits it); otherwise stop what we started.
    if "--keep" not in sys.argv[1:sep]:
        for pid in mine:
            try:
                subprocess.run(["kill", str(pid)], capture_output=True)
            except Exception:
                pass
        child.terminate()


if __name__ == "__main__":
    main()
