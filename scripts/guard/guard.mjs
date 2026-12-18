#!/usr/bin/env node
// Session guard: wakes agent sessions through the hub's API when the five-hour limit resets, and
// enforces the stop conditions of an unattended run. Standalone: `node:*` only, nothing from
// packages/* or dist, so it keeps working while the repo is broken or being rebuilt.
import { execFile, spawn } from "node:child_process";
import { chmodSync, closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { HubClient, pairDevice } from "./lib/hub.mjs";
import { runGuard } from "./lib/loop.mjs";
import { describeConditions, verdictOf } from "./lib/policy.mjs";
import { defaultHome, GuardHome } from "./lib/state.mjs";
import { claudeProbe, fileProbe, normalizeSample, PROBE_INTERVAL_MS, rawOf } from "./lib/usage.mjs";
import { formatLocal, parseFraction, parseLocalTime } from "./lib/util.mjs";

const GUARD_PATH = fileURLToPath(import.meta.url);
const PERMISSION_MODES = ["default", "acceptEdits", "plan", "auto", "bypassPermissions"];
const EXIT = { CONTINUE: 0, STOP: 3, PAUSE: 4 };

const HELP = `agent-hub session guard

Wakes agent sessions through the hub when the five-hour limit resets and enforces stop
conditions for an unattended run. State: ~/.agent-hub-guard (AGENT_HUB_GUARD_HOME).

  guard.mjs pair <CODE>        pair once with a local code (settings button «Спарити пристрій» or \`agent-hub pair\`)
  guard.mjs start [options]    start the detached guard (needs at least one stop condition)
  guard.mjs status             what is running, the sessions, the last usage sample
  guard.mjs check              CONTINUE / PAUSE / STOP (exit 0 / 4 / 3)
  guard.mjs usage [--fresh]    print the usage windows (probe at most every 10 minutes)
  guard.mjs add-session <id>   also guard this session
  guard.mjs done [--session id]  all the work is finished: stop waking that session (the main
                               session only; refused while its subagents run, see --force)
  guard.mjs stop               stop the guard (wraps the live sessions up first)
  guard.mjs logs [-n N]        last log lines

start options:
  --session <id>         session to guard (repeatable; default $CLAUDE_CODE_SESSION_ID)
  --until "YYYY-MM-DD HH:MM"   local deadline
  --weekly-cap 40%       stop when weekly usage reaches this
  --session-floor 30%    stop when the five-hour window resets after --until and this much or
                         less is left (needs --until)
  --max-wakes N          stop after N wakes
  --stop-when "<cmd>"    repeatable; stop when the shell command exits 0
  --stall-minutes N      wake a session idle this long while budget remains (default 15)
  --prompt-file <path>   extra text appended to every wake message
  --permission-mode <m>  passed to sessions.continue only when given
  --port <n>             hub API port (default: apiPort of ~/.agent-hub/config.json, else 47800)

At least one of --until, --weekly-cap, --max-wakes, --stop-when is required.
`;

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

function hubPort(flag, env = process.env) {
  const given = flag ?? env.AGENT_HUB_GUARD_PORT;
  if (given !== undefined) {
    const port = Number(given);
    if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`invalid port "${given}"`);
    return port;
  }
  try {
    const hubHome = env.AGENT_HUB_HOME || join(env.HOME ?? "", ".agent-hub");
    const config = JSON.parse(readFileSync(join(hubHome, "config.json"), "utf8"));
    if (Number.isInteger(config.apiPort)) return config.apiPort;
  } catch {
    // no readable hub config: the default
  }
  return 47800;
}

function loadDevice(home) {
  return home.readJson("device.json");
}

function notifyReal(text) {
  if (process.env.AGENT_HUB_GUARD_NO_NOTIFY === "1" || process.platform !== "darwin") return;
  execFile(
    "osascript",
    [
      "-e",
      "on run argv",
      "-e",
      "display notification (item 1 of argv) with title (item 2 of argv)",
      "-e",
      "end run",
      text,
      "agent-hub guard",
    ],
    () => {},
  );
}

