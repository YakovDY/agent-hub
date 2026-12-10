/**
 * The E04 part of the pre-ship gate (`npm run e2e`, E04 story 4; arch-epic "Scripted end-to-end"
 * steps 1–7, plus the installer round-trip and a final clean-up step that always runs). It has a
 * dev core of its own on a `/tmp` home with the scaled watchdog config (`watchdogSilentMs 15000`,
 * `watchdogAskMs 20000`, `watchdogFlagMs 30000`, `watchdogLongRunningMs 40000`,
 * `watchdogAutoAsk true`, `watchdogAskDailyCap 1`) and a real `claude` (model haiku, tiny
 * prompts) under `<repo>/sandbox/e2e/`: harness `-p` sessions in `proj-e04-h` play the PhpStorm
 * user, one hub-launched session in `proj-e04-c` plays the idle parent of a background subagent.
 * The run never touches `~/.claude`, `~/.agent-hub`, a LaunchAgent or any project outside this
 * repo; the installer round-trip runs on a temp `HOME` with a recording `launchctl` stub, a
 * fake `claude` and a fake built core, never `/bin/launchctl`.
 *
 * Imported by `run.ts`; it has no entry point of its own.
 */
import { execFile, execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Database } from "node:sqlite";
import { promisify } from "node:util";
import {
  ConversationPage,
  ProjectsRegisterAccepted,
  type Session,
  SessionsLaunchAccepted,
  type SubagentSummary,
  SubagentsMarkFalseAlarmAccepted,
  WatchdogLogPage,
  WeeklyMetrics,
} from "@agent-hub/contract";
import { porcelainDiff } from "./gate/checks.ts";
import type { StepDef } from "./gate/report.ts";
import { HarnessSession, writeHarnessSettings } from "./harness.ts";
import { cli, envOffset } from "./support/cli.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { HubClient } from "./support/hub-client.ts";
import { claudeBin, E2E_ROOT, e2eDir, FIXTURES_ROOT, REPO_ROOT } from "./support/paths.ts";
import {
  FLAG_BAND_MS,
  SCALED_WATCHDOG,
  SCENARIO_A_PROMPT,
  SCENARIO_B_PROMPT,
  SCENARIO_C_PROMPT,
} from "./support/watchdog-scenarios.ts";

const run = promisify(execFile);

/** Steps 1–9: tree, silence and flag, long work, automatic ask, restart, false alarm, doctor, installer, clean. */
export const E04_STEP_COUNT = 9;
/** Harness sends, the hub launch, the ask's reply and the background completion turn together. */
export const E04_MAX_TURNS = 12;

const TURN_MS = 240_000;
/** The subagent is in the snapshot this long after `SubagentStart` reached the ingress. */
const VISIBLE_MS = 5000;
/** After a restart nothing may be asked or flagged within the fresh flag window (30 s). */
const RESTART_QUIET_MS = 30_000;
const INSTALL_DRIVER = join(REPO_ROOT, "e2e", "scripts", "install-driver.ts");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function until<T>(what: string, ms: number, probe: () => Promise<T | null> | T | null) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(300);
  }
}

/** The `tool_use_id`s of the Agent/Task calls the harness session made. */
function agentToolUseIds(session: HarnessSession): string[] {
  const ids: string[] = [];
  for (const { message } of session.messages) {
    if (message.type !== "assistant") continue;
    const content = (message.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content as Array<{ type?: string; name?: string; id?: string }>) {
      if (
        block.type === "tool_use" &&
        (block.name === "Agent" || block.name === "Task") &&
        block.id
      ) {
        ids.push(block.id);
      }
    }
  }
  return ids;
}

interface Observation {
  sub: SubagentSummary;
  counts: Session["subagentCounts"] | null;
  at: number;
}

interface LogRow {
  kind: string;
  episode_id: string | null;
  reason: string | null;
  from_state: string | null;
  to_state: string | null;
  detail_json: string | null;
  at: number;
}

