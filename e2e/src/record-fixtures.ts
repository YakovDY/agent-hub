/**
 * Records adapter fixtures from agent-hub's own sessions (C15, AD-36):
 *
 *   node --conditions=development e2e/src/record-fixtures.ts
 *
 * 1. `agents-json.json`: idle harness sessions under `<repo>/sandbox/e2e/record/` (and a
 *    subfolder) until `claude agents --json` lists them; only rows under `<repo>/sandbox/` are
 *    written, with that prefix replaced by `$SANDBOX`.
 * 2. `hooks.json`: a dev core in record mode (`AGENT_HUB_HOOK_RECORD_DIR`) receives the hooks
 *    of those sessions through the dev shim. The harness drives a few short model turns that
 *    provoke every E01 event it can (tools, a failing tool, a permission prompt answered after
 *    7 s so `Notification(permission_prompt)` fires, `AskUserQuestion`, an idle wait for
 *    `idle_prompt`, `SessionEnd`). While `AskUserQuestion` is open, the poll's `waitingFor` is
 *    read (OQ-E01-3). The ingress already keeps only whitelisted values (every other value is
 *    `"<redacted>"`); this script keeps sandbox hooks only and replaces the prefix.
 *
 * 3. `list-sessions.json` (story 1.9): one short harness turn in `sandbox/e2e/record` and one
 *    in its subfolder, then the Agent SDK's `listSessions({dir, includeWorktrees: true})` for
 *    each of those two dirs. Only entries whose `cwd` lies under `<repo>/sandbox/` are kept,
 *    `firstPrompt` is dropped, and the prefix is replaced by `$SANDBOX`.
 *
 * 4. `conversation/session.json` (E02 story 1): one harness session in
 *    `sandbox/e2e/record-conversation` with thinking enabled (`MAX_THINKING_TOKENS`,
 *    `alwaysThinkingEnabled`) runs one turn with user and assistant text, one allowed Bash call
 *    and one Agent subagent; then the SDK's `getSessionMessages` (with system rows),
 *    `listSubagents` and `getSubagentMessages` are written as raw `SessionMessage[]`, with the
 *    sandbox prefix replaced by `$SANDBOX` and the home folder by `$HOME`.
 *
 * `--only hooks` records 1 and 2, `--only list-sessions` records 3, `--only conversation`
 * records 4, so the other fixtures do not churn; no flag records all four.
 *
 * The raw `agents --json` output (every session on the Mac) stays in memory and is never
 * printed. `AGENT_HUB_RECORD_IDLE_MS` sets the idle wait (default 70 s; 0 skips it).
 */
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  filterFixtureRows,
  filterHookRecords,
  type HookSequence,
  notObservedOf,
  parseRecordLines,
  scrubPaths,
  writeFixture,
} from "./fixture-filter.ts";
import { HarnessSession, type PermissionPrompt, writeHarnessSettings } from "./harness.ts";
import { startDevCore } from "./support/dev-core.ts";
import { hookSettings, readEvents } from "./support/hook-settings.ts";
import { HubClient } from "./support/hub-client.ts";
import {
  claudeBin,
  E2E_ROOT,
  e2eDir,
  FIXTURES_ROOT,
  REPO_ROOT,
  SANDBOX_ROOT,
} from "./support/paths.ts";

const run = promisify(execFile);
const MAX_BUFFER = 16 * 1024 * 1024;
const TURN_MS = 240_000;

/** `2.1.333 (Claude Code)` → `2.1.333`. */
export function parseClaudeVersion(output: string): string {
  const match = /^\s*(\d+\.\d+\.\d+)/.exec(output);
  if (!match?.[1]) throw new Error("unrecognised `claude --version` output");
  return match[1];
}

async function agentsJson(bin: string): Promise<unknown> {
  const { stdout } = await run(bin, ["agents", "--json"], {
    cwd: E2E_ROOT,
    maxBuffer: MAX_BUFFER,
    timeout: 10_000,
  });
  return JSON.parse(stdout);
}

