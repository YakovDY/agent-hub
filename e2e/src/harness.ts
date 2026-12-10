/**
 * The stream-json harness (AD-36): it hosts `claude -p` sessions the way the IDE plugin does,
 * with the working directory under `<repo>/sandbox/e2e/` only and its own `--settings` file
 * (never `~/.claude/settings.json`). Session output stays in memory; nothing is written to disk.
 *
 * Permission prompts arrive over stdio (`--permission-prompt-tool stdio`) as
 * `{"type":"control_request","request_id","request":{"subtype":"can_use_tool","tool_name",
 * "input",…}}` and are answered with `{"type":"control_response","response":{"subtype":
 * "success","request_id","response":{"behavior":"allow","updatedInput"}}}` (verified on Claude
 * Code 2.1.333).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertUnderE2e, claudeBin, cleanClaudeEnv, E2E_ROOT } from "./support/paths.ts";

/**
 * Writes a harness settings file (e.g. `hookSettings(devHome)`) and returns its path. `name`
 * keeps concurrent checks from overwriting each other's file.
 */
export function writeHarnessSettings(
  settings: Record<string, unknown> = {},
  name = "settings",
): string {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error("settings name: lower-case words only");
  const dir = join(E2E_ROOT, ".harness");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${name}.json`);
  writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
  return path;
}

/** One `can_use_tool` control request as the harness saw it. */
export interface PermissionPrompt {
  requestId: string;
  toolName: string;
  input: Record<string, unknown>;
  /** The call's `tool_use_id` (E03: matched against the hub's request). */
  toolUseId: string | null;
  /** `permission_suggestions` as Claude Code sent them (E03); `[]` when absent. */
  suggestions: unknown[];
  /** The asking subagent's `agent_id`; null for the main agent. */
  agentId: string | null;
  /** The top-level key names of the raw `can_use_tool` request (names only; E03 doctor fixture). */
  requestKeys: string[];
  /** `Date.now()` when the request arrived. */
  at: number;
}

/** A `control_cancel_request` the CLI sent: it withdrew a pending `can_use_tool` (E03). */
export interface PermissionCancel {
  requestId: string;
  at: number;
}

/** What the harness answers to a permission prompt; `null` leaves it pending. */
export type PermissionAnswer =
  | { behavior: "allow"; updatedInput?: Record<string, unknown>; delayMs?: number }
  | { behavior: "deny"; message: string; delayMs?: number };

/**
 * Runaway guard for `--max-turns` (FB-35): no e2e prompt needs more agentic turns than this in
 * one session; a looping model stops here instead of spending the budget. A test with a
 * tighter shape passes `maxTurns`; `maxTurns: 0` leaves the CLI default.
 */
export const DEFAULT_MAX_TURNS = 30;

/** The usage line one `result` message adds to `AGENT_HUB_E2E_USAGE_FILE` (when set). */
export interface UsageLine {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  costUsd: number;
  numTurns: number;
}

/** Appends the usage of one stream-json `result` message to `AGENT_HUB_E2E_USAGE_FILE`. */
function recordUsage(message: Record<string, unknown>): void {
  const file = process.env.AGENT_HUB_E2E_USAGE_FILE;
  if (file === undefined || file === "") return;
  const usage = (message.usage ?? {}) as Record<string, unknown>;
  const num = (value: unknown) => (typeof value === "number" ? value : 0);
  const line: UsageLine = {
    inputTokens: num(usage.input_tokens),
    outputTokens: num(usage.output_tokens),
    cacheReadTokens: num(usage.cache_read_input_tokens),
    cacheCreationTokens: num(usage.cache_creation_input_tokens),
    costUsd: num(message.total_cost_usd),
    numTurns: num(message.num_turns),
  };
  try {
    appendFileSync(file, `${JSON.stringify(line)}\n`);
  } catch {
    // Measuring must never break a run.
  }
}

export interface HarnessOptions {
  /** `--max-turns` for the session; default `DEFAULT_MAX_TURNS`, `0` for no cap. */
  maxTurns?: number;
  /** Must be under `<repo>/sandbox/e2e/`. */
  cwd: string;
  settingsPath: string;
  sessionId?: string;
  /**
   * Resumes this session id (`--resume <id>`) instead of starting a new one with
   * `--session-id`; `sessionId` is ignored then.
   */
  resume?: string;
  /** Adds `--replay-user-messages`: the CLI echoes each user message it received on stdout. */
  replayUserMessages?: boolean;
  claudeBin?: string;
  /** Extra CLI arguments (e.g. `--include-hook-events`). */
  extraArgs?: string[];
  /** Decides each permission prompt; default: deny at once (nothing runs unasked). */
  onPermission?: (prompt: PermissionPrompt) => PermissionAnswer | null;
  /** Extra environment for the CLI (e.g. `MAX_THINKING_TOKENS`), over `process.env`. */
  env?: Record<string, string>;
}

/** A parsed stream-json line with the time it arrived. */
export interface StreamMessage {
  at: number;
  message: Record<string, unknown>;
}

export class HarnessSession {
  readonly sessionId: string;
  /** realpath of the session's working directory. */
  readonly cwd: string;
  readonly child: ChildProcess;
  readonly exited: Promise<number | null>;
  /** stream-json stdout lines, in memory only. */
  readonly lines: string[] = [];
  /** Parsed stdout messages in arrival order. */
  readonly messages: StreamMessage[] = [];
  /** Permission prompts received. */
  readonly prompts: PermissionPrompt[] = [];
  /** Prompts the CLI withdrew (a hook or another answerer decided first), in order. */
  readonly cancels: PermissionCancel[] = [];
  /** The text of every user message this harness wrote to the session, in order. */
  readonly sent: string[] = [];
  private readonly waiters = new Set<() => void>();
  private readonly onPermission: NonNullable<HarnessOptions["onPermission"]>;

  private constructor(
    sessionId: string,
    cwd: string,
    child: ChildProcess,
    onPermission: HarnessOptions["onPermission"],
  ) {
    this.sessionId = sessionId;
    this.cwd = cwd;
    this.child = child;
    this.onPermission =
      onPermission ?? (() => ({ behavior: "deny", message: "denied by the e2e harness" }));
    this.exited = new Promise((resolve) => child.once("exit", (code) => resolve(code)));
    let partial = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      const parts = (partial + chunk).split("\n");
      partial = parts.pop() ?? "";
      for (const line of parts) if (line.length > 0) this.onLine(line);
    });
    child.stderr?.resume();
    child.stdin?.on("error", () => {
      // The CLI exited first; nothing more to send.
    });
  }

  /**
   * Starts an idle session: `claude -p` in stream-json mode with stdin kept open. No message
   * is sent, so no model turn runs until `send` is called. With `resume`, the parked session
   * of that id is resumed under a new process.
   */
  static start(options: HarnessOptions): HarnessSession {
    const cwd = assertUnderE2e(options.cwd);
    const sessionId = options.resume ?? options.sessionId ?? randomUUID();
    const child = spawn(
      options.claudeBin ?? claudeBin(),
      [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--permission-prompt-tool",
        "stdio",
        "--permission-mode",
        "default",
        ...(options.resume === undefined ? ["--session-id", sessionId] : ["--resume", sessionId]),
        "--settings",
        options.settingsPath,
        ...(options.replayUserMessages ? ["--replay-user-messages"] : []),
        ...((options.maxTurns ?? DEFAULT_MAX_TURNS) > 0
          ? ["--max-turns", String(options.maxTurns ?? DEFAULT_MAX_TURNS)]
          : []),
        ...(options.extraArgs ?? []),
      ],
      { cwd, stdio: ["pipe", "pipe", "pipe"], env: { ...cleanClaudeEnv(), ...options.env } },
    );
    return new HarnessSession(sessionId, cwd, child, options.onPermission);
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get running(): boolean {
    return this.child.exitCode === null && this.child.signalCode === null;
  }

  /** Sends one stream-json user message (a model turn) and records its text in `sent`. */
  send(text: string): void {
    this.sent.push(text);
    this.write({ type: "user", message: { role: "user", content: text } });
  }

  /** Resolves with the first message (already received or later) matching `predicate`. */
  waitFor(
    predicate: (message: Record<string, unknown>) => boolean,
    ms: number,
    from = 0,
  ): Promise<StreamMessage> {
    const find = () => this.messages.slice(from).find((m) => predicate(m.message));
    const found = find();
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const check = () => {
        const hit = find();
        if (!hit) return;
        clearTimeout(timer);
        this.waiters.delete(check);
        resolve(hit);
      };
      const timer = setTimeout(() => {
        this.waiters.delete(check);
        reject(new Error(`no matching stream message within ${ms} ms`));
      }, ms);
      this.waiters.add(check);
    });
  }

  /** Waits for the next `result` message after the current position. */
  waitForResult(ms: number): Promise<StreamMessage> {
    return this.waitFor((m) => m.type === "result", ms, this.messages.length);
  }

  /** Closes stdin and waits for the exit; escalates to SIGTERM, then SIGKILL. */
  async close(ms = 5000): Promise<number | null> {
    if (!this.running) return this.child.exitCode;
    this.child.stdin?.end();
    if (await settlesWithin(this.exited, ms)) return this.exited;
    this.child.kill("SIGTERM");
    if (await settlesWithin(this.exited, 2000)) return this.exited;
    this.kill();
    return this.exited;
  }

  kill(): void {
    if (this.running) this.child.kill("SIGKILL");
  }

  private write(message: Record<string, unknown>): void {
    if (this.child.stdin?.writable) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private onLine(line: string): void {
    this.lines.push(line);
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    this.messages.push({ at: Date.now(), message });
    if (message.type === "result") recordUsage(message);
    if (message.type === "control_request") this.onControlRequest(message);
    if (message.type === "control_cancel_request") {
      this.cancels.push({ requestId: String(message.request_id ?? ""), at: Date.now() });
    }
    for (const waiter of [...this.waiters]) waiter();
  }

  private onControlRequest(message: Record<string, unknown>): void {
    const requestId = String(message.request_id ?? "");
    const request = (message.request ?? {}) as Record<string, unknown>;
    if (request.subtype !== "can_use_tool") return;
    const prompt: PermissionPrompt = {
      requestId,
      toolName: String(request.tool_name ?? ""),
      input: (request.input ?? {}) as Record<string, unknown>,
      toolUseId: typeof request.tool_use_id === "string" ? request.tool_use_id : null,
      suggestions: Array.isArray(request.permission_suggestions)
        ? (request.permission_suggestions as unknown[])
        : [],
      agentId: typeof request.agent_id === "string" ? request.agent_id : null,
      requestKeys: Object.keys(request).sort(),
      at: Date.now(),
    };
    this.prompts.push(prompt);
    const answer = this.onPermission(prompt);
    if (answer !== null) this.answer(prompt, answer);
  }

  /** Answers a permission prompt (after `answer.delayMs`); for prompts left pending. */
  answer(prompt: PermissionPrompt, answer: PermissionAnswer): void {
    const response =
      answer.behavior === "allow"
        ? { behavior: "allow", updatedInput: answer.updatedInput ?? prompt.input }
        : { behavior: "deny", message: answer.message };
    setTimeout(() => {
      this.write({
        type: "control_response",
        response: { subtype: "success", request_id: prompt.requestId, response },
      });
    }, answer.delayMs ?? 0);
  }
}

async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([promise.then(() => true as const), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