function probeFor(home) {
  const file = process.env.AGENT_HUB_GUARD_USAGE_FILE;
  return file ? fileProbe(file) : () => claudeProbe(home.dir);
}

/** Runs the user's stop-when commands; resolves the first that exits 0, else null. */
function stopWhenRunner(cfg, home) {
  return async () => {
    for (const [index, command] of (cfg.stopWhen ?? []).entries()) {
      const code = await new Promise((resolve) => {
        execFile(
          "/bin/sh",
          ["-c", command],
          { cwd: cfg.cwd, timeout: 30_000, killSignal: "SIGKILL" },
          (error) => resolve(error ? (error.killed ? "timeout" : (error.code ?? 1)) : 0),
        );
      });
      if (code === "timeout") home.log("stop_when_timeout", { index });
      if (code === 0)
        return { index, command: command.length > 80 ? `${command.slice(0, 77)}...` : command };
    }
    return null;
  };
}

/** Problems with guarding these ids, from the hub's snapshot (unknown id, no message channel). */
function sessionProblems(snap, ids) {
  if (!snap.ok)
    return [
      `cannot read the hub's sessions (${snap.code}); is the hub running and the guard paired?`,
    ];
  const rows = new Map(snap.body.sessions.map((r) => [r.sessionId, r]));
  const out = [];
  for (const id of ids) {
    const row = rows.get(id);
    if (!row) {
      out.push(
        `unknown session ${id}: the hub does not list it (check the id; a long-asleep session may be outside the roster window)`,
      );
    } else if (
      row.live &&
      row.state !== "asleep" &&
      row.state !== "ended" &&
      row.steer?.message === false
    ) {
      out.push(
        `session ${id} is live but the hub has no message channel for it (${row.steer.reason ?? "unknown reason"}); the guard could not wake it`,
      );
    }
  }
  return out;
}

function runningLock(home) {
  return home.lockHolder();
}

// ---- commands ---------------------------------------------------------------------------------

async function cmdPair(home, argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { port: { type: "string" }, name: { type: "string" } },
  });
  const code = positionals[0];
  if (!code)
    fail(
      "usage: guard.mjs pair <CODE>  (a local code: the hub settings button «Спарити пристрій», or run `agent-hub pair`)",
    );
  const baseUrl = `http://127.0.0.1:${hubPort(values.port)}`;
  let device;
  try {
    device = await pairDevice({
      baseUrl,
      code,
      name: values.name ?? `session-guard@${hostname()}`.slice(0, 64),
    });
  } catch (error) {
    fail(error.message);
  }
  home.writeJson("device.json", device, { strict: true });
  chmodSync(home.path("device.json"), 0o600);
  home.log("paired", { device: device.deviceId });
  console.log(`paired as ${device.deviceId}; the key is in ${home.path("device.json")}`);
}

function notPaired() {
  fail(
    "the guard is not paired with the hub.\n" +
      "Create a local pairing code (the hub settings button «Спарити пристрій», not «Спарити інший пристрій», or run `agent-hub pair` in a terminal), then run:\n" +
      "  node scripts/guard/guard.mjs pair <CODE>",
  );
}

