/**
 * The fake agent of the reference provider plugin: a stand-in for "another vendor's agent CLI".
 * It is a separate process that keeps sessions, a conversation per session, models, commands and
 * a usage window, and speaks newline-delimited JSON over a Unix socket. It is NOT a hub component:
 * a real plugin talks to the real agent here (its CLI, its files, its API).
 *
 *   node fake-agent.ts --socket /tmp/agent.sock [--auto] [--exit-with-parent]
 *
 * Two kinds of clients use the socket:
 * - the plugin: `watch` once, then plain commands (`launch`, `message`, ...); it receives every
 *   agent event;
 * - a script (the e2e test, or you by hand): `emit` pushes any agent event as if the agent did it
 *   (a tool call, a permission request, a crash of the plugin, a usage update), `inbox` returns the
 *   commands the plugin sent, `reset` clears them.
 *
 * Request: `{"rid": 1, "cmd": "launch", ...}` (a command naming a session has `session`). Reply:
 * `{"rid": 1, "ok": true, ...}` or `{"rid": 1, "ok": false, "code": "not_found"}`. Events (to watchers): `{"ev": "session", ...}`.
 * With `--auto` the agent answers a prompt by itself after one second (a demo without a script).
 * With `--exit-with-parent` it exits when its stdin ends, so a plugin that spawned it never leaves it behind.
 */
import { rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";

export type Status = "busy" | "blocked" | "idle" | "gone";

/** One line of a session's conversation, in the agent's own shape. */
interface Line {
  n: number;
  role: "user" | "assistant" | "tool" | "question";
  text: string;
  at: string;
  via?: "hub";
  tool?: { name: string; failed: boolean };
  /** A `question` line: the options offered, and the answer once given (labels or own text). */
  ask?: { header: string; options: string[]; multi?: boolean };
  answer?: string;
  /** Files the hub delivered beside the text (path and name as the hub sent them). */
  attachments?: Array<Record<string, unknown>>;
}

interface Sess {
  id: string;
  cwd: string;
  title: string;
  /** Somebody renamed the session in the agent: the name wins over the one the hub gave it. */
  named?: true;
  status: Status;
  model: string;
  effort: string | null;
  pid: number;
  heldBy: "ide" | null;
  lastAt: string;
  lines: Line[];
}

const MODELS = [
  { value: "fast", displayName: "Fast One", effort: [] as string[] },
  { value: "smart", displayName: "Smart One", effort: ["low", "medium", "high"] },
];

const args = process.argv.slice(2);
const socketPath = args.includes("--socket") ? (args[args.indexOf("--socket") + 1] ?? "") : "";
const auto = args.includes("--auto");
if (!socketPath) throw new Error("usage: fake-agent.ts --socket <path> [--auto]");

const sessions = new Map<string, Sess>();
/** Requests the agent holds until they are answered; a `watch` hands them over again. */
const asks = new Map<string, Record<string, unknown>>();
/** Background workers by `<session>/<worker>`, the last event of each. */
const workers = new Map<string, Record<string, unknown>>();
/** The agent's own watchdog verdicts by session, then by worker (`report` events). */
const reports = new Map<string, Map<string, Record<string, unknown>>>();
const watchers = new Set<Socket>();
const inbox: Array<Record<string, unknown>> = [];
let counter = 0;
/** `script.history_mode`: `fail` makes the `history` listing fail (the e2e of mixed providers). */
let historyMode: "ok" | "fail" = "ok";
/** `script.mute`: these commands are taken but never answered (a drill of a lost answer). */
const muted = new Set<string>();

const now = () => new Date().toISOString();

function broadcast(event: Record<string, unknown>): void {
  const line = `${JSON.stringify(event)}\n`;
  for (const socket of watchers) socket.write(line);
}

function say(sess: Sess, role: Line["role"], text: string, extra: Partial<Line> = {}): void {
  sess.lines.push({ n: sess.lines.length + 1, role, text, at: now(), ...extra });
  sess.lastAt = now();
}

function view(sess: Sess) {
  return {
    id: sess.id,
    cwd: sess.cwd,
    title: sess.title,
    named: sess.named === true,
    status: sess.status,
    model: sess.model,
    effort: sess.effort,
    pid: sess.pid,
    heldBy: sess.heldBy,
    lastAt: sess.lastAt,
  };
}

/** Applies an agent event to the agent's own state (so `watch` after a plugin restart is true) and tells the watchers. */
function publish(event: Record<string, unknown>): void {
  if (event.ev === "session" && typeof event.id === "string") {
    const known = sessions.get(event.id);
    const sess: Sess = known ?? {
      id: event.id,
      cwd: String(event.cwd ?? "/"),
      title: "",
      status: "idle",
      model: "fast",
      effort: null,
      pid: 4000 + sessions.size,
      heldBy: null,
      lastAt: now(),
      lines: [],
    };
    if (typeof event.cwd === "string") sess.cwd = event.cwd;
    if (typeof event.title === "string") {
      sess.title = event.title;
      if (known) sess.named = true;
    }
    if (typeof event.status === "string") sess.status = event.status as Status;
    if (typeof event.model === "string") sess.model = event.model;
    if ("effort" in event) sess.effort = (event.effort as string | null) ?? null;
    if ("heldBy" in event) sess.heldBy = (event.heldBy as "ide" | null) ?? null;
    sess.lastAt = now();
    sessions.set(sess.id, sess);
    broadcast({ ev: "session", ...view(sess) });
    return;
  }
  if (event.ev === "report") {
    const id = String(event.id);
    const held = event.complete === true ? new Map() : (reports.get(id) ?? new Map());
    // The agent stamps the times once, so sending its verdicts again changes nothing.
    const workers = (event.workers as Array<Record<string, unknown>>).map((worker) => ({
      startedAt: held.get(String(worker.workerId))?.startedAt ?? now(),
      lastAt: now(),
      ...worker,
    }));
    for (const worker of workers)
      held.set(String((worker as { workerId?: unknown }).workerId), worker);
    reports.set(id, held);
    broadcast({ ...event, workers });
    return;
  }
  if (event.ev === "ask") asks.set(String(event.key), event);
  else if (event.ev === "ask_done") asks.delete(String(event.key));
  else if (event.ev === "worker") {
    const id = `${String(event.id)}/${String(event.workerId)}`;
    if (event.status === "running") workers.set(id, event);
    else workers.delete(id);
  }
  broadcast(event);
}

function reply(rid: unknown, body: Record<string, unknown>): string {
  return `${JSON.stringify({ rid, ...body })}\n`;
}

const fail = (code: string, extra: Record<string, unknown> = {}) => ({ ok: false, code, ...extra });

function startTurn(
  sess: Sess,
  prompt: string,
  via?: "hub",
  attachments?: Array<Record<string, unknown>>,
): void {
  say(sess, "user", prompt, {
    ...(via ? { via } : {}),
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
  });
  publish({ ev: "session", id: sess.id, status: "busy" });
  // The plugin hashes the prompt for the hub's own-message match and sends no text.
  broadcast({ ev: "turn", edge: "start", id: sess.id, prompt });
  broadcast({ ev: "changed", id: sess.id });
  if (auto) {
    publish({ ev: "tool", id: sess.id, kind: "think", tool: null });
    setTimeout(() => {
      say(sess, "assistant", `Done: ${prompt.slice(0, 40)}`);
      publish({ ev: "tool", id: sess.id, kind: null, tool: null });
      publish({ ev: "session", id: sess.id, status: "idle" });
      broadcast({ ev: "turn", edge: "end", id: sess.id });
      broadcast({ ev: "changed", id: sess.id });
      broadcast({ ev: "suggest", id: sess.id, text: "Run the tests" });
    }, 1000);
  }
}

/** Commands of the plugin; null: the agent never answers (a drill of a hung request). */
function handle(socket: Socket, request: Record<string, unknown>): Record<string, unknown> | null {
  const cmd = String(request.cmd);
  const sess = typeof request.session === "string" ? sessions.get(request.session) : undefined;
  if (!cmd.startsWith("script.") && cmd !== "watch") inbox.push(request);
  if (muted.has(cmd)) {
    // Taken and never answered, as by an agent that hangs after it got the command.
    muted.delete(cmd);
    return null;
  }
  switch (cmd) {
    case "watch":
      watchers.add(socket);
      return {
        ok: true,
        sessions: [...sessions.values()].filter((s) => s.status !== "gone").map(view),
        asks: [...asks.values()],
        workers: [...workers.values()],
        reports: [...reports].map(([id, held]) => ({ id, workers: [...held.values()] })),
        usage: usageNow(),
      };
    case "launch": {
      // The caller may name the session (the hub does, so its files are in place before).
      counter += 1;
      const id = typeof request.id === "string" ? request.id : `ag-${counter}`;
      publish({
        ev: "session",
        id,
        cwd: request.cwd,
        title: String(request.prompt).slice(0, 40),
        status: "idle",
        model: request.model ?? "fast",
        effort: request.effort ?? null,
      });
      const created = sessions.get(id);
      if (created) {
        startTurn(
          created,
          String(request.prompt),
          "hub",
          request.attachments as Array<Record<string, unknown>> | undefined,
        );
      }
      return { ok: true, sessionId: id };
    }
    case "message":
      if (!sess || sess.status === "gone") return fail("not_live");
      if (sess.heldBy) return fail("busy", { reason: "held_by_ide" });
      startTurn(
        sess,
        String(request.text),
        "hub",
        request.attachments as Array<Record<string, unknown>> | undefined,
      );
      return { ok: true, messageId: `m-${sess.lines.length}` };
    case "interrupt":
      if (sess?.status !== "busy") return fail("not_working");
      publish({ ev: "tool", id: sess.id, kind: null, tool: null });
      publish({ ev: "session", id: sess.id, status: "idle" });
      broadcast({ ev: "turn", edge: "end", id: sess.id });
      return { ok: true };
    case "stop":
      if (!sess) return fail("not_found");
      publish({ ev: "session", id: sess.id, status: "gone" });
      return { ok: true };
    case "continue":
      if (!sess) return fail("not_found");
      // A session an IDE holds can be taken over while idle; otherwise only a gone one continues.
      if (request.takeOver && sess.heldBy && sess.status === "idle")
        publish({ ev: "session", id: sess.id, heldBy: null });
      else if (sess.status !== "gone") return fail("live");
      if (typeof request.model === "string")
        publish({ ev: "session", id: sess.id, model: request.model });
      if (typeof request.effort === "string")
        publish({ ev: "session", id: sess.id, effort: request.effort });
      publish({ ev: "session", id: sess.id, status: "idle" });
      startTurn(
        sess,
        String(request.text),
        "hub",
        request.attachments as Array<Record<string, unknown>> | undefined,
      );
      return { ok: true, sessionId: sess.id };
    case "set_model":
      if (!sess || sess.status === "gone") return fail("not_live");
      if (typeof request.model === "string")
        publish({ ev: "session", id: sess.id, model: request.model });
      if ("effort" in request)
        publish({ ev: "session", id: sess.id, effort: request.effort ?? null });
      return { ok: true, model: sess.model, effort: sess.effort };
    case "answer": {
      // A request the agent does not hold (answered at its terminal, or never asked) is unknown.
      const held = asks.get(String(request.key));
      // An answer for other content than the agent holds now (its `rev` moved on): not delivered.
      if (held && typeof held.rev === "string" && request.rev !== held.rev) {
        return { ok: true, known: true, stale: true };
      }
      const known = asks.delete(String(request.key));
      if (known) {
        broadcast({ ev: "ask_done", key: request.key, by: "hub", behavior: request.behavior });
      }
      return { ok: true, known };
    }
    case "detail": {
      const held = asks.get(String(request.key));
      // `mute` on the ask: the agent holds the request but never answers for its content.
      if (held?.mute) return null;
      if (!held || held.rev !== request.rev) return { ok: true };
      return { ok: true, ask: held };
    }
    case "worker_ask":
      if (!reports.get(String(request.session))?.has(String(request.workerId))) {
        return fail("not_found");
      }
      counter += 1;
      return { ok: true, messageId: `ask-${counter}` };
    case "worker_false_alarm": {
      const held = reports.get(String(request.session))?.get(String(request.workerId));
      if (held?.episodeId !== request.episodeId) return fail("not_found");
      publish({
        ev: "report",
        id: request.session,
        complete: false,
        workers: [{ ...held, falseAlarm: request.value }],
      });
      return { ok: true };
    }
    case "forget":
      sessions.delete(String(request.session));
      return { ok: true };
    case "history": {
      if (historyMode === "fail") return fail("unavailable");
      // This agent lists by folder: the project root, and the folders under it the hub names.
      const folders = [request.cwd, ...((request.folders as string[] | undefined) ?? [])];
      const rows = [...sessions.values()]
        .filter((s) => s.status === "gone" && folders.includes(s.cwd))
        .sort((a, b) => b.lastAt.localeCompare(a.lastAt));
      const start = Number(request.cursor ?? 0);
      const limit = Number(request.limit ?? 50);
      return {
        ok: true,
        rows: rows.slice(start, start + limit).map(view),
        next: start + limit < rows.length ? start + limit : null,
      };
    }
    case "lines": {
      if (!sess) return fail("not_found");
      return { ok: true, lines: sess.lines, live: sess.status !== "gone" };
    }
    case "models":
      return { ok: true, models: MODELS, default: "fast" };
    case "slash":
      return {
        ok: true,
        commands: [
          { name: "review", help: "Review the diff", hint: "[path]" },
          { name: "clear", help: "Clear the context", terminalOnly: true },
        ],
      };
    case "usage":
      return { ok: true, usage: usageNow() };
    case "context":
      if (!sess) return fail("not_found");
      return {
        ok: true,
        used: sess.lines.length * 1000,
        limit: 200_000,
        parts: [
          { id: "prompt", label: "System prompt", tokens: 3000 },
          { id: "chat", label: "Conversation", tokens: sess.lines.length * 1000 },
        ],
      };
    case "doctor":
      return { ok: true, version: "1.0.0", checks: [{ id: "binary", ok: true }] };
    // --- script commands (the e2e test) ---
    case "script.drop_ask":
      // The request ends at the agent without a word to the plugin.
      asks.delete(String(request.key));
      return { ok: true };
    case "script.emit":
      publish(request.event as Record<string, unknown>);
      return { ok: true };
    case "script.mute":
      muted.add(String(request.of));
      return { ok: true };
    case "script.history_mode":
      historyMode = request.mode === "fail" ? "fail" : "ok";
      return { ok: true };
    case "script.inbox":
      return { ok: true, inbox };
    case "script.reset":
      inbox.length = 0;
      return { ok: true };
    case "script.line": {
      const target = sessions.get(String(request.session));
      if (!target) return fail("not_found");
      say(target, request.role as Line["role"], String(request.text), {
        ...(request.tool ? { tool: request.tool as Line["tool"] } : {}),
        ...(request.ask ? { ask: request.ask as Line["ask"] } : {}),
        ...(typeof request.answer === "string" ? { answer: request.answer } : {}),
      });
      broadcast({ ev: "changed", id: target.id });
      return { ok: true };
    }
    default:
      return fail("unknown_cmd");
  }
}

function usageNow() {
  return {
    plan: "Pro",
    windows: [
      { name: "5 hours", usedPct: 40, resetsAt: new Date(Date.now() + 3_600_000).toISOString() },
      { name: "Week", usedPct: 85, resetsAt: new Date(Date.now() + 86_400_000).toISOString() },
    ],
  };
}

rmSync(socketPath, { force: true });
const server = createServer((socket) => {
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      const text = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      let request: Record<string, unknown>;
      try {
        request = JSON.parse(text) as Record<string, unknown>;
      } catch {
        continue;
      }
      const body = handle(socket, request);
      if (body) socket.write(reply(request.rid, body));
    }
  });
  socket.on("close", () => watchers.delete(socket));
  socket.on("error", () => watchers.delete(socket));
});
server.listen(socketPath, () => {
  process.stdout.write("ready\n");
});

if (args.includes("--exit-with-parent")) {
  process.stdin.on("end", () => process.exit(0));
  process.stdin.resume();
}
process.on("exit", () => rmSync(socketPath, { force: true }));
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => process.exit(0));
