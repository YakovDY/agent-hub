/**
 * Doctor's remote section (E06 story 6.5, AD-78): every row of the plan's I/O matrix through
 * `remoteChecks` on sample fixtures, the allowlist at the process boundary (`remoteExec` refuses
 * before spawning), the live doctor on stub `tailscale`/`lsof` executables that log their argv,
 * and `remote setup` (prints only; runs nothing). No real Tailscale, `lsof`, port or home.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { posixOnly } from "../../../test-support/platform.ts";
import {
  isAllowedRemoteArgv,
  parseFunnelStatus,
  parseLsofListen,
  parseServeStatus,
  parseTailscaleStatus,
  type RemoteExec,
  type RemoteInput,
  remoteChecks,
  remoteExec,
} from "../src/doctor/remote.ts";
import type { Check } from "../src/doctor/report.ts";
import { run } from "../src/main.ts";
import {
  createTempHome,
  fakeIo,
  readCalls,
  type TempHome,
  testContext,
  writeConfig,
} from "./install-support.ts";

const gated = posixOnly("lsof and shell stubs on PATH");

const FIX = new URL("./fixtures/remote/", import.meta.url);
const fx = (name: string) => readFileSync(new URL(name, FIX), "utf8");

const API = 47900;
const HOOK = 47901;

interface Scenario {
  status?: string | null;
  serve?: string;
  funnel?: string;
  lsof?: string;
  lsofCode?: number;
  statusCode?: number;
}

function exec(s: Scenario): { exec: RemoteExec; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    exec: async (role, args) => {
      calls.push(`${role} ${args.join(" ")}`);
      const key = `${role} ${args.join(" ")}`;
      if (key === "tailscale status --json") {
        return { code: s.statusCode ?? 0, stdout: s.status ?? fx("status-running.json") };
      }
      if (key === "tailscale serve status --json") {
        return { code: 0, stdout: s.serve ?? fx("serve-good.json") };
      }
      if (key === "tailscale funnel status") {
        return { code: 0, stdout: s.funnel ?? fx("funnel-off.txt") };
      }
      return { code: s.lsofCode ?? 0, stdout: s.lsof ?? fx("lsof-loopback.txt") };
    },
  };
}

async function checks(
  s: Scenario,
  over: Partial<RemoteInput> = {},
  /** The arguments of the one call that gets no answer in time. */
  silent?: string,
): Promise<{ byId: Record<string, Check>; calls: string[] }> {
  const e = exec(s);
  const list = await remoteChecks({
    tailscaleBin: "/stub/tailscale",
    exec: async (role, args) =>
      args.join(" ") === silent ? { code: -1, stdout: "", timedOut: true } : e.exec(role, args),
    apiPort: API,
    hookPort: HOOK,
    corePid: 12345,
    remoteOrigin: "https://desk.tail1234.ts.net",
    projectNames: ["Private Client"],
    ...over,
  });
  return { byId: Object.fromEntries(list.map((c) => [c.id, c])), calls: e.calls };
}

const IDS = [
  "remote.tailscale",
  "remote.serve",
  "remote.funnel",
  "remote.origin",
  "remote.name",
  "remote.listen",
];

