/**
 * `agent-hub doctor` (story 1.11, criteria 1–3): the pure checks with inline inputs (every row
 * of the plan's I/O matrix), live mode against a fake admin server on a temp Unix socket plus a
 * fake `claude`, an installed temp home made by `installCommand` with the stub `launchctl` and
 * a fake `/api/meta` on a port-0 listener, a dev home that never opens `settings.json`, and
 * `--fixture` over a copy of the repo fixtures. No real core, `~/.claude`, `~/.agent-hub`,
 * LaunchAgents or ports 47800/47801.
 */
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdminCensus } from "@agent-hub/contract";
import { HOST_PROTOCOL_VERSION } from "@agent-hub/contract/host";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  agentsCensusCheck,
  agentsCheck,
  blockProblems,
  conversationCensusCheck,
  conversationSdkCheck,
  historyCheck,
  holdProblems,
  hookFieldsCheck,
  hostProtocolCheck,
  installChecks,
  permissionPromptCheck,
  rowCensusOf,
  sdkVersionCheck,
  subagentTraceCheck,
  swttchCheck,
  versionsCheck,
} from "../src/doctor/checks.ts";
import { type DoctorReport, formatReport } from "../src/doctor/report.ts";
import { plistNodePath, readEventFields } from "../src/doctor/sources.ts";
import type { InstallContext } from "../src/install/context.ts";
import { buildBlock, readEvents } from "../src/install/settings-block.ts";
import { run } from "../src/main.ts";
import {
  createTempHome,
  fakeIo,
  readCalls,
  type TempHome,
  testContext,
  writeConfig,
} from "./install-support.ts";

const SUPPORTED = { claude: ["2.1.333"], swttch: ["0.39.1", "0.39.2"], sdk: ["0.3.333"] };
const ALL_ACTIONS = ["interrupt", "send_message", "answer_tool", "activity", "set_model"];
const ROW = {
  pid: 4242,
  cwd: "/Users/someone/Projects/private-client",
  kind: "interactive",
  startedAt: 1,
  sessionId: "11111111-1111-4111-8111-111111111111",
  name: "Private chat title",
  status: "idle",
};
const FIXTURES = new URL("../../core/fixtures/", import.meta.url);
const META = {
  apiVersion: 1,
  minClientVersion: "0.1.0",
  coreVersion: "0.1.0",
  epoch: "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
};

function census(ctx: InstallContext, overrides: Partial<AdminCensus> = {}): AdminCensus {
  const events = readEventFields(ctx.eventsPath);
  return {
    hookFields: Object.fromEntries(events.map((e) => [e.event, [...e.requiredFields, "extra"]])),
    poll: {
      at: "2026-12-01T10:00:00.000Z",
      rowKeySets: [Object.keys(ROW).sort()],
      unknownStatuses: [],
    },
    swttch: { health: "ok", backends: [{ actions: ALL_ACTIONS, version: "0.39.1" }] },
    subagentMetaKeys: [["agentType", "finished", "requestShape", "toolUseId"]],
    history: { status: "ok", keys: ["customTitle", "lastModified", "sessionId", "summary"] },
    conversation: { unrecognized: [] },
    hostProtocol: HOST_PROTOCOL_VERSION,
    ...overrides,
  };
}

const RECORDED = JSON.parse(
  readFileSync(new URL("claude-2.1.333/conversation/session.json", FIXTURES), "utf8"),
) as { messages: Array<Record<string, unknown>>; subagents: unknown[] };