async function cmdStart(home, argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      session: { type: "string", multiple: true },
      until: { type: "string" },
      "weekly-cap": { type: "string" },
      "session-floor": { type: "string" },
      "max-wakes": { type: "string" },
      "stop-when": { type: "string", multiple: true },
      "stall-minutes": { type: "string" },
      "prompt-file": { type: "string" },
      "permission-mode": { type: "string" },
      port: { type: "string" },
      "allow-unknown-usage": { type: "boolean" },
    },
  });
  const device = loadDevice(home);
  if (!device) notPaired();
  const sessions = values.session?.length
    ? values.session
    : process.env.CLAUDE_CODE_SESSION_ID
      ? [process.env.CLAUDE_CODE_SESSION_ID]
      : [];
  if (sessions.length === 0)
    fail("no session to guard: pass --session <id> (CLAUDE_CODE_SESSION_ID is not set)");
  const cfg = {
    sessions: [...new Set(sessions)],
    until: null,
    weeklyCap: null,
    sessionFloor: null,
    maxWakes: null,
    stopWhen: values["stop-when"] ?? [],
    stallMinutes: 15,
    permissionMode: null,
    cwd: process.cwd(),
    guardPath: GUARD_PATH,
  };
  try {
    if (values.until) cfg.until = parseLocalTime(values.until, "--until");
    if (values["weekly-cap"]) cfg.weeklyCap = parseFraction(values["weekly-cap"], "--weekly-cap");
    if (values["session-floor"])
      cfg.sessionFloor = parseFraction(values["session-floor"], "--session-floor");
    if (values["max-wakes"] !== undefined) {
      cfg.maxWakes = Number(values["max-wakes"]);
      if (!Number.isInteger(cfg.maxWakes) || cfg.maxWakes < 1)
        throw new Error("--max-wakes: expected a positive integer");
    }
    if (values["stall-minutes"] !== undefined) {
      cfg.stallMinutes = Number(values["stall-minutes"]);
      if (!(cfg.stallMinutes >= 1))
        throw new Error("--stall-minutes: expected a number of minutes, at least 1");
    }
    if (values["permission-mode"]) {
      if (!PERMISSION_MODES.includes(values["permission-mode"]))
        throw new Error(`--permission-mode: one of ${PERMISSION_MODES.join(", ")}`);
      cfg.permissionMode = values["permission-mode"];
    }
  } catch (error) {
    fail(error.message);
  }
  if (
    cfg.until === null &&
    cfg.weeklyCap === null &&
    cfg.maxWakes === null &&
    cfg.stopWhen.length === 0
  ) {
    fail(
      "a run needs a stop condition: give at least one of --until, --weekly-cap, --max-wakes, --stop-when",
    );
  }
  if (cfg.sessionFloor !== null && cfg.until === null) fail("--session-floor needs --until");
  if (cfg.until !== null && cfg.until <= Date.now()) fail("--until is in the past");
  let extraPrompt = "";
  if (values["prompt-file"]) {
    try {
      extraPrompt = readFileSync(values["prompt-file"], "utf8").slice(0, 20_000);
    } catch {
      fail(`cannot read --prompt-file ${values["prompt-file"]}`);
    }
  }
  const holder = runningLock(home);
  if (holder?.unreadable) {
    fail(
      `a guard process (pid ${holder.pid}) is alive but its lock file ${home.path("lock")} is unreadable; stop that process (kill ${holder.pid}) or remove the lock file, then start again`,
    );
  }
  if (holder)
    fail(
      `the guard is already running (pid ${holder.pid}); use \`add-session\`, or \`stop\` it first`,
    );

  const port = hubPort(values.port);
  const hub = new HubClient({ baseUrl: `http://127.0.0.1:${port}`, device });
  const signed = await hub.signIn();
  if (!signed.ok) {
    fail(
      signed.code === "hub_unreachable"
        ? `the hub is not reachable on port ${port}; start it first`
        : `the hub refused the guard's device (${signed.code}); pair again with a new code`,
    );
  }

  const problems = sessionProblems(await hub.snapshot(), cfg.sessions);
  if (problems.length > 0) fail(problems.join("\n"));

  // One fresh probe now: a probe that never works would mean no wake and nobody told.
  let firstSample = null;
  try {
    firstSample = await probeFor(home)();
  } catch (error) {
    if (!values["allow-unknown-usage"]) {
      fail(
        `cannot read usage (${String(error?.message ?? error).slice(0, 120)}); the guard would never wake anything. ` +
          "Fix `claude -p` (login, network), or pass --allow-unknown-usage to start anyway.",
      );
    }
    console.log("warning: usage is unknown; the guard will not wake sessions until a probe works");
  }
  if (firstSample) {
    const norm = normalizeSample(firstSample, Date.now());
    const missing = [
      !norm.five && "five_hour",
      cfg.weeklyCap !== null && !norm.week && "seven_day",
    ].filter(Boolean);
    if (missing.length > 0 && !values["allow-unknown-usage"]) {
      fail(
        `the usage sample has no ${missing.join(" or ")} window, so the guard could not check its limits or the weekly cap. ` +
          "Retry later, or pass --allow-unknown-usage to start anyway.",
      );
    }
  }
  if (firstSample) home.writeJson("usage.json", rawOf(normalizeSample(firstSample, Date.now())));
  if (!cfg.permissionMode) {
    console.log(
      "note: without --permission-mode a continued session uses your default permission mode and may wait at a permission card (the guard will notify after 15 minutes).",
    );
  }

  for (const name of ["STOP", "state.json"]) home.remove(name);
  home.takeMarkers();
  home.writeJson("run.json", { cfg, port, extraPrompt, startedAt: Date.now() }, { strict: true });
  const logFd = openSync(home.path("guard.log"), "a", 0o600);
  const child = spawn(process.execPath, [GUARD_PATH, "_run"], {
    detached: true,
    stdio: ["ignore", logFd, logFd],
    env: process.env,
  });
  child.unref();
  closeSync(logFd);
  for (let i = 0; i < 50; i += 1) {
    if (runningLock(home)) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!runningLock(home)) fail(`the guard did not start; see ${home.path("guard.log")}`);
  console.log(`guard started (pid ${child.pid}), guarding ${cfg.sessions.length} session(s)`);
  console.log(`stop conditions: ${describeConditions(cfg).join("; ")}`);
}

