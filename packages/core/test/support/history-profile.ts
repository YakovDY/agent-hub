/**
 * Invented Claude Code transcripts in a test profile, from the recorded conversation fixtures of
 * every Claude version (`fixtures/claude-*`), for the history and conversation parity test and
 * timings. Only structure is real; every text is the fixtures' or invented here.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const FIXTURES = fileURLToPath(new URL("../../fixtures", import.meta.url));

export type Row = Record<string, unknown>;

export interface FixtureConversation {
  version: string;
  sessionId: string;
  messages: Row[];
  subagents: { agentId: string; messages: Row[] }[];
}

/** The `conversation/session.json` of every recorded Claude version, oldest first. */
export function fixtureConversations(): FixtureConversation[] {
  return readdirSync(FIXTURES)
    .filter((name) => existsSync(join(FIXTURES, name, "conversation", "session.json")))
    .sort()
    .map((name) => {
      const data = JSON.parse(
        readFileSync(join(FIXTURES, name, "conversation", "session.json"), "utf8"),
      ) as { messages: Row[]; subagents?: { agentId: string; messages: Row[] }[] };
      return {
        version: name.slice("claude-".length),
        sessionId: `00000000-0000-4000-8000-${name.replace(/\D/g, "").padStart(12, "0")}`,
        messages: data.messages,
        subagents: data.subagents ?? [],
      };
    });
}

export function projectDir(profile: string, cwd: string): string {
  return join(profile, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
}

/** SDK-shaped messages as transcript rows: a chain by `parentUuid`, one minute apart. */
export function rowsOf(
  messages: readonly Row[],
  sessionId: string,
  cwd: string,
  options: { start?: number; sidechain?: boolean; agentId?: string } = {},
): Row[] {
  let parent: string | null = null;
  const start = options.start ?? Date.UTC(2026, 10, 1, 10);
  return messages.map((message, index) => {
    const { session_id: _s, parent_tool_use_id: link, parent_agent_id: _a, ...rest } = message;
    const row: Row = {
      ...rest,
      parentUuid: parent,
      isSidechain: options.sidechain === true,
      sessionId,
      cwd,
      timestamp: new Date(start + index * 60_000).toISOString(),
      ...(link ? { parent_tool_use_id: link } : {}),
      ...(options.agentId ? { agentId: options.agentId } : {}),
    };
    parent = typeof message.uuid === "string" ? message.uuid : parent;
    return row;
  });
}

export function jsonl(rows: readonly Row[]): string {
  return rows.map((row) => `${JSON.stringify(row)}\n`).join("");
}

export function touch(file: string, mtime: number): void {
  utimesSync(file, mtime / 1000, mtime / 1000);
}

/** Writes `<profile>/projects/<cwd>/<sessionId>.jsonl` with the given last change. */
export function writeSession(
  profile: string,
  cwd: string,
  sessionId: string,
  rows: readonly Row[],
  mtime: number,
): string {
  const dir = projectDir(profile, cwd);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${sessionId}.jsonl`);
  writeFileSync(file, jsonl(rows));
  touch(file, mtime);
  return file;
}

export function writeSubagent(
  profile: string,
  cwd: string,
  sessionId: string,
  agent: { agentId: string; messages: Row[] },
): void {
  const dir = join(projectDir(profile, cwd), sessionId, "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `agent-${agent.agentId}.jsonl`),
    jsonl(rowsOf(agent.messages, sessionId, cwd, { sidechain: true, agentId: agent.agentId })),
  );
}

export function append(file: string, rows: readonly Row[]): void {
  appendFileSync(file, jsonl(rows));
}

/** A one-turn session: a question and an answer that name it. */
export function shortSession(sessionId: string, cwd: string, label: string, at: number): Row[] {
  const uuid = (n: number) =>
    `${sessionId.slice(0, 24)}${String(n).padStart(2, "0")}${sessionId.slice(26)}`;
  return rowsOf(
    [
      { type: "user", uuid: uuid(1), message: { role: "user", content: `Question ${label}` } },
      {
        type: "assistant",
        uuid: uuid(2),
        message: { role: "assistant", content: [{ type: "text", text: `Answer ${label}` }] },
      },
    ],
    sessionId,
    cwd,
    { start: at },
  );
}