describe("remote doctor checks (matrix)", () => {
  it("good: every check passes and the four allowed commands ran", async () => {
    const { byId, calls } = await checks({});
    expect(Object.keys(byId)).toEqual(IDS);
    for (const id of IDS) expect(byId[id]?.status, id).toBe("pass");
    expect(calls).toEqual([
      "tailscale status --json",
      "tailscale serve status --json",
      "tailscale funnel status",
      "lsof -nP -iTCP -sTCP:LISTEN -a -p 12345",
    ]);
  });

  it("another program on [::1] warns; no IPv6 passes and says so", async () => {
    const taken = await checks({}, { apiIpv6: "taken" });
    expect(taken.byId["remote.listen"]?.status).toBe("warn");
    expect(taken.byId["remote.listen"]?.details.join()).toContain(`[::1]:${API}`);
    const off = await checks({}, { apiIpv6: "unavailable" });
    expect(off.byId["remote.listen"]?.status).toBe("pass");
    expect(off.byId["remote.listen"]?.details.join()).toContain("none on [::1]");
  });

  it("missing mapping: empty serve or another port fails", async () => {
    for (const name of ["serve-empty.json", "serve-other-port.json"]) {
      const { byId } = await checks({ serve: fx(name) });
      expect(byId["remote.serve"]?.status, name).toBe("fail");
      expect(byId["remote.serve"]?.details.join(), name).toContain(
        `no serve mapping of https://desk.tail1234.ts.net to 127.0.0.1:${API}`,
      );
    }
  });

  it("hook mapping: a Proxy or a Foreground TCPForward to the hook port fails", async () => {
    for (const name of ["serve-hook.json", "serve-foreground-hook.json"]) {
      const { byId } = await checks({ serve: fx(name) });
      expect(byId["remote.serve"]?.status, name).toBe("fail");
      expect(byId["remote.serve"]?.details, name).toContain(
        "a serve mapping targets the hook port",
      );
    }
  });

  it("origin comparison ignores case", async () => {
    const { byId } = await checks({}, { remoteOrigin: "https://Desk.tail1234.ts.net" });
    expect(byId["remote.origin"]?.status).toBe("pass");
  });

  it("serve mapping depends on remoteOrigin: unset warns, another tunnel skips, hook still fails", async () => {
    const unset = await checks({ serve: fx("serve-empty.json") }, { remoteOrigin: null });
    expect(unset.byId["remote.serve"]?.status).toBe("warn");
    expect(unset.byId["remote.serve"]?.details.join()).toContain("(remoteOrigin not set)");
    const other = { remoteOrigin: "https://hub.example.com" };
    const skipped = await checks({ serve: fx("serve-empty.json") }, other);
    expect(skipped.byId["remote.serve"]?.status).toBe("skip");
    expect(skipped.byId["remote.origin"]?.status).toBe("skip");
    const hook = await checks({ serve: fx("serve-hook.json") }, other);
    expect(hook.byId["remote.serve"]?.status).toBe("fail");
  });

  it("Funnel on: funnel text or AllowFunnel fails remote.funnel", async () => {
    expect((await checks({ funnel: fx("funnel-on.txt") })).byId["remote.funnel"]?.status).toBe(
      "fail",
    );
    expect((await checks({ serve: fx("serve-funnel.json") })).byId["remote.funnel"]?.status).toBe(
      "fail",
    );
    expect((await checks({ funnel: fx("funnel-none.txt") })).byId["remote.funnel"]?.status).toBe(
      "pass",
    );
  });

  it("unknown shapes report drift", async () => {
    const serve = await checks({ serve: fx("serve-unknown.json") });
    expect(serve.byId["remote.serve"]?.status).toBe("fail");
    expect(serve.byId["remote.serve"]?.details[0]).toMatch(/^drift:/);
    const webNotObject = await checks({ serve: '{"Web":"x"}' });
    expect(webNotObject.byId["remote.serve"]?.details[0]).toMatch(/^drift:/);
    const funnel = await checks({ funnel: fx("funnel-unknown.txt") });
    expect(funnel.byId["remote.funnel"]?.status).toBe("fail");
    expect(funnel.byId["remote.funnel"]?.details.join()).toMatch(/drift:/);
    const status = await checks({ status: "[1]" });
    expect(status.byId["remote.tailscale"]?.details[0]).toMatch(/^drift:/);
  });

  it("no CLI: tailscale checks skip with the not-set-up reason, loopback check still runs", async () => {
    const { byId, calls } = await checks({}, { tailscaleBin: null, remoteOrigin: null });
    for (const id of IDS.slice(0, 5)) {
      expect(byId[id]?.status, id).toBe("skip");
      expect(byId[id]?.details).toEqual(["not set up (tailscale CLI not found)"]);
    }
    expect(byId["remote.listen"]?.status).toBe("pass");
    expect(calls).toEqual(["lsof -nP -iTCP -sTCP:LISTEN -a -p 12345"]);
  });

  it("FB-112: no CLI with a tailnet address warns 'not found'; in WSL it names Windows", async () => {
    for (const wsl of [false, true]) {
      const { byId } = await checks({}, { tailscaleBin: null, wsl });
      expect(byId["remote.tailscale"]?.status).toBe("warn");
      expect(byId["remote.tailscale"]?.details.join()).toContain("tailscale CLI not found");
      expect(byId["remote.tailscale"]?.details.join().includes("Tailscale of Windows")).toBe(wsl);
      for (const id of IDS.slice(1, 5)) expect(byId[id]?.status, id).toBe("skip");
    }
    const other = { tailscaleBin: null, remoteOrigin: "https://hub.example.com" };
    expect((await checks({}, other)).byId["remote.tailscale"]?.status).toBe("skip");
  });

  it("FB-112: a call with no answer in time warns 'try again', not stopped or drift", async () => {
    for (const [silent, id] of [
      ["status --json", "remote.tailscale"],
      ["serve status --json", "remote.serve"],
      ["funnel status", "remote.funnel"],
    ] as const) {
      const { byId } = await checks({}, {}, silent);
      expect(byId[id]).toMatchObject({
        status: "warn",
        details: ["Tailscale did not answer in time; try again"],
      });
      expect(Object.values(byId).filter((c) => c?.status === "fail")).toEqual([]);
    }
  });

  it("not running: warn (fail with remoteOrigin set), the rest skip", async () => {
    const stopped = { status: fx("status-stopped.json") };
    const warned = await checks(stopped, { remoteOrigin: null });
    expect(warned.byId["remote.tailscale"]).toMatchObject({
      status: "warn",
      details: ["installed but not running; fix: tailscale up"],
    });
    expect(warned.byId["remote.serve"]?.status).toBe("skip");
    const failed = await checks(stopped);
    expect(failed.byId["remote.tailscale"]?.status).toBe("fail");
    const nonZero = await checks({ statusCode: 1, status: "" }, { remoteOrigin: null });
    expect(nonZero.byId["remote.tailscale"]?.status).toBe("warn");
    expect(nonZero.calls).not.toContain("tailscale serve status --json");
  });

  it("origin: a different origin fails, an unset one warns with the command", async () => {
    const differs = await checks({}, { remoteOrigin: "https://other.tail1234.ts.net" });
    expect(differs.byId["remote.origin"]?.status).toBe("fail");
    const unset = await checks({}, { remoteOrigin: null });
    expect(unset.byId["remote.origin"]).toMatchObject({
      status: "warn",
      details: ["run agent-hub remote set-origin https://desk.tail1234.ts.net"],
    });
  });

  it("origin with a port: passes when Serve maps that port, fails when only 443 is mapped", async () => {
    const origin = "https://desk.tail1234.ts.net:47843";
    const ok = await checks({ serve: fx("serve-47843.json") }, { remoteOrigin: origin });
    expect(ok.byId["remote.serve"]?.status).toBe("pass");
    expect(ok.byId["remote.origin"]).toMatchObject({
      status: "pass",
      details: [`remoteOrigin is ${origin}`],
    });
    const bad = await checks({}, { remoteOrigin: origin });
    expect(bad.byId["remote.origin"]?.status).toBe("fail");
    expect(bad.byId["remote.origin"]?.details.join()).toContain(
      "remoteOrigin port 47843 is not a Serve HTTPS port that maps / to the API (found: 443)",
    );
    expect(bad.byId["remote.serve"]?.status).toBe("fail");
    expect(bad.byId["remote.serve"]?.details.join()).toContain(
      `no serve mapping of https://desk.tail1234.ts.net:47843 to 127.0.0.1:${API}`,
    );
  });

  it("origin unset with Serve on 47843: warns and the hint names the port", async () => {
    const { byId } = await checks({ serve: fx("serve-47843.json") }, { remoteOrigin: null });
    expect(byId["remote.serve"]?.status).toBe("pass");
    expect(byId["remote.serve"]?.details.join()).toContain(
      "https://desk.tail1234.ts.net:47843 maps",
    );
    expect(byId["remote.origin"]).toMatchObject({
      status: "warn",
      details: ["run agent-hub remote set-origin https://desk.tail1234.ts.net:47843"],
    });
  });

  it("project name: warns without printing the name; short names are ignored", async () => {
    const hit = await checks({}, { projectNames: ["Desk"] });
    expect(hit.byId["remote.name"]?.status).toBe("warn");
    expect(JSON.stringify(hit.byId["remote.name"]).toLowerCase()).not.toContain('desk"');
    expect(hit.byId["remote.name"]?.details.join()).not.toMatch(/Desk/);
    const short = await checks({}, { projectNames: ["de", "a-b"] });
    expect(short.byId["remote.name"]?.status).toBe("pass");
  });

  it("non-loopback: wildcard, [::] and a LAN IP fail naming the address", async () => {
    const wild = await checks({ lsof: fx("lsof-wildcard.txt") });
    expect(wild.byId["remote.listen"]?.status).toBe("fail");
    expect(wild.byId["remote.listen"]?.details).toEqual([`the core listens on *:${API}`]);
    const lan = await checks({ lsof: fx("lsof-lan.txt") });
    expect(lan.byId["remote.listen"]?.details).toEqual([`the core listens on 192.168.1.20:${API}`]);
    const any = parseLsofListen("COMMAND PID\nnode 1 me 1u IPv6 0x 0t0 TCP [::]:47900 (LISTEN)\n");
    expect(any).toMatchObject({ ok: true, listeners: [{ addr: "[::]", loopback: false }] });
  });

  it("core down: listen skips, name check uses no names; lsof exit 1 with no rows warns", async () => {
    const down = await checks({}, { corePid: null, projectNames: [] });
    expect(down.byId["remote.listen"]).toMatchObject({
      status: "skip",
      details: ["core not reachable"],
    });
    expect(down.byId["remote.name"]?.status).toBe("pass");
    const empty = await checks({ lsof: "", lsofCode: 1 });
    expect(empty.byId["remote.listen"]?.status).toBe("warn");
  });
});