/** The detached process. */
async function cmdRun(home) {
  const run = home.readJson("run.json");
  if (!run) fail("no run.json; use `start`");
  const lock = home.acquireLock();
  if (!lock) fail("another guard instance is running");
  let caffeinate = null;
  if (process.platform === "darwin" && process.env.AGENT_HUB_GUARD_NO_CAFFEINATE !== "1") {
    // `-w <pid>` ties the assertion to this process, so a crash cannot leave the Mac awake.
    caffeinate = spawn("caffeinate", ["-ims", "-w", String(process.pid)], { stdio: "ignore" });
    caffeinate.on("error", () => {});
  }
  const release = () => {
    caffeinate?.kill();
    home.releaseLock();
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.on(signal, () => {
      home.log("terminated", { signal });
      if (!home.exists("STOP")) {
        home.writeJson("STOP", {
          at: Date.now(),
          code: "terminated",
          reason: `the guard was terminated (${signal})`,
        });
      }
      release();
      process.exit(0);
    });
  }
  const timing = {
    ...(process.env.AGENT_HUB_GUARD_TIMING ? JSON.parse(process.env.AGENT_HUB_GUARD_TIMING) : {}),
  };
  const device = loadDevice(home);
  const hub = new HubClient({ baseUrl: `http://127.0.0.1:${run.port}`, device });
  const clock = {
    now: () => Date.now(),
    // Slices of one second against the wall clock: right after the Mac sleeps, and a control
    // marker (`done`, `stop`) ends the wait at once.
    async sleep(ms, { fixed = false } = {}) {
      const end = Date.now() + ms;
      while (Date.now() < end && (fixed || !home.hasMarkers())) {
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(1000, Math.max(1, end - Date.now()))),
        );
      }
    },
  };
  try {
    const result = await runGuard({
      cfg: run.cfg,
      home,
      hub,
      clock,
      timing,
      guardPath: GUARD_PATH,
      extraPrompt: run.extraPrompt,
      usageProbe: probeFor(home),
      runStopWhen: stopWhenRunner(run.cfg, home),
      notify: notifyReal,
      caffeinate: { release: () => caffeinate?.kill() },
      ownsLock: () => home.ownsLock(),
    });
    home.log("exit", { code: result.code });
  } catch (error) {
    home.log("crashed", { error: String(error?.stack ?? error).slice(0, 400) });
    notifyReal("The guard crashed; see its log. Sessions are no longer being woken.");
    release();
    process.exit(1);
  }
  release();
  process.exit(0);
}

