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
    const out = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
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

  writeJson(name, data) {
    const file = this.path(name);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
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
      return readdirSync(this.path("control")).length > 0;
    } catch {
      return false;
    }
  }

  /** Reads and removes every marker: `[{kind, sessionId}]`. */
  takeMarkers() {
    let names = [];
    try {
      names = readdirSync(this.path("control"));
    } catch {
      return [];
    }
    const out = [];
    for (const name of names) {
      const dash = name.indexOf("-");
      const kind = dash === -1 ? name : name.slice(0, dash);
      const sessionId = dash === -1 ? null : decodeURIComponent(name.slice(dash + 1));
      rmSync(this.path("control", name), { force: true });
      out.push({ kind, sessionId });
    }
    return out;
  }

  /** Lock holder if its process is alive and is the same process (pid and start time). */
  lockHolder(alive = defaultAlive) {
    const lock = this.readJson("lock");
    if (!lock || typeof lock.pid !== "number") return null;
    return alive(lock) ? lock : null;
  }

  /** Takes the lock; returns null when another live instance holds it. */
  acquireLock({ pid = process.pid, alive = defaultAlive } = {}) {
    const mine = { pid, start: processStart(pid), at: this.now() };
    const file = this.path("lock");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        writeFileSync(file, JSON.stringify(mine), { flag: "wx", mode: 0o600 });
        return mine;
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        if (this.lockHolder(alive)) return null;
        rmSync(file, { force: true });
      }
    }
    return null;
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
