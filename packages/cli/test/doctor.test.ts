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
import { readEvents } from "@agent-hub/provider-claude/setup/settings-block";
import { readEventFields } from "@agent-hub/provider-claude/setup/sources";
import { HOST_PROTOCOL_VERSION } from "@agent-hub/session-host/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { posixOnly } from "../../../test-support/platform.ts";
import { serviceChecks } from "../src/doctor/checks.ts";
import { type DoctorReport, formatReport } from "../src/doctor/report.ts";
import { plistNodePath } from "../src/doctor/sources.ts";
import type { InstallContext } from "../src/install/context.ts";
import { run } from "../src/main.ts";
import {
  createTempHome,
  EVENTS_PATH,
  fakeIo,
  readCalls,
  type TempHome,
  testContext,
  withClaudeInputs,
  writeConfig,
} from "./install-support.ts";

/** The last tested Claude Code, which is also the newest recording: raised with every check. */
const TESTED_CLAUDE = (
  JSON.parse(
    readFileSync(
      new URL("../../provider-claude/src/supported-versions.json", import.meta.url),
      "utf8",
    ),
  ) as { claude: { testedUpTo: string } }
).claude.testedUpTo;

/** Swttch (PhpStorm sharing) is macOS-only (U5): doctor has its check on macOS only. */
const SWTTCH = process.platform === "darwin";
const SWTTCH_CHECKS = SWTTCH ? ["swttch.capabilities"] : [];
const gated = posixOnly("launchctl stub, shell claude stub and macOS paths");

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

