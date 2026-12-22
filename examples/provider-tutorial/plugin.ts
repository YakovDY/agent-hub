/**
 * The plugin of the step-by-step guide (docs/plugins): it connects the invented Tiny Agent
 * (`tiny-agent.ts`) to the hub. The chapter numbers below are the guide's. Everything it can do is
 * named in `capabilities`; what is not named there, the hub does not show.
 *
 * `examples/provider-reference/plugin.ts` shows every capability of the protocol; this one shows the
 * usual ones with as little code as possible.
 */
import { createHash } from "node:crypto";
import type { ConversationItem, ConversationPage } from "@agent-hub/contract";
import {
  defineProvider,
  type EventData,
  type EventName,
  type OpArgs,
  type ProviderContext,
  ProviderError,
} from "@agent-hub/contract/provider/v2";
import {
  TINY_MODELS,
  TinyAgent,
  type TinyAsk,
  type TinyEvent,
  type TinySession,
} from "./tiny-agent.ts";

// --- state of this plugin ----------------------------------------------------------------------

let agent = new TinyAgent(1500);
let hub: ProviderContext | null = null;
/** A wrong option is remembered here and reported by `start`. */
let optionProblem: string | null = null;
/** Sessions the hub started or continued. */
const hubSessions = new Set<string>();
/** Sessions a person has open in the hub right now. */
const watched = new Set<string>();

function emit<E extends EventName>(name: E, data: EventData<E>): void {
  hub?.emit(name, data);
}

const modelOf = (id: string) => ({
  value: id,
  displayName: TINY_MODELS.find((model) => model.id === id)?.name ?? id,
});

// --- chapter 3: sessions -----------------------------------------------------------------------

const STATE = { busy: "working", blocked: "waiting", idle: "idle", closed: "asleep" } as const;

/** What the hub may do with this session at this moment. */
function steerOf(session: TinySession) {
  const live = session.status !== "closed";
  return {
    message: live,
    interrupt: session.status === "busy" || session.status === "blocked",
    stop: live,
    continue: !live,
    model: live,
    reason: live ? null : "not_live",
  };
}

/** The hub has words for `permission_prompt` and `question`; any other value is shown as it is. */
function waitingFor(session: TinySession): string | null {
  if (session.status !== "blocked") return null;
  const ask = agent.openAsks().find((candidate) => candidate.sessionId === session.id);
  return ask?.type === "question" ? "question" : "permission_prompt";
}

/** Sends the whole session. Sending it twice does no harm, so there is no "what changed" logic. */
function publish(session: TinySession): void {
  emit("session.upsert", {
    sessionId: session.id,
    cwd: session.cwd,
    title: session.title,
    state: STATE[session.status],
    waitingFor: waitingFor(session),
    live: session.status !== "closed",
    origin: hubSessions.has(session.id) ? "hub" : "cli",
    model: modelOf(session.model),
    startedAt: session.startedAt,
    steer: steerOf(session),
  });
}

// --- chapter 6: permission requests and questions ----------------------------------------------

function openRequest(ask: TinyAsk): void {
  emit("attention.open", {
    key: ask.key,
    sessionId: ask.sessionId,
    kind: ask.type,
    toolName: ask.tool,
    answerable: true,
    detail: {
      inputText: ask.type === "permission" ? ask.text : "",
      suggestions: [],
      questions:
        ask.type === "question"
          ? [
              {
                question: ask.text,
                header: "Colour",
                multiSelect: false,
                options: ask.choices.map((label) => ({ label, description: null })),
              },
            ]
          : [],
    },
  });
}

// --- the heart of a plugin: agent events become hub events -------------------------------------

function onAgentEvent(event: TinyEvent): void {
  switch (event.type) {
    case "session":
      publish(event.session);
      break;
    case "tool":
      emit("session.upsert", {
        sessionId: event.sessionId,
        activity: event.tool ? { kind: "running", tool: event.tool } : null,
      });
      break;
    case "turn":
      if (event.edge === "end") {
        emit("turn.ended", { sessionId: event.sessionId, at: new Date().toISOString() });
        emit("usage.updated", usage());
        emit("storage.put", { key: "turns", value: agent.turns });
        break;
      }
      emit("turn.started", {
        sessionId: event.sessionId,
        at: new Date().toISOString(),
        // Only a hash of the prompt leaves the plugin, never its text.
        promptHash: createHash("sha256")
          .update(event.prompt ?? "", "utf8")
          .digest("hex"),
      });
      break;
    case "line":
      if (watched.has(event.sessionId)) {
        emit("conversation.changed", { sessionId: event.sessionId });
      }
      break;
    case "ask":
      openRequest(event.ask);
      break;
    case "ask_dropped":
      emit("attention.resolved", { key: event.key, by: "gone" });
      break;
    case "helper": // chapter 7
      emit("subagent.upsert", {
        sessionId: event.sessionId,
        agentId: event.helperId,
        agentType: "helper",
        shape: "foreground",
        state: event.running ? "running" : "finished",
      });
      break;
  }
}

