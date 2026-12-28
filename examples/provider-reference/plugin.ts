/**
 * Reference provider plugin (API v2, `docs/providers.md`). It drives the fake agent in
 * `fake-agent.ts` and implements EVERY capability once, so it is also the plugin of the hub's
 * end-to-end tests. Copy this folder, rename the id, point `connectAgent()` at your agent, and
 * delete each section marked "delete this block if your agent has no X" (together with its
 * capability key in `manifest.capabilities` and its ops).
 *
 * Rules the core enforces (so does this file):
 * - A plugin is DATA and LOGIC. It decides what its agent can do; anything it does not say is
 *   hidden in the hub. It never draws UI and never writes hub files.
 * - Session ids are yours (the core shows `<id>:<sessionId>`); every message is JSON only.
 * - Metadata only in logs and storage: never prompts, replies, paths of content or keys.
 *
 * Connect it in `config.json` with its absolute path:
 *   { "configVersion": 2, "providers": ["/abs/path/examples/provider-reference/plugin.ts"],
 *     "providerOptions": { "reference": { "agentSocket": "/tmp/agent.sock" } } }
 * Without `agentSocket` the plugin starts the fake agent itself in demo mode (`--auto`).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { threadId } from "node:worker_threads";
import type { ConversationAttachment, ConversationItem } from "@agent-hub/contract";
import {
  type DeliveredAttachment,
  defineProvider,
  type EventData,
  type EventName,
  type Manifest,
  type OpArgs,
  type OpValue,
  type PluginAttentionDetail,
  type ProviderContext,
  ProviderError,
  type ReportedSubagent,
} from "@agent-hub/contract/provider/v2";

// --- the agent link ------------------------------------------------------------------------

type Reply = { ok: boolean; code?: string; reason?: string; [key: string]: unknown };

/** A newline-JSON client of the fake agent. A real plugin has its own way to reach its agent. */
class AgentLink {
  private socket: Socket | null = null;
  private buffer = "";
  private next = 1;
  private readonly waiting = new Map<number, (reply: Reply) => void>();
  onEvent: (event: Record<string, unknown>) => void = () => {};

  async connect(path: string): Promise<void> {
    const deadline = Date.now() + 5000;
    for (;;) {
      try {
        this.socket = await new Promise<Socket>((resolve, reject) => {
          const socket = createConnection(path, () => resolve(socket));
          socket.once("error", reject);
        });
        break;
      } catch (error) {
        if (Date.now() > deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    this.socket.setEncoding("utf8");
    this.socket.on("data", (chunk: string) => this.read(chunk));
    // The agent went away: every open request fails; the core hears about it through `stop`.
    this.socket.on("close", () => {
      for (const done of this.waiting.values()) done({ ok: false, code: "agent_gone" });
      this.waiting.clear();
    });
    this.socket.on("error", () => {});
  }

  private read(chunk: string): void {
    this.buffer += chunk;
    for (let at = this.buffer.indexOf("\n"); at >= 0; at = this.buffer.indexOf("\n")) {
      const text = this.buffer.slice(0, at);
      this.buffer = this.buffer.slice(at + 1);
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(text) as Record<string, unknown>;
      } catch {
        continue; // a malformed line from the agent is skipped, never fatal
      }
      if (typeof message.rid === "number") {
        this.waiting.get(message.rid)?.(message as Reply);
        this.waiting.delete(message.rid);
      } else {
        this.onEvent(message);
      }
    }
  }

  /** Sends a command; a failure reply becomes a `ProviderError` with the hub's own code. */
  async ask(cmd: string, body: Record<string, unknown> = {}, timeoutMs = 4000): Promise<Reply> {
    const socket = this.socket;
    if (!socket || socket.destroyed) throw new ProviderError("busy", "agent not connected");
    const rid = this.next++;
    const answer = new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(rid);
        reject(new ProviderError("internal", "agent did not answer"));
      }, timeoutMs);
      this.waiting.set(rid, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
    });
    socket.write(`${JSON.stringify({ rid, cmd, ...body })}\n`);
    const reply = await answer;
    if (!reply.ok) {
      throw new ProviderError(
        reply.code === "agent_gone" ? "busy" : (reply.code ?? "internal"),
        reply.code,
        reply.reason ? { details: { reason: reply.reason } } : {},
      );
    }
    return reply;
  }

  close(): void {
    this.socket?.destroy();
    this.socket = null;
  }
}

// --- manifest ------------------------------------------------------------------------------

const MARKERS = [".reference", "REFERENCE.md", "*.refagent"];