describe("doctor checks (pure)", () => {
  const events = [
    { event: "SessionStart", requiredFields: ["hook_event_name", "session_id", "cwd"] },
    { event: "Stop", requiredFields: ["session_id", "prompt_id"] },
  ];

  it("versions: supported pass; another version or an unknown one warns", () => {
    expect(versionsCheck({ claude: "2.1.333", swttch: "0.39.1" }, SUPPORTED).status).toBe("pass");
    expect(versionsCheck({ claude: "2.1.333", swttch: "0.39.2" }, SUPPORTED).status).toBe("pass");
    const other = versionsCheck({ claude: "2.1.400", swttch: null }, SUPPORTED);
    expect(other.status).toBe("warn");
    expect(other.details).toEqual([
      "claude 2.1.400 is not in supported-versions.json (2.1.333)",
      "swttch version unknown",
    ]);
  });

  it("versions: a swttch version of 0.39.4 is named, never reported unknown", () => {
    const check = versionsCheck({ claude: "2.1.333", swttch: "0.39.4" }, SUPPORTED);
    expect(check.status).toBe("warn");
    expect(check.details).toEqual([
      "swttch 0.39.4 is not in supported-versions.json (0.39.1, 0.39.2)",
    ]);
    expect(check.details.join(" ")).not.toContain("unknown");
  });

  it("agents rows: a missing required key fails naming it; unknown keys and values warn", () => {
    for (const key of ["cwd", "kind", "startedAt"]) {
      const { [key as keyof typeof ROW]: _gone, ...rest } = ROW;
      const check = agentsCheck("agents.live", { ok: true, census: rowCensusOf([rest]) });
      expect(check.status).toBe("fail");
      expect(check.details).toContain(`row missing required key ${key}`);
    }
    const odd = agentsCheck("agents.live", {
      ok: true,
      census: rowCensusOf([
        { ...ROW, foo: 1 },
        { ...ROW, status: "blocked" },
        { ...ROW, kind: "sdk" },
      ]),
    });
    expect(odd.status).toBe("warn");
    expect(odd.details).toEqual([
      "unknown row key foo",
      "unknown kind value sdk",
      "unknown status value blocked",
    ]);
    const good = agentsCheck("agents.fixture", { ok: true, census: rowCensusOf([ROW]) });
    expect(good.status).toBe("pass");
    expect(JSON.stringify([odd, good])).not.toMatch(/private-client|Private chat title/);
    expect(agentsCheck("agents.live", { ok: false, problem: "x failed" })).toMatchObject({
      status: "fail",
      details: ["x failed"],
    });
    expect(agentsCheck("agents.fixture", null)).toMatchObject({ status: "warn" });
  });

  it("agents rows: a required field with a changed type fails naming the field, not its value", () => {
    const typed = agentsCheck("agents.live", {
      ok: true,
      census: rowCensusOf([{ ...ROW, startedAt: "2026-12-01T10:00:00Z" }, ROW]),
    });
    expect(typed.status).toBe("fail");
    expect(typed.details).toEqual(["row field startedAt does not match AgentRow"]);
    expect(JSON.stringify(typed)).not.toContain("2026-12-01T10:00:00Z");
  });

  it("agents census: no rows warns not observed; unknown statuses warn; a missing key fails", () => {
    expect(agentsCensusCheck({ rowKeySets: [], unknownStatuses: [] })).toMatchObject({
      status: "warn",
      details: ["not observed"],
    });
    expect(
      agentsCensusCheck({ rowKeySets: [Object.keys(ROW)], unknownStatuses: ["blocked"] }),
    ).toMatchObject({ status: "warn", details: ["unknown status value blocked"] });
    expect(
      agentsCensusCheck({ rowKeySets: [["kind", "startedAt"]], unknownStatuses: [] }),
    ).toMatchObject({ status: "fail", details: ["row missing required key cwd"] });
  });

  it("hook fields: a missing required field fails `<Event>: missing <field>`; unseen warns", () => {
    const drift = hookFieldsCheck(
      {
        SessionStart: [
          ["hook_event_name", "session_id", "cwd"],
          ["hook_event_name", "sessionId", "cwd"],
        ],
      },
      events,
    );
    expect(drift.status).toBe("fail");
    expect(drift.details).toEqual(["SessionStart: missing session_id", "Stop: not observed"]);
    const ok = hookFieldsCheck(
      {
        SessionStart: [["hook_event_name", "session_id", "cwd", "x"]],
        Stop: [["session_id", "prompt_id"]],
      },
      events,
    );
    expect(ok.status).toBe("pass");
    expect(hookFieldsCheck(null, events).status).toBe("warn");
  });

  it("subagents.trace: key sets against toolUseId and requestShape; none observed warns", () => {
    const full = ["agentType", "finished", "requestShape", "toolUseId"];
    expect(subagentTraceCheck([full], "live").status).toBe("pass");
    expect(subagentTraceCheck(null, "fixture")).toMatchObject({
      status: "warn",
      details: ["not in fixture"],
    });
    expect(subagentTraceCheck([], "live")).toMatchObject({ status: "warn" });
    expect(subagentTraceCheck([["agentType", "finished", "requestShape"]], "live")).toMatchObject({
      status: "fail",
      details: ["meta.json: missing toolUseId"],
    });
    const noFinished = subagentTraceCheck([["requestShape", "toolUseId"]], "fixture");
    expect(noFinished).toMatchObject({ status: "warn" });
  });

  it("req 4: permission.prompt: a recorded can_use_tool request without tool_use_id fails naming E03; none recorded warns", () => {
    const full = ["input", "tool_name", "tool_use_id", "permission_suggestions"];
    expect(permissionPromptCheck({ ok: true, keySets: [full] }).status).toBe("pass");
    const drift = permissionPromptCheck({ ok: true, keySets: [["input", "tool_name"]] });
    expect(drift).toMatchObject({
      status: "fail",
      details: ["can_use_tool: missing tool_use_id (E03)"],
    });
    expect(permissionPromptCheck(null).status).toBe("warn");
    expect(permissionPromptCheck({ ok: true, keySets: [] }).status).toBe("warn");
    expect(permissionPromptCheck({ ok: false, problem: "bad" }).status).toBe("fail");
  });

  it("req 4: a capabilities list without answer_tool warns naming E03", () => {
    const check = swttchCheck({
      health: "ok",
      backends: [{ actions: ["interrupt", "send_message", "activity"], version: null }],
    });
    expect(check).toMatchObject({
      status: "warn",
      details: ["answer_tool missing (needed by E03)"],
    });
  });

  it("swttch: a missing action warns naming its epic; no backend warns with health.swttch", () => {
    const gap = swttchCheck({
      health: "ok",
      backends: [{ actions: ["interrupt", "send_message", "activity"], version: null }],
    });
    expect(gap).toMatchObject({ status: "warn", details: ["answer_tool missing (needed by E03)"] });
    // An E02 action missing fails (steering through the plugin would not work).
    const noSend = swttchCheck({
      health: "ok",
      backends: [{ actions: ["interrupt", "answer_tool", "activity"], version: null }],
    });
    expect(noSend).toMatchObject({
      status: "fail",
      details: ["send_message missing (needed by E02)"],
    });
    expect(
      swttchCheck({
        health: "ok",
        backends: [{ actions: ["send_message", "activity"], version: null }],
      }).details,
    ).toEqual(["interrupt missing (needed by E02)", "answer_tool missing (needed by E03)"]);
    expect(swttchCheck({ health: "absent", backends: [] })).toMatchObject({
      status: "warn",
      details: ["no backend answered capabilities (health.swttch=absent)"],
    });
    expect(
      swttchCheck({ health: "ok", backends: [{ actions: ALL_ACTIONS, version: null }] }).status,
    ).toBe("pass");
  });

  it("history: keys pass or fail; no project or no session warns; an SDK failure fails", () => {
    expect(
      historyCheck({ status: "ok", keys: ["lastModified", "sessionId", "summary"] }).status,
    ).toBe("pass");
    expect(historyCheck({ status: "ok", keys: ["sessionId", "lastModified"] })).toMatchObject({
      status: "fail",
      details: ["listSessions item missing summary"],
    });
    expect(historyCheck({ status: "no_project", keys: [] }).status).toBe("warn");
    expect(historyCheck({ status: "empty", keys: [] }).status).toBe("warn");
    expect(historyCheck({ status: "failing", keys: [] }).status).toBe("fail");
  });

  it("install: facts pass or fail each; no manifest warns each; fixture mode skips each", () => {
    const good = installChecks({
      blockProblems: [],
      holdProblems: [],
      launchctlPrintOk: true,
      nodePathExists: true,
      metaOk: true,
      shimExecutable: true,
      mcp: {
        serverExpected: true,
        allowRuleExpected: true,
        serverState: "ours",
        allowRulePresent: true,
      },
    });
    expect(good.map((c) => c.status)).toEqual(Array(7).fill("pass"));
    const bad = installChecks({
      blockProblems: ["Stop: 0 agent-hub groups, expected 1"],
      holdProblems: ["no agent-hub PermissionRequest hook is installed"],
      launchctlPrintOk: false,
      nodePathExists: false,
      metaOk: false,
      shimExecutable: false,
      mcp: {
        serverExpected: true,
        allowRuleExpected: true,
        serverState: "foreign",
        allowRulePresent: false,
      },
    });
    expect(bad.map((c) => c.status)).toEqual(Array(7).fill("fail"));
    expect(bad[6]).toMatchObject({
      id: "install.hold",
      details: ["no agent-hub PermissionRequest hook is installed"],
    });
    expect(bad[5]?.details).toEqual([
      "MCP server agent-hub is foreign, not ours",
      "the share tool's allow rule is missing from settings.json",
    ]);
    const none = installChecks({
      blockProblems: [],
      holdProblems: [],
      launchctlPrintOk: true,
      nodePathExists: true,
      metaOk: true,
      shimExecutable: true,
      mcp: {
        serverExpected: false,
        allowRuleExpected: false,
        serverState: null,
        allowRulePresent: true,
      },
    });
    expect(none[5]).toMatchObject({
      id: "install.mcp",
      status: "warn",
      details: ["the manifest records no MCP server or allow rule"],
    });
    expect(installChecks(null).map((c) => [c.status, c.details])).toEqual(
      Array(7).fill(["warn", ["not installed in this home"]]),
    );
    expect(installChecks("skip").map((c) => c.status)).toEqual(Array(7).fill("skip"));
  });

  it("hook fields: a stale field fails when required, warns otherwise; unknown times give no verdict", () => {
    const now = Date.parse("2026-12-10T00:00:00.000Z");
    const day = 24 * 3_600_000;
    const iso = (ms: number) => new Date(ms).toISOString();
    const sets = { Stop: [["session_id", "prompt_id", "extra"]] };
    const fresh = iso(now - day);
    const old = iso(now - 8 * day);
    const check = (times: Record<string, string | null>, at = now) =>
      hookFieldsCheck(sets, events.slice(1), { now: at, times: { Stop: times } });
    expect(check({ session_id: fresh, prompt_id: fresh, extra: fresh }).status).toBe("pass");
    expect(check({ session_id: fresh, prompt_id: old, extra: fresh })).toMatchObject({
      status: "fail",
      details: ["Stop: prompt_id not seen in 7 days"],
    });
    expect(check({ session_id: fresh, prompt_id: fresh, extra: old })).toMatchObject({
      status: "warn",
      details: ["Stop: extra not seen in 7 days"],
    });
    // The whole event is idle (nothing seen for 7 days): no verdict. Null times: none either.
    expect(check({ session_id: old, prompt_id: old, extra: old }).status).toBe("pass");
    expect(check({ session_id: fresh, prompt_id: null, extra: null }).status).toBe("pass");
  });

  it("hook fields: a stale required field of a later epic's event names the epic", () => {
    const now = Date.parse("2026-12-10T00:00:00.000Z");
    const day = 24 * 3_600_000;
    const iso = (ms: number) => new Date(ms).toISOString();
    const e04 = [{ event: "SubagentStart", requiredFields: ["agent_id", "extra"], epic: "E04" }];
    const check = hookFieldsCheck({ SubagentStart: [["agent_id", "extra"]] }, e04 as never, {
      now,
      times: {
        SubagentStart: { agent_id: iso(now - day), extra: iso(now - 8 * day) },
      },
    });
    expect(check).toMatchObject({
      status: "fail",
      details: ["SubagentStart: extra not seen in 7 days (E04)"],
    });
  });

  it("sdk.version: live fails when unreadable or unsupported; a fixture only warns", () => {
    expect(sdkVersionCheck("0.3.333", ["0.3.333"], "live").status).toBe("pass");
    expect(sdkVersionCheck("0.4.0", ["0.3.333"], "live")).toMatchObject({
      status: "fail",
      details: ["sdk 0.4.0 is not in supported-versions.json (0.3.333)"],
    });
    expect(sdkVersionCheck(null, ["0.3.333"], "live").status).toBe("fail");
    expect(sdkVersionCheck("0.4.0", ["0.3.333"], "fixture").status).toBe("warn");
    expect(sdkVersionCheck(null, ["0.3.333"], "fixture")).toMatchObject({
      status: "warn",
      details: ["not in fixture"],
    });
  });

  it("conversation.sdk: the recorded messages pass; a renamed or missing key fails naming it", () => {
    const read = (messages: unknown[]) => conversationSdkCheck({ ok: true, messages });
    expect(read(structuredClone(RECORDED.messages)).status).toBe("pass");
    const renamed = structuredClone(RECORDED.messages);
    for (const message of renamed) {
      const content = (message.message as { content?: unknown }).content;
      if (!Array.isArray(content)) continue;
      for (const block of content as Array<Record<string, unknown>>) {
        if (block.type === "tool_use") {
          block.inputs = block.input;
          delete block.input;
        }
      }
    }
    expect(read(renamed)).toMatchObject({ status: "fail", details: ["tool_use: missing input"] });
    const noParent = structuredClone(RECORDED.messages);
    delete noParent[0]?.parent_tool_use_id;
    expect(read(noParent).details).toEqual(["user: missing parent_tool_use_id"]);
    const mystery = [...structuredClone(RECORDED.messages), { type: "hologram", subtype: "x" }];
    expect(read(mystery).details).toEqual(["unrecognized hologram/x"]);
    expect(conversationSdkCheck({ ok: false, problem: "bad" }).status).toBe("fail");
    expect(conversationSdkCheck(null)).toMatchObject({
      status: "warn",
      details: ["not in fixture"],
    });
    expect(JSON.stringify(read(renamed))).not.toContain("Reply with");
  });

  it("conversation.census and host.protocol: unrecognized items and a protocol mismatch fail", () => {
    expect(conversationCensusCheck([]).status).toBe("pass");
    expect(conversationCensusCheck([{ type: "hologram", subtype: "x" }])).toMatchObject({
      status: "fail",
      details: ["unrecognized hologram/x"],
    });
    expect(conversationCensusCheck(undefined).status).toBe("warn");
    expect(hostProtocolCheck(HOST_PROTOCOL_VERSION).status).toBe("pass");
    expect(hostProtocolCheck(HOST_PROTOCOL_VERSION + 1).status).toBe("fail");
    expect(hostProtocolCheck(undefined).status).toBe("warn");
  });

  it("block equality: exactly one equal agent-hub group per event, none elsewhere", () => {
    const entries = [
      { event: "SessionStart", async: true, timeoutSec: 10, maxTimeSec: 3 },
      { event: "Stop", async: true, timeoutSec: 10, maxTimeSec: 3 },
    ];
    const shim = "/h/.agent-hub/bin/agent-hub-hook";
    const hooks = Object.fromEntries(
      buildBlock(entries, shim, "/h/.agent-hub").map(({ event, group }) => [event, [group]]),
    );
    const foreign = { hooks: [{ type: "command", command: "/usr/local/bin/guard.sh" }] };
    expect(
      blockProblems({ hooks: { ...hooks, PreToolUse: [foreign] } }, entries, shim, "/h/.agent-hub"),
    ).toEqual([]);
    const edited = structuredClone(hooks) as Record<
      string,
      Array<{ hooks: Array<{ timeout: number }> }>
    >;
    const stopHook = edited.Stop?.[0]?.hooks[0];
    if (!stopHook) throw new Error("no Stop group");
    stopHook.timeout = 99;
    expect(blockProblems({ hooks: edited }, entries, shim, "/h/.agent-hub")).toEqual([
      "Stop: agent-hub group differs from events.json",
    ]);
    const extra = { ...hooks, Notification: hooks.Stop, SessionStart: [] };
    expect(blockProblems({ hooks: extra }, entries, shim, "/h/.agent-hub")).toEqual([
      "SessionStart: 0 agent-hub groups, expected 1",
      "Notification: agent-hub group for an event not in events.json",
    ]);
    const nodeForm = { kind: "node" as const, nodePath: "C:\\node\\node.exe" };
    const nodeHooks = Object.fromEntries(
      buildBlock(entries, shim, "/h/.agent-hub", nodeForm).map((b) => [b.event, [b.group]]),
    );
    expect(blockProblems({ hooks: nodeHooks }, entries, shim, "/h/.agent-hub", nodeForm)).toEqual(
      [],
    );
    // A moved node.exe is block drift.
    expect(
      blockProblems({ hooks: nodeHooks }, entries, shim, "/h/.agent-hub", {
        kind: "node",
        nodePath: "D:\\node.exe",
      }),
    ).not.toEqual([]);
    expect(blockProblems([], entries, shim, "/h")).toEqual([
      "settings.json does not hold a JSON object",
    ]);
  });

  it("hold: the installed PermissionRequest hook needs events.json's timeout and no async (E03)", () => {
    const entries = [
      { event: "PermissionRequest", async: false, timeoutSec: 86400, maxTimeSec: 86400 },
    ];
    const shim = "/h/.agent-hub/bin/agent-hub-hook";
    const withHook = (hook: Record<string, unknown>, foreign = true) => ({
      hooks: {
        PermissionRequest: [
          ...(foreign
            ? [{ hooks: [{ type: "command", command: "/usr/local/bin/guard.sh" }] }]
            : []),
          {
            hooks: [
              {
                type: "command",
                command: `${shim} PermissionRequest 86400 /h/.agent-hub`,
                ...hook,
              },
            ],
          },
        ],
      },
    });
    expect(holdProblems(withHook({ timeout: 86400 }), entries)).toEqual([]);
    const execHook = (hook: Record<string, unknown>) => ({
      hooks: {
        PermissionRequest: [
          {
            hooks: [
              {
                type: "command",
                command: "C:\\node\\node.exe",
                args: [`${shim}.mjs`, "PermissionRequest", "86400", "/h/.agent-hub"],
                ...hook,
              },
            ],
          },
        ],
      },
    });
    expect(holdProblems(execHook({ timeout: 86400 }), entries)).toEqual([]);
    expect(holdProblems(execHook({ timeout: 86400, async: true }), entries)).toHaveLength(1);
    expect(holdProblems(execHook({ timeout: 5 }), entries)).toHaveLength(1);
    expect(holdProblems(withHook({ timeout: 600 }), entries)).toEqual([
      "PermissionRequest timeout is 600, events.json says 86400",
    ]);
    expect(holdProblems(withHook({ timeout: 86400, async: true }), entries)).toEqual([
      "PermissionRequest is async: true (a held hook must be synchronous)",
    ]);
    expect(holdProblems(withHook({ timeout: 30 }), entries)).toHaveLength(1);
    expect(holdProblems({ hooks: {} }, entries)).toEqual([
      "no agent-hub PermissionRequest hook is installed",
    ]);
    expect(holdProblems([], entries)).toEqual(["settings.json does not hold a JSON object"]);
    expect(holdProblems(withHook({ timeout: 86400 }), [])).toEqual([
      "events.json has no PermissionRequest entry",
    ]);
  });

  it("plist node path: the first ProgramArguments string, unescaped", () => {
    expect(
      plistNodePath(
        "<key>ProgramArguments</key>\n\t<array>\n\t\t<string>/a&amp;b/node</string>\n\t\t<string>x</string>",
      ),
    ).toBe("/a&b/node");
    expect(plistNodePath("<plist/>")).toBeNull();
  });

  it("text output: one line per check, indented details, totals", () => {
    const report: DoctorReport = {
      mode: "live",
      exitCode: 1,
      checks: [
        { id: "core", title: "Core", status: "fail", details: ["not reachable over admin.sock"] },
        { id: "versions", title: "Versions", status: "warn", details: ["swttch version unknown"] },
      ],
    };
    expect(formatReport(report)).toBe(
      "FAIL  core  Core\n      not reachable over admin.sock\n" +
        "WARN  versions  Versions\n      swttch version unknown\n" +
        "doctor: 1 failed, 1 warnings\n",
    );
  });
});