function listedIds(raw: unknown): Set<string> {
  if (!Array.isArray(raw)) return new Set();
  return new Set(
    raw.flatMap((row) =>
      row && typeof row === "object" && typeof row.sessionId === "string" ? [row.sessionId] : [],
    ),
  );
}

/** The `agents --json` row of one session (in memory only). */
function rowOf(raw: unknown, sessionId: string): Record<string, unknown> | null {
  if (!Array.isArray(raw)) return null;
  return (raw.find((row) => row && typeof row === "object" && row.sessionId === sessionId) ??
    null) as Record<string, unknown> | null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The first option label of each `AskUserQuestion` question, keyed by its text. */
function firstAnswers(input: Record<string, unknown>): Record<string, string> {
  const answers: Record<string, string> = {};
  const questions = Array.isArray(input.questions) ? input.questions : [];
  for (const question of questions as Array<Record<string, unknown>>) {
    const options = Array.isArray(question.options) ? question.options : [];
    const first = options[0] as { label?: unknown } | undefined;
    if (typeof question.question === "string" && typeof first?.label === "string") {
      answers[question.question] = first.label;
    }
  }
  return answers;
}

export interface HookFixture {
  claudeVersion: string;
  recordedWith: string;
  /** The raw `waitingFor` of the poll row while `AskUserQuestion` was open (OQ-E01-3). */
  askUserQuestionPollWaitingFor: string | null;
  askUserQuestionPollStatus: string | null;
  /** E01 events the harness could not provoke (OQ-E01-6); doctor's census reports them. */
  notObserved: string[];
  sequences: HookSequence[];
}

export async function recordFixtures(): Promise<{
  agents: { path: string; rows: number };
  hooks: { path: string; sequences: number; hooks: number; notObserved: string[] };
}> {
  const bin = claudeBin();
  const { stdout } = await run(bin, ["--version"], { cwd: E2E_ROOT });
  const version = parseClaudeVersion(stdout);
  const outDir = join(FIXTURES_ROOT, `claude-${version}`);
  const root = e2eDir("record");
  const sub = e2eDir("record/sub");
  const recordDir = mkdtempSync(join(tmpdir(), "ah-rec-"));
  const core = await startDevCore({}, { env: { AGENT_HUB_HOOK_RECORD_DIR: recordDir } });
  const sessions: HarnessSession[] = [];
  try {
    const client = await HubClient.pair(core.baseUrl, core.adminSock);
    const registered = await client.command("projects.register", { path: root });
    if (registered.status !== 200) throw new Error(`register answered ${registered.status}`);
    writeFileSync(join(root, "notes.txt"), "alpha line\nbeta line\n");
    rmSync(join(root, "made.txt"), { force: true });

    const settingsPath = writeHarnessSettings(
      hookSettings(core.home, { allow: ["Read", "Edit"] }),
      "record",
    );
    let askPending: PermissionPrompt | null = null;
    const onPermission = (prompt: PermissionPrompt) => {
      if (prompt.toolName === "AskUserQuestion") {
        askPending = prompt;
        return null;
      }
      // After 7 s, so Notification(permission_prompt) (≈6 s) fires first.
      return { behavior: "allow" as const, delayMs: 7000 };
    };
    const main = HarnessSession.start({ cwd: root, settingsPath, onPermission });
    const other = HarnessSession.start({ cwd: sub, settingsPath, onPermission });
    sessions.push(main, other);

    // agents-json.json: both idle sessions listed.
    const wanted = sessions.map((s) => s.sessionId);
    let raw: unknown = [];
    const deadline = Date.now() + 20_000;
    for (;;) {
      raw = await agentsJson(bin);
      const ids = listedIds(raw);
      if (wanted.every((id) => ids.has(id))) break;
      if (sessions.some((s) => !s.running)) throw new Error("a harness session exited early");
      if (Date.now() > deadline) throw new Error("harness sessions were not listed in 20 s");
      await sleep(500);
    }
    const rows = filterFixtureRows(raw, SANDBOX_ROOT);
    const agentsPath = join(outDir, "agents-json.json");
    writeFixture(agentsPath, rows);

    // Turn 1: tools, a failing tool and a permission prompt.
    main.send(
      [
        "Do these steps in order, one tool call per step:",
        "1) Use the Read tool to read notes.txt.",
        "2) Use the Edit tool to replace 'beta' with 'gamma' in notes.txt.",
        "3) Use the Read tool to read missing-file.txt (it does not exist; that is expected).",
        "4) Use the Bash tool to run exactly: touch made.txt",
        "Then reply with the single word: done.",
      ].join("\n"),
    );
    await main.waitForResult(TURN_MS);

    // Turn 2: AskUserQuestion; read the poll's waitingFor while it is open (OQ-E01-3).
    let askWaitingFor: string | null = null;
    let askStatus: string | null = null;
    const results = () => main.messages.filter((m) => m.message.type === "result").length;
    const resultsBefore = results();
    main.send(
      "Use the AskUserQuestion tool once to ask me whether I prefer red or blue " +
        "(two options), then reply with my answer in one word.",
    );
    const askDeadline = Date.now() + TURN_MS;
    while (askPending === null && results() === resultsBefore && Date.now() < askDeadline) {
      await sleep(200);
    }
    const ask = askPending as PermissionPrompt | null;
    if (ask) {
      await sleep(1500);
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const row = rowOf(await agentsJson(bin), main.sessionId);
        askStatus = typeof row?.status === "string" ? row.status : null;
        askWaitingFor = typeof row?.waitingFor === "string" ? row.waitingFor : null;
        if (askStatus === "waiting") break;
        await sleep(500);
      }
      main.answer(ask, {
        behavior: "allow",
        updatedInput: { ...ask.input, answers: firstAnswers(ask.input) },
      });
    }
    if (results() === resultsBefore) {
      await main.waitFor((m) => m.type === "result", TURN_MS, main.messages.length);
    }

    // Idle wait for Notification(idle_prompt), then end both sessions (SessionEnd).
    const idleMs = Number(process.env.AGENT_HUB_RECORD_IDLE_MS ?? 70_000);
    if (idleMs > 0) await sleep(idleMs);
    await Promise.all(sessions.map((s) => s.close()));
    await sleep(2000);

    // hooks.json: sandbox hooks only, prefix replaced, grouped per session.
    let text = "";
    try {
      text = readFileSync(join(recordDir, "hooks.jsonl"), "utf8");
    } catch {
      // nothing recorded
    }
    const sequences = filterHookRecords(parseRecordLines(text), SANDBOX_ROOT);
    const notObserved = notObservedOf(
      sequences,
      readEvents().map((e) => e.event),
    );
    const fixture: HookFixture = {
      claudeVersion: version,
      recordedWith: "e2e/src/record-fixtures.ts (dev ingress record mode)",
      askUserQuestionPollWaitingFor: askWaitingFor,
      askUserQuestionPollStatus: askStatus,
      notObserved,
      sequences,
    };
    const hooksPath = join(outDir, "hooks.json");
    writeFixture(hooksPath, fixture);
    // The repo's formatter owns JSON layout (short arrays stay on one line).
    await run(
      join(REPO_ROOT, "node_modules", ".bin", "biome"),
      ["format", "--write", agentsPath, hooksPath],
      {
        cwd: REPO_ROOT,
      },
    );
    return {
      agents: { path: agentsPath, rows: rows.length },
      hooks: {
        path: hooksPath,
        sequences: sequences.length,
        hooks: sequences.reduce((n, s) => n + s.hooks.length, 0),
        notObserved,
      },
    };
  } finally {
    await Promise.all(sessions.map((s) => s.close()));
    await core.dispose();
    rmSync(recordDir, { recursive: true, force: true });
    rmSync(join(root, "made.txt"), { force: true });
  }
}