const manifest: Manifest = {
  id: "reference",
  name: "Reference Agent",
  version: "0.1.0",
  api: 2,
  agent: { name: "fake-agent", supported: ">=1.0.0" },
  // Every capability on. Delete the key (and the ops it gates) your agent lacks.
  capabilities: {
    sessions: true,
    // Either the hub clocks your subagents (`watchdog`), or your agent has its own watchdog and
    // you send its verdicts (`reported: true`, with `subagent.report`, `subagent.ask` and
    // `subagent.falseAlarm`). Never both; the `caps` drill switches this plugin over.
    subagents: { watchdog: { signs: ["event", "output", "cpu"] } },
    conversation: { outline: true, subagentTraces: true, live: true },
    history: true,
    launch: true,
    continue: true,
    message: true,
    interrupt: true,
    stop: true,
    takeOver: true,
    attention: { permission: true, question: true },
    commands: true,
    models: { effort: true, switchRunning: true },
    uploads: { images: true, files: true },
    artifacts: true,
    usage: true,
    context: { categories: true },
    suggestions: true,
    activity: { toolErrors: true, background: true },
    diagnose: true,
  },
  // Words the hub shows for the codes this plugin sends. `en` is required, `uk` optional.
  texts: {
    held_elsewhere: { en: "Held in the IDE", uk: "Тримає IDE" },
    not_a_repo: { en: "Needs a git repository" },
    "opt.mode": { en: "Mode" },
    "opt.mode.safe": { en: "Safe" },
    "opt.mode.fast": { en: "Fast" },
    "notice.quota": { en: "Usage limit almost reached" },
    "notice.agent_old": { en: "The agent is older than this plugin supports" },
    "check.binary": { en: "Agent binary found" },
    "fix.install": { en: "Install the agent" },
    "answer.ide": { en: "Answer in the IDE" },
  },
  options: {
    type: "object",
    properties: {
      agentSocket: { type: "string", description: "Socket of a running agent; default: start one" },
      filesInText: {
        type: "boolean",
        description: "The agent reads a file that is no image only where the text names it",
      },
    },
  },
  // How the hub drives this agent (optional; leave the key out and nothing changes).
  hub: {
    // The hub names a session before it launches it (`session.launch` `sessionId`), so the files
    // of the first message already lie in that session's own folder (`sessionUploads`).
    proposedIds: true,
    // The agent forgets an effort on resume: `session.continue` carries the one last chosen.
    reapplyEffort: true,
  },
  // Files that show a project is set up for this agent; rank only, never hide (AD-111).
  projectMarkers: MARKERS,
};

// --- state of this worker ------------------------------------------------------------------

interface AgentSession {
  id: string;
  cwd: string;
  title: string;
  status: "busy" | "blocked" | "idle" | "gone";
  model: string;
  effort: string | null;
  pid: number;
  heldBy: "ide" | null;
  lastAt: string;
}

const link = new AgentLink();
let helper: ChildProcess | null = null;
let options: Record<string, unknown> = {};
let storage: Record<string, unknown> = {};
let ctxRef: ProviderContext | null = null;
/** The agent connection; `start` waits for it, so a failed connect fails `start` (not silently "on"). */
let ready: Promise<void> = Promise.resolve();
const known = new Map<string, AgentSession>();
const hubLaunched = new Set<string>();
const watching = new Set<string>();
const lastContextAt = new Map<string, number>();
/** Sessions with a proposed next message out. */
const suggested = new Set<string>();
const seeding = { ids: [] as string[], chunks: 0, done: false };

const nowIso = () => new Date().toISOString();

function emit<E extends EventName>(ev: E, data: EventData<E>): void {
  ctxRef?.emit(ev, data);
}

// --- sessions: agent -> hub (capability: sessions, activity, attention, ...) ------------------

const ACTIVITY = {
  think: "thinking",
  write: "writing",
  read: "searching",
  search: "searching",
  run: "running",
  ask: "calling_user",
} as const;

/** What the hub may do with a session right now; the core sends it with the session (AD-100). */
function steerOf(s: AgentSession) {
  if (s.heldBy === "ide") {
    // Another program holds the session: watch only, but "take over" is possible when idle.
    return {
      message: false,
      interrupt: false,
      continue: false,
      stop: false,
      takeOver: s.status === "idle",
      model: false,
      effort: false,
      settingsReason: "held_elsewhere",
      reason: "held_elsewhere",
    };
  }
  const live = s.status !== "gone";
  return {
    message: live,
    interrupt: s.status === "busy",
    continue: !live,
    stop: live,
    takeOver: false,
    // A live session switches now; a gone one takes the choice with `session.continue`.
    model: true,
    effort: true,
    settingsReason: null,
    reason: live ? null : "not_live",
  };
}

/** The full picture of one session (an upsert is idempotent, so always send it whole). */
function upsertOf(s: AgentSession): EventData<"session.upsert"> {
  const state = s.status === "busy" ? "working" : s.status === "blocked" ? "waiting" : "idle";
  return {
    sessionId: s.id,
    cwd: s.cwd,
    state,
    waitingFor: s.status === "blocked" ? "permission" : null,
    title: s.title || null,
    pid: s.pid,
    live: true,
    origin: hubLaunched.has(s.id) ? "hub" : "cli",
    holder: s.heldBy === "ide" ? "plugin" : hubLaunched.has(s.id) ? "host" : "none",
    steer: steerOf(s),
    model: { value: s.model, displayName: s.model === "smart" ? "Smart One" : "Fast One" },
    effort: s.effort as EventData<"session.upsert">["effort"],
    effortSource: "chosen",
    // What the running process applies: the hub composes it with the effort the user chose.
    applied: {
      model: { value: s.model, displayName: s.model === "smart" ? "Smart One" : "Fast One" },
      effort: s.effort as EventData<"session.upsert">["effort"] & string,
    },
  };
}

function publishSession(s: AgentSession): void {
  known.set(s.id, s);
  if (s.status === "gone") {
    // A gone session may be continued: say so (steer) before it goes asleep.
    // No process reports a model or an effort any more.
    emit("session.upsert", { sessionId: s.id, steer: steerOf(s), applied: null });
    emit("session.ended", { sessionId: s.id, state: "asleep" });
    return;
  }
  emit("session.upsert", upsertOf(s));
}