describe("remote doctor parsers", () => {
  it("parseTailscaleStatus reads only the three fields", () => {
    expect(parseTailscaleStatus(fx("status-running.json"))).toEqual({
      ok: true,
      backendState: "Running",
      dnsName: "desk.tail1234.ts.net",
      hostName: "desk",
    });
  });

  it("parseServeStatus and parseFunnelStatus", () => {
    const opts = { apiPort: API, hookPort: HOOK, dnsName: "desk.tail1234.ts.net" };
    expect(parseServeStatus(JSON.parse(fx("serve-good.json")), opts)).toEqual({
      ok: true,
      findings: {
        apiMapped: true,
        apiHttpsPorts: [443],
        hookTargeted: false,
        funnelAllowed: false,
      },
    });
    expect(parseFunnelStatus(fx("funnel-off.txt"))).toBe("off");
    expect(parseFunnelStatus(fx("funnel-on.txt"))).toBe("on");
    expect(parseFunnelStatus(fx("funnel-unknown.txt"))).toBe("drift");
  });

  it("the allowlist is exact", () => {
    expect(isAllowedRemoteArgv("tailscale", ["status", "--json"])).toBe(true);
    expect(isAllowedRemoteArgv("tailscale", ["serve", "--bg", "--https=443", "http://x"])).toBe(
      false,
    );
    expect(isAllowedRemoteArgv("tailscale", ["funnel", "443", "on"])).toBe(false);
    expect(isAllowedRemoteArgv("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-a", "-p", "1"])).toBe(
      true,
    );
    expect(isAllowedRemoteArgv("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-a", "-p", "1;ls"])).toBe(
      false,
    );
    expect(isAllowedRemoteArgv("lsof", ["status", "--json"])).toBe(false);
  });
});

