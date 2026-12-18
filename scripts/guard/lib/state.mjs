// The guard's state directory: files, control markers, the log and the single-instance lock.
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { formatLocal } from "./util.mjs";

export function defaultHome(env = process.env) {
  return env.AGENT_HUB_GUARD_HOME || join(homedir(), ".agent-hub-guard");
}

/** The start time string `ps` reports for a pid, or null when the process does not exist. */
export function processStart(pid) {
  try {
    // The C locale and UTC: `lstart` must read the same from a uk_UA terminal and an agent shell.
    const out = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out === "" ? null : out;
  } catch {
    return null;
  }
}

export class GuardHome {
  constructor(dir, { now = () => Date.now() } = {}) {
    this.dir = dir;
    this.now = now;
    this.stuck = new Set();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    mkdirSync(this.path("control"), { recursive: true, mode: 0o700 });
  }

  path(...parts) {
    return join(this.dir, ...parts);
  }

  readJson(name, fallback = null) {
    try {
      return JSON.parse(readFileSync(this.path(name), "utf8"));
    } catch {
      return fallback;
    }
  }

  /** Best-effort by default (a full disk must not stop the guard); `strict` throws. */
  writeJson(name, data, { strict = false } = {}) {
    try {
      const file = this.path(name);
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
      renameSync(tmp, file);
      return true;
    } catch (error) {
      if (strict) throw error;
      return false;
    }
  }

  exists(name) {
    return existsSync(this.path(name));
  }

  remove(name) {
    rmSync(this.path(name), { force: true });
  }

  /** One log line: ids, codes and times only (never message content or tokens). */
  log(event, fields = {}) {
    const parts = Object.entries(fields)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(
        ([k, v]) =>
          `${k}=${typeof v === "string" && /^[\w:.\-/@]+$/.test(v) ? v : JSON.stringify(v)}`,
      );
    const line = `${formatLocal(this.now(), true)} ${event}${parts.length ? ` ${parts.join(" ")}` : ""}\n`;
    try {
      appendFileSync(this.path("guard.log"), line, { mode: 0o600 });
    } catch {
      // logging must never stop the guard
    }
  }

  // Control markers: other commands write them, the loop consumes them.
  addMarker(kind, sessionId = "") {
    writeFileSync(
      this.path("control", `${kind}${sessionId === "" ? "" : `-${encodeURIComponent(sessionId)}`}`),
      "",
      {
        mode: 0o600,
      },
    );
  }

  hasMarkers() {
    try {
      return readdirSync(this.path("control")).some((name) => !this.stuck.has(name));
    } catch {
      return false;
    }
  }

  /**
   * Reads and removes every marker: `[{kind, sessionId}]`. Each one is handled on its own: a
   * name that cannot be decoded is dropped, and one that cannot be removed is reported once and
   * then ignored (it must not keep waking the loop).
   */
  takeMarkers() {
    let names = [];
    try {
      names = readdirSync(this.path("control"));
    } catch {
      return [];
    }
    const out = [];
    for (const name of names) {
      if (this.stuck.has(name)) continue;
      try {
        const dash = name.indexOf("-");
        const kind = dash === -1 ? name : name.slice(0, dash);
        let sessionId = null;
        try {
          sessionId = dash === -1 ? null : decodeURIComponent(name.slice(dash + 1));
        } catch {
          rmSync(this.path("control", name), { force: true });
          continue; // an undecodable name is not ours
        }
        try {
          rmSync(this.path("control", name), { force: true });
        } catch {
          this.stuck.add(name);
        }
        out.push({ kind, sessionId });
      } catch {
        this.stuck.add(name);
      }
    }
    return out;
  }

  /**
   * Lock holder if its process is alive and is the same process (pid and start time). A lock
   * file that exists but cannot be read is not "free": a guard process found by its command line
   * counts as the holder (`unreadable: true`).
   */
  lockHolder(alive = defaultAlive, scan = scanGuardProcesses) {
    const lock = this.readJson("lock");
    if (lock && typeof lock.pid === "number") return alive(lock) ? lock : null;
    if (!this.exists("lock")) return null;
    const pid = scan().find((p) => p !== process.pid);
    return pid === undefined ? null : { pid, unreadable: true };
  }

  /** Takes the lock; returns null when another live instance holds it. */
  acquireLock({ pid = process.pid, alive = defaultAlive, scan = scanGuardProcesses } = {}) {
    const mine = { pid, start: processStart(pid), at: this.now() };
    const file = this.path("lock");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        writeFileSync(file, JSON.stringify(mine), { flag: "wx", mode: 0o600 });
        return mine;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        if (this.lockHolder(alive, scan)) return null;
        rmSync(file, { force: true });
      }
    }
    return null;
  }

  /**
   * False when the lock file is gone or names another process: `stop` and `start` can no longer
   * see this guard, so it must not go on. An unreadable file says nothing and counts as ours.
   */
  ownsLock(pid = process.pid) {
    if (!this.exists("lock")) return false;
    const lock = this.readJson("lock");
    return typeof lock?.pid !== "number" || lock.pid === pid;
  }

  releaseLock(pid = process.pid) {
    const lock = this.readJson("lock");
    if (lock?.pid === pid) this.remove("lock");
  }
}

/** A lock is live when its pid exists and still has the recorded start time (pids get reused). */
export function defaultAlive(lock) {
  const start = processStart(lock.pid);
  return start !== null && (lock.start == null || lock.start === start);
}

/** Pids of processes whose command line is a detached guard (`guard.mjs _run`). */
export function scanGuardProcesses() {
  try {
    const out = execFileSync("ps", ["-axo", "pid=,command="], {
      env: { ...process.env, LC_ALL: "C" },
      encoding: "utf8",
    });
    return out
      .split("\n")
      .filter((line) => /guard\.mjs _run(\s|$)/.test(line))
      .map((line) => Number(line.trim().split(/\s+/)[0]))
      .filter((pid) => Number.isInteger(pid));
  } catch {
    return [];
  }
}