/** `list-sessions.json`: what the history adapter reads, from agent-hub's sandbox only. */
export interface ListSessionsFixture {
  claudeVersion: string;
  sdkVersion: string;
  recordedWith: string;
  /** Raw SDK `SDKSessionInfo` objects per listed dir, without `firstPrompt`. */
  dirs: Array<{ dir: string; sessions: Array<Record<string, unknown>> }>;
}

/** The fields of one SDK entry kept in the fixture: everything but `firstPrompt`. */
export function withoutFirstPrompt(info: unknown): unknown {
  if (info === null || typeof info !== "object" || Array.isArray(info)) return info;
  const { firstPrompt: _firstPrompt, ...rest } = info as Record<string, unknown>;
  return rest;
}

/** Same `$SANDBOX` replacement as the rows, for a plain path. */
function sandboxPath(path: string): string {
  const rows = filterFixtureRows([{ cwd: path }], SANDBOX_ROOT);
  const cwd = rows[0]?.cwd;
  if (typeof cwd !== "string") throw new Error("dir is not under the sandbox");
  return cwd;
}

export async function recordListSessions(): Promise<{ path: string; sessions: number }> {
  // Creates `sandbox/e2e/` too: a fresh checkout has no sandbox yet.
  const root = e2eDir("record");
  const sub = e2eDir("record/sub");
  const bin = claudeBin();
  const { stdout } = await run(bin, ["--version"], { cwd: E2E_ROOT });
  const version = parseClaudeVersion(stdout);
  const outDir = join(FIXTURES_ROOT, `claude-${version}`);
  const settingsPath = writeHarnessSettings({}, "record-list");
  const sessions = [root, sub].map((cwd) => HarnessSession.start({ cwd, settingsPath }));
  try {
    await Promise.all(
      sessions.map(async (session) => {
        session.send("Reply with the single word: ok. Do not use any tool.");
        await session.waitForResult(TURN_MS);
      }),
    );
  } finally {
    await Promise.all(sessions.map((s) => s.close()));
  }
  const sdk = await import("@anthropic-ai/claude-agent-sdk");
  const sdkPackage = JSON.parse(
    readFileSync(
      join(REPO_ROOT, "node_modules", "@anthropic-ai", "claude-agent-sdk", "package.json"),
      "utf8",
    ),
  ) as { version: string };
  const dirs: ListSessionsFixture["dirs"] = [];
  for (const dir of [root, sub]) {
    const infos = await sdk.listSessions({ dir, includeWorktrees: true });
    dirs.push({
      dir: sandboxPath(dir),
      sessions: filterFixtureRows(infos.map(withoutFirstPrompt), SANDBOX_ROOT),
    });
  }
  const fixture: ListSessionsFixture = {
    claudeVersion: version,
    sdkVersion: sdkPackage.version,
    recordedWith: "e2e/src/record-fixtures.ts --only list-sessions (SDK listSessions per dir)",
    dirs,
  };
  const path = join(outDir, "list-sessions.json");
  writeFixture(path, fixture);
  await run(join(REPO_ROOT, "node_modules", ".bin", "biome"), ["format", "--write", path], {
    cwd: REPO_ROOT,
  });
  return { path, sessions: dirs.reduce((n, d) => n + d.sessions.length, 0) };
}