/**
 * Several sessions that changed in one agent signal travel as ONE `session.batch`: one
 * transaction and one flood-counter tick in the core, instead of one event each.
 */
function publishSessions(rows: Array<Partial<AgentSession> & { id: string }>): void {
  const items: Array<
    { upsert: EventData<"session.upsert"> } | { ended: EventData<"session.ended"> }
  > = [];
  for (const row of rows) {
    const s = { model: "smart", effort: null, pid: 4000, heldBy: null, ...row } as AgentSession;
    known.set(s.id, s);
    if (s.status === "gone") items.push({ ended: { sessionId: s.id, state: "asleep" } });
    else items.push({ upsert: upsertOf(s) });
  }
  emit("session.batch", { origin: { source: "agent:sessions", at: nowIso() }, items });
}

// --- attention and subagents (delete this block if your agent has neither) --------------------

/** A request the agent holds until it is answered, in the agent's own shape. */
interface AgentAsk {
  key: string;
  /** The session it blocks. */
  id: string;
  type?: "permission" | "question";
  tool: string;
  input?: string;
  /** A revision of the content under this key; the hub echoes it back in the answer (P13). */
  rev?: string;
  /** The agent keeps the content to itself until asked (`attention.detail`); needs `rev`. */
  onDemand?: boolean;
  /** "Always allow" offers the agent makes with a permission request. */
  rules?: Array<{ id: string; label: string; scope: string; subject?: string | null }>;
  /** Questions of a `question` request. */
  questions?: Array<{
    text: string;
    header?: string;
    multi?: boolean;
    options: Array<string | { label: string; note?: string }>;
  }>;
}

/** A helper the agent runs inside a session, in the agent's own shape. */
interface AgentWorker {
  id: string;
  workerId: string;
  status: "running" | "done" | "gone";
  kind?: string;
  shape?: "foreground" | "background";
  openTool?: string | null;
}

/** The content of a request, sent with it or when the hub asks (`attention.detail`). */
function detailOf(ask: AgentAsk): PluginAttentionDetail {
  return {
    inputText: String(ask.input ?? ""),
    suggestions: (ask.rules ?? []).map((rule) => ({
      suggestionId: rule.id,
      label: rule.label,
      scope: rule.scope,
      subject: rule.subject ?? null,
    })),
    questions: (ask.questions ?? []).map((q) => ({
      question: q.text,
      header: q.header ?? null,
      multiSelect: q.multi === true,
      options: q.options.map((option) =>
        typeof option === "string"
          ? { label: option, description: null }
          : { label: option.label, description: option.note ?? null },
      ),
    })),
  };
}

/**
 * The request as `attention.open`. Its content goes with it, the one place the hub keeps content
 * and only while open, or stays with the agent (`onDemand`) and the hub stores none of it.
 */
function openOf(ask: AgentAsk): EventData<"attention.open"> {
  return {
    key: String(ask.key),
    sessionId: String(ask.id),
    kind: ask.type === "question" ? "question" : "permission",
    toolName: String(ask.tool),
    // This agent can be answered from the hub while it holds the request.
    answerable: true,
    answerAtCode: "answer.ide",
    // The agent changes the content under a reused key and bumps `rev`; the hub then treats it as
    // another request, and an answer meant for the earlier content is refused below.
    ...(ask.rev === undefined ? {} : { rev: ask.rev }),
    ...(ask.onDemand ? { onDemand: true as const } : { detail: detailOf(ask) }),
  };
}

/** A helper judged by the agent's own watchdog, in the agent's own shape. */
interface AgentReport {
  workerId: string;
  kind?: string;
  phase: "running" | "silent" | "stuck" | "done";
  startedAt: string;
  lastAt: string;
  episodeId?: string;
  falseAlarm?: boolean;
}

/** The agent's verdict as one `subagent.report` summary: translate, never judge again. */
function reportOf(w: AgentReport): ReportedSubagent {
  const done = w.phase === "done";
  const quiet = w.phase === "silent" || w.phase === "stuck";
  return {
    agentId: w.workerId,
    agentType: w.kind ?? "worker",
    shape: "background",
    parentToolUseId: null,
    state: w.phase === "stuck" ? "flagged_stuck" : w.phase === "done" ? "finished" : w.phase,
    activity: { kind: "thinking", since: w.startedAt, tool: null },
    inTool: null,
    longRunning: false,
    startedAt: w.startedAt,
    endedAt: done ? w.lastAt : null,
    endReason: done ? "stopped" : null,
    lastSignAt: w.lastAt,
    silentSince: quiet ? w.lastAt : null,
    episode:
      w.episodeId === undefined
        ? null
        : {
            episodeId: w.episodeId,
            silentSince: w.lastAt,
            askedAt: null,
            askSkipped: null,
            flaggedAt: w.phase === "stuck" ? w.lastAt : null,
            flagReason: w.phase === "stuck" ? "no_output" : null,
            falseAlarm: w.falseAlarm === true,
            endedAt: null,
            outcome: null,
          },
    ask: { possible: quiet, reason: quiet ? null : "not_silent" },
  };
}

function emitReport(id: string, workers: AgentReport[], complete: boolean): void {
  emit("subagent.report", { sessionId: id, summaries: workers.map(reportOf), complete });
}

