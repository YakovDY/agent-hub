/**
 * Claude's doctor checks (story 1.11, AD-35; moved from the CLI by FB-49 P10): the pure checks
 * with inline inputs, every row of the plan's I/O matrix. The service install checks
 * (LaunchAgent, node path, `/api/meta`) are the CLI's and are tested there.
 */
import { readFileSync } from "node:fs";
import { HOST_PROTOCOL_VERSION } from "@agent-hub/session-host/protocol";
import { describe, expect, it } from "vitest";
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
  type InstallFacts,
  installChecks,
  permissionPromptCheck,
  rowCensusOf,
  sdkVersionCheck,
  subagentTraceCheck,
  swttchCheck,
  versionsCheck,
} from "./checks.ts";
import { buildBlock } from "./settings-block.ts";

const SDK_RANGE = { minimum: "0.3.333", testedUpTo: "0.3.333", knownBad: [] };
const SUPPORTED = {
  claude: { minimum: "2.1.333", testedUpTo: "2.1.353", knownBad: ["2.1.340"] },
  swttch: { minimum: "0.39.1", testedUpTo: "0.39.2", knownBad: [] },
  sdk: SDK_RANGE,
};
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
const FIXTURES = new URL("../../../core/fixtures/", import.meta.url);
const RECORDED = JSON.parse(
  readFileSync(new URL("claude-2.1.333/conversation/session.json", FIXTURES), "utf8"),
) as { messages: Array<Record<string, unknown>>; subagents: unknown[] };