function stub(path: string, body: string): void {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

gated.describe("remote doctor at the process boundary", { timeout: 60_000 }, () => {
  let t: TempHome;
  let admin: Server | null = null;
  let log: string;

  beforeEach(() => {
    t = createTempHome();
    log = join(t.root, "stub-calls.log");
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => (admin ? admin.close(() => resolve()) : resolve()));
    admin = null;
    t.cleanup();
  });

  function tailscaleStub(bin: string): void {
    const d = (n: string) => new URL(n, FIX).pathname;
    stub(
      bin,
      [
        `printf '%s\\n' "tailscale $*" >> '${log}'`,
        'case "$*" in',
        `"status --json") cat '${d("status-running.json")}' ;;`,
        `"serve status --json") cat '${d("serve-good.json")}' ;;`,
        `"funnel status") cat '${d("funnel-off.txt")}' ;;`,
        "esac",
      ].join("\n"),
    );
  }

  it("remoteExec refuses a mutating argv before spawning", async () => {
    const bin = join(t.root, "stub", "tailscale");
    tailscaleStub(bin);
    await expect(
      remoteExec("tailscale", bin, ["serve", "--bg", "--https=443", "http://127.0.0.1:1"]),
    ).rejects.toThrow(/refuses/);
    await expect(remoteExec("tailscale", bin, ["funnel", "443", "on"])).rejects.toThrow(/refuses/);
    expect(existsSync(log)).toBe(false);
    const ok = await remoteExec("tailscale", bin, ["status", "--json"]);
    expect(ok.code).toBe(0);
    expect(readFileSync(log, "utf8")).toBe("tailscale status --json\n");
  });

  it("live doctor runs only the four allowed argvs and prints no project name", async () => {
    mkdirSync(t.stateDir, { recursive: true, mode: 0o700 });
    writeConfig(t, { remoteOrigin: "https://desk.tail1234.ts.net", apiPort: 0, hookPort: 0 });
    const tsDir = join(t.root, "ts");
    mkdirSync(tsDir);
    tailscaleStub(join(tsDir, "tailscale"));
    const lsofBin = join(t.root, "stub", "lsof2");
    stub(
      lsofBin,
      `printf '%s\\n' "lsof $*" >> '${log}'\ncat '${new URL("lsof-loopback.txt", FIX).pathname}'`,
    );
    const census = {
      hookFields: {},
      poll: { at: null, rowKeySets: [], unknownStatuses: [] },
      swttch: { health: "ok", backends: [] },
      history: { status: "no_project", keys: [] },
      projectNames: ["Private Client"],
    };
    const status = {
      coreVersion: "0.1.0",
      apiVersion: 1,
      epoch: "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
      pid: 12345,
      startedAt: "2026-12-01T10:00:00.000Z",
      ports: { api: API, hook: HOOK },
      counts: { devices: 0, projects: 0, sessions: 0, sockets: 0 },
      health: { store: "ok" },
    };
    admin = createServer((request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(request.url === "/admin/v1/status" ? status : census));
    });
    await new Promise<void>((resolve) => admin?.listen(join(t.stateDir, "admin.sock"), resolve));

    const ctx = testContext(t, 0, {
      lsof: lsofBin,
      env: { HOME: t.home, PATH: `/usr/bin:/bin:${tsDir}` },
    });
    const io = fakeIo();
    await run(["doctor", "--json"], io.io, ctx);
    const report = JSON.parse(io.out.join("")) as { checks: Check[] };
    const remote = report.checks.filter((c) => c.id.startsWith("remote."));
    expect(remote.map((c) => c.id)).toEqual(IDS);
    for (const c of remote) expect(c.status, `${c.id} ${c.details}`).toBe("pass");
    expect(readFileSync(log, "utf8").split("\n").filter(Boolean)).toEqual([
      "tailscale status --json",
      "tailscale serve status --json",
      "tailscale funnel status",
      "lsof -nP -iTCP -sTCP:LISTEN -a -p 12345",
    ]);
    expect(JSON.stringify(report)).not.toMatch(/Private Client|peer-secret|100\.64/);
    expect(readCalls(t)).toEqual([]);
  });

  it("remote setup prints the commands with the ports and runs nothing", async () => {
    mkdirSync(t.stateDir, { recursive: true });
    writeFileSync(join(t.stateDir, "config.json"), '{"apiPort":47900,"hookPort":47901}\n');
    const tsDir = join(t.root, "ts");
    mkdirSync(tsDir);
    tailscaleStub(join(tsDir, "tailscale"));
    const ctx = testContext(t, 0, { env: { HOME: t.home, PATH: `/usr/bin:/bin:${tsDir}` } });
    const io = fakeIo();
    expect(await run(["remote", "setup"], io.io, ctx)).toBe(0);
    const text = io.out.join("");
    expect(text).toContain("tailscale serve --bg --https=47843 http://127.0.0.1:47900");
    expect(text).toContain("set-origin https://<name>.<tailnet>.ts.net:47843");
    expect(text).toContain("443 stays free for local dev servers (DDEV)");
    expect(text).toContain("never map the hook port 47901");
    expect(text).toContain("agent-hub pair --remote");
    expect(text).toContain("launchctl kickstart -k");
    expect(existsSync(log)).toBe(false);
    expect(readCalls(t)).toEqual([]);
    expect(existsSync(t.lsofCallsLog)).toBe(false);
    const extra = fakeIo();
    expect(await run(["remote", "setup", "now"], extra.io, ctx)).toBe(2);
  });
});