/** A worker as `subagent.upsert`. A worker reports its shape; without one it runs in the background. */
function workerOf(worker: AgentWorker): EventData<"subagent.upsert"> {
  return {
    sessionId: String(worker.id),
    agentId: String(worker.workerId),
    agentType: worker.kind ?? "worker",
    shape: worker.shape ?? "background",
    state: worker.status === "running" ? "running" : "finished",
    ...(worker.status === "gone" ? { endReason: "session_gone" as const } : {}),
    openTool: worker.openTool ?? null,
  };
}

/** SHA-256 hex, the form of `promptHash`. */
const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");

/** Agent events -> hub events. This is the heart of a plugin: translate, never interpret. */
function onAgentEvent(e: Record<string, unknown>): void {
  const id = String(e.id ?? "");
  switch (e.ev) {
    case "session":
      publishSession(e as unknown as AgentSession);
      // Idle again: no open tool any more.
      if (e.status === "idle") emit("session.upsert", { sessionId: id, activity: null });
      break;
    case "sessions":
      publishSessions(e.list as Array<Partial<AgentSession> & { id: string }>);
      break;
    case "tool": {
      // capability activity.toolErrors: a failed tool call marks the session.
      const kind = e.kind as keyof typeof ACTIVITY | null;
      emit("session.upsert", {
        sessionId: id,
        activity: kind ? { kind: ACTIVITY[kind], tool: (e.tool as string | null) ?? null } : null,
        ...(e.failed ? { toolErrorAt: nowIso() } : {}),
      });
      break;
    }
    case "alert":
      // Something is wrong with the session (null: it is fine again); the hub marks it.
      emit("session.upsert", {
        sessionId: id,
        alert: (e.alert as string | null) ?? null,
        alertAt: e.alert ? nowIso() : null,
      });
      break;
    case "turn":
      // A turn starts and ends; the hub matches `promptHash` against the messages it sent (so
      // the user's own typing at the terminal is never counted as the hub's). The hash is of
      // the prompt as the agent got it: as the hub's op carried it, or the composed one announced
      // by `message.composed`. The text itself never leaves here.
      if (e.edge === "start") {
        // capability suggestions: a new turn overtakes the proposed message.
        if (suggested.delete(id)) emit("session.upsert", { sessionId: id, suggestion: null });
        emit("turn.started", {
          sessionId: id,
          at: nowIso(),
          ...(typeof e.prompt === "string" ? { promptHash: hashOf(e.prompt) } : {}),
        });
      } else {
        emit("turn.ended", { sessionId: id, at: nowIso() });
      }
      break;
    case "background": {
      // capability activity.background: tasks the agent keeps running after the turn.
      emit("session.upsert", {
        sessionId: id,
        backgroundTasks: (e.tasks as Array<{ id: string; kind: string; description: string }>).map(
          (t) => ({ ...t, since: nowIso(), wakeAt: null }),
        ),
      });
      break;
    }
    case "ask":
      // capability attention: a request that blocks the session until answered (AD-107).
      emit("attention.open", openOf(e as unknown as AgentAsk));
      break;
    case "ask_done":
      // Answered here by the hub (`attention.answer`) is the core's own doing; only an answer
      // given elsewhere (the terminal, the IDE) or a request the agent dropped is news.
      if (e.by !== "hub") {
        emit("attention.resolved", {
          key: String(e.key),
          by: e.by === "gone" ? "gone" : "elsewhere",
        });
      }
      break;
    case "worker":
      // capability subagents: a helper the agent started inside a session.
      emit("subagent.upsert", workerOf(e as unknown as AgentWorker));
      break;
    case "report":
      // capability subagents.reported: the agent's own verdicts, the whole list or a change.
      emitReport(id, e.workers as AgentReport[], e.complete === true);
      break;
    case "worker_beat":
      emit("subagent.sign", {
        sessionId: id,
        agentId: String(e.workerId),
        kind: e.beat as "event" | "output" | "cpu",
        at: nowIso(),
        ...(e.toolBusy === undefined ? {} : { toolBusy: Boolean(e.toolBusy) }),
      });
      break;
    case "changed":
      // capability conversation.live: only a nudge; the core reads the new lines with `conversation.page`.
      if (watching.has(id)) emit("conversation.changed", { sessionId: id });
      break;
    case "shared":
      // capability artifacts: a file the agent wants the user to see (the core checks the path).
      emit("artifact.shared", { sessionId: id, path: String(e.path), title: String(e.title) });
      break;
    case "usage":
      emit("usage.updated", usageOf(e));
      break;
    case "fill": {
      // capability context: at most every 10 s per session (AD-118).
      const last = lastContextAt.get(id) ?? 0;
      if (Date.now() - last < 10_000 && !e.force) break;
      lastContextAt.set(id, Date.now());
      const used = Number(e.used);
      const limit = Number(e.limit);
      emit("session.upsert", {
        sessionId: id,
        context: {
          usedTokens: used,
          limitTokens: limit,
          pct: limit > 0 ? Math.min(100, (used / limit) * 100) : 0,
          approximate: false,
          at: nowIso(),
        },
      });
      break;
    }
    case "suggest":
      // capability suggestions: the message the agent expects next, offered after a turn.
      suggested.add(id);
      emit("session.upsert", {
        sessionId: id,
        suggestion: { text: String(e.text), at: nowIso() },
      });
      break;
    case "commands":
      // The session's command list changed: clients read it again with `commands.list`.
      emit("commands.changed", { sessionId: id, fetchedAt: nowIso() });
      break;
    case "notice":
      emit("notice", {
        code: String(e.code),
        tone: (e.tone as "info" | "warn" | "error") ?? "info",
        active: Boolean(e.active),
      });
      break;
    case "caps":
      // The agent lost or gained a feature while running: say so, the web hides or shows it.
      emit("capabilities.changed", {
        capabilities: { ...manifest.capabilities, ...(e.patch as object) },
      });
      break;
    // --- failure drills used by the e2e (a real plugin has none of these) ---
    case "crash":
      setTimeout(() => {
        throw new Error("reference plugin: crash on request");
      }, 0);
      break;
    case "flood":
      for (let i = 0; i < Number(e.n); i += 1) emit("load.sample", { cpuMs: 1 });
      break;
  }
}