/** A fake admin server on `<stateDir>/admin.sock` answering `GET /admin/v1/census`. */
async function fakeAdmin(socketPath: string, body: () => unknown): Promise<Server> {
  const server = createHttpServer((request, response) => {
    if (request.url === "/admin/v1/census") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(body()));
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  return server;
}

/** A fake `/api/meta` on 127.0.0.1, port 0. */
async function fakeMeta(): Promise<{ server: Server; port: number }> {
  const server = createHttpServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(META));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { server, port: typeof address === "object" && address ? address.port : 0 };
}

/** A port nothing listens on (bound once at port 0, then closed). */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

const close = (server: Server | null) =>
  new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));

function writeClaude(t: TempHome, version: string, rows: unknown): string {
  const path = join(t.root, "stub", "claude-doctor");
  writeFileSync(
    path,
    `#!/bin/sh\ncase "$1" in\n--version) echo "${version} (Claude Code)" ;;\n` +
      `agents) cat <<'JSON'\n${JSON.stringify(rows)}\nJSON\n;;\n` +
      // `mcp get|add|remove` keep the registration in the temp home's state file (E02 story 6).
      `mcp) case "$2" in\n` +
      `get) if [ -f '${t.mcpState}' ]; then cat '${t.mcpState}'; else exit 1; fi ;;\n` +
      `add) printf '%s\\n' "$*" > '${t.mcpState}' ;;\n` +
      `remove) rm -f '${t.mcpState}' ;;\n` +
      `esac ;;\nesac\nexit 0\n`,
  );
  chmodSync(path, 0o755);
  return path;
}

