/**
 * `GET /admin/v1/census` (story 1.11, criterion 4) through `buildAdmin(...).inject`, wired like
 * the core: the real hook census on the test store, a poller key-set capture, the roster's
 * unknown statuses, `meta.swttch_capabilities` and the first registered root. The answer holds
 * names only: no path, title, `name` value, owner PID or token.
 */
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { AdminCensus, ErrorEnvelope } from "@agent-hub/contract";
import type { AgentRow } from "@agent-hub/provider-claude/agents-poller/row";
import { parseAgentsJson } from "@agent-hub/provider-claude/agents-poller/row";
import { buildCensus } from "@agent-hub/provider-claude/census";
import { HookCensus } from "@agent-hub/provider-claude/hook-ingress/census";
import { memoryStorage } from "@agent-hub/provider-claude/storage";
import { sessionKeys } from "@agent-hub/provider-claude/transcript/index";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildAdmin } from "../../src/api/admin.ts";
import { getMeta, setMeta } from "../../src/store/db.ts";
import { insertProject, listProjects, localRoot } from "../../src/store/projects.ts";
import { createTestApi, META, type TestApi } from "../support/api.ts";

const TITLE = "Private session title AHTITLE";
const TOKEN = "AHTOKEN-0123456789";
const ROW_NAME = "row name AHNAME";

describe("admin census route", () => {
  let api: TestApi;
  let admin: FastifyInstance;
  let root: string;
  let lastRowKeys: { at: number; keySets: string[][] } | null;
  const listCalls: unknown[] = [];

  beforeEach(async () => {
    api = await createTestApi();
    root = join(realpathSync(api.dir), "private-root");
    mkdirSync(root);
    lastRowKeys = null;
    listCalls.length = 0;
    const hookCensus = new HookCensus(memoryStorage(), api.log);
    hookCensus.add("SessionStart", ["session_id", "cwd", "hook_event_name", "transcript_path"]);
    hookCensus.add("Stop", ["session_id", "prompt_id"]);
    admin = buildAdmin({
      meta: () => META,
      log: api.log,
      db: api.db,
      auth: api.auth,
      apiPort: api.port,
      hookPort: () => 48978,
      pid: 4242,
      startedAt: "2026-12-01T10:00:00.000Z",
      census: () =>
        buildCensus({
          hookFields: () => hookCensus.toJSON(),
          lastRowKeys: () => lastRowKeys,
          unknownStatuses: () => api.roster.unknownStatusCensus,
          swttchHealth: () => api.roster.health.swttch,
          swttchCapabilities: () => getMeta(api.db, "swttch_capabilities"),
          firstRoot: () => listProjects(api.db).flatMap((row) => localRoot(row) ?? [])[0] ?? null,
          sessionKeys: (dir) =>
            sessionKeys(dir, async (options) => {
              listCalls.push(options);
              return [
                {
                  sessionId: "11111111-1111-4111-8111-111111111111",
                  summary: TITLE,
                  customTitle: TITLE,
                  lastModified: 1,
                  cwd: root,
                  firstPrompt: TITLE,
                },
              ];
            }),
          log: api.log,
        }),
    });
  });
  afterEach(async () => {
    await admin.close();
    await api.close();
  });

  it("is 404 when the core wires no census", async () => {
    const bare = buildAdmin({
      meta: () => META,
      log: api.log,
      db: api.db,
      auth: api.auth,
      apiPort: api.port,
      hookPort: () => 48978,
      pid: 4242,
      startedAt: "2026-12-01T10:00:00.000Z",
    });
    const response = await bare.inject({ method: "GET", url: "/admin/v1/census" });
    expect(response.statusCode).toBe(404);
    expect(ErrorEnvelope.parse(response.json()).error.code).toBe("not_found");
    await bare.close();
  });

  it("before any project or poll: hook fields, no poll, history no_project", async () => {
    const response = await admin.inject({ method: "GET", url: "/admin/v1/census" });
    expect(response.statusCode).toBe(200);
    expect(AdminCensus.parse(response.json())).toEqual({
      hookFields: {
        SessionStart: ["cwd", "hook_event_name", "session_id", "transcript_path"],
        Stop: ["prompt_id", "session_id"],
      },
      poll: { at: null, rowKeySets: [], unknownStatuses: [] },
      swttch: { health: "absent", backends: [] },
      subagentMetaKeys: [],
      history: { status: "no_project", keys: [] },
    });
    expect(listCalls).toEqual([]);
  });

  it("holds names only: row keys, an unknown status value, actions per backend, SDK keys", async () => {
    insertProject(api.db, {
      id: "prj_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
      root: { kind: "local", path: root },
      name: "Private project",
      color: "#3366CC",
      paletteIndex: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    const stdout = JSON.stringify([
      {
        pid: 4711,
        cwd: root,
        kind: "interactive",
        startedAt: Date.now() - 1000,
        sessionId: "22222222-2222-4222-8222-222222222222",
        name: ROW_NAME,
        status: "pondering",
        foo: TOKEN,
      },
      { cwd: root, startedAt: 1, status: "idle" },
    ]);
    const parsed = parseAgentsJson(stdout);
    if (!parsed.ok) throw new Error("rows do not parse");
    lastRowKeys = { at: Date.parse("2026-12-01T10:00:05.000Z"), keySets: parsed.keySets };
    const at = { wall: Date.now(), mono: 1 };
    api.apply({ kind: "poll", rows: parsed.rows as AgentRow[], startedAt: at, endedAt: at });
    setMeta(
      api.db,
      "swttch_capabilities",
      JSON.stringify({
        backends: [
          {
            ownerPid: 4702,
            actions: ["interrupt", "send_message", "activity"],
            version: null,
            checkedAt: "2026-12-01T10:00:00.000Z",
          },
        ],
      }),
    );

    const response = await admin.inject({ method: "GET", url: "/admin/v1/census" });
    expect(response.statusCode).toBe(200);
    const census = AdminCensus.parse(response.json());
    expect(census.poll).toEqual({
      at: "2026-12-01T10:00:05.000Z",
      rowKeySets: [
        ["cwd", "foo", "kind", "name", "pid", "sessionId", "startedAt", "status"],
        ["cwd", "startedAt", "status"],
      ],
      unknownStatuses: ["pondering"],
    });
    expect(census.swttch.backends).toEqual([
      { actions: ["interrupt", "send_message", "activity"], version: null },
    ]);
    expect(census.history).toEqual({
      status: "ok",
      keys: ["customTitle", "cwd", "firstPrompt", "lastModified", "sessionId", "summary"],
    });
    expect(listCalls).toEqual([{ dir: root, includeWorktrees: false, limit: 1 }]);

    const text = response.body;
    for (const secret of [root, "private-root", TITLE, ROW_NAME, TOKEN, "4702", "4711"]) {
      expect(text, secret).not.toContain(secret);
    }
  });
});