/** Sends every open session to the core (after `start` and after `reconcile`). */
async function resync(): Promise<void> {
  const answer = await link.ask("watch");
  // The session first: the core accepts a request or a worker only of a session it knows.
  for (const row of answer.sessions as AgentSession[]) publishSession(row);
  // Then what the agent still holds for them. Sending an open request again is harmless: the
  // same key with the same content only refreshes it. The core never guesses from a missing one:
  // a request the agent dropped needs `attention.resolved` (see `ask_done`).
  for (const ask of (answer.asks ?? []) as AgentAsk[]) emit("attention.open", openOf(ask));
  for (const worker of (answer.workers ?? []) as AgentWorker[]) {
    emit("subagent.upsert", workerOf(worker));
  }
  for (const report of (answer.reports ?? []) as Array<{ id: string; workers: AgentReport[] }>) {
    emitReport(report.id, report.workers, true);
  }
  const usage = answer.usage as Record<string, unknown> | undefined;
  if (usage) emit("usage.updated", usageOf(usage));
}

// --- usage (capability usage, AD-113) -------------------------------------------------------

/** Plugin-side localisation: the hub draws what it gets (bars, text) and never translates it. */
function usageOf(raw: Record<string, unknown>): EventData<"usage.updated"> {
  const windows = (raw.windows ?? []) as Array<{ name: string; usedPct: number; resetsAt: string }>;
  const tightest = [...windows].sort((a, b) => b.usedPct - a.usedPct)[0];
  const left = tightest ? Math.max(0, 100 - tightest.usedPct) : 100;
  return {
    ...(tightest
      ? {
          indicator: {
            valuePct: left,
            label: tightest.name.slice(0, 12),
            tone: left < 10 ? "critical" : left < 25 ? "warn" : "ok",
          },
        }
      : {}),
    panel: {
      title: "Reference Agent usage",
      sections: [
        {
          rows: [
            { kind: "text", label: "Plan", value: String(raw.plan ?? "unknown") },
            ...windows.map((w) => ({
              kind: "bar" as const,
              label: w.name,
              usedPct: w.usedPct,
              resetsAt: w.resetsAt,
              tone:
                w.usedPct > 90
                  ? ("critical" as const)
                  : w.usedPct > 75
                    ? ("warn" as const)
                    : ("ok" as const),
            })),
          ],
        },
      ],
    },
    fetchedAt: nowIso(),
    refreshable: true,
  };
}

// --- conversation (capability conversation, AD-109) -----------------------------------------

interface AgentLine {
  n: number;
  role: "user" | "assistant" | "tool" | "question";
  text: string;
  at: string;
  via?: "hub";
  tool?: { name: string; failed: boolean };
  ask?: { header: string; options: string[]; multi?: boolean };
  answer?: string;
  /** Files the hub delivered beside the text, as it sent them. */
  attachments?: DeliveredAttachment[];
}

/** A delivered file as the chat shows it; `expired` is the plugin's view at read time. */
function attachmentOf(file: DeliveredAttachment): ConversationAttachment {
  const expires = Date.parse(file.expiresAt);
  const expired = expires <= Date.now();
  return {
    uploadId: file.uploadId,
    name: file.name,
    kind: file.kind,
    bytes: file.bytes,
    expiresAt: file.expiresAt,
    expired,
    preview: file.kind === "image" && !expired,
  };
}

/**
 * One agent line -> one or two `ConversationItem`s (id `<line>:<block>`, stable across reads).
 * `sent` holds the SHA-256 of the texts the hub says it sent (`hub.messages.hashes`): an agent
 * that cannot tell who typed a line marks it by them.
 */
function itemsOf(line: AgentLine, sent: ReadonlySet<string> = new Set()): ConversationItem[] {
  const base = { at: line.at, agentId: null, parentToolUseId: null, cut: false };
  if (line.role === "question") {
    // FB-85: a question the agent asks the user, then (when answered) its answer: two items with
    // the same `toolUseId`, which the hub shows as one card.
    const toolUseId = `q${line.n}`;
    const ask = {
      question: line.text,
      header: line.ask?.header ?? "",
      multiSelect: line.ask?.multi === true,
      options: (line.ask?.options ?? []).map((label) => ({ label, description: "" })),
    };
    return [
      {
        ...base,
        itemId: `${line.n}:0`,
        kind: "question" as const,
        question: { toolUseId, state: "waiting" as const, questions: [ask], answers: [] },
      },
      ...(line.answer === undefined
        ? []
        : [
            {
              ...base,
              itemId: `${line.n}:1`,
              kind: "question" as const,
              question: {
                toolUseId,
                state: "answered" as const,
                questions: [],
                answers: [{ question: line.text, answer: line.answer }],
                answeredAt: "elsewhere" as const,
              },
            },
          ]),
    ];
  }
  if (line.role === "tool") {
    const toolUseId = `t${line.n}`;
    return [
      {
        ...base,
        itemId: `${line.n}:0`,
        kind: "tool_call" as const,
        tool: { toolUseId, name: line.tool?.name ?? "tool", inputPreview: line.text },
      },
      {
        ...base,
        itemId: `${line.n}:1`,
        kind: "tool_result" as const,
        result: {
          toolUseId,
          isError: Boolean(line.tool?.failed),
          summary: line.tool?.failed ? "failed" : "ok",
        },
      },
    ];
  }
  return [
    {
      ...base,
      itemId: `${line.n}:0`,
      kind: line.role === "user" ? ("user_text" as const) : ("assistant_text" as const),
      text: line.role === "user" && line.attachments?.length ? written(line.text) : line.text,
      ...(line.role === "user"
        ? {
            origin:
              line.via === "hub" || sent.has(createHash("sha256").update(line.text).digest("hex"))
                ? ("hub" as const)
                : ("elsewhere" as const),
          }
        : {}),
      // capability uploads: the files of a hub message show under it in the chat.
      ...(line.role === "user" && line.attachments?.length
        ? { attachments: line.attachments.map(attachmentOf) }
        : {}),
    },
  ];
}

