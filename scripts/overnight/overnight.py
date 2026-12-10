#!/usr/bin/env python3
"""Overnight guard for unattended agent-hub build runs.

Subcommands:
  start DEADLINE [FLOOR]
                   keep the Mac awake until DEADLINE (local "YYYY-MM-DD HH:MM")
                   and run the watchdog loop in the background; FLOOR is the
                   share of the five-hour window kept for the user (default 0.30)
  usage            probe the account's usage windows and print them
  check            print CONTINUE, PAUSE or STOP with the reason (exit 0 / 4 / 3);
                   PAUSE: the five-hour window is spent but resets before
                   the deadline, so wait for the reset instead of stopping
  status           show deadline, last usage sample and the stop flag
  stop             stop caffeinate and the watchdog

Stop rules (the user's instruction for the session of 2026-12-02):
  1. Hard stop at the deadline.
  2. Before the deadline, if the five-hour window resets after the deadline
     and FLOOR (30% by default, 40% on 2026-12-06) or less of it remains, stop: that budget belongs to the user's
     own working day.

Usage is read from the `rate_limit_event` a one-turn headless Haiku run
emits; nothing but "reply ok" is sent. State lives in STATE_DIR.
"""
import json
import os
import signal
import subprocess
import sys
import time
from datetime import datetime

STATE_DIR = os.path.expanduser("~/Library/Logs/agent-hub-overnight")
CONFIG = os.path.join(STATE_DIR, "config.json")
USAGE = os.path.join(STATE_DIR, "usage.json")
STOP_FLAG = os.path.join(STATE_DIR, "STOP")
LOG = os.path.join(STATE_DIR, "watchdog.log")
MIN_REMAINING = 0.30
USAGE_MAX_AGE = 15 * 60
LOOP_SECONDS = 10 * 60


def log(msg):
    os.makedirs(STATE_DIR, exist_ok=True)
    with open(LOG, "a") as f:
        f.write(f"{datetime.now():%Y-%m-%d %H:%M:%S} {msg}\n")


def load(path, default=None):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def save(path, data):
    os.makedirs(STATE_DIR, exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, path)


def probe_usage():
    cmd = [
        "claude", "-p", "reply ok", "--model", "haiku",
        "--output-format", "stream-json", "--verbose", "--max-turns", "1",
        "--no-session-persistence", "--strict-mcp-config",
    ]
    out = subprocess.run(cmd, capture_output=True, text=True, timeout=120,
                         cwd=STATE_DIR).stdout
    for line in out.splitlines():
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        if ev.get("type") == "rate_limit_event":
            info = ev["rate_limit_info"]
            win = info.get("unifiedWindows", {})
            data = {"sampled_at": time.time()}
            for name in ("five_hour", "seven_day"):
                w = win.get(name)
                if w:
                    data[name] = {"utilization": w.get("utilization"),
                                  "resets_at": w.get("resetsAt"),
                                  "status": w.get("status")}
            save(USAGE, data)
            return data
    raise RuntimeError("no rate_limit_event in probe output")


def usage(fresh=False):
    data = load(USAGE)
    if fresh or not data or time.time() - data["sampled_at"] > USAGE_MAX_AGE:
        try:
            data = probe_usage()
        except Exception as e:  # keep the last sample if the probe fails
            log(f"usage probe failed: {e}")
    return data


def fmt(ts):
    return datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M") if ts else "?"


def check(fresh=False):
    cfg = load(CONFIG)
    if not cfg:
        return "STOP", "no deadline configured (run start first)"
    deadline = cfg["deadline"]
    now = time.time()
    if now >= deadline:
        return "STOP", f"deadline {fmt(deadline)} reached"
    data = usage(fresh)
    five = (data or {}).get("five_hour")
    if not five or five.get("utilization") is None:
        return "CONTINUE", "usage unknown (probe failed); deadline rule only"
    remaining = 1 - five["utilization"]
    resets = five.get("resets_at") or 0
    detail = (f"five-hour remaining {remaining:.0%}, resets {fmt(resets)}; "
              f"deadline {fmt(deadline)}")
    if five.get("status") == "rejected":
        if resets > deadline:
            return "STOP", "five-hour limit exhausted; " + detail
        return "PAUSE", "five-hour limit exhausted until it resets; " + detail
    floor = cfg.get("floor", MIN_REMAINING)
    if resets > deadline and remaining <= floor:
        return "STOP", f"session budget at the {floor:.0%} floor; " + detail
    return "CONTINUE", detail


def notify(text):
    subprocess.run(["osascript", "-e",
                    f'display notification "{text}" with title "agent-hub overnight"'],
                   capture_output=True)


def watchdog():
    while True:
        verdict, reason = check()
        log(f"{verdict}: {reason}")
        if verdict == "STOP":
            with open(STOP_FLAG, "w") as f:
                f.write(f"{datetime.now():%Y-%m-%d %H:%M} {reason}\n")
            notify(f"STOP: {reason}")
            return
        time.sleep(LOOP_SECONDS)


def start(deadline_text, floor=MIN_REMAINING):
    deadline = datetime.strptime(deadline_text, "%Y-%m-%d %H:%M").timestamp()
    os.makedirs(STATE_DIR, exist_ok=True)
    stop_procs()
    if os.path.exists(STOP_FLAG):
        os.remove(STOP_FLAG)
    secs = int(deadline - time.time()) + 15 * 60  # stay awake to save status
    caf = subprocess.Popen(["caffeinate", "-ims", "-t", str(secs)],
                           start_new_session=True)
    wd = subprocess.Popen([sys.executable, os.path.abspath(__file__), "_loop"],
                          start_new_session=True,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    save(CONFIG, {"deadline": deadline, "floor": floor, "caffeinate_pid": caf.pid,
                  "watchdog_pid": wd.pid, "started_at": time.time()})
    log(f"started: deadline {fmt(deadline)}, floor {floor:.0%}, caffeinate {caf.pid}, watchdog {wd.pid}")
    print(f"deadline {fmt(deadline)}; floor {floor:.0%}; caffeinate pid {caf.pid}; watchdog pid {wd.pid}")


def stop_procs():
    cfg = load(CONFIG) or {}
    for key in ("caffeinate_pid", "watchdog_pid"):
        pid = cfg.get(key)
        if pid:
            try:
                os.kill(pid, signal.SIGTERM)
            except ProcessLookupError:
                pass


def status():
    cfg = load(CONFIG) or {}
    print("deadline:", fmt(cfg.get("deadline")))
    print("floor:", f"{cfg.get('floor', MIN_REMAINING):.0%}")
    print("usage:", json.dumps(load(USAGE), indent=2))
    print("stop flag:", open(STOP_FLAG).read().strip() if os.path.exists(STOP_FLAG) else "none")


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "status"
    if cmd == "start":
        start(sys.argv[2], float(sys.argv[3]) if len(sys.argv) > 3 else MIN_REMAINING)
    elif cmd == "usage":
        print(json.dumps(usage(fresh=True), indent=2))
    elif cmd == "check":
        verdict, reason = check()
        print(f"{verdict}: {reason}")
        sys.exit({"CONTINUE": 0, "PAUSE": 4}.get(verdict, 3))
    elif cmd == "status":
        status()
    elif cmd == "stop":
        stop_procs()
        print("stopped")
    elif cmd == "_loop":
        watchdog()
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