/** The whole picture: sessions first, then the requests that belong to them. */
function resync(): void {
  for (const session of agent.list()) publish(session);
  for (const ask of agent.openAsks()) openRequest(ask);
  emit("usage.updated", usage());
}

// --- chapter 4: the conversation ---------------------------------------------------------------

function itemsOf(session: TinySession): ConversationItem[] {
  return session.lines.map((line) => ({
    // The same line must have the same id in every read.
    itemId: String(line.n),
    kind: line.role === "user" ? "user_text" : "assistant_text",
    at: line.at,
    agentId: null,
    parentToolUseId: null,
    cut: false,
    text: line.text,
    ...(line.role === "user" ? { origin: line.fromHub ? "hub" : "elsewhere" } : {}),
  }));
}

/** One page: the newest, the one `before` an item, or everything `after` an item. */
function pageOf(session: TinySession, args: OpArgs<"conversation.page">): ConversationPage {
  const all = itemsOf(session);
  const position = (id: string) => all.findIndex((item) => item.itemId === id);
  let from = Math.max(0, all.length - args.limit);
  let to = all.length;
  let reset = false;
  if (args.after !== undefined) {
    const start = position(args.after) + 1;
    // The item is gone, or more came after it than one page holds: the hub must load again.
    reset = start === 0 || all.length - start > args.limit;
    if (!reset) from = start;
  } else if (args.before !== undefined && position(args.before) >= 0) {
    to = position(args.before);
    from = Math.max(0, to - args.limit);
  }
  return {
    sessionId: session.id,
    agentId: null,
    items: all.slice(from, to),
    olderCursor: from > 0 ? (all[from]?.itemId ?? null) : null,
    headItemId: all.at(-1)?.itemId ?? null,
    live: session.status !== "closed",
    truncated: false,
    ...(reset ? { reset: true } : {}),
  };
}

// --- chapter 8: usage --------------------------------------------------------------------------

const TURNS_PER_DAY = 50;

function usage(): EventData<"usage.updated"> {
  const usedPct = Math.min(100, Math.round((agent.turns / TURNS_PER_DAY) * 100));
  const tone = usedPct >= 90 ? "critical" : usedPct >= 75 ? "warn" : "ok";
  return {
    // `valuePct` is what is LEFT; `usedPct` is what is used.
    indicator: { valuePct: 100 - usedPct, label: "day", tone },
    panel: {
      title: "Tiny Agent usage",
      sections: [{ rows: [{ kind: "bar", label: "Turns today", usedPct, tone }] }],
    },
    fetchedAt: new Date().toISOString(),
    refreshable: true,
  };
}

// --- helpers for the operations ----------------------------------------------------------------

function known(sessionId: string): TinySession {
  const session = agent.get(sessionId);
  if (!session) throw new ProviderError("session_not_found");
  return session;
}

function live(sessionId: string): TinySession {
  const session = known(sessionId);
  if (session.status === "closed") throw new ProviderError("not_live");
  return session;
}

function send(session: TinySession, text: string) {
  const n = agent.send(session.id, text, true);
  return { delivery: "tiny-agent", messageId: String(n) };
}

// --- the plugin --------------------------------------------------------------------------------