async function doctor(args: string[], ctx: InstallContext) {
  const io = fakeIo();
  const code = await run(["doctor", ...args], io.io, ctx);
  return { code, out: io.out.join(""), err: io.err.join("") };
}

async function doctorJson(ctx: InstallContext): Promise<{ code: number; report: DoctorReport }> {
  const { code, out, err } = await doctor(["--json"], ctx);
  if (code === 2) throw new Error(`doctor could not run: ${err}`);
  return { code, report: JSON.parse(out) as DoctorReport };
}

const statusOf = (report: DoctorReport, id: string) =>
  report.checks.find((c) => c.id === id)?.status;
const detailsOf = (report: DoctorReport, id: string) =>
  report.checks.find((c) => c.id === id)?.details ?? [];

describe("agent-hub doctor (live)", { timeout: 60_000 }, () => {
  let t: TempHome;
  let ctx: InstallContext;
  let admin: Server | null = null;
  let meta: Server | null = null;
  let body: AdminCensus;

  beforeEach(() => {
    t = createTempHome();
    ctx = testContext(t, 0);
    body = census(ctx);
  });
  afterEach(async () => {
    await close(admin);
    await close(meta);
    admin = null;
    meta = null;
    t.cleanup();
  });

  async function startAdmin(): Promise<void> {
    mkdirSync(t.stateDir, { recursive: true, mode: 0o700 });
    admin = await fakeAdmin(join(t.stateDir, "admin.sock"), () => body);
  }

  it("an invalid config.json exits 2 without printing its path, even with a space in it", async () => {
    const stateDir = join(t.home, "My Hub");
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, "config.json"), "{not json");
    const spaced = { ...ctx, env: { ...ctx.env, AGENT_HUB_HOME: stateDir } };
    const { code, err } = await doctor([], spaced);
    expect(code).toBe(2);
    expect(err).toContain("config.json is not valid JSON");
    expect(err).not.toContain(t.home);
    expect(err).not.toContain("My");
  });

  it("dev home: signal checks pass, install checks warn, exit 0; settings.json never opened", async () => {
    writeConfig(t, { claudeBin: writeClaude(t, "2.1.333", [ROW]) });
    await startAdmin();
    // An unreadable settings file: opening it would turn install.block into a fail.
    mkdirSync(join(t.home, ".claude"));
    writeFileSync(t.settings, "{}\n");
    chmodSync(t.settings, 0o000);
    const { code, report } = await doctorJson(ctx);
    expect(code, JSON.stringify(report, null, 2)).toBe(0);
    expect(report.mode).toBe("live");
    expect(report.checks.map((c) => c.id)).toEqual([
      "versions",
      "core",
      "agents.live",
      "agents.census",
      "hooks.fields",
      "swttch.capabilities",
      "history.sdk",
      "subagents.trace",
      "permission.prompt",
      "sdk.version",
      "conversation.sdk",
      "conversation.census",
      "host.protocol",
      "push.delivery",
      "install.block",
      "install.launchagent",
      "install.node",
      "install.meta",
      "install.shim",
      "install.mcp",
      "install.hold",
      "remote.tailscale",
      "remote.serve",
      "remote.funnel",
      "remote.origin",
      "remote.name",
      "remote.listen",
    ]);
    for (const check of report.checks.filter(
      (c) => !c.id.startsWith("install.") && !c.id.startsWith("remote."),
    )) {
      // No can_use_tool request is recorded for the fake Claude 2.1.333: warn, not fail.
      expect(check.status, check.id).toBe(check.id === "permission.prompt" ? "warn" : "pass");
    }
    for (const check of report.checks.filter((c) => c.id.startsWith("install."))) {
      expect([check.status, check.details], check.id).toEqual([
        "warn",
        ["not installed in this home"],
      ]);
    }
    expect(readCalls(t)).toEqual([]);
    expect(statSync(t.settings).mode & 0o777).toBe(0);
    chmodSync(t.settings, 0o600);
    const text = JSON.stringify(report);
    expect(text).not.toMatch(/private-client|Private chat title|someone/);
    expect(text).not.toContain(t.root);
  });

  it("text and --json give the same checks", async () => {
    writeConfig(t, { claudeBin: writeClaude(t, "2.1.400", [{ ...ROW, foo: 1 }]) });
    await startAdmin();
    const { report } = await doctorJson(ctx);
    const { code, out } = await doctor([], ctx);
    expect(code).toBe(0);
    expect(out).toBe(formatReport(report));
    expect(statusOf(report, "versions")).toBe("warn");
    expect(detailsOf(report, "agents.live")).toEqual(["unknown row key foo"]);
  });

  it("a census backend version of 0.39.4 is named in the versions line, never unknown", async () => {
    writeConfig(t, { claudeBin: writeClaude(t, "2.1.333", [ROW]) });
    body = census(ctx, {
      swttch: { health: "ok", backends: [{ actions: ALL_ACTIONS, version: "0.39.4" }] },
    });
    await startAdmin();
    const { report } = await doctorJson(ctx);
    const details = detailsOf(report, "versions").join(" ");
    expect(details).toContain("swttch 0.39.4");
    expect(details).not.toContain("unknown");
  });

  it("drift in live sources exits 1 naming it; other versions and unknowns only warn", async () => {
    const { cwd: _cwd, ...noCwd } = ROW;
    writeConfig(t, {
      claudeBin: writeClaude(t, "2.1.400", [
        { ...ROW, status: "blocked" },
        { ...ROW, kind: "sdk" },
      ]),
    });
    body = census(ctx, {
      poll: { at: null, rowKeySets: [], unknownStatuses: ["blocked"] },
      swttch: {
        health: "ok",
        backends: [{ actions: ["interrupt", "send_message", "activity"], version: null }],
      },
    });
    body.hookFields.Stop = ["hook_event_name", "session_id"];
    delete body.hookFields.StopFailure;
    await startAdmin();
    const first = await doctorJson(ctx);
    expect(first.code).toBe(1);
    expect(detailsOf(first.report, "versions")).toEqual([
      "claude 2.1.400 is not in supported-versions.json (2.1.333, 2.1.334, 2.1.335, 2.1.337, 2.1.339, 2.1.341, 2.1.346, 2.1.347, 2.1.348, 2.1.351)",
      "swttch version unknown",
    ]);
    expect(detailsOf(first.report, "agents.live")).toEqual([
      "unknown kind value sdk",
      "unknown status value blocked",
    ]);
    expect(detailsOf(first.report, "agents.census")).toEqual([
      "not observed",
      "unknown status value blocked",
    ]);
    expect(statusOf(first.report, "hooks.fields")).toBe("fail");
    expect(detailsOf(first.report, "hooks.fields")).toEqual(
      expect.arrayContaining([
        "Stop: missing cwd",
        "Stop: missing transcript_path",
        "Stop: missing prompt_id",
        "StopFailure: not observed",
      ]),
    );
    expect(detailsOf(first.report, "swttch.capabilities")).toEqual([
      "answer_tool missing (needed by E03)",
    ]);

    writeConfig(t, { claudeBin: writeClaude(t, "2.1.333", [ROW, noCwd]) });
    body = census(ctx);
    const second = await doctorJson(ctx);
    expect(second.code).toBe(1);
    expect(statusOf(second.report, "agents.live")).toBe("fail");
    expect(detailsOf(second.report, "agents.live")).toEqual(["row missing required key cwd"]);
  });

  it("E02 drift: a stale required field, an unmapped item and a protocol mismatch fail; no recorded fixture warns", async () => {
    writeConfig(t, { claudeBin: writeClaude(t, "2.1.400", [ROW]) });
    const day = 24 * 3_600_000;
    const now = ctx.now().getTime();
    const stamp = (ms: number) => new Date(ms).toISOString() as AdminCensus["poll"]["at"];
    const times = Object.fromEntries(
      Object.entries(body.hookFields).map(([event, fields]) => [
        event,
        Object.fromEntries(fields.map((field) => [field, stamp(now - day)])),
      ]),
    );
    times.Stop = { ...times.Stop, prompt_id: stamp(now - 9 * day), extra: stamp(now - 9 * day) };
    body = census(ctx, {
      hookFieldSeen: times,
      conversation: { unrecognized: [{ type: "hologram", subtype: "x", count: 2 }] },
      hostProtocol: HOST_PROTOCOL_VERSION + 1,
    });
    await startAdmin();
    const { code, report } = await doctorJson(ctx);
    expect(code).toBe(1);
    expect(detailsOf(report, "hooks.fields")).toEqual([
      "Stop: prompt_id not seen in 7 days",
      "Stop: extra not seen in 7 days",
    ]);
    expect(statusOf(report, "hooks.fields")).toBe("fail");
    expect(detailsOf(report, "conversation.census")).toEqual(["unrecognized hologram/x"]);
    expect(statusOf(report, "host.protocol")).toBe("fail");
    // No fixture was recorded for Claude 2.1.400: warn, not fail.
    expect(statusOf(report, "conversation.sdk")).toBe("warn");
    // An SDK the baseline does not list fails.
    const other = join(t.root, "sdk-package.json");
    writeFileSync(other, JSON.stringify({ version: "9.9.9" }));
    const second = await doctorJson({ ...ctx, sdkPackagePath: other });
    expect(detailsOf(second.report, "sdk.version")).toEqual([
      "sdk 9.9.9 is not in supported-versions.json (0.3.333)",
    ]);
    const unreadable = await doctorJson({ ...ctx, sdkPackagePath: join(t.root, "missing.json") });
    expect(statusOf(unreadable.report, "sdk.version")).toBe("fail");
  });

  it("core down: no admin.sock fails the core check (exit 1); census checks are skipped", async () => {
    writeConfig(t, { claudeBin: writeClaude(t, "2.1.333", [ROW]) });
    const { code, report } = await doctorJson(ctx);
    expect(code).toBe(1);
    expect(statusOf(report, "core")).toBe("fail");
    expect(detailsOf(report, "core")[0]).toMatch(/^not reachable over admin\.sock/);
    for (const id of [
      "agents.census",
      "hooks.fields",
      "swttch.capabilities",
      "history.sdk",
      "subagents.trace",
      "conversation.census",
      "host.protocol",
      "push.delivery",
    ]) {
      expect(statusOf(report, id), id).toBe("skip");
    }
  });

  it("installed home: every install check passes; each broken part fails its own check", async () => {
    const api = await fakeMeta();
    meta = api.server;
    const hookPort = await freePort();
    writeConfig(t, {
      claudeBin: writeClaude(t, "2.1.333", [ROW]),
      apiPort: api.port,
      hookPort,
    });
    const install = fakeIo();
    expect(await run(["install", "--yes"], install.io, ctx), install.text()).toBe(0);
    await startAdmin();

    const good = await doctorJson(ctx);
    expect(good.code, JSON.stringify(good.report, null, 2)).toBe(0);
    for (const check of good.report.checks) {
      // No Tailscale CLI in the test PATH: the remote checks skip (never run the real one).
      if (check.id.startsWith("remote."))
        expect(["pass", "skip"], check.id).toContain(check.status);
      else expect(check.status, check.id).toBe(check.id === "permission.prompt" ? "warn" : "pass");
    }
    expect(readCalls(t)).toContain(`print gui/${ctx.uid}/local.agent-hub.core`);

    expect(detailsOf(good.report, "install.mcp")).toEqual([
      "the MCP server is ours and the allow rule is present",
    ]);

    // The MCP server removed behind our back, then the allow rule dropped from settings.
    const registration = readFileSync(t.mcpState, "utf8");
    rmSync(t.mcpState);
    let broken = await doctorJson(ctx);
    expect(broken.code).toBe(1);
    expect(detailsOf(broken.report, "install.mcp")).toEqual([
      "MCP server agent-hub is absent, not ours",
    ]);
    writeFileSync(t.mcpState, registration);
    const withRule = readFileSync(t.settings, "utf8");
    const noRule = JSON.parse(withRule);
    noRule.permissions.allow = [];
    writeFileSync(t.settings, JSON.stringify(noRule));
    broken = await doctorJson(ctx);
    expect(detailsOf(broken.report, "install.mcp")).toEqual([
      "the share tool's allow rule is missing from settings.json",
    ]);
    writeFileSync(t.settings, withRule);

    // The hook block edited by hand.
    const settings = readFileSync(t.settings, "utf8");
    const edited = JSON.parse(settings);
    edited.hooks.Stop[0].hooks[0].timeout = 99;
    writeFileSync(t.settings, JSON.stringify(edited));
    broken = await doctorJson(ctx);
    expect(broken.code).toBe(1);
    expect(detailsOf(broken.report, "install.block")).toEqual([
      "Stop: agent-hub group differs from events.json",
    ]);
    writeFileSync(t.settings, settings);

    // The plist's node path missing.
    const plist = readFileSync(t.plist, "utf8");
    writeFileSync(
      t.plist,
      plist.replace(`<string>${process.execPath}</string>`, "<string>/nowhere/node</string>"),
    );
    broken = await doctorJson(ctx);
    expect(statusOf(broken.report, "install.node")).toBe("fail");
    writeFileSync(t.plist, plist);

    // The shim not executable.
    const shim = join(t.stateDir, "bin", "agent-hub-hook");
    chmodSync(shim, 0o644);
    broken = await doctorJson(ctx);
    expect(statusOf(broken.report, "install.shim")).toBe("fail");
    chmodSync(shim, 0o755);

    // `launchctl print` failing (the LaunchAgent is not loaded).
    writeFileSync(
      t.launchctl,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${t.callsLog}'\ncase "$1" in bootout|print) exit 3 ;; esac\nexit 0\n`,
    );
    broken = await doctorJson(ctx);
    expect(statusOf(broken.report, "install.launchagent")).toBe("fail");

    // No core: `/api/meta` does not answer.
    await close(meta);
    meta = null;
    broken = await doctorJson(ctx);
    expect(statusOf(broken.report, "install.meta")).toBe("fail");
    expect(broken.code).toBe(1);
    expect(JSON.stringify(broken.report)).not.toContain(t.root);
  });
});