/** What the E04 steps hold between steps (memory only). */
export class E04Run {
  core: DevCore | null = null;
  home = "";
  client: HubClient | null = null;
  harnessDir = "";
  hubDir = "";
  harnessProjectId = "";
  hubProjectId = "";
  porcelainBefore: string | null = null;
  readonly sessions: HarnessSession[] = [];
  /** Hub-launched session of step 4 (kept live until step 6 so the load sampler sees it). */
  hubSessionId = "";
  /** Step 1's session, watched on until its subagent finishes (step 2). */
  aSessionId = "";
  aWatch: Promise<Observation[]> | null = null;
  /** The flagged episode of step 2, marked false in step 6. */
  flagged: { sessionId: string; agentId: string; episodeId: string } | null = null;
  /** A silent, never flagged episode of step 5 (a mark on it is refused). */
  unflaggedEpisode: { sessionId: string; agentId: string; episodeId: string } | null = null;
  readonly hostPids = new Set<number>();
  /** Model turns: harness sends, the hub launch, each ask's reply and the completion turn. */
  turns = 0;
  installRoot = "";
  installCore: DevCore | null = null;

  get liveCore(): DevCore {
    check(this.core, "no dev core");
    return this.core;
  }

  get hub(): HubClient {
    check(this.client, "no client");
    return this.client;
  }

  async subagents(sessionId: string): Promise<SubagentSummary[]> {
    return (await this.hub.snapshot()).subagents.filter((s) => s.sessionId === sessionId);
  }

  /** Polls the snapshot every 500 ms until `done` holds for the first subagent of the session. */
  async watch(
    sessionId: string,
    done: (o: Observation) => boolean,
    ms = TURN_MS,
  ): Promise<Observation[]> {
    const seen: Observation[] = [];
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const snapshot = await this.hub.snapshot();
      const sub = snapshot.subagents.find((s) => s.sessionId === sessionId);
      if (sub) {
        const counts = snapshot.sessions.find((s) => s.sessionId === sessionId)?.subagentCounts;
        const observation = { sub: structuredClone(sub), counts: counts ?? null, at: Date.now() };
        seen.push(observation);
        if (done(observation)) return seen;
      }
      await sleep(500);
    }
    throw new Error(`timed out: watching the subagents of ${sessionId.slice(0, 8)}`);
  }

  /** A harness session in `proj-e04-h` playing the PhpStorm user; one model turn. */
  startHarness(name: string, prompt: string): HarnessSession {
    const settingsPath = writeHarnessSettings(hookSettings(this.home), name);
    const session = HarnessSession.start({
      cwd: this.harnessDir,
      settingsPath,
      extraArgs: ["--model", "haiku", "--allowedTools", "Bash", "Agent"],
      onPermission: () => ({ behavior: "allow" }),
    });
    this.sessions.push(session);
    session.send(prompt);
    this.turns += 1;
    return session;
  }

  /** The conversation items of a session as the core reads them (null when it answers no). */
  async conversation(sessionId: string): Promise<ConversationPage["items"] | null> {
    const answer = await this.hub.http(
      "GET",
      `/api/v1/sessions/${sessionId}/conversation?limit=500`,
    );
    if (answer.status !== 200) return null;
    return ConversationPage.parse(answer.body).items;
  }

  /** The `watchdog_events` rows of a session from the core's database (read only). */
  logRows(sessionId: string, kind?: string): LogRow[] {
    const db = new Database(join(this.home, "hub.db"), { readOnly: true });
    try {
      return db
        .prepare(
          `SELECT kind, episode_id, reason, from_state, to_state, detail_json, at FROM watchdog_events
           WHERE session_id = ? ${kind ? "AND kind = ?" : ""} ORDER BY at, rowid`,
        )
        .all(...(kind ? [sessionId, kind] : [sessionId])) as unknown as LogRow[];
    } finally {
      db.close();
    }
  }

  /** The core's log of host spawns, kept across restarts (cleanup stops those hosts). */
  collectHostPids(): void {
    for (const line of this.core?.logs() ?? []) {
      if (line.event === "host_spawned" && typeof line.hostPid === "number") {
        this.hostPids.add(line.hostPid);
      }
    }
  }

  /** Kills and restarts the core; answers the time just before the new core booted (its clocks start after it). */
  async restartCore(): Promise<number> {
    this.collectHostPids();
    const { home, offset } = this.liveCore;
    await this.liveCore.kill();
    const bootAt = Date.now();
    this.core = await startDevCore({}, { reuse: { home, offset } });
    await this.hub.signIn();
    return bootAt;
  }

  async cleanup(): Promise<void> {
    for (const session of this.sessions) await session.close(3000).catch(() => null);
    if (this.core) {
      if (this.hubSessionId) {
        await this.hub.command("sessions.stop", { sessionId: this.hubSessionId }).catch(() => {});
        await sleep(1000);
      }
      this.collectHostPids();
      for (const pid of this.hostPids) {
        try {
          process.kill(-pid, "SIGTERM");
        } catch {
          // gone
        }
      }
      await this.core.dispose().catch(() => undefined);
    }
    await this.installCore?.dispose().catch(() => undefined);
    if (this.hubDir !== "")
      rmSync(join(this.hubDir, ".claude", "settings.local.json"), { force: true });
    const harnessDir = join(E2E_ROOT, ".harness");
    if (existsSync(harnessDir)) {
      for (const name of readdirSync(harnessDir)) {
        if (name.startsWith("e04-")) rmSync(join(harnessDir, name), { force: true });
      }
    }
    if (this.installRoot !== "") rmSync(this.installRoot, { recursive: true, force: true });
  }
}