async function linesOf(sessionId: string): Promise<{ lines: AgentLine[]; live: boolean }> {
  const answer = await link.ask("lines", { session: sessionId });
  return { lines: answer.lines as AgentLine[], live: Boolean(answer.live) };
}

/**
 * The agent announced the session before the launch reply named it, so the first upsert said
 * `cli`; once known as the hub's own, say it again (an upsert is idempotent).
 */
/**
 * With `filesInText` this agent reads images from `attachments`, but any other file only where the
 * text names it (else every file goes beside the text). A plugin that adds to the text says so BEFORE it hands the text over (`message.composed`, the
 * hash of the whole text), so the hub knows the turn and the message as its own.
 */
function composed(
  sessionId: string | undefined,
  hubMessageId: string | undefined,
  text: string,
  attachments: OpArgs<"session.message">["attachments"],
): string {
  const files = attachments.filter((a) => a.kind !== "image");
  if (options.filesInText !== true || files.length === 0) return text;
  const whole = `${text}${FILES_BLOCK}${files.map((a) => a.path).join("\n")}`;
  if (sessionId !== undefined && hubMessageId !== undefined) {
    emit("message.composed", { sessionId, hubMessageId, promptHash: hashOf(whole) });
  }
  return whole;
}

const FILES_BLOCK = "\n\n[files]\n";

/** The text the user wrote: the chips under the message name the files already. */
const written = (text: string): string => text.split(FILES_BLOCK)[0] ?? text;

function claimForHub(sessionId: string): void {
  hubLaunched.add(sessionId);
  const session = known.get(sessionId);
  if (session && session.status !== "gone") emit("session.upsert", upsertOf(session));
}

// --- the module ----------------------------------------------------------------------------