async function cachedSample(home, fresh) {
  const cached = home.readJson("usage.json");
  if (!fresh && cached && Date.now() - cached.sampled_at < PROBE_INTERVAL_MS) return cached;
  try {
    const raw = await probeFor(home)();
    const sample = normalizeSample(raw, Date.now());
    home.writeJson("usage.json", rawOf(sample));
    return rawOf(sample);
  } catch (error) {
    home.log("usage_probe_failed", { error: String(error?.message ?? error).slice(0, 120) });
    return cached; // keep the last good sample
  }
}

async function cmdCheck(home) {
  const stopFile = home.readJson("STOP");
  if (stopFile) {
    console.log(`STOP: ${stopFile.reason}`);
    process.exit(EXIT.STOP);
  }
  const run = home.readJson("run.json");
  if (!run) {
    console.log("STOP: no guard run configured (run `start` first)");
    process.exit(EXIT.STOP);
  }
  const raw = await cachedSample(home, false);
  const sample = raw ? normalizeSample(raw, raw.sampled_at) : null;
  const stopWhenHit = await stopWhenRunner(run.cfg, home)();
  const state = home.readJson("state.json");
  const v = verdictOf({
    nowMs: Date.now(),
    cfg: run.cfg,
    sample,
    wakes: state?.wakes ?? 0,
    manual: false,
    stopWhenHit,
  });
  console.log(
    `${v.verdict}: ${v.reason}${runningLock(home) ? "" : " [the guard process is not running]"}`,
  );
  process.exit(EXIT[v.verdict]);
}

async function cmdUsage(home, argv) {
  const { values } = parseArgs({ args: argv, options: { fresh: { type: "boolean" } } });
  const raw = await cachedSample(home, Boolean(values.fresh));
  if (!raw) fail("usage unknown (the probe failed and there is no earlier sample)");
  console.log(JSON.stringify(raw, null, 2));
}

function cmdStatus(home) {
  const holder = runningLock(home);
  const run = home.readJson("run.json");
  const stop = home.readJson("STOP");
  console.log(`guard: ${holder ? `running (pid ${holder.pid})` : "not running"}`);
  console.log(`paired: ${loadDevice(home) ? "yes" : "no"}`);
  if (run) {
    console.log(`started: ${formatLocal(run.startedAt)}`);
    console.log(`stop conditions: ${describeConditions(run.cfg).join("; ")}`);
  }
  const state = home.readJson("state.json");
  if (state) {
    console.log(
      `wakes: ${state.wakes}; last verdict: ${state.verdict ? `${state.verdict.verdict} (${state.verdict.reason})` : "?"}; updated ${formatLocal(state.updatedAt, true)}`,
    );
    for (const s of Object.values(state.sessions)) {
      const flags = [
        s.done && "done",
        s.gaveUp && "given up",
        s.pendingWake && `pending ${s.pendingWake}`,
        s.lastCode && `last error ${s.lastCode}`,
      ].filter(Boolean);
      console.log(`  ${s.id}: ${s.wakes} wake(s)${flags.length ? `; ${flags.join(", ")}` : ""}`);
    }
  }
  const usage = home.readJson("usage.json");
  if (usage)
    console.log(
      `usage sample ${formatLocal(usage.sampled_at, true)}: ${JSON.stringify({ five_hour: usage.five_hour, seven_day: usage.seven_day })}`,
    );
  console.log(`STOP: ${stop ? `${formatLocal(stop.at)} ${stop.reason}` : "none"}`);
}