async function porcelain(): Promise<string> {
  return execFileSync("git", ["-C", REPO_ROOT, "status", "--porcelain"], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}

function writeScript(path: string, body: string): void {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

/** The settings file the installer round-trip must restore byte for byte (a foreign hook, 4-space indent). */
const PRE_SETTINGS = `{
    "model": "opus",
    "permissions": {"allow": ["Bash(git status)"], "deny": []},
    "hooks": {
        "Stop": [
            {"hooks": [{"type": "command", "command": "afplay /System/Library/Sounds/Glass.aiff"}]}
        ],
        "SubagentStop": [
            {"hooks": [{"type": "command", "command": "echo done"}]}
        ]
    }
}`;

/** Steps 1–9 (step 9 always runs). */
export function e04Steps(g: E04Run): StepDef[] {
  return [
    {
      n: 1,
      name: "E04 tree: a foreground python3 sleep subagent shows ≤ 5 s after SubagentStart, foreground, linked to its Agent call",
      async run(step) {
        g.porcelainBefore = await porcelain();
        g.harnessDir = e2eDir("proj-e04-h");
        g.hubDir = e2eDir("proj-e04-c");
        // A /tmp home: host socket paths stay under 103 bytes.
        g.home = mkdtempSync("/tmp/ah-e2e-");
        mkdirSync(join(g.hubDir, ".claude"), { recursive: true });
        writeFileSync(
          join(g.hubDir, ".claude", "settings.local.json"),
          `${JSON.stringify(hookSettings(g.home, { allow: ["Bash", "Agent"] }), null, 2)}\n`,
        );
        const offset = envOffset();
        g.core = await startDevCore(
          {
            claudeBin: claudeBin(),
            ...SCALED_WATCHDOG,
            watchdogAutoAsk: true,
            watchdogAskDailyCap: 1,
          },
          { home: g.home, ...(offset === undefined ? {} : { offset }) },
        );
        g.client = await HubClient.pair(g.core.baseUrl, g.core.adminSock, "e2e gate E04");
        const register = async (path: string) => {
          const answer = await g.hub.command("projects.register", { path });
          check(answer.status === 200, `register answered ${answer.status}`);
          return ProjectsRegisterAccepted.parse(answer.body).result.project.projectId;
        };
        g.harnessProjectId = await register(g.harnessDir);
        g.hubProjectId = await register(g.hubDir);

        const a = g.startHarness("e04-a", SCENARIO_A_PROMPT);
        g.aSessionId = a.sessionId;
        let seen: SubagentSummary | undefined;
        let seenAt = 0;
        let startedAt = 0;
        const deadline = Date.now() + TURN_MS;
        while (Date.now() < deadline && !seen) {
          seen = (await g.subagents(a.sessionId))[0];
          if (seen) seenAt = Date.now();
          else await sleep(100);
        }
        check(seen, "a subagent in the snapshot");
        for (let i = 0; i < 30 && startedAt === 0; i += 1) {
          const hook = g.liveCore
            .logs()
            .find(
              (l) =>
                l.event === "hook_received" &&
                l.hook === "SubagentStart" &&
                l.sessionId === a.sessionId,
            );
          if (hook) startedAt = Number(hook.receivedAt);
          else await sleep(100);
        }
        check(startedAt > 0, "hook_received SubagentStart in the core log");
        const lag = seenAt - startedAt;
        check(
          lag <= VISIBLE_MS,
          `the subagent showed ${lag} ms after SubagentStart (≤ ${VISIBLE_MS})`,
        );
        check(seen.shape === "foreground", `shape is ${seen.shape}, not foreground`);
        const linked = await until("parentToolUseId linked to an Agent call", 30_000, async () => {
          const sub = (await g.subagents(a.sessionId))[0];
          return sub?.parentToolUseId && agentToolUseIds(a).includes(sub.parentToolUseId)
            ? sub
            : null;
        });
        step.note(
          `visible ${lag} ms after SubagentStart, ${linked.shape}, linked ${linked.parentToolUseId}`,
        );
        // Step 2 watches the same subagent on to its end.
        g.aWatch = g.watch(a.sessionId, (o) => o.sub.state === "finished");
        g.aWatch.catch(() => undefined);
      },
    },
    {
      n: 2,
      name: "E04 silence and flag: silent, flagged tool_no_cpu Bash ≤ 40 s after its last sign, ask_skipped parent_in_subagent_call, then finished",
      async run(step) {
        check(g.aWatch, "step 1 did not start the watch");
        const observed = await g.aWatch;
        const seen = observed.map((o) => o.sub);
        const silent = seen.find((s) => s.state === "silent");
        const flaggedObs = observed.find((o) => o.sub.state === "flagged_stuck");
        const flagged = flaggedObs?.sub;
        check(silent, "the subagent was never silent");
        check(flagged, "the subagent was never flagged");
        check(
          flagged.episode?.flagReason === "tool_no_cpu",
          `flag reason ${flagged.episode?.flagReason}`,
        );
        check(flagged.inTool?.name === "Bash", `flag names tool ${flagged.inTool?.name}`);
        const lastSign = Date.parse(flagged.lastSignAt);
        const flaggedAt = Date.parse(flagged.episode?.flaggedAt ?? "");
        const band = flaggedAt - lastSign;
        check(band >= 30_000 && band <= FLAG_BAND_MS, `flagged ${band} ms after the last sign`);
        check(
          Date.parse(silent.silentSince ?? "") === lastSign,
          "silentSince differs from lastSignAt",
        );
        check((flaggedObs?.counts?.flagged ?? 0) >= 1, "the session row did not show the flag");
        check(seen.at(-1)?.state === "finished", "the subagent did not finish");
        const episodeId = flagged.episode?.episodeId;
        check(episodeId, "the flagged episode has no id");
        g.flagged = { sessionId: g.aSessionId, agentId: flagged.agentId, episodeId };

        // The log route reads the same rows, newest first: no ask, a finish at the end.
        const answer = await g.hub.http(
          "GET",
          `/api/v1/sessions/${g.aSessionId}/watchdog?limit=500`,
        );
        check(answer.status === 200, `watchdog log answered ${answer.status}`);
        const log = WatchdogLogPage.parse(answer.body);
        const kinds = log.items.map((e) => e.kind);
        const skipped = log.items.find((e) => e.kind === "ask_skipped");
        check(
          skipped?.reason === "parent_in_subagent_call",
          `ask_skipped reason ${skipped?.reason ?? "missing"}`,
        );
        check(!kinds.includes("ask_sent"), "an ask was sent to a foreground subagent's parent");
        check(kinds[0] === "finished", `the newest log row is ${kinds[0]}, not finished`);
        for (let i = 1; i < log.items.length; i += 1) {
          check(
            Date.parse(log.items[i - 1]?.at ?? "") >= Date.parse(log.items[i]?.at ?? ""),
            "the log is not newest first",
          );
        }
        await g.sessions[0]?.waitFor((m) => m.type === "result", TURN_MS);
        await g.sessions[0]?.close(3000);
        step.note(
          `flagged ${Math.round(band / 1000)} s after its last sign; log ${kinds.join(", ")}`,
        );
      },
    },
    {
      n: 3,
      name: "E04 long legitimate work: a 60 s CPU-busy tool is never silent, longRunning from 40 s, no flag",
      async run(step) {
        const b = g.startHarness("e04-b", SCENARIO_B_PROMPT);
        const observed = await g.watch(b.sessionId, (o) => o.sub.state === "finished");
        const seen = observed.map((o) => o.sub);
        check(
          !seen.some((s) => s.state === "silent" || s.state === "flagged_stuck"),
          "a CPU-busy subagent turned silent or flagged",
        );
        check(
          seen.some((s) => s.inTool?.cpuActive === true),
          "cpuActive never turned true",
        );
        const first = observed.find((o) => o.sub.longRunning);
        check(first, "longRunning never turned true");
        const opened = Date.parse(first.sub.inTool?.since ?? "");
        const openFor = first.at - opened;
        check(openFor >= 39_000, `longRunning turned true after ${openFor} ms (≥ 40 s expected)`);
        for (const o of observed) {
          check(o.at >= first.at || !o.sub.longRunning, "longRunning was true before 40 s");
        }
        await b.waitFor((m) => m.type === "result", TURN_MS);
        await b.close(3000);
        step.note(`longRunning after ${Math.round(openFor / 1000)} s; no silent, no flag`);
      },
    },
    {
      n: 4,
      name: "E04 automatic ask: one ask_sent auto/host in the first silence, cleared, then ask_skipped daily_cap and a flag",
      async run(step) {
        const launched = await g.hub.command("sessions.launch", {
          projectId: g.hubProjectId,
          title: "E2E E04 ask",
          model: "haiku",
          prompt: SCENARIO_C_PROMPT,
        });
        check(
          launched.status === 200,
          `launch answered ${launched.status}: ${JSON.stringify(launched.body)}`,
        );
        g.hubSessionId = SessionsLaunchAccepted.parse(launched.body).result.sessionId;
        const sessionId = g.hubSessionId;

        const asked = await until(
          "an ask_sent row",
          180_000,
          () => g.logRows(sessionId, "ask_sent")[0] ?? null,
        );
        check(
          asked.detail_json !== null &&
            JSON.stringify(JSON.parse(asked.detail_json)) ===
              JSON.stringify({ origin: "auto", channel: "host" }),
          `ask_sent detail ${asked.detail_json}`,
        );
        check(
          asked.from_state === "silent" && asked.to_state === "status_asked",
          `ask_sent moved ${asked.from_state} to ${asked.to_state}`,
        );
        const episode1 = asked.episode_id;
        await until("the flag of episode 1", 120_000, () =>
          g.logRows(sessionId, "flagged").some((r) => r.episode_id === episode1) ? true : null,
        );
        await until("cleared after the echo", 120_000, () =>
          g.logRows(sessionId, "cleared").some((r) => r.episode_id === episode1) ? true : null,
        );
        const skipped = await until(
          "ask_skipped daily_cap",
          120_000,
          () => g.logRows(sessionId, "ask_skipped")[0] ?? null,
        );
        check(skipped.reason === "daily_cap", `ask_skipped reason ${skipped.reason}`);
        check(skipped.episode_id !== episode1, "the skip is in the first episode");
        await until("a flag in episode 2", 120_000, async () => {
          const sub = (await g.subagents(sessionId))[0];
          return sub?.state === "flagged_stuck" ? sub : null;
        });
        check(g.logRows(sessionId, "ask_sent").length === 1, "more than one ask went");
        // The subagent ends, the parent answers its completion notice and is idle again.
        await until("the subagent finished", 180_000, async () =>
          (await g.subagents(sessionId))[0]?.state === "finished" ? true : null,
        );
        await until("the parent idle again", 120_000, async () => {
          const session = (await g.hub.snapshot()).sessions.find((s) => s.sessionId === sessionId);
          return session?.state === "idle" ? true : null;
        });
        // Every model turn of the parent starts from one `user_text` item the core saw: the
        // launch prompt, the ask, and a completion notice that reaches the parent as user text.
        const seen = (await g.conversation(sessionId)) ?? [];
        const hubTurns = seen.filter((item) => item.kind === "user_text").length;
        check(hubTurns >= 1, "the core saw no user turn of the hub session");
        g.turns += hubTurns;
        step.note("one auto ask (host), cleared, then daily_cap and a flag");
      },
    },
    {
      n: 5,
      name: "E04 restart: kill -9 while silent (tree back, no ask or flag in the fresh window) and during a CPU-busy tool (inTool kept, no flag)",
      async run(step) {
        // (a) A silent foreground subagent.
        const r1 = g.startHarness("e04-r1", SCENARIO_A_PROMPT);
        const silent = await until("R1 silent", 120_000, async () => {
          const sub = (await g.subagents(r1.sessionId))[0];
          return sub?.state === "silent" ? sub : null;
        });
        const episodeId = silent.episode?.episodeId;
        check(episodeId, "the silent subagent has no episode");
        g.unflaggedEpisode = { sessionId: r1.sessionId, agentId: silent.agentId, episodeId };
        const upAt = await g.restartCore();
        const restored = (await g.subagents(r1.sessionId)).find(
          (s) => s.agentId === silent.agentId,
        );
        check(restored, "the silent subagent is not in the snapshot after the restart");
        check(restored.state !== "finished", "the restored subagent shows finished");
        check(restored.inTool?.name === "Bash", `restored inTool ${restored.inTool?.name}`);
        while (Date.now() - upAt < RESTART_QUIET_MS) {
          const sub = (await g.subagents(r1.sessionId))[0];
          check(
            sub?.state !== "flagged_stuck",
            "flagged within the fresh window after the restart",
          );
          await sleep(1000);
        }
        const since = (rows: LogRow[]) =>
          rows.filter((r) => r.at >= upAt && r.at < upAt + RESTART_QUIET_MS);
        check(
          since(g.logRows(r1.sessionId, "ask_sent")).length === 0,
          "an ask went after the restart",
        );
        check(
          since(g.logRows(r1.sessionId, "flagged")).length === 0,
          "a flag came in the fresh window",
        );
        await r1.waitFor((m) => m.type === "result", TURN_MS);
        await r1.close(3000);

        // (b) A CPU-busy tool.
        const r2 = g.startHarness("e04-r2", SCENARIO_B_PROMPT);
        const busy = await until("R2 cpuActive", 120_000, async () => {
          const sub = (await g.subagents(r2.sessionId))[0];
          return sub?.inTool?.cpuActive === true ? sub : null;
        });
        await g.restartCore();
        const kept = (await g.subagents(r2.sessionId)).find((s) => s.agentId === busy.agentId);
        check(kept, "the busy subagent is not in the snapshot after the restart");
        check(kept.inTool !== null, "the busy subagent lost its open tool");
        const watched = await g.watch(r2.sessionId, (o) => o.sub.state === "finished");
        check(
          !watched.some((o) => o.sub.state === "flagged_stuck"),
          "a CPU-busy subagent was flagged after the restart",
        );
        check(g.logRows(r2.sessionId, "flagged").length === 0, "a flag row for the busy subagent");
        await r2.waitFor((m) => m.type === "result", TURN_MS);
        await r2.close(3000);
        step.note("tree restored; no ask or flag in the fresh window; inTool kept; no flag");
      },
    },
    {
      n: 6,
      name: "E04 false alarm and metrics: Not stuck on step 2's flag; weekly watchdog block; the log lists the false_alarm row",
      async run(step) {
        const target = g.flagged;
        check(target, "step 2 recorded no flagged episode");
        // A mark on an episode that never flagged is refused.
        const never = g.unflaggedEpisode;
        check(never, "step 5 recorded no silent episode");
        const refused = await g.hub.command("subagents.markFalseAlarm", {
          ...never,
          falseAlarm: true,
        });
        check(
          refused.status === 409 &&
            (refused.body as { error?: { code?: string } }).error?.code === "episode_not_flagged",
          `mark on an unflagged episode answered ${refused.status}`,
        );
        const marked = await g.hub.command("subagents.markFalseAlarm", {
          ...target,
          falseAlarm: true,
        });
        check(
          marked.status === 200,
          `markFalseAlarm answered ${marked.status}: ${JSON.stringify(marked.body)}`,
        );
        const result = SubagentsMarkFalseAlarmAccepted.parse(marked.body).result;
        check(
          result.falseAlarm === true && result.episodeId === target.episodeId,
          "mark result differs",
        );
        const sub = (await g.subagents(target.sessionId)).find((s) => s.agentId === target.agentId);
        check(sub?.episode?.falseAlarm === true, "the snapshot does not show falseAlarm");

        // The first load sample (60 s after start) is what makes a working day.
        const weekly = await until("workingDays ≥ 1", 150_000, async () => {
          const answer = await g.hub.http("GET", "/api/v1/metrics/weekly");
          if (answer.status !== 200) return null;
          const read = WeeklyMetrics.parse(answer.body);
          return read.watchdog.workingDays >= 1 ? read : null;
        });
        const w = weekly.watchdog;
        check(w.episodes >= 2, `episodes ${w.episodes}`);
        check(w.flags >= 1, `flags ${w.flags}`);
        check(w.flagLatencyMedianMs !== null, "no flag latency median");
        check(w.falseAlarms === 1, `falseAlarms ${w.falseAlarms}`);
        check(w.falseAlarmsPerWorkingDay !== null, "no false alarms per working day");
        check(w.asks.auto === 1, `auto asks ${w.asks.auto}`);

        const log = WatchdogLogPage.parse(
          (await g.hub.http("GET", `/api/v1/sessions/${target.sessionId}/watchdog?limit=500`)).body,
        );
        const row = log.items.find((e) => e.kind === "false_alarm");
        check(row, "the log has no false_alarm row");
        check(row.episodeId === target.episodeId, "the false_alarm row names another episode");
        check(log.items[0]?.kind === "false_alarm", "the false_alarm row is not the newest");
        // Done with the live parent: stop it so no host outlives the run.
        await g.hub.command("sessions.stop", { sessionId: g.hubSessionId }).catch(() => {});
        step.note(
          `episodes ${w.episodes}, flags ${w.flags}, median ${w.flagLatencyMedianMs} ms, false alarms ${w.falseAlarms}, working days ${w.workingDays}`,
        );
      },
    },
    {
      n: 7,
      name: "E04 doctor: live doctor has no fail; a SubagentStart fixture without agent_id fails hooks.fields naming E04",
      async run(step) {
        const live = await cli(["doctor", "--json"], {
          ...process.env,
          AGENT_HUB_HOME: g.home,
          AGENT_HUB_PORT_OFFSET: String(g.liveCore.offset),
        });
        check(live.code === 0, `live doctor exited ${live.code}: ${live.stdout}${live.stderr}`);
        const report = JSON.parse(live.stdout) as {
          checks: Array<{ id: string; status: string; details: string[] }>;
        };
        const failed = report.checks.filter((c) => c.status === "fail");
        check(failed.length === 0, `live doctor failed: ${failed.map((c) => c.id).join(", ")}`);

        const fixtures = mkdtempSync("/tmp/ah-e04-fx-");
        try {
          const from = join(FIXTURES_ROOT, "claude-2.1.334");
          copyFileSync(join(from, "subagent-meta.json"), join(fixtures, "subagent-meta.json"));
          const hooks = JSON.parse(readFileSync(join(from, "hooks.json"), "utf8")) as {
            sequences: Array<{ hooks: Array<{ payload: Record<string, unknown> }> }>;
          };
          const started = hooks.sequences
            .flatMap((sequence) => sequence.hooks)
            .find((hook) => hook.payload.hook_event_name === "SubagentStart")?.payload;
          check(started, "the recorded fixture holds no SubagentStart");
          started.agentId = started.agent_id;
          delete started.agent_id;
          writeFileSync(join(fixtures, "hooks.json"), JSON.stringify(hooks));
          const drift = await cli(["doctor", "--fixture", fixtures]);
          check(drift.code === 1, `doctor --fixture exited ${drift.code}: ${drift.stderr}`);
          check(
            /^FAIL\s+hooks\.fields\b/m.test(drift.stdout) &&
              drift.stdout.includes("SubagentStart: missing agent_id (E04)"),
            "doctor --fixture did not fail hooks.fields with SubagentStart: missing agent_id (E04)",
          );
        } finally {
          rmSync(fixtures, { recursive: true, force: true });
        }
        step.note("live doctor has no fail; the fixture fails hooks.fields naming E04");
      },
    },
    {
      n: 8,
      name: "E03 and E04 installer round-trip (temp HOME, stub launchctl): the 86400 s PermissionRequest hold, SubagentStart and SubagentStop installed, uninstall restores settings.json byte for byte",
      async run(step) {
        const root = realpathSync(mkdtempSync("/tmp/ahi4-"));
        g.installRoot = root;
        const home = join(root, "h");
        const stub = join(root, "stub");
        mkdirSync(home);
        mkdirSync(stub);
        const callsLog = join(root, "calls.log");
        const launchctl = join(stub, "launchctl");
        // Like the real one, `bootout` of a service that is not loaded fails (exit 3).
        writeScript(
          launchctl,
          `printf '%s\\n' "$*" >> '${callsLog}'\ncase "$1" in bootout) exit 3 ;; esac\nexit 0`,
        );
        const mcpState = join(root, "mcp-agent-hub.txt");
        const claude = join(stub, "claude");
        writeScript(
          claude,
          [
            'case "$1" in',
            '  --version) echo "2.1.334 (Claude Code)" ;;',
            '  agents) echo "[]" ;;',
            "  mcp)",
            '    case "$2" in',
            `      get) if [ -f '${mcpState}' ]; then cat '${mcpState}'; else echo "No MCP server found" >&2; exit 1; fi ;;`,
            `      add) printf '%s\\n' "$*" > '${mcpState}' ;;`,
            `      remove) rm -f '${mcpState}' ;;`,
            "    esac ;;",
            "esac",
            "exit 0",
          ].join("\n"),
        );
        const lsof = join(stub, "lsof");
        writeScript(lsof, "exit 1");
        const coreMain = join(root, "core-dist-main.js");
        const mcpMain = join(root, "mcp-share-dist-main.js");
        writeFileSync(coreMain, "// fake built core\n");
        writeFileSync(mcpMain, "// fake built share server\n");
        const stateDir = join(home, ".agent-hub");
        mkdirSync(stateDir, { recursive: true, mode: 0o700 });
        mkdirSync(join(home, ".claude"));
        const settings = join(home, ".claude", "settings.json");
        writeFileSync(settings, PRE_SETTINGS);
        const before = readFileSync(settings);

        // Preflight sees the ports held by a dev core on the temp state dir (as the install tests do).
        const core = await startDevCore({ claudeBin: claude }, { home: stateDir });
        g.installCore = core;
        const env = {
          ...process.env,
          E04_HOME: home,
          E04_OFFSET: String(core.offset),
          E04_LAUNCHCTL: launchctl,
          E04_LSOF: lsof,
          E04_CORE_MAIN: coreMain,
          E04_MCP_MAIN: mcpMain,
          E04_NO_TAILSCALE: join(root, "no-such-tailscale"),
        };
        const driver = async (args: string[]) => {
          try {
            const { stdout, stderr } = await run(
              process.execPath,
              ["--conditions=development", INSTALL_DRIVER, ...args],
              { env, timeout: 60_000, maxBuffer: 4 * 1024 * 1024 },
            );
            return { code: 0, out: `${stdout}${stderr}` };
          } catch (error) {
            const failure = error as { code?: unknown; stdout?: string; stderr?: string };
            return {
              code: typeof failure.code === "number" ? failure.code : -1,
              out: `${failure.stdout ?? ""}${failure.stderr ?? ""}`,
            };
          }
        };
        const installed = await driver(["install", "--yes"]);
        check(installed.code === 0, `install exited ${installed.code}: ${installed.out}`);
        const after = JSON.parse(readFileSync(settings, "utf8")) as {
          hooks: Record<
            string,
            Array<{ hooks: Array<{ command: string; async?: boolean; timeout?: number }> }>
          >;
        };
        // E03 (AD-52): the held PermissionRequest is synchronous with the 24 h timeout.
        const hold = after.hooks.PermissionRequest?.at(-1)?.hooks[0];
        check(
          hold?.command.includes("agent-hub-hook PermissionRequest 86400 ") === true &&
            hold.timeout === 86400 &&
            hold.async !== true,
          "settings.json has no synchronous 86400 s PermissionRequest group of agent-hub",
        );
        for (const event of ["SubagentStart", "SubagentStop"]) {
          const group = after.hooks[event]?.at(-1)?.hooks[0];
          check(
            group?.command.includes(`agent-hub-hook ${event} `) && group.async === true,
            `settings.json has no async ${event} group of agent-hub`,
          );
        }
        // The foreign SubagentStop group is kept, ours follows it.
        check(after.hooks.SubagentStop?.length === 2, "the foreign SubagentStop group was lost");
        check(existsSync(callsLog), "the launchctl stub was not called");

        await core.stop();
        const removed = await driver(["uninstall", "--yes"]);
        check(removed.code === 0, `uninstall exited ${removed.code}: ${removed.out}`);
        check(
          Buffer.compare(readFileSync(settings), before) === 0,
          "uninstall did not restore settings.json byte for byte",
        );
        step.note(
          "PermissionRequest (86400 s, synchronous), SubagentStart and SubagentStop groups installed; settings.json restored byte for byte",
        );
      },
    },
    {
      n: 9,
      name: "E04 clean: agent-hub's git status unchanged, no ask text in the store, turns within budget",
      always: true,
      async run(step) {
        const problems: string[] = [];
        if (g.core) {
          const code = await g.core.stop();
          if (code !== 0) problems.push(`final core stop exited ${code}`);
          // The ask text is in no store row (AD-18, C9): the WAL is read too.
          for (const name of ["hub.db", "hub.db-wal"]) {
            const path = join(g.home, name);
            if (existsSync(path) && readFileSync(path).includes(Buffer.from("status check"))) {
              problems.push(`the ask text is in ${name}`);
            }
          }
        }
        if (g.porcelainBefore === null) problems.push("no porcelain baseline (step 1 failed)");
        else {
          const diff = porcelainDiff(g.porcelainBefore, await porcelain());
          for (const line of diff.added) problems.push(`git status gained: ${line}`);
          for (const line of diff.removed) problems.push(`git status lost: ${line}`);
        }
        step.note(`model turns: ${g.turns} (budget ${E04_MAX_TURNS})`);
        if (g.turns > E04_MAX_TURNS) problems.push(`${g.turns} turns, above ${E04_MAX_TURNS}`);
        check(problems.length === 0, problems.join("; "));
      },
    },
  ];
}