describe("agent-hub doctor --fixture", { timeout: 30_000 }, () => {
  let dir: string;
  let ctx: InstallContext;
  let t: TempHome;

  beforeEach(() => {
    t = createTempHome();
    ctx = testContext(t, 0);
    dir = mkdtempSync(join(tmpdir(), "ah-doctor-fx-"));
    for (const name of readdirSync(new URL("claude-2.1.333/", FIXTURES))) {
      if (name.endsWith(".json")) {
        copyFileSync(new URL(`claude-2.1.333/${name}`, FIXTURES), join(dir, name));
      }
    }
    copyFileSync(
      new URL("swttch-0.39.1/capabilities.json", FIXTURES),
      join(dir, "capabilities.json"),
    );
    mkdirSync(join(dir, "conversation"));
    copyFileSync(
      new URL("claude-2.1.333/conversation/session.json", FIXTURES),
      join(dir, "conversation", "session.json"),
    );
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    t.cleanup();
  });

  it("passes (exit 0) on a copy of the repo fixtures; install checks skip", async () => {
    const { code, out } = await doctor(["--fixture", dir, "--json"], ctx);
    expect(code, out).toBe(0);
    const report = JSON.parse(out) as DoctorReport;
    expect(report.mode).toBe("fixture");
    expect(report.checks.map((c) => c.id)).toEqual([
      "versions",
      "agents.fixture",
      "hooks.fields",
      "swttch.capabilities",
      "history.sdk",
      "subagents.trace",
      "permission.prompt",
      "sdk.version",
      "conversation.sdk",
      "conversation.census",
      "host.protocol",
      "push.delivery",
      "install.block",
      "install.launchagent",
      "install.node",
      "install.meta",
      "install.shim",
      "install.mcp",
      "install.hold",
      "remote.tailscale",
      "remote.serve",
      "remote.funnel",
      "remote.origin",
      "remote.name",
      "remote.listen",
    ]);
    expect(report.checks.filter((c) => c.status === "fail")).toEqual([]);
    expect(detailsOf(report, "subagents.trace")).toEqual(["not in fixture"]);
    expect(statusOf(report, "conversation.sdk")).toBe("pass");
    expect(statusOf(report, "sdk.version")).toBe("pass");
    expect(statusOf(report, "agents.fixture")).toBe("pass");
    expect(statusOf(report, "history.sdk")).toBe("pass");
    expect(statusOf(report, "swttch.capabilities")).toBe("pass");
    // Swttch 0.39.1 reports no version (OQ-E01-5).
    expect(detailsOf(report, "versions")).toEqual(["swttch version unknown"]);
    expect(report.checks.slice(-13).map((c) => c.status)).toEqual(Array(13).fill("skip"));
  });

  describe("install.hold over a fixture settings.json (E03, criterion 8)", () => {
    const shim = "/h/.agent-hub/bin/agent-hub-hook";
    const settingsWith = (hook: Record<string, unknown>) => ({
      hooks: {
        PermissionRequest: [
          {
            hooks: [
              {
                type: "command",
                command: `${shim} PermissionRequest 86400 /h/.agent-hub`,
                ...hook,
              },
            ],
          },
        ],
      },
    });
    const withSettings = async (settings: unknown) => {
      writeFileSync(join(dir, "settings.json"), JSON.stringify(settings));
      const { code, out } = await doctor(["--fixture", dir, "--json"], ctx);
      return { code, report: JSON.parse(out) as DoctorReport };
    };

    it("passes on the events.json values; the other install checks stay skipped", async () => {
      const { code, report } = await withSettings(settingsWith({ timeout: 86400 }));
      expect(code).toBe(0);
      expect(statusOf(report, "install.hold")).toBe("pass");
      expect(report.checks.slice(-13, -7).map((c) => c.status)).toEqual(Array(6).fill("skip"));
    });

    it.each([
      ["timeout 600", { timeout: 600 }, "PermissionRequest timeout is 600, events.json says 86400"],
      [
        "async true",
        { timeout: 86400, async: true },
        "PermissionRequest is async: true (a held hook must be synchronous)",
      ],
    ])("reports %s as drift (exit 1)", async (_name, hook, detail) => {
      const { code, report } = await withSettings(settingsWith(hook));
      expect(code).toBe(1);
      expect(statusOf(report, "install.hold")).toBe("fail");
      expect(detailsOf(report, "install.hold")).toEqual([detail]);
    });

    it("an invalid settings.json is a fixture error", async () => {
      writeFileSync(join(dir, "settings.json"), "{ nope");
      const { code } = await doctor(["--fixture", dir, "--json"], ctx);
      expect(code).toBe(2);
    });
  });

  describe("E03 hook and prompt fields (story 6, req 4)", () => {
    const requestOf = (keys: string[]) => ({
      claudeVersion: "2.1.333",
      recordedBy: "test",
      requests: [Object.fromEntries(keys.map((key) => [key, "<redacted>"]))],
    });

    it("the repo fixtures pass; a fixture without can-use-tool.json warns", async () => {
      const { code, out } = await doctor(["--fixture", dir, "--json"], ctx);
      expect(code, out).toBe(0);
      const report = JSON.parse(out) as DoctorReport;
      expect(statusOf(report, "permission.prompt")).toBe("warn");
      expect(detailsOf(report, "permission.prompt")).toEqual(["not in fixture"]);
      writeFileSync(
        join(dir, "can-use-tool.json"),
        JSON.stringify(requestOf(["input", "tool_name", "tool_use_id"])),
      );
      const again = await doctor(["--fixture", dir, "--json"], ctx);
      expect(again.code, again.out).toBe(0);
      expect(statusOf(JSON.parse(again.out) as DoctorReport, "permission.prompt")).toBe("pass");
    });

    it("a PermissionRequest payload with tool_input renamed fails hooks.fields naming E03", async () => {
      const path = join(dir, "hooks.json");
      const hooks = JSON.parse(readFileSync(path, "utf8"));
      let renamed = 0;
      for (const sequence of hooks.sequences) {
        for (const hook of sequence.hooks) {
          if (hook.payload.hook_event_name !== "PermissionRequest") continue;
          hook.payload.toolInput = hook.payload.tool_input;
          delete hook.payload.tool_input;
          renamed += 1;
        }
      }
      expect(renamed).toBeGreaterThan(0);
      writeFileSync(path, JSON.stringify(hooks));
      const { code, out } = await doctor(["--fixture", dir], ctx);
      expect(code).toBe(1);
      expect(out).toContain("FAIL  hooks.fields");
      expect(out).toContain("PermissionRequest: missing tool_input (E03)");
    });

    it("a can_use_tool request without tool_use_id fails permission.prompt naming E03", async () => {
      writeFileSync(
        join(dir, "can-use-tool.json"),
        JSON.stringify(requestOf(["input", "tool_name"])),
      );
      const { code, out } = await doctor(["--fixture", dir], ctx);
      expect(code).toBe(1);
      expect(out).toContain("FAIL  permission.prompt");
      expect(out).toContain("can_use_tool: missing tool_use_id (E03)");
    });

    it("an invalid can-use-tool.json or one of the wrong shape exits 2", async () => {
      writeFileSync(join(dir, "can-use-tool.json"), "{ nope");
      expect((await doctor(["--fixture", dir], ctx)).code).toBe(2);
      writeFileSync(join(dir, "can-use-tool.json"), JSON.stringify({ requests: "no" }));
      expect((await doctor(["--fixture", dir], ctx)).code).toBe(2);
      writeFileSync(join(dir, "can-use-tool.json"), JSON.stringify({ requests: [1] }));
      expect((await doctor(["--fixture", dir], ctx)).code).toBe(2);
    });
  });

  describe("subagent fixtures recorded on Claude Code 2.1.334 (E04, AD-70)", () => {
    beforeEach(() => {
      for (const name of ["hooks.json", "subagent-meta.json"]) {
        copyFileSync(new URL(`claude-2.1.334/${name}`, FIXTURES), join(dir, name));
      }
    });

    it("passes: SubagentStart and SubagentStop hold their fields, meta.json its keys", async () => {
      const { code, out } = await doctor(["--fixture", dir, "--json"], ctx);
      expect(code, out).toBe(0);
      const report = JSON.parse(out) as DoctorReport;
      expect(report.checks.filter((c) => c.status === "fail")).toEqual([]);
      expect(detailsOf(report, "versions")).not.toContain(
        "claude 2.1.334 is not in supported-versions.json (2.1.333, 2.1.334, 2.1.335, 2.1.337, 2.1.339, 2.1.341, 2.1.346, 2.1.347, 2.1.348, 2.1.351)",
      );
      expect(statusOf(report, "hooks.fields")).not.toBe("fail");
      expect(detailsOf(report, "hooks.fields")).not.toContain("SubagentStart: not observed");
      expect(detailsOf(report, "hooks.fields")).not.toContain("SubagentStop: not observed");
      expect(statusOf(report, "subagents.trace")).toBe("pass");
    });

    it("a SubagentStart fixture without agent_id fails hooks.fields naming the field", async () => {
      const path = join(dir, "hooks.json");
      const hooks = JSON.parse(readFileSync(path, "utf8"));
      const started = hooks.sequences
        .flatMap((sequence: { hooks: unknown[] }) => sequence.hooks)
        .find(
          (h: { payload: { hook_event_name: string } }) =>
            h.payload.hook_event_name === "SubagentStart",
        ).payload;
      started.agentId = started.agent_id;
      delete started.agent_id;
      writeFileSync(path, JSON.stringify(hooks));
      const { code, out } = await doctor(["--fixture", dir], ctx);
      expect(code).toBe(1);
      expect(out).toContain("FAIL  hooks.fields");
      expect(out).toContain("SubagentStart: missing agent_id (E04)");
    });

    it("a meta.json fixture without toolUseId fails subagents.trace naming the key", async () => {
      const path = join(dir, "subagent-meta.json");
      const meta = JSON.parse(readFileSync(path, "utf8"));
      delete meta.files[0].toolUseId;
      writeFileSync(path, JSON.stringify(meta));
      const { code, out } = await doctor(["--fixture", dir], ctx);
      expect(code).toBe(1);
      expect(out).toContain("FAIL  subagents.trace");
      expect(out).toContain("meta.json: missing toolUseId");
      expect(out).not.toContain("redacted");
    });
  });

  it("session_id renamed in one SessionStart payload: exit 1 naming the event and the field", async () => {
    const path = join(dir, "hooks.json");
    const hooks = JSON.parse(readFileSync(path, "utf8"));
    const payload = hooks.sequences[0].hooks.find(
      (h: { payload: { hook_event_name: string } }) => h.payload.hook_event_name === "SessionStart",
    ).payload;
    payload.sessionId = payload.session_id;
    delete payload.session_id;
    writeFileSync(path, JSON.stringify(hooks));
    const { code, out } = await doctor(["--fixture", dir], ctx);
    expect(code).toBe(1);
    expect(out).toContain("FAIL  hooks.fields");
    expect(out).toContain("SessionStart: missing session_id");
  });

  it("a renamed SDK block field (tool_use.input) fails conversation.sdk: exit 1, FAIL line", async () => {
    const path = join(dir, "conversation", "session.json");
    const session = JSON.parse(readFileSync(path, "utf8"));
    let renamed = 0;
    for (const message of session.messages) {
      const content = message.message?.content;
      if (!Array.isArray(content)) continue;
      for (const block of content) {
        if (block.type === "tool_use") {
          block.inputs = block.input;
          delete block.input;
          renamed += 1;
        }
      }
    }
    expect(renamed).toBeGreaterThan(0);
    writeFileSync(path, JSON.stringify(session));
    const { code, out } = await doctor(["--fixture", dir], ctx);
    expect(code).toBe(1);
    expect(out).toContain("FAIL  conversation.sdk");
    expect(out).toContain("tool_use: missing input");
  });

  it("no conversation dir: conversation.sdk warns not in fixture", async () => {
    rmSync(join(dir, "conversation"), { recursive: true });
    const { code, out } = await doctor(["--fixture", dir, "--json"], ctx);
    expect(code).toBe(0);
    const report = JSON.parse(out) as DoctorReport;
    expect(detailsOf(report, "conversation.sdk")).toEqual(["not in fixture"]);
    expect(detailsOf(report, "sdk.version")).toEqual(["not in fixture"]);
  });

  it("versions.json overrides; a missing file warns not in fixture", async () => {
    rmSync(join(dir, "list-sessions.json"));
    writeFileSync(
      join(dir, "versions.json"),
      JSON.stringify({ claude: "2.1.400", swttch: "0.39.1" }),
    );
    const { code, out } = await doctor(["--fixture", dir, "--json"], ctx);
    expect(code).toBe(0);
    const report = JSON.parse(out) as DoctorReport;
    expect(detailsOf(report, "versions")).toEqual([
      "claude 2.1.400 is not in supported-versions.json (2.1.333, 2.1.334, 2.1.335, 2.1.337, 2.1.339, 2.1.341, 2.1.346, 2.1.347, 2.1.348, 2.1.351)",
    ]);
    expect(detailsOf(report, "history.sdk")).toEqual(["not in fixture"]);
  });

  it("exit 2: a missing dir, none of the known files, invalid JSON, bad arguments", async () => {
    const missing = await doctor(["--fixture", join(dir, "nope")], ctx);
    expect(missing.code).toBe(2);
    expect(missing.err).toContain("cannot run");
    const empty = mkdtempSync(join(tmpdir(), "ah-doctor-empty-"));
    try {
      expect((await doctor(["--fixture", empty], ctx)).code).toBe(2);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
    writeFileSync(join(dir, "agents-json.json"), "[");
    const invalid = await doctor(["--fixture", dir], ctx);
    expect(invalid.code).toBe(2);
    expect(invalid.err).toContain("agents-json.json is not valid JSON");
    for (const args of [["--nope"], ["--fixture"], ["--fixture", "--json"]]) {
      const bad = await doctor(args, ctx);
      expect(bad.code, args.join(" ")).toBe(2);
      expect(bad.err).toContain("Usage: agent-hub doctor");
    }
    const baseline = await doctor(["--fixture", dir], {
      ...ctx,
      supportedVersionsPath: join(dir, "missing.json"),
    });
    expect(baseline.code).toBe(2);
    expect(baseline.err).toContain("supported-versions.json cannot be read");
    expect(readEvents(ctx.eventsPath).length).toBeGreaterThan(0);
  });
});