export type RecordStep = "hooks" | "list-sessions" | "conversation";

/** `--only <step>` from argv: one of `RecordStep`, or null for every step. */
export function onlyStep(argv: readonly string[]): RecordStep | null {
  const index = argv.indexOf("--only");
  if (index < 0) return null;
  const step = argv[index + 1];
  if (step === "hooks" || step === "list-sessions" || step === "conversation") return step;
  throw new Error("--only takes hooks, list-sessions or conversation");
}

/** `conversation/session.json`: raw SDK messages of one sandbox session and its subagents. */
export interface ConversationFixture {
  claudeVersion: string;
  sdkVersion: string;
  recordedWith: string;
  sessionId: string;
  /** `$SANDBOX/…`: the session's working directory (the SDK `dir`). */
  dir: string;
  /** `getSessionMessages(sessionId, {dir, includeSystemMessages: true})`. */
  messages: unknown[];
  /** `listSubagents`, then `getSubagentMessages` per listed agent. */
  subagents: Array<{ agentId: string; messages: unknown[] }>;
}

export const CONVERSATION_PROMPT = [
  "Think briefly about the plan first. Then do these steps in order:",
  "1) Use the Bash tool to run exactly: echo conversation-fixture",
  "2) Use the Agent tool once in the foreground (run_in_background: false) with subagent_type",
  "   general-purpose, description 'Say pong', and prompt 'Reply with the single word: pong.",
  "   Do not use any tool.' Wait for its answer.",
  "3) Reply with one short sentence in **Markdown** that names the Bash output.",
].join("\n");