describe("doctor checks (pure)", () => {
  const events = [
    { event: "SessionStart", requiredFields: ["hook_event_name", "session_id", "cwd"] },
    { event: "Stop", requiredFields: ["session_id", "prompt_id"] },
  ];

  it("X7: leaves Swttch out entirely when swttch is undefined", () => {
    const check = versionsCheck({ claude: "2.1.333" }, SUPPORTED);
    expect(check.status).toBe("pass");
    expect(JSON.stringify(check).toLowerCase()).not.toContain("swttch");
    const unknown = versionsCheck({ claude: null, swttch: undefined }, SUPPORTED);
    expect(JSON.stringify(unknown).toLowerCase()).not.toContain("swttch");
  });

  it("versions: from the minimum up to the last tested pass; unknown warns", () => {
    expect(versionsCheck({ claude: "2.1.333", swttch: "0.39.1" }, SUPPORTED).status).toBe("pass");
    expect(versionsCheck({ claude: "2.1.353", swttch: "0.39.2" }, SUPPORTED).status).toBe("pass");
    const unknown = versionsCheck({ claude: "2.1.333", swttch: null }, SUPPORTED);
    expect(unknown).toMatchObject({ status: "warn", details: ["swttch version unknown"] });
  });

  it("versions: newer than the last tested is a note, not a warning", () => {
    const check = versionsCheck({ claude: "2.1.400", swttch: "0.39.4" }, SUPPORTED);
    expect(check.status).toBe("pass");
    expect(check.details).toEqual([
      "claude 2.1.400 is newer than the last tested 2.1.353",
      "swttch 0.39.4 is newer than the last tested 0.39.2",
    ]);
  });

  it("versions: below the minimum or known bad fails for Claude and warns for Swttch", () => {
    const low = versionsCheck({ claude: "2.1.332", swttch: "0.39.0" }, SUPPORTED);
    expect(low.status).toBe("fail");
    expect(low.details).toEqual([
      "claude 2.1.332 is below the minimum 2.1.333 (supported-versions.json)",
      "swttch 0.39.0 is below the minimum 0.39.1 (supported-versions.json)",
    ]);
    expect(versionsCheck({ claude: "2.1.340" }, SUPPORTED)).toMatchObject({
      status: "fail",
      details: ["claude 2.1.340 is known to be bad (supported-versions.json)"],
    });
    const swttchOnly = versionsCheck({ claude: "2.1.333", swttch: "0.39.0" }, SUPPORTED);
    expect(swttchOnly.status).toBe("warn");
  });

  it("versions: a version that does not compare warns", () => {
    expect(versionsCheck({ claude: "2.1.x" }, SUPPORTED).status).toBe("warn");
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

  it("install.shim: the node script (Windows) is 'present', not 'executable'; the shell shim keeps its words", () => {
    const facts = (shimExecutable: boolean, node: boolean, more: Partial<InstallFacts> = {}) => ({
      blockProblems: [],
      holdProblems: [],
      shimExecutable,
      ...(node ? { shimIsNodeScript: true } : {}),
      ...more,
      mcp: {
        serverExpected: false,
        allowRuleExpected: false,
        serverState: null,
        allowRulePresent: true,
      },
    });
    const sh = installChecks(facts(false, false))[1];
    expect(sh).toMatchObject({ title: "Hook shim is executable", status: "fail" });
    expect(sh?.details).toEqual(["the hook shim is missing or not executable"]);
    const nodeOk = installChecks(facts(true, true))[1];
    expect(nodeOk).toMatchObject({
      id: "install.shim",
      title: "Hook shim is installed",
      status: "pass",
    });
    expect(nodeOk?.details).toEqual(["the hook shim script is present"]);
    expect(installChecks(facts(false, true))[1]?.details).toEqual([
      "the hook shim script is missing",
    ]);
    for (const [more, words] of [
      [{ shimStale: true }, "not this version's"],
      [{ hooksOff: true }, "gets no hooks"],
    ] as const) {
      const check = installChecks(facts(true, false, more))[1];
      expect(check?.status).toBe("fail");
      expect(check?.details.join()).toContain(words);
    }
  });

  it("install: facts pass or fail each; no manifest warns each; fixture mode skips each", () => {
    const good = installChecks({
      blockProblems: [],
      holdProblems: [],
      shimExecutable: true,
      mcp: {
        serverExpected: true,
        allowRuleExpected: true,
        serverState: "ours",
        allowRulePresent: true,
      },
    });
    expect(good.map((c) => c.status)).toEqual(Array(4).fill("pass"));
    const bad = installChecks({
      blockProblems: ["Stop: 0 agent-hub groups, expected 1"],
      holdProblems: ["no agent-hub PermissionRequest hook is installed"],
      shimExecutable: false,
      mcp: {
        serverExpected: true,
        allowRuleExpected: true,
        serverState: "foreign",
        allowRulePresent: false,
      },
    });
    expect(bad.map((c) => c.status)).toEqual(Array(4).fill("fail"));
    expect(bad[3]).toMatchObject({
      id: "install.hold",
      details: ["no agent-hub PermissionRequest hook is installed"],
    });
    expect(bad[2]?.details).toEqual([
      "MCP server agent-hub is foreign, not ours",
      "the share tool's allow rule is missing from settings.json",
    ]);
    const none = installChecks({
      blockProblems: [],
      holdProblems: [],
      shimExecutable: true,
      mcp: {
        serverExpected: false,
        allowRuleExpected: false,
        serverState: null,
        allowRulePresent: true,
      },
    });
    expect(none[2]).toMatchObject({
      id: "install.mcp",
      status: "warn",
      details: ["the manifest records no MCP server or allow rule"],
    });
    expect(installChecks(null).map((c) => [c.status, c.details])).toEqual(
      Array(4).fill(["warn", ["not installed in this home"]]),
    );
    expect(installChecks("skip").map((c) => c.status)).toEqual(Array(4).fill("skip"));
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

  it("sdk.version: live fails when unreadable or too low; a fixture only warns; newer is a note", () => {
    expect(sdkVersionCheck("0.3.333", SDK_RANGE, "live").status).toBe("pass");
    expect(sdkVersionCheck("0.3.400", SDK_RANGE, "live")).toMatchObject({
      status: "pass",
      details: ["sdk 0.3.400 is newer than the last tested 0.3.333"],
    });
    expect(sdkVersionCheck("0.3.100", SDK_RANGE, "live")).toMatchObject({
      status: "fail",
      details: ["sdk 0.3.100 is below the minimum 0.3.333 (supported-versions.json)"],
    });
    expect(sdkVersionCheck(null, SDK_RANGE, "live").status).toBe("fail");
    expect(sdkVersionCheck("0.3.100", SDK_RANGE, "fixture").status).toBe("warn");
    // FB-105: in a bundle with a pin, anything but the pinned version names the remedy.
    expect(sdkVersionCheck("0.3.333", SDK_RANGE, "live", "0.3.333").status).toBe("pass");
    for (const found of [null, "0.3.400"]) {
      const check = sdkVersionCheck(found, SDK_RANGE, "live", "0.3.333");
      expect(check.status).toBe("fail");
      expect(check.details.join(" ")).toContain('run "agent-hub setup"');
    }
    expect(sdkVersionCheck(null, SDK_RANGE, "fixture")).toMatchObject({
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
});