async function cmdAddSession(home, argv) {
  const id = argv[0];
  if (!id) fail("usage: guard.mjs add-session <session id>");
  if (!runningLock(home)) fail("the guard is not running; use `start --session <id>`");
  const run = home.readJson("run.json");
  const device = loadDevice(home);
  if (run && device) {
    const hub = new HubClient({ baseUrl: `http://127.0.0.1:${run.port}`, device });
    const problems = sessionProblems(await hub.snapshot(), [id]);
    if (problems.length > 0) fail(problems.join("\n"));
  }
  home.addMarker("add", id);
  console.log(`session ${id} will be guarded`);
}

/**
 * Ends the guarding of a session, for its main agent only. A subagent shares the session id, and
 * one that finished its part once ended the guard for the whole night (2026-12-19), so a session
 * with running subagents is refused, and so is one the hub cannot tell about.
 */
async function cmdDone(home, argv) {
  const { values } = parseArgs({
    args: argv,
    options: { session: { type: "string" }, force: { type: "boolean" } },
  });
  const id = values.session ?? process.env.CLAUDE_CODE_SESSION_ID;
  if (!id) fail("no session: pass --session <id> (CLAUDE_CODE_SESSION_ID is not set)");
  if (!runningLock(home)) {
    console.log("the guard is not running; nothing to do");
    return;
  }
  if (!values.force) {
    const running = await runningSubagents(home, id);
    if (running !== 0) {
      fail(
        `${
          running === null
            ? "the hub cannot tell whether this session still has running subagents"
            : `this session still has ${running} running subagent(s)`
        }, so the guard goes on. Only the main session ends the guard, when all the work is finished; ` +
          "a subagent never does: report to the main session instead. The main session can pass --force.",
      );
    }
  }
  home.addMarker("done", id);
  console.log(`session ${id} marked done; the guard stops waking it`);
}

/** How many subagents of the session run now; 0 for a session the hub does not list; null: unknown. */
async function runningSubagents(home, id) {
  const run = home.readJson("run.json");
  const device = loadDevice(home);
  if (!run || !device) return null;
  const hub = new HubClient({ baseUrl: `http://127.0.0.1:${run.port}`, device });
  const snap = await hub.snapshot();
  if (!snap.ok) return null;
  const row = snap.body.sessions.find((session) => session.sessionId === id);
  return row?.subagentCounts?.running ?? 0;
}

async function cmdStop(home) {
  const holder = runningLock(home);
  if (!holder) {
    console.log("the guard is not running");
    return;
  }
  // STOP first, so agents see it even if the guard is killed before its own wrap-up.
  home.writeJson("STOP", { at: Date.now(), code: "manual", reason: "stop requested by the user" });
  home.addMarker("stop");
  for (let i = 0; i < 300; i += 1) {
    if (!runningLock(home)) {
      console.log("guard stopped");
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  process.kill(holder.pid, "SIGTERM");
  console.log("the guard did not stop in 30 s; terminated it");
}

function cmdLogs(home, argv) {
  const { values } = parseArgs({ args: argv, options: { n: { type: "string", short: "n" } } });
  const count = Number(values.n ?? 50);
  if (!existsSync(home.path("guard.log"))) return console.log("no log yet");
  const lines = readFileSync(home.path("guard.log"), "utf8").split("\n").filter(Boolean);
  console.log(lines.slice(-count).join("\n"));
}

async function main() {
  const [command, ...argv] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(HELP);
    return;
  }
  const home = new GuardHome(defaultHome());
  switch (command) {
    case "pair":
      return cmdPair(home, argv);
    case "start":
      return cmdStart(home, argv);
    case "_run":
      return cmdRun(home);
    case "status":
      return cmdStatus(home);
    case "check":
      return cmdCheck(home);
    case "usage":
      return cmdUsage(home, argv);
    case "add-session":
      return cmdAddSession(home, argv);
    case "done":
      return cmdDone(home, argv);
    case "stop":
      return cmdStop(home);
    case "logs":
      return cmdLogs(home, argv);
    default:
      fail(`unknown command "${command}"\n\n${HELP}`);
  }
}

main().catch((error) => fail(String(error?.message ?? error)));