export default defineProvider({
  manifest,
  notes: {
    welcome: async (args, ctx) => {
      ctxRef = ctx;
      options = args.options;
      storage = args.storage;
      // Storage is metadata only (AD-105): a boot counter shows what survives a restart.
      const boots = Number((storage.boots as number | undefined) ?? 0) + 1;
      emit("storage.put", { key: "boots", value: boots });
      // `dataDir` is this plugin's own folder: the place for files it must keep (a token, a
      // socket, a cache). Never guess where the hub lives.
      if (args.dataDir !== undefined) writeFileSync(join(args.dataDir, "boots"), `${boots}\n`);
      // One line in the hub's log: ids, codes and numbers only, never text or paths. The hub
      // writes it as `plugin_log`, marked with this plugin's id.
      emit("log", { level: "info", event: "reference_welcomed", fields: { boots } });
      link.onEvent = onAgentEvent;
      ready = connectAgent().then(resync);
      await ready.catch(() => {});
    },
    // The core hands back the sessions it stored for this plugin (P4b-1). A real plugin reduces
    // its own state from them; this one records which ids arrived so the e2e can read them.
    "sessions.seed": (args, ctx) => {
      if (seeding.done) {
        seeding.ids = [];
        seeding.chunks = 0;
        seeding.done = false;
      }
      seeding.ids.push(...args.sessions.map((row) => row.sessionId));
      seeding.chunks += 1;
      if (args.done) {
        seeding.done = true;
        ctx.emit("storage.put", {
          key: "seeded",
          value: { ids: seeding.ids, chunks: seeding.chunks },
        });
      }
    },
    // The user removed a session in the hub: forget it, do not touch the agent's data.
    "session.forget": async (args) => {
      known.delete(args.sessionId);
      suggested.delete(args.sessionId);
      await link.ask("forget", { session: args.sessionId }).catch(() => {});
    },
    // capability conversation.live: only watched sessions get `conversation.changed` nudges.
    "conversation.watch": (args) => {
      if (args.on) watching.add(args.sessionId);
      else watching.delete(args.sessionId);
    },
    "projects.set": () => {},
  },
  ops: {
    start: async () => {
      await ready;
      return {};
    },
    stop: () => {
      link.close();
      helper?.kill();
      return {};
    },
    reconcile: async () => {
      try {
        await resync();
        return { poll: "ok" as const };
      } catch {
        return { poll: "failed" as const };
      }
    },

    // --- capability message / interrupt / stop (delete this block if your agent has no X) ----
    "session.message": async (args) => {
      const reply = await link.ask("message", {
        session: args.sessionId,
        text: composed(args.sessionId, args.hubMessageId, args.text, args.attachments),
        attachments: args.attachments,
      });
      const messageId = String(reply.messageId ?? "");
      // `agentMessageId`: the agent's own id of the message, when it has one.
      return { delivery: "reference-agent", messageId, agentMessageId: messageId || undefined };
    },
    "session.interrupt": async (args) => {
      await link.ask("interrupt", { session: args.sessionId });
      return { delivery: "reference-agent" };
    },
    "session.stop": async (args) => {
      await link.ask("stop", { session: args.sessionId });
      return {};
    },

    // --- capability launch / continue --------------------------------------------------------
    "session.launch": async (args) => {
      const reply = await link.ask(
        "launch",
        {
          // `proposedIds`: the hub's id for the session, and the one folder of uploads the
          // agent may read without asking.
          id: args.sessionId,
          uploads: args.sessionUploads,
          cwd: args.projectRoot,
          prompt: composed(args.sessionId, args.hubMessageId, args.prompt, args.attachments),
          attachments: args.attachments,
          model: args.model,
          effort: args.effort,
          mode: args.options.mode,
        },
        20_000,
      );
      const sessionId = String(reply.sessionId);
      claimForHub(sessionId);
      return { sessionId };
    },
    "session.continue": async (args) => {
      const reply = await link.ask(
        "continue",
        {
          session: args.sessionId,
          text: composed(args.sessionId, args.hubMessageId, args.text, args.attachments),
          uploads: args.sessionUploads,
          attachments: args.attachments,
          model: args.model,
          // `reapplyEffort`: the effort last chosen for this session, when there is one.
          effort: args.effort,
          takeOver: args.takeOver === true,
        },
        20_000,
      );
      claimForHub(args.sessionId);
      return { sessionId: String(reply.sessionId) };
    },
    // Project level: where may a session be launched, and with which options (AD-111).
    "launch.describe": () => ({
      available: true,
      options: [
        {
          id: "mode",
          kind: "choice" as const,
          labelCode: "opt.mode",
          choices: [
            { value: "safe", labelCode: "opt.mode.safe" },
            { value: "fast", labelCode: "opt.mode.fast" },
          ],
          default: "safe",
        },
      ],
    }),

    // --- capability models.switchRunning / models.effort -------------------------------------
    "session.setModel": async (args) => {
      const reply = await link.ask("set_model", {
        session: args.sessionId,
        ...(args.model !== undefined ? { model: args.model ?? "fast" } : {}),
        ...(args.effort !== undefined ? { effort: args.effort } : {}),
      });
      const model = String(reply.model);
      return {
        model: { value: model, displayName: model === "smart" ? "Smart One" : "Fast One" },
        effort: (reply.effort as OpValue<"session.setModel">["effort"]) ?? null,
      };
    },
    "models.list": async () => {
      const reply = await link.ask("models");
      const rows = reply.models as Array<{ value: string; displayName: string; effort: string[] }>;
      return {
        source: "listing" as const,
        fetchedAt: nowIso(),
        models: rows.map((m) => ({
          value: m.value,
          displayName: m.displayName,
          isDefault: m.value === reply.default,
          effortLevels: m.effort as Array<"low" | "medium" | "high">,
        })),
        defaultEffort: null,
      };
    },

    // --- capability attention -----------------------------------------------------------------
    "attention.answer": async (args) => {
      const reply = await link.ask("answer", {
        key: args.key,
        behavior: args.behavior,
        message: args.message,
        answers: args.answers,
        suggestionId: args.suggestionId,
        updatedInput: args.updatedInput,
        rev: args.rev,
      });
      // The agent holds this key with other content now: refuse; the request stays open.
      if (reply.stale) throw new ProviderError("bad_request", "stale revision");
      // The agent no longer holds the request (answered at its terminal, or never asked): say
      // so, and the hub closes the card as answered elsewhere instead of calling it a failure.
      if (!reply.known) return { gone: { code: "not_holding", resolvedBy: "elsewhere" as const } };
      return {};
    },

    // The content of an `onDemand` request, asked for one read or one answer.
    "attention.detail": async (args) => {
      const reply = await link.ask("detail", { key: args.key, rev: args.rev });
      // Not held any more, or held with other content: the hub ends the request it shows.
      return reply.ask ? { detail: detailOf(reply.ask as AgentAsk) } : { gone: true as const };
    },

    // --- capability subagents.reported --------------------------------------------------------
    "subagent.ask": async (args) => {
      const reply = await link.ask("worker_ask", {
        session: args.sessionId,
        workerId: args.agentId,
      });
      // A refusal of the agent's own watchdog reaches the user as the hub's own would.
      if (reply.busy) {
        throw new ProviderError("refused", "busy", {
          details: {
            status: 422,
            code: "ask_not_possible",
            message: "A status ask cannot go now.",
          },
        });
      }
      return { delivery: "reference-agent", messageId: String(reply.messageId ?? "") };
    },
    "subagent.falseAlarm": async (args) => {
      await link.ask("worker_false_alarm", {
        session: args.sessionId,
        workerId: args.agentId,
        episodeId: args.episodeId,
        value: args.value,
      });
      return {};
    },

    // --- capability conversation (content-bearing: never logged or stored by the core) --------
    "conversation.page": async (args) => {
      const { lines, live } = await linesOf(args.sessionId);
      const sent = new Set(args.hub?.messages.hashes);
      const all = lines.flatMap((line) => itemsOf(line, sent));
      // Cursors are item ids; page by position so both blocks of a tool line stay together.
      const at = (itemId: string) => all.findIndex((i) => i.itemId === itemId);
      let from = 0;
      let to = all.length;
      // An anchor the agent no longer has: the newest page again, flagged `reset` (the core
      // tells its clients to reload).
      const anchor = args.after ? at(args.after) : -1;
      // More lines than one page carries would leave a gap behind `headItemId`: reset too.
      const reset = Boolean(args.after) && (anchor < 0 || anchor + 1 + args.limit < all.length);
      if (args.after && !reset) from = at(args.after) + 1;
      else if (args.before && at(args.before) >= 0) to = at(args.before);
      if (args.after && !reset) to = Math.min(to, from + args.limit);
      else from = Math.max(from, to - args.limit);
      const page = all.slice(from, to);
      const earlier = from > 0;
      const first = page[0];
      return {
        sessionId: args.sessionId,
        agentId: null,
        items: page,
        olderCursor: earlier && first ? first.itemId : null,
        headItemId: all.at(-1)?.itemId ?? null,
        live,
        truncated: false,
        ...(reset ? { reset: true } : {}),
      };
    },
    "conversation.outline": async (args) => {
      const { lines } = await linesOf(args.sessionId);
      const q = args.q?.toLowerCase();
      const entries = lines
        .filter(
          (l) => l.role !== "tool" && (q ? l.text.toLowerCase().includes(q) : l.role === "user"),
        )
        .map((l) => ({
          itemId: `${l.n}:0`,
          kind: l.role === "user" ? ("user_text" as const) : ("assistant_text" as const),
          at: l.at,
          text: (l.text.split("\n")[0] ?? "").slice(0, 160),
        }));
      return { sessionId: args.sessionId, entries, more: false };
    },

    // --- capability history (non-live sessions of a project, for "continue from history") -----
    "history.list": async (args) => {
      const reply = await link.ask("history", {
        cwd: args.projectRoot,
        folders: args.folders,
        cursor: args.cursor,
        limit: args.limit,
      });
      const rows = reply.rows as Array<AgentSession & { named?: boolean }>;
      return {
        items: rows.map((r) => ({
          sessionId: r.id,
          cwd: r.cwd,
          title: r.title || null,
          // A name given in the agent wins over the title the hub holds.
          ...(r.named && r.title ? { customTitle: r.title } : {}),
          state: "asleep" as const,
          lastActivityAt: r.lastAt,
          createdAt: null,
          gitBranch: null,
        })),
        nextCursor: reply.next === null ? null : String(reply.next),
      };
    },

    // What this plugin has seen of its agent, for its own `diagnose` in `agent-hub doctor`
    // (names, counts and times only). The hub asks the unprefixed provider only.
    census: () => ({ sessions: known.size }),

    // --- capability commands (composer autocomplete) ------------------------------------------
    "commands.list": async () => {
      const reply = await link.ask("slash");
      const rows = reply.commands as Array<{
        name: string;
        help: string;
        hint?: string;
        terminalOnly?: boolean;
      }>;
      return {
        source: "listing" as const,
        fetchedAt: nowIso(),
        commands: rows.map((c) => ({
          name: c.name,
          description: c.help,
          kind: "builtin" as const,
          ...(c.hint ? { argumentHint: c.hint } : {}),
          ...(c.terminalOnly ? { terminalOnly: true } : {}),
        })),
      };
    },

    // --- capability usage (AD-113): refresh = ask the agent now ------------------------------
    "usage.refresh": async () =>
      usageOf((await link.ask("usage")).usage as Record<string, unknown>),

    // --- capability context.categories (AD-118): rows only, no paths or tool names -----------
    "session.contextDetail": async (args) => {
      const reply = await link.ask("context", { session: args.sessionId });
      const parts = reply.parts as Array<{ id: string; label: string; tokens: number }>;
      const used = Number(reply.used);
      const limit = Number(reply.limit);
      return {
        categories: [
          ...parts.map((p) => ({ ...p, kind: "used" as const })),
          {
            id: "free",
            label: "Free space",
            tokens: Math.max(0, limit - used),
            kind: "free" as const,
          },
        ],
      };
    },

    // --- capability diagnose (in the protocol; the hub does not call it yet) -----------------
    diagnose: async () => {
      const reply = await link.ask("doctor");
      return {
        checks: [
          {
            id: "binary",
            status: reply.version ? ("ok" as const) : ("fail" as const),
            textCode: "check.binary",
            ...(reply.version ? {} : { fixCode: "fix.install" }),
          },
        ],
      };
    },
  },
});

// --- connecting the agent ------------------------------------------------------------------

/** Tests give `agentSocket` of an agent they started; otherwise this plugin starts a demo one. */
async function connectAgent(): Promise<void> {
  const given = options.agentSocket;
  if (typeof given === "string" && given !== "") {
    await link.connect(given);
    return;
  }
  const path = join(
    tmpdir(),
    `reference-agent-${process.pid}-${threadId}-${Math.random().toString(36).slice(2, 8)}.sock`,
  );
  helper = spawn(
    process.execPath,
    [
      fileURLToPath(new URL("./fake-agent.ts", import.meta.url)),
      "--socket",
      path,
      "--auto",
      "--exit-with-parent",
    ],
    { stdio: ["pipe", "ignore", "ignore"] },
  );
  await link.connect(path);
}