/** Local paths a fixture must never hold (C15). */
export const LOCAL_PATH = /\/Users\/|\/private\/|\/var\/folders/;

export async function recordConversation(): Promise<{
  path: string;
  messages: number;
  subagents: number;
}> {
  const root = e2eDir("record-conversation");
  const bin = claudeBin();
  const { stdout } = await run(bin, ["--version"], { cwd: E2E_ROOT });
  const version = parseClaudeVersion(stdout);
  const outDir = join(FIXTURES_ROOT, `claude-${version}`, "conversation");
  const settingsPath = writeHarnessSettings(
    { alwaysThinkingEnabled: true, permissions: { allow: ["Bash(echo:*)"] } },
    "record-conversation",
  );
  const session = HarnessSession.start({
    cwd: root,
    settingsPath,
    env: { MAX_THINKING_TOKENS: "4000" },
    onPermission: (prompt) =>
      prompt.toolName === "Bash"
        ? { behavior: "allow" }
        : { behavior: "deny", message: "denied by the fixture recorder" },
  });
  try {
    session.send(CONVERSATION_PROMPT);
    await session.waitForResult(TURN_MS);
  } finally {
    await session.close();
  }
  const sdk = await import("@anthropic-ai/claude-agent-sdk");
  const sdkPackage = JSON.parse(
    readFileSync(
      join(REPO_ROOT, "node_modules", "@anthropic-ai", "claude-agent-sdk", "package.json"),
      "utf8",
    ),
  ) as { version: string };
  const dir = session.cwd;
  const messages = await sdk.getSessionMessages(session.sessionId, {
    dir,
    includeSystemMessages: true,
  });
  if (messages.length === 0) throw new Error("the SDK returned no messages for the session");
  const subagents: ConversationFixture["subagents"] = [];
  for (const agentId of await sdk.listSubagents(session.sessionId, { dir })) {
    subagents.push({
      agentId,
      messages: await sdk.getSubagentMessages(session.sessionId, agentId, { dir }),
    });
  }
  const raw: ConversationFixture = {
    claudeVersion: version,
    sdkVersion: sdkPackage.version,
    recordedWith:
      "e2e/src/record-fixtures.ts --only conversation (SDK getSessionMessages, listSubagents, getSubagentMessages)",
    sessionId: session.sessionId,
    dir,
    messages,
    subagents,
  };
  const fixture = scrubPaths(raw, SANDBOX_ROOT, homedir()) as ConversationFixture;
  if (LOCAL_PATH.test(JSON.stringify(fixture))) {
    throw new Error("the conversation fixture still holds a local path; nothing written");
  }
  const path = join(outDir, "session.json");
  writeFixture(path, fixture);
  await run(join(REPO_ROOT, "node_modules", ".bin", "biome"), ["format", "--write", path], {
    cwd: REPO_ROOT,
  });
  return { path, messages: messages.length, subagents: subagents.length };
}

if (import.meta.main) {
  const only = onlyStep(process.argv.slice(2));
  if (only === null || only === "hooks") {
    const { agents, hooks } = await recordFixtures();
    process.stdout.write(
      `record-fixtures: wrote ${agents.rows} sandbox rows to ${agents.path}\n` +
        `record-fixtures: wrote ${hooks.hooks} hooks in ${hooks.sequences} sequences to ${hooks.path}\n` +
        `record-fixtures: not observed: ${hooks.notObserved.join(", ") || "none"}\n`,
    );
  }
  if (only === null || only === "list-sessions") {
    const listed = await recordListSessions();
    process.stdout.write(
      `record-fixtures: wrote ${listed.sessions} sandbox sessions to ${listed.path}\n`,
    );
  }
  if (only === null || only === "conversation") {
    const recorded = await recordConversation();
    process.stdout.write(
      `record-fixtures: wrote ${recorded.messages} messages and ${recorded.subagents} subagent traces to ${recorded.path}\n`,
    );
  }
}