function census(overrides: Partial<AdminCensus> = {}): AdminCensus {
  const events = readEventFields(EVENTS_PATH);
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

describe("doctor checks (CLI)", () => {
  it("service install: facts pass or fail each; no manifest warns each; fixture mode skips each", () => {
    expect(
      serviceChecks({ launchctlPrintOk: true, nodePathExists: true, metaOk: true }).map(
        (c) => c.status,
      ),
    ).toEqual(Array(3).fill("pass"));
    const bad = serviceChecks({ launchctlPrintOk: false, nodePathExists: false, metaOk: false });
    expect(bad.map((c) => c.status)).toEqual(Array(3).fill("fail"));
    expect(
      serviceChecks({ launchctlPrintOk: true, nodePathExists: null, metaOk: true })[1],
    ).toMatchObject({
      id: "install.node",
      status: "fail",
      details: ["the plist's ProgramArguments cannot be read"],
    });
    expect(serviceChecks(null).map((c) => [c.status, c.details])).toEqual(
      Array(3).fill(["warn", ["not installed in this home"]]),
    );
    expect(serviceChecks("skip").map((c) => c.status)).toEqual(Array(3).fill("skip"));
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

gated.describe("agent-hub doctor (live)", { timeout: 60_000 }, () => {
  let t: TempHome;
  let ctx: InstallContext;
  let admin: Server | null = null;
  let meta: Server | null = null;
  let body: AdminCensus;

  beforeEach(() => {
    t = createTempHome();
    ctx = testContext(t, 0);
    body = census();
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
      ...SWTTCH_CHECKS,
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

  it("FB-106: interface.folder appears only when interfaceDir is set; a bad one only warns", async () => {
    writeConfig(t, { claudeBin: writeClaude(t, "2.1.333", [ROW]) });
    await startAdmin();
    expect(statusOf((await doctorJson(ctx)).report, "interface.folder")).toBeUndefined();
    writeConfig(t, {
      claudeBin: writeClaude(t, "2.1.333", [ROW]),
      interfaceDir: join(t.home, "gone"),
    });
    const { code, report } = await doctorJson(ctx);
    expect(code).toBe(0);
    expect(statusOf(report, "interface.folder")).toBe("warn");
  });

  it("text and --json give the same checks", async () => {
    writeConfig(t, { claudeBin: writeClaude(t, "2.1.400", [{ ...ROW, foo: 1 }]) });
    await startAdmin();
    const { report } = await doctorJson(ctx);
    const { code, out } = await doctor([], ctx);
    expect(code).toBe(0);
    expect(out).toBe(formatReport(report));
    // Newer than the last tested is a note: doctor stays green for it.
    expect(statusOf(report, "versions")).toBe("pass");
    expect(detailsOf(report, "versions")).toContain(
      `claude 2.1.400 is newer than the last tested ${TESTED_CLAUDE}`,
    );
    expect(detailsOf(report, "agents.live")).toEqual(["unknown row key foo"]);
  });

  it("X7: off macOS doctor prints no Swttch check, version or text", async () => {
    writeConfig(t, { claudeBin: writeClaude(t, "2.1.333", [ROW]) });
    body = census({
      swttch: { health: "ok", backends: [{ actions: ALL_ACTIONS, version: "0.39.4" }] },
    });
    await startAdmin();
    const { report } = await doctorJson({ ...ctx, platform: "linux" });
    const ids = (report as { checks: Array<{ id: string }> }).checks.map((check) => check.id);
    expect(ids).not.toContain("swttch.capabilities");
    expect(ids).toContain("versions");
    expect(JSON.stringify(report).toLowerCase()).not.toContain("swttch");
  });

  it("a census backend version of 0.39.4 is named in the versions line, never unknown", async () => {
    writeConfig(t, { claudeBin: writeClaude(t, "2.1.333", [ROW]) });
    body = census({
      swttch: { health: "ok", backends: [{ actions: ALL_ACTIONS, version: "0.39.4" }] },
    });
    await startAdmin();
    const { report } = await doctorJson(ctx);
    const details = detailsOf(report, "versions").join(" ");
    // Swttch (PhpStorm sharing) is macOS-only (U5): elsewhere doctor does not look for it.
    if (SWTTCH) expect(details).toContain("swttch 0.39.4");
    else expect(details).not.toContain("swttch");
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
    body = census({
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
    expect(detailsOf(first.report, "versions")).toEqual(
      SWTTCH
        ? ["swttch version unknown"]
        : [`claude 2.1.400 is newer than the last tested ${TESTED_CLAUDE}`],
    );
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
    if (SWTTCH) {
      expect(detailsOf(first.report, "swttch.capabilities")).toEqual([
        "answer_tool missing (needed by E03)",
      ]);
    }

    writeConfig(t, { claudeBin: writeClaude(t, "2.1.333", [ROW, noCwd]) });
    body = census();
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
    body = census({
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
    // No fixture was recorded for Claude 2.1.400: the newest older recording is used and named.
    expect(statusOf(report, "conversation.sdk")).toBe("pass");
    expect(detailsOf(report, "conversation.sdk").join(" ")).toContain(
      `recorded with Claude Code ${TESTED_CLAUDE}`,
    );
    // An SDK below the baseline's minimum fails.
    const other = join(t.root, "sdk-package.json");
    writeFileSync(other, JSON.stringify({ version: "0.1.0" }));
    const second = await doctorJson(withClaudeInputs(ctx, { sdkPackagePath: other }));
    expect(detailsOf(second.report, "sdk.version")).toEqual([
      "sdk 0.1.0 is below the minimum 0.3.333 (supported-versions.json)",
    ]);
    const unreadable = await doctorJson(
      withClaudeInputs(ctx, { sdkPackagePath: join(t.root, "missing.json") }),
    );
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
      ...SWTTCH_CHECKS,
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

gated.describe("agent-hub doctor --fixture", { timeout: 30_000 }, () => {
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
      ...SWTTCH_CHECKS,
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
    if (SWTTCH) expect(statusOf(report, "swttch.capabilities")).toBe("pass");
    // Swttch 0.39.1 reports no version (OQ-E01-5).
    if (SWTTCH) expect(detailsOf(report, "versions")).toEqual(["swttch version unknown"]);
    else expect(detailsOf(report, "versions").join(" ")).not.toContain("swttch");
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
      expect(detailsOf(report, "versions").join(" ")).not.toMatch(
        /claude 2\.1\.334 is (?!supported)/,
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
      `claude 2.1.400 is newer than the last tested ${TESTED_CLAUDE}`,
      ...(SWTTCH ? ["swttch 0.39.1 is supported"] : []),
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
    const baseline = await doctor(
      ["--fixture", dir],
      withClaudeInputs(ctx, { supportedVersionsPath: join(dir, "missing.json") }),
    );
    expect(baseline.code).toBe(2);
    expect(baseline.err).toContain("supported-versions.json cannot be read");
    expect(readEvents(EVENTS_PATH).length).toBeGreaterThan(0);
  });
});
