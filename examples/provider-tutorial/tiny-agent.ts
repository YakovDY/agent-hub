/**
 * "Tiny Agent": an invented agent for the plugin guide (docs/plugins). It stands where your real
 * agent goes: its CLI, its server or its SDK. It never calls a model. A word in the prompt makes it
 * do something worth showing in a hub:
 *
 *   "permission"  asks before it runs a command
 *   "question"    asks you to choose
 *   "helper"      starts a helper (a subagent) for a moment
 *   anything else answers after a short time
 *
 * It lives in the plugin's memory, so its sessions are gone when the plugin stops. A real agent
 * keeps them on disk.
 */
export interface TinyLine {
  n: number;
  role: "user" | "assistant";
  text: string;
  at: string;
  /** The hub sent this line; otherwise it was typed somewhere else. */
  fromHub: boolean;
}

export interface TinySession {
  id: string;
  cwd: string;
  title: string;
  status: "busy" | "blocked" | "idle" | "closed";
  model: string;
  lines: TinyLine[];
  startedAt: string;
  lastAt: string;
}

export interface TinyAsk {
  key: string;
  sessionId: string;
  type: "permission" | "question";
  tool: string;
  text: string;
  choices: string[];
}

export type TinyEvent =
  | { type: "session"; session: TinySession }
  | { type: "turn"; sessionId: string; edge: "start" | "end"; prompt?: string }
  | { type: "tool"; sessionId: string; tool: string | null }
  | { type: "line"; sessionId: string }
  | { type: "ask"; ask: TinyAsk }
  | { type: "ask_dropped"; key: string }
  | { type: "helper"; sessionId: string; helperId: string; running: boolean };

export const TINY_MODELS = [
  { id: "small", name: "Tiny Small" },
  { id: "large", name: "Tiny Large" },
];

const now = () => new Date().toISOString();

export class TinyAgent {
  onEvent: (event: TinyEvent) => void = () => {};
  turns = 0;
  private readonly replyMs: number;
  private readonly sessions = new Map<string, TinySession>();
  private readonly asks = new Map<string, TinyAsk>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private counter = 0;

  constructor(replyMs: number) {
    this.replyMs = replyMs;
  }

  list(): TinySession[] {
    return [...this.sessions.values()];
  }

  get(id: string): TinySession | undefined {
    return this.sessions.get(id);
  }

  openAsks(): TinyAsk[] {
    return [...this.asks.values()];
  }

  /** Opens a session; the first turn starts with `send`. */
  open(cwd: string, title: string, model: string): TinySession {
    this.counter += 1;
    const session: TinySession = {
      id: `tiny-${Date.now().toString(36)}-${this.counter}`,
      cwd,
      title,
      status: "idle",
      model,
      lines: [],
      startedAt: now(),
      lastAt: now(),
    };
    this.sessions.set(session.id, session);
    this.changed(session);
    return session;
  }

  send(id: string, text: string, fromHub: boolean): number {
    const session = this.must(id);
    session.status = "busy";
    this.turns += 1;
    const n = this.say(session, "user", text, fromHub);
    this.changed(session);
    this.onEvent({ type: "turn", sessionId: id, edge: "start", prompt: text });
    if (/permission/i.test(text)) this.ask(session, "permission");
    else if (/question/i.test(text)) this.ask(session, "question");
    else if (/helper/i.test(text)) this.runHelper(session);
    else this.later(session, () => this.finish(session, `You said: ${text}`));
    return n;
  }

  /** The decision for a request; false when the agent no longer holds it. */
  answer(key: string, reply: string | null): boolean {
    const ask = this.asks.get(key);
    if (!ask) return false;
    this.asks.delete(key);
    const session = this.must(ask.sessionId);
    session.status = "busy";
    this.changed(session);
    this.later(session, () =>
      this.finish(session, reply === null ? "I did not do it." : `Done (${reply}).`),
    );
    return true;
  }

  setModel(id: string, model: string): void {
    const session = this.must(id);
    session.model = model;
    this.changed(session);
  }

  interrupt(id: string): void {
    const session = this.must(id);
    this.calm(session);
    session.status = "idle";
    this.changed(session);
    this.onEvent({ type: "turn", sessionId: id, edge: "end" });
  }

  close(id: string): void {
    const session = this.must(id);
    this.calm(session);
    session.status = "closed";
    this.changed(session);
  }

  shutdown(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private must(id: string): TinySession {
    const session = this.sessions.get(id);
    if (!session) throw new Error("unknown session");
    return session;
  }

  private changed(session: TinySession): void {
    session.lastAt = now();
    this.onEvent({ type: "session", session });
  }

  private say(session: TinySession, role: TinyLine["role"], text: string, fromHub = false): number {
    const n = session.lines.length + 1;
    session.lines.push({ n, role, text, at: now(), fromHub });
    this.onEvent({ type: "line", sessionId: session.id });
    return n;
  }

  private later(session: TinySession, work: () => void): void {
    clearTimeout(this.timers.get(session.id));
    this.timers.set(session.id, setTimeout(work, this.replyMs));
  }

  private finish(session: TinySession, text: string): void {
    this.say(session, "assistant", text);
    session.status = "idle";
    this.changed(session);
    this.onEvent({ type: "turn", sessionId: session.id, edge: "end" });
  }

  private ask(session: TinySession, type: TinyAsk["type"]): void {
    this.counter += 1;
    const ask: TinyAsk = {
      key: `ask-${Date.now().toString(36)}-${this.counter}`,
      sessionId: session.id,
      type,
      tool: type === "permission" ? "shell" : "ask_user",
      text: type === "permission" ? "ls -la" : "Which colour do you want?",
      choices: type === "permission" ? [] : ["Green", "Blue"],
    };
    this.asks.set(ask.key, ask);
    session.status = "blocked";
    this.changed(session);
    this.onEvent({ type: "ask", ask });
  }

  private runHelper(session: TinySession): void {
    this.counter += 1;
    const helper = { type: "helper" as const, sessionId: session.id, helperId: `h${this.counter}` };
    this.onEvent({ type: "tool", sessionId: session.id, tool: "helper" });
    this.onEvent({ ...helper, running: true });
    this.later(session, () => {
      this.onEvent({ ...helper, running: false });
      this.onEvent({ type: "tool", sessionId: session.id, tool: null });
      this.finish(session, "My helper has finished.");
    });
  }

  /** Stops the running work and drops the requests of a session. */
  private calm(session: TinySession): void {
    clearTimeout(this.timers.get(session.id));
    this.timers.delete(session.id);
    for (const ask of this.asks.values()) {
      if (ask.sessionId !== session.id) continue;
      this.asks.delete(ask.key);
      this.onEvent({ type: "ask_dropped", key: ask.key });
    }
  }
}