export default defineProvider({
  manifest: {
    id: "tiny",
    name: "Tiny Agent",
    version: "0.1.0",
    api: 2,
    agent: { name: "tiny-agent", supported: ">=1.0.0" },
    capabilities: {
      sessions: true,
      conversation: { live: true },
      message: true,
      interrupt: true,
      stop: true,
      continue: true,
      history: true,
      attention: { permission: true, question: true },
      subagents: { watchdog: { signs: ["event"] } },
      usage: true,
      models: { switchRunning: true },
      launch: true,
    },
    texts: {
      "opt.greeting": { en: "Greeting" },
      "opt.greeting.none": { en: "None" },
      "opt.greeting.polite": { en: "Polite" },
    },
    options: {
      type: "object",
      properties: { replyMs: { type: "number", description: "Delay of an answer, ms" } },
    },
  },

  notes: {
    welcome: ({ options }, ctx) => {
      hub = ctx;
      const replyMs = options.replyMs ?? 1500;
      optionProblem =
        typeof replyMs === "number" && replyMs >= 0 && replyMs <= 60_000 ? null : "replyMs";
      agent = new TinyAgent(optionProblem ? 1500 : (replyMs as number));
      agent.onEvent = onAgentEvent;
      resync();
    },
    "projects.set": () => {},
    "conversation.watch": ({ sessionId, on }) => {
      if (on) watched.add(sessionId);
      else watched.delete(sessionId);
    },
    "session.forget": ({ sessionId }) => {
      hubSessions.delete(sessionId);
    },
  },

  ops: {
    start: () => {
      if (optionProblem) throw new ProviderError("bad_request", `bad option ${optionProblem}`);
      return {};
    },
    stop: () => {
      agent.shutdown();
      return {};
    },
    // The computer woke up: say again what is true now.
    reconcile: () => {
      resync();
      return { poll: "ok" };
    },

    // Chapter 4
    "conversation.page": (args) => pageOf(known(args.sessionId), args),

    // Chapter 5
    "session.message": ({ sessionId, text }) => {
      const session = live(sessionId);
      if (session.status !== "idle") {
        throw new ProviderError("busy", "still working", { details: { reason: "turn_running" } });
      }
      return send(session, text);
    },
    "session.interrupt": ({ sessionId }) => {
      const session = live(sessionId);
      if (session.status === "idle") throw new ProviderError("not_working");
      agent.interrupt(sessionId);
      return { delivery: "tiny-agent" };
    },
    "session.stop": ({ sessionId }) => {
      live(sessionId);
      agent.close(sessionId);
      return {};
    },

    // Chapter 6
    "attention.answer": ({ key, behavior, answers }) => {
      const reply =
        behavior === "deny" ? null : Object.values(answers ?? {}).join(", ") || "allowed";
      if (!agent.answer(key, reply)) {
        return { gone: { code: "not_holding", resolvedBy: "elsewhere" } };
      }
      return {};
    },

    // Chapter 8
    "usage.refresh": () => usage(),
    "models.list": () => ({
      source: "listing",
      fetchedAt: new Date().toISOString(),
      models: TINY_MODELS.map((model) => ({
        value: model.id,
        displayName: model.name,
        isDefault: model.id === "small",
        effortLevels: [],
      })),
      defaultEffort: null,
    }),
    "session.setModel": ({ sessionId, model }) => {
      const session = live(sessionId);
      // `null` means "back to the default", `undefined` means "leave it".
      if (model !== undefined) agent.setModel(sessionId, model ?? "small");
      return { model: modelOf(session.model) };
    },

    // Chapter 9
    "launch.describe": () => ({
      available: true,
      options: [
        {
          id: "greeting",
          kind: "choice",
          labelCode: "opt.greeting",
          choices: [
            { value: "none", labelCode: "opt.greeting.none" },
            { value: "polite", labelCode: "opt.greeting.polite" },
          ],
          default: "none",
        },
      ],
    }),
    "session.launch": ({ projectRoot, prompt, title, model, options }) => {
      const greeting = options.greeting === "polite" ? "Dear " : "";
      const name = title ?? prompt.slice(0, 60);
      const session = agent.open(projectRoot, `${greeting}${name}`, model ?? "small");
      hubSessions.add(session.id);
      publish(session);
      send(session, prompt);
      return { sessionId: session.id };
    },
    "session.continue": ({ sessionId, text, model }) => {
      const session = known(sessionId);
      if (session.status !== "closed") throw new ProviderError("live");
      hubSessions.add(sessionId);
      if (model) agent.setModel(sessionId, model);
      send(session, text);
      return { sessionId };
    },
    "history.list": ({ projectRoot, limit }) => ({
      items: agent
        .list()
        .filter((session) => session.status === "closed" && session.cwd === projectRoot)
        .sort((a, b) => b.lastAt.localeCompare(a.lastAt))
        .slice(0, limit)
        .map((session) => ({
          sessionId: session.id,
          cwd: session.cwd,
          title: session.title,
          state: "asleep",
          lastActivityAt: session.lastAt,
          createdAt: session.startedAt,
          gitBranch: null,
        })),
      nextCursor: null,
    }),
  },
});
