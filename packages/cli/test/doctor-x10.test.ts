import { readServiceFacts } from "../src/doctor/sources.ts";
import { readInstallConfig } from "../src/install/context.ts";
/**
 * FB-82 X10: doctor and remote access per OS. Every win32 and linux branch runs through injected
 * platform, exec, file and network functions; no `netstat`, `/proc`, `icacls`, `tailscale` or
 * Windows exists here. Samples marked "from knowledge" are written from the documented formats,
 * not recorded on that OS (no Windows PC or Linux host was available).
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AclInspect, WinAcl } from "@agent-hub/platform/acl";
import { createFileGuard } from "@agent-hub/platform/fs";
import { WINDOWS_NOT_CALLABLE } from "@agent-hub/platform/service";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aclCheck } from "../src/doctor/acl.ts";
import { type ServiceFacts, serviceChecks } from "../src/doctor/checks.ts";
import {
  type ConnectIo,
  connectProbe,
  isLoopbackAddr,
  type ProcIo,
  parseNetstat,
  parseProcNetTcp,
  readProcListeners,
} from "../src/doctor/listeners.ts";
import {
  findTailscale,
  isAllowedRemoteArgv,
  type RemoteExec,
  type RemoteInput,
  remoteChecks,
  remoteExec,
} from "../src/doctor/remote.ts";
import { secureStateAcl } from "../src/install/acl.ts";
import { type InstallContext, installPaths } from "../src/install/context.ts";
import { run } from "../src/main.ts";
import {
  createTempHome,
  fakeIo,
  freeInstallOffset,
  type TempHome,
  testContext,
  writeConfig,
} from "./install-support.ts";

const FIX = new URL("./fixtures/remote/", import.meta.url);
const fx = (name: string) => readFileSync(new URL(name, FIX), "utf8");

// ---- samples ----------------------------------------------------------------------------------

/** `netstat -ano` on Windows 11, English (from knowledge). pid 4321 is the core. */
const NETSTAT_LOOPBACK = `
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1032
  TCP    127.0.0.1:47900        0.0.0.0:0              LISTENING       4321
  TCP    127.0.0.1:47901        0.0.0.0:0              LISTENING       4321
  TCP    127.0.0.1:50321        127.0.0.1:47900        ESTABLISHED     4321
  TCP    [::]:445               [::]:0                 LISTENING       4
  TCP    [::1]:47900            [::]:0                 LISTENING       4321
  UDP    0.0.0.0:5353           *:*                                    2200
`;
/** The same on a Ukrainian Windows: only the state word differs (from knowledge). */
const NETSTAT_UK = NETSTAT_LOOPBACK.replaceAll("LISTENING", "ПРОСЛУХУВАННЯ").replaceAll(
  "ESTABLISHED",
  "ВСТАНОВЛЕНО",
);
const NETSTAT_WILDCARD = NETSTAT_LOOPBACK.replace("127.0.0.1:47901 ", "0.0.0.0:47901   ");
const NETSTAT_LAN = NETSTAT_LOOPBACK.replace(
  "127.0.0.1:47900        0.0.0.0:0",
  "192.168.1.20:47900     0.0.0.0:0",
);

/** `/proc/net/tcp` header and rows of a 6.x kernel (from knowledge of the format). */
const PROC_TCP_HEADER =
  "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";
const row = (n: number, local: string, st: string, inode: number) =>
  `   ${n}: ${local} 00000000:0000 ${st} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0000000000000000 100 0 0 10 0`;
const PROC_TCP_LOOPBACK = [
  PROC_TCP_HEADER,
  row(0, "0100007F:B8DC", "0A", 41001), // 127.0.0.1:47324
  row(1, "0100007F:B8DD", "0A", 41002),
  row(2, "00000000:0016", "0A", 999), // 0.0.0.0:22, another process
  row(3, "0100007F:B8DC", "01", 41003), // established: ignored
].join("\n");
const PROC_TCP6 = [
  PROC_TCP_HEADER,
  row(0, "00000000000000000000000001000000:B8DC", "0A", 41004), // [::1]:47324
  row(1, "00000000000000000000000000000000:B8DD", "0A", 41005), // [::]:47325
  row(2, "0000000000000000FFFF00000100007F:B8DE", "0A", 41006), // [::ffff:127.0.0.1]
].join("\n");

const APIP = 47324;
const HOOKP = 47325;

// ---- listeners --------------------------------------------------------------------------------

describe("isLoopbackAddr", () => {
  it("knows every spelling of loopback and nothing else", () => {
    for (const a of ["127.0.0.1", "127.9.9.9", "[::1]", "::1", "localhost", "[::ffff:127.0.0.1]"]) {
      expect(isLoopbackAddr(a), a).toBe(true);
    }
    for (const a of ["0.0.0.0", "*", "[::]", "192.168.1.2", "[fe80::1]", "10.127.0.1"]) {
      expect(isLoopbackAddr(a), a).toBe(false);
    }
  });
});

describe("parseNetstat (win32)", () => {
  it("lists only the pid's LISTEN rows, in English and Ukrainian output", () => {
    for (const text of [NETSTAT_LOOPBACK, NETSTAT_UK, NETSTAT_LOOPBACK.replaceAll("\n", "\r\n")]) {
      const parsed = parseNetstat(text, 4321);
      expect(parsed).toEqual({
        ok: true,
        listeners: [
          { addr: "127.0.0.1", port: 47900, loopback: true },
          { addr: "127.0.0.1", port: 47901, loopback: true },
          { addr: "[::1]", port: 47900, loopback: true },
        ],
      });
    }
  });

  it("flags a wildcard or LAN listener of the pid, not of another pid", () => {
    const wild = parseNetstat(NETSTAT_WILDCARD, 4321);
    expect(wild.ok && wild.listeners.filter((l) => !l.loopback)).toEqual([
      { addr: "0.0.0.0", port: 47901, loopback: false },
    ]);
    const lan = parseNetstat(NETSTAT_LAN, 4321);
    expect(lan.ok && lan.listeners.filter((l) => !l.loopback).map((l) => l.addr)).toEqual([
      "192.168.1.20",
    ]);
    const other = parseNetstat(NETSTAT_LOOPBACK, 4);
    expect(other).toEqual({ ok: true, listeners: [{ addr: "[::]", port: 445, loopback: false }] });
  });

  it("drift: no TCP rows, or a row with no addr:port", () => {
    expect(parseNetstat("The requested operation requires elevation.", 1).ok).toBe(false);
    expect(parseNetstat("  TCP    nonsense   other   LISTENING   1", 1).ok).toBe(false);
  });
});

describe("/proc parsing (linux)", () => {
  it("decodes IPv4 and IPv6 host-order words and keeps LISTEN rows with their inode", () => {
    expect(parseProcNetTcp(PROC_TCP_LOOPBACK, false).listeners).toEqual([
      { addr: "127.0.0.1", port: 47324, loopback: true, inode: "41001" },
      { addr: "127.0.0.1", port: 47325, loopback: true, inode: "41002" },
      { addr: "0.0.0.0", port: 22, loopback: false, inode: "999" },
    ]);
    expect(
      parseProcNetTcp(PROC_TCP6, true).listeners.map((l) => [l.addr, l.port, l.loopback]),
    ).toEqual([
      ["[::1]", 47324, true],
      ["[::]", 47325, false],
      ["[::ffff:127.0.0.1]", 47326, true],
    ]);
  });

  it("a row of another width is a format problem", () => {
    expect(
      parseProcNetTcp(`${PROC_TCP_HEADER}\n${row(0, "0100007F:B8DC", "0A", 1)}`, true).bad,
    ).toBe(true);
  });

  function procIo(
    over: Partial<Record<"tcp" | "tcp6" | "fds" | "fdsError", unknown>> = {},
  ): ProcIo {
    const fds = (over.fds as Record<string, string> | undefined) ?? {
      "0": "pipe:[1]",
      "3": "socket:[41001]",
      "4": "socket:[41002]",
      "5": "socket:[41004]",
    };
    return {
      readText: async (path) => {
        if (path === "/proc/net/tcp") return (over.tcp as string | undefined) ?? PROC_TCP_LOOPBACK;
        if (path === "/proc/net/tcp6") {
          const text = over.tcp6 as string | null | undefined;
          if (text === null) throw Object.assign(new Error("no ipv6"), { code: "ENOENT" });
          return text ?? PROC_TCP6;
        }
        throw new Error(path);
      },
      readDir: async (path) => {
        if (over.fdsError) throw Object.assign(new Error("denied"), { code: "EACCES" });
        expect(path).toBe("/proc/4321/fd");
        return Object.keys(fds);
      },
      readLink: async (path) => fds[path.split("/").pop() as string] ?? "x",
    };
  }

  it("only the sockets the pid owns count", async () => {
    expect(await readProcListeners(4321, procIo())).toEqual({
      ok: true,
      listeners: [
        { addr: "127.0.0.1", port: 47324, loopback: true },
        { addr: "127.0.0.1", port: 47325, loopback: true },
        { addr: "[::1]", port: 47324, loopback: true },
      ],
    });
    const wild = await readProcListeners(
      4321,
      procIo({ fds: { "3": "socket:[41005]", "4": "socket:[999]" } }),
    );
    expect(
      wild.ok && wild.listeners.filter((l) => !l.loopback).map((l) => `${l.addr}:${l.port}`),
    ).toEqual(["0.0.0.0:22", "[::]:47325"]);
  });

  it("no IPv6 table is fine; no IPv4 table or an unreadable fd directory is not", async () => {
    expect((await readProcListeners(4321, procIo({ tcp6: null }))).ok).toBe(true);
    expect(await readProcListeners(4321, procIo({ fdsError: true }))).toEqual({
      ok: false,
      why: "/proc cannot be read (EACCES)",
    });
    // A short non-empty row is a format problem, not "no listeners".
    expect(await readProcListeners(4321, procIo({ tcp: "header\ngarbage row" }))).toEqual({
      ok: false,
      why: "/proc/net/tcp has an unknown row format",
    });
    expect(parseProcNetTcp(`${PROC_TCP_HEADER}\nshort row\n`, false).bad).toBe(true);
  });

  it("an fd that cannot be read (not one that closed meanwhile) makes the list partial", async () => {
    const io = procIo();
    const denied: ProcIo = {
      ...io,
      readLink: async (path) => {
        if (path.endsWith("/4")) throw Object.assign(new Error("denied"), { code: "EACCES" });
        return io.readLink(path);
      },
    };
    expect(await readProcListeners(4321, denied)).toEqual({
      ok: false,
      why: "/proc cannot be read (EACCES)",
    });
    const gone: ProcIo = {
      ...io,
      readLink: async (path) => {
        if (path.endsWith("/4")) throw Object.assign(new Error("gone"), { code: "ENOENT" });
        return io.readLink(path);
      },
    };
    expect((await readProcListeners(4321, gone)).ok).toBe(true);
  });
});

describe("connectProbe", () => {
  const io = (
    answers: Record<string, "open" | "closed" | "unknown">,
    addresses: string[],
  ): ConnectIo => ({
    addresses: () => addresses,
    connect: async (host, port) => answers[`${host}:${port}`] ?? "closed",
  });

  it("collects the answering addresses, with IPv6 bracketed", async () => {
    const out = await connectProbe(
      [APIP, HOOKP, APIP],
      io(
        { "192.168.1.20:47325": "open", "2001:db8::2:47324": "open", "10.0.0.5:47324": "unknown" },
        ["192.168.1.20", "2001:db8::2", "10.0.0.5"],
      ),
    );
    expect(out).toEqual({
      open: ["192.168.1.20:47325", "[2001:db8::2]:47324"],
      probed: 3,
      refused: 3,
      unknown: 1,
    });
  });

  it("port 0 is not probed", async () => {
    const connect = vi.fn(async () => "closed" as const);
    await connectProbe([0, APIP], { addresses: () => ["10.0.0.5"], connect });
    expect(connect).toHaveBeenCalledTimes(1);
  });
});

// ---- remoteChecks per OS ----------------------------------------------------------------------

function execFor(handlers: Record<string, { code: number; stdout: string }>): {
  exec: RemoteExec;
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    exec: async (role, args) => {
      const key = `${role} ${args.join(" ")}`;
      calls.push(key);
      return handlers[key] ?? { code: -1, stdout: "" };
    },
  };
}

async function listen(
  over: Partial<RemoteInput>,
  handlers: Record<string, { code: number; stdout: string }> = {},
) {
  const e = execFor(handlers);
  const list = await remoteChecks({
    tailscaleBin: null,
    exec: e.exec,
    apiPort: APIP,
    hookPort: HOOKP,
    corePid: 4321,
    remoteOrigin: null,
    projectNames: [],
    ...over,
  });
  return { check: list.find((c) => c.id === "remote.listen"), calls: e.calls, list };
}

describe("remote.listen per OS", () => {
  it("win32: netstat -ano by pid; loopback passes, wildcard and LAN fail, Ukrainian output works", async () => {
    const ok = await listen(
      { platform: "win32" },
      { "netstat -ano": { code: 0, stdout: NETSTAT_LOOPBACK } },
    );
    expect(ok.check).toMatchObject({ status: "pass", details: ["3 listener(s), all on loopback"] });
    expect(ok.calls).toEqual(["netstat -ano"]);
    const uk = await listen(
      { platform: "win32" },
      { "netstat -ano": { code: 0, stdout: NETSTAT_UK } },
    );
    expect(uk.check?.status).toBe("pass");
    const wild = await listen(
      { platform: "win32" },
      { "netstat -ano": { code: 0, stdout: NETSTAT_WILDCARD } },
    );
    expect(wild.check).toMatchObject({
      status: "fail",
      details: ["the core listens on 0.0.0.0:47901"],
    });
    const lan = await listen(
      { platform: "win32" },
      { "netstat -ano": { code: 0, stdout: NETSTAT_LAN } },
    );
    expect(lan.check).toMatchObject({
      status: "fail",
      details: ["the core listens on 192.168.1.20:47900"],
    });
  });

  it("win32: a pid with no listener warns; no lsof is ever run", async () => {
    const none = await listen(
      { platform: "win32", corePid: 77 },
      { "netstat -ano": { code: 0, stdout: NETSTAT_LOOPBACK } },
    );
    expect(none.check).toMatchObject({
      status: "warn",
      details: ["no listening sockets found for the core"],
    });
    expect(none.calls.some((c) => c.startsWith("lsof"))).toBe(false);
  });

  it("linux: reads /proc, runs no program", async () => {
    const procIo: ProcIo = {
      readDir: async () => ["3", "5"],
      readLink: async (p) => (p.endsWith("/3") ? "socket:[41001]" : "socket:[41005]"),
      readText: async (p) => (p === "/proc/net/tcp" ? PROC_TCP_LOOPBACK : PROC_TCP6),
    };
    const found = await listen({ platform: "linux", procIo });
    expect(found.check).toMatchObject({
      status: "fail",
      details: ["the core listens on [::]:47325"],
    });
    expect(found.calls).toEqual([]);
    const fine = await listen({
      platform: "linux",
      procIo: { ...procIo, readLink: async () => "socket:[41001]" },
    });
    expect(fine.check?.status).toBe("pass");
  });

  it("linux and win32 fall back to the connect probe, and call it partial", async () => {
    const denied: ProcIo = {
      readDir: async () => {
        throw Object.assign(new Error("x"), { code: "EACCES" });
      },
      readLink: async () => "",
      readText: async () => "",
    };
    const quiet: ConnectIo = {
      addresses: () => ["192.168.1.20", "10.0.0.5"],
      connect: async () => "closed",
    };
    const partial = await listen({ platform: "linux", procIo: denied, connectIo: quiet });
    expect(partial.check?.status).toBe("warn");
    expect(partial.check?.details[0]).toContain("/proc cannot be read (EACCES)");
    expect(partial.check?.details[0]).toContain("partial proof only");
    expect(partial.check?.details[0]).toContain(
      "on 2 non-loopback address(es) the API and hook ports gave 4 refused and 0 unanswered probe(s)",
    );
    expect(partial.check?.details[0]).not.toContain("firewall");
    const hidden = await listen({
      platform: "win32",
      connectIo: { addresses: () => ["192.168.1.20"], connect: async () => "unknown" },
    });
    expect(hidden.calls).toEqual(["netstat -ano"]);
    expect(hidden.check?.details[0]).toContain("netstat could not run");
    expect(hidden.check?.details[0]).toContain("gave 0 refused and 2 unanswered probe(s)");
    expect(hidden.check?.details[0]).toContain("a firewall may hide a listener");
  });

  it("the probe finds a core on a LAN address; a machine with none says so", async () => {
    const e = execFor({ "netstat -ano": { code: 1, stdout: "" } });
    const answering = await remoteChecks({
      tailscaleBin: null,
      exec: e.exec,
      apiPort: APIP,
      hookPort: HOOKP,
      corePid: 1,
      remoteOrigin: null,
      projectNames: [],
      platform: "win32",
      connectIo: {
        addresses: () => ["192.168.1.20"],
        connect: async (_h, p) => (p === HOOKP ? "open" : "closed"),
      },
    });
    const check = answering.find((c) => c.id === "remote.listen");
    expect(check).toMatchObject({
      status: "fail",
      details: ["the core answers on 192.168.1.20:47325"],
    });
    const lonely = await listen({
      platform: "win32",
      connectIo: { addresses: () => [], connect: async () => "closed" },
    });
    expect(lonely.check?.details[0]).toContain("no other address to probe");
  });

  it("macOS keeps lsof: the same call, and netstat never runs", async () => {
    const handlers = {
      "lsof -nP -iTCP -sTCP:LISTEN -a -p 4321": { code: 0, stdout: fx("lsof-wildcard.txt") },
    };
    const mac = await listen({}, handlers);
    expect(mac.check?.status).toBe("fail");
    expect(mac.calls).toEqual(["lsof -nP -iTCP -sTCP:LISTEN -a -p 4321"]);
    const explicit = await listen({ platform: "darwin" }, handlers);
    expect(explicit.check).toEqual(mac.check);
    const cannot = await listen({ platform: "darwin" }, {});
    expect(cannot.check).toMatchObject({ status: "skip", details: ["lsof could not run"] });
  });

  it("the core being down skips on every OS", async () => {
    for (const platform of ["darwin", "linux", "win32"] as const) {
      const r = await listen({ platform, corePid: null });
      expect(r.check).toMatchObject({ status: "skip", details: ["core not reachable"] });
    }
  });

  it("netstat is allowlisted with exactly -ano", () => {
    expect(isAllowedRemoteArgv("netstat", ["-ano"])).toBe(true);
    expect(isAllowedRemoteArgv("netstat", ["-ano", "-b"])).toBe(false);
    expect(isAllowedRemoteArgv("netstat", [])).toBe(false);
  });
});

describe("remoteExec", () => {
  it("a synchronous spawn error is a program that could not run, not a rejected report", async () => {
    expect(await remoteExec("tailscale", "", ["status", "--json"])).toEqual({
      code: -1,
      stdout: "",
    });
    expect(await remoteExec("tailscale", "/nonexistent/tailscale", ["status", "--json"])).toEqual({
      code: -1,
      stdout: "",
    });
  });
});

describe("Tailscale hints per OS", () => {
  const good = {
    "tailscale status --json": { code: 0, stdout: fx("status-running.json") },
    "tailscale serve status --json": { code: 0, stdout: fx("serve-empty.json") },
    "tailscale funnel status": { code: 0, stdout: fx("funnel-off.txt") },
  };
  const origin = "https://desk.tail1234.ts.net";

  it("linux: the operator hint on a missing mapping and on a denied serve status", async () => {
    const missing = await listen(
      {
        platform: "linux",
        tailscaleBin: "/usr/bin/tailscale",
        remoteOrigin: origin,
        procIo: undefined,
      },
      good,
    );
    const serve = missing.list.find((c) => c.id === "remote.serve");
    expect(serve?.details.join()).toContain(
      "fix: tailscale serve --bg --https=443 http://127.0.0.1:47324",
    );
    expect(serve?.details.join()).toContain("sudo tailscale set --operator=$USER");
    const denied = await listen(
      { platform: "linux", tailscaleBin: "/usr/bin/tailscale", remoteOrigin: origin },
      { ...good, "tailscale serve status --json": { code: 1, stdout: "" } },
    );
    expect(denied.list.find((c) => c.id === "remote.serve")?.details.join()).toContain(
      "if access is denied, run once: sudo tailscale set --operator=$USER",
    );
  });

  it("macOS and Windows: no operator hint", async () => {
    for (const platform of ["darwin", "win32"] as const) {
      const r = await listen(
        { platform, tailscaleBin: "/x/tailscale", remoteOrigin: origin },
        good,
      );
      expect(r.list.find((c) => c.id === "remote.serve")?.details.join(), platform).not.toContain(
        "operator",
      );
    }
  });

  it("WSL with only the Windows host's CLI prints tailscale.exe and no sudo hint", async () => {
    const r = await listen(
      {
        platform: "linux",
        tailscaleBin: "/mnt/c/Program Files/Tailscale/tailscale.exe",
        remoteOrigin: origin,
      },
      good,
    );
    const text = r.list.find((c) => c.id === "remote.serve")?.details.join() ?? "";
    expect(text).toContain("fix: tailscale.exe serve --bg --https=443");
    expect(text).not.toContain("operator");
    const stopped = await listen(
      {
        platform: "linux",
        tailscaleBin: "/mnt/c/Program Files/Tailscale/tailscale.exe",
        remoteOrigin: origin,
      },
      { ...good, "tailscale status --json": { code: 0, stdout: fx("status-stopped.json") } },
    );
    expect(stopped.list.find((c) => c.id === "remote.tailscale")?.details.join()).toContain(
      "fix: tailscale.exe up",
    );
  });

  it("no CLI found: every Tailscale check skips, on every OS", async () => {
    const r = await listen({ platform: "win32", tailscaleBin: null });
    expect(r.list.filter((c) => c.id !== "remote.listen").every((c) => c.status === "skip")).toBe(
      true,
    );
  });
});

describe("findTailscale from the context", () => {
  let t: TempHome;
  beforeEach(() => {
    t = createTempHome();
  });
  afterEach(() => t.cleanup());

  it("follows the host platform and the test overrides", () => {
    const mac = testContext(t, 1);
    expect(findTailscale(mac)).toBeNull();
    writeFileSync(join(t.root, "ts"), "#!/bin/sh\n", { mode: 0o755 });
    expect(findTailscale({ ...mac, tailscaleAppPath: join(t.root, "ts") })).toBe(
      join(t.root, "ts"),
    );
    const win = testContext(t, 1, {
      service: { platform: "win32" },
      env: { Path: "C:\\Tools", ProgramFiles: "C:\\Program Files" },
      tailscaleFinder: { isFile: (p) => p === "C:\\Program Files\\Tailscale\\tailscale.exe" },
    });
    expect(findTailscale(win)).toBe("C:\\Program Files\\Tailscale\\tailscale.exe");
  });
});

// ---- service checks per kind ------------------------------------------------------------------

describe("serviceChecks", () => {
  const healthy: ServiceFacts = { launchctlPrintOk: true, nodePathExists: true, metaOk: true };
  const broken: ServiceFacts = { launchctlPrintOk: false, nodePathExists: false, metaOk: false };
  const unreadable: ServiceFacts = { launchctlPrintOk: true, nodePathExists: null, metaOk: true };
  const flat = (checks: ReturnType<typeof serviceChecks>) =>
    checks.map((c) => [c.id, c.title, c.status, c.details]);

  it("macOS: ids, titles, order and words are the historical ones, healthy and unhealthy", () => {
    // Recorded from master's output before X10 (the strings of `serviceChecks` at 16ed309f).
    expect(flat(serviceChecks(healthy))).toEqual([
      ["install.launchagent", "LaunchAgent is loaded", "pass", ["launchctl print succeeded"]],
      ["install.node", "Plist node path exists", "pass", ["the node in the plist exists"]],
      ["install.meta", "/api/meta answers", "pass", ["/api/meta answered"]],
    ]);
    expect(flat(serviceChecks(broken))).toEqual([
      [
        "install.launchagent",
        "LaunchAgent is loaded",
        "fail",
        ["launchctl print failed: the LaunchAgent is not loaded"],
      ],
      [
        "install.node",
        "Plist node path exists",
        "fail",
        ["the node in the plist's ProgramArguments does not exist"],
      ],
      ["install.meta", "/api/meta answers", "fail", ["/api/meta did not answer"]],
    ]);
    expect(serviceChecks(unreadable)[1]?.details).toEqual([
      "the plist's ProgramArguments cannot be read",
    ]);
    expect(flat(serviceChecks(null))).toEqual([
      ["install.launchagent", "LaunchAgent is loaded", "warn", ["not installed in this home"]],
      ["install.node", "Plist node path exists", "warn", ["not installed in this home"]],
      ["install.meta", "/api/meta answers", "warn", ["not installed in this home"]],
    ]);
    expect(flat(serviceChecks("skip"))[0]).toEqual([
      "install.launchagent",
      "LaunchAgent is loaded",
      "skip",
      ["fixture mode"],
    ]);
    expect(serviceChecks(broken, "launchd")).toEqual(serviceChecks(broken));
  });

  it("the other kinds keep the ids and the order, name no launchctl, plist or ~/Library", () => {
    for (const kind of ["systemd-user", "task-scheduler", "wsl-task"] as const) {
      for (const facts of [healthy, broken, unreadable, null, "skip"] as const) {
        const checks = serviceChecks(facts, kind);
        expect(
          checks.map((c) => c.id),
          kind,
        ).toEqual(["install.launchagent", "install.node", "install.meta"]);
        const text = JSON.stringify(checks.map((c) => [c.title, c.details]));
        expect(text, kind).not.toMatch(/launchctl|LaunchAgent|plist|Library|chmod|lsof/i);
      }
    }
    expect(serviceChecks(broken, "systemd-user")[0]).toMatchObject({
      title: "systemd user unit is loaded",
      status: "fail",
    });
    expect(serviceChecks(broken, "systemd-user")[0]?.details.join()).toContain(
      "agent-hub install --yes",
    );
    expect(serviceChecks(healthy, "task-scheduler").map((c) => c.title)).toEqual([
      "Scheduled task is registered",
      "Task node path exists",
      "/api/meta answers",
    ]);
    expect(serviceChecks(unreadable, "task-scheduler")[1]?.details).toEqual([
      "the task file's action cannot be read",
    ]);
  });
});

describe("FB-112: WSL that cannot call Windows programs", () => {
  it("the service row names the way out instead of an install", () => {
    const blocked = `${WINDOWS_NOT_CALLABLE.why}. ${WINDOWS_NOT_CALLABLE.fix}`;
    const facts = { launchctlPrintOk: false, nodePathExists: true, metaOk: false, blocked };
    const [row] = serviceChecks(facts, "wsl-task");
    expect(row?.status).toBe("fail");
    expect(row?.details).toEqual([blocked]);
    for (const part of ["wsl --shutdown", "[interop] enabled=true", "[automount] enabled=true"]) {
      expect(blocked).toContain(part);
    }
    expect(blocked).not.toContain("agent-hub install");
    expect(blocked).not.toContain("\n");
  });
});

describe("FB-112: a disabled task and a masked unit in doctor", () => {
  let t: TempHome;
  beforeEach(() => {
    t = createTempHome();
  });
  afterEach(() => t.cleanup());

  it.each([
    ["task-scheduler", "win32", "4 0", "schtasks /Change /TN agent-hub-core-x /ENABLE"],
    ["systemd-user", "linux", "LoadState=masked", "systemctl --user unmask"],
  ] as const)("%s: the row fails with the exact way out", async (kind, platform, answer, way) => {
    const service = {
      platform,
      release: () => "6.1.0",
      env: {},
      run: async () => ({ ok: true, code: "0", stdout: answer, stderr: "" }),
    };
    const ctx = testContext(t, 1, { service });
    const paths = installPaths(ctx);
    mkdirSync(paths.stateDir, { recursive: true });
    writeFileSync(
      paths.manifest,
      JSON.stringify({
        version: "1.0.0",
        installedAt: "2026-12-23T00:00:00.000Z",
        plistPath: null,
        label: "agent-hub-core-x",
        service: { kind, path: join(t.root, "definition") },
      }),
    );
    const facts = await readServiceFacts(ctx, paths, readInstallConfig(ctx, paths));
    const [row] = serviceChecks(facts, kind);
    expect(row?.status).toBe("fail");
    expect(row?.details.join()).toContain(way);
    expect(row?.details.join()).not.toContain("install --yes");
  });
});

// ---- the access-list check --------------------------------------------------------------------

function aclOf(by: Record<string, AclInspect>): WinAcl {
  return {
    userSid: () => "S-1-5-21-1-2-3-1001",
    apply: () => ({ ok: true }),
    inspect: (path) => by[path] ?? { ok: true, protectedDacl: true },
  };
}

describe("install.acl", () => {
  let t: TempHome;
  beforeEach(() => {
    t = createTempHome();
  });
  afterEach(() => t.cleanup());
  const pathsOf = () => installPaths(testContext(t, 1, { service: { platform: "win32" } }));

  it("passes when the state dir and the secret files that exist name nobody else", () => {
    const paths = pathsOf();
    const exists = (p: string) => p.endsWith("host.token") || p.endsWith("config.json");
    const check = aclCheck(aclOf({}), paths, exists);
    expect(check).toMatchObject({
      id: "install.acl",
      title: "State dir and secret files are private to the user",
      status: "pass",
      details: ["3 item(s) open only to you, SYSTEM and Administrators"],
    });
  });

  it("fails naming the file and who is in, with the fix; never prints the path", () => {
    const paths = pathsOf();
    const check = aclCheck(
      aclOf({
        [join(paths.stateDir, "hook.token")]: {
          ok: false,
          reason: "open",
          foreign: ["Users", "Everyone"],
        },
      }),
      paths,
      (p) => p.endsWith("hook.token"),
    );
    expect(check.status).toBe("fail");
    expect(check.details).toEqual([
      "hook.token is open to Users, Everyone; fix: agent-hub install --yes sets it again",
    ]);
    expect(JSON.stringify(check)).not.toContain(t.root);
  });

  it("warns when the state dir inherits its list, or a list cannot be read", () => {
    const paths = pathsOf();
    const inherits = aclCheck(
      aclOf({ [paths.stateDir]: { ok: true, protectedDacl: false } }),
      paths,
      () => false,
    );
    expect(inherits.status).toBe("warn");
    expect(inherits.details[0]).toContain("takes its access list from the profile folder");
    const unreadable = aclCheck(
      aclOf({
        [paths.stateDir]: { ok: false, reason: "unreadable", detail: "powershell exited 1" },
      }),
      paths,
      () => false,
    );
    expect(unreadable.status).toBe("warn");
    expect(unreadable.details[0]).toBe(
      "the access list of the state dir cannot be read (powershell exited 1)",
    );
    const throws = aclCheck(
      {
        ...aclOf({}),
        inspect: () => {
          throw new Error("spawn EPERM");
        },
      },
      paths,
      () => false,
    );
    expect(throws.status).toBe("warn");
  });
});

// ---- the installer ----------------------------------------------------------------------------

describe("secureStateAcl and install on win32", () => {
  let t: TempHome;
  beforeEach(() => {
    t = createTempHome();
  });
  afterEach(() => t.cleanup());

  function guardWith(result: (path: string) => { ok: true } | { ok: false; reason: string }) {
    const calls: string[] = [];
    const acl: WinAcl = {
      userSid: () => "S-1",
      inspect: () => ({ ok: true, protectedDacl: true }),
      apply: (path, kind) => {
        calls.push(`${kind} ${path}`);
        return result(path);
      },
    };
    return {
      calls,
      fileGuard: createFileGuard({ platform: "win32", acl, mkdirSync: () => undefined }),
    };
  }

  it("does nothing on macOS and Linux", () => {
    const g = guardWith(() => ({ ok: true }));
    for (const platform of ["darwin", "linux"]) {
      const ctx = testContext(t, 1, { service: { platform }, fileGuard: g.fileGuard });
      secureStateAcl(ctx, installPaths(ctx));
    }
    expect(g.calls).toEqual([]);
  });

  it("sets the state dir and each secret file that exists, by their real paths", () => {
    const g = guardWith(() => ({ ok: true }));
    const ctx = testContext(t, 1, { service: { platform: "win32" }, fileGuard: g.fileGuard });
    const paths = installPaths(ctx);
    mkdirSync(paths.stateDir, { recursive: true });
    for (const name of ["host.token", "hook.token", "config.json", "hub.db"])
      writeFileSync(join(paths.stateDir, name), "");
    secureStateAcl(ctx, paths);
    // `isWinAbsolute` is the tool's business: the injected acl records what the guard passes it.
    expect(g.calls).toEqual([
      `dir ${paths.stateDir}`,
      `file ${join(paths.stateDir, "host.token")}`,
      `file ${join(paths.stateDir, "hook.token")}`,
      `file ${join(paths.stateDir, "config.json")}`,
      `file ${join(paths.stateDir, "hub.db")}`,
    ]);
  });

  it("a failure throws one loud step error naming every path", () => {
    const g = guardWith((path) =>
      path.endsWith("hook.token") || !path.includes("hook")
        ? { ok: false, reason: "icacls /grant exited 5" }
        : { ok: true },
    );
    const ctx = testContext(t, 1, { service: { platform: "win32" }, fileGuard: g.fileGuard });
    const paths = installPaths(ctx);
    mkdirSync(paths.stateDir, { recursive: true });
    writeFileSync(join(paths.stateDir, "hook.token"), "");
    let caught: unknown;
    try {
      secureStateAcl(ctx, paths);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ name: "SetupStepError", step: "access list" });
    const message = (caught as Error).message;
    expect(message).toContain(paths.stateDir);
    expect(message).toContain("hook.token");
    expect(message).toContain("icacls /grant exited 5");
    expect(message).toContain("the service was not registered");
  });

  it("the second call (after the setups wrote hook.token) stops the install too, before the service", async () => {
    const offset = await freeInstallOffset();
    writeConfig(t);
    const tools: string[] = [];
    const g = guardWith((path) =>
      path.endsWith("hook.token")
        ? { ok: false, reason: "set access list exited 1" }
        : { ok: true },
    );
    const ctx: InstallContext = testContext(t, offset, {
      fileGuard: g.fileGuard,
      service: {
        platform: "win32",
        env: { SystemRoot: "C:\\Windows", USER: "u" },
        runnerPath: "C:\\hub\\service-runner.js",
        run: async (tool, args) => {
          const file = tool.replace(/^C:\\Windows\\System32\\(WindowsPowerShell\\v1\.0\\)?/, "");
          tools.push([file, ...args].join(" "));
          return {
            ok: true,
            code: "0",
            stdout: file === "whoami.exe" ? '"PC\\\\u","S-1-5-21-1-2-3-1001"\n' : "",
            stderr: "",
          };
        },
      },
    });
    const io = fakeIo();
    expect(await run(["install", "--yes"], io.io, ctx)).toBe(1);
    expect(io.text()).toContain("failed at access list");
    expect(io.text()).toContain("hook.token");
    expect(io.text()).toContain("set access list exited 1");
    // The first call passed (state dir only: no hook.token yet), the second named the token.
    expect(g.calls[0]).toBe(`dir ${installPaths(ctx).stateDir}`);
    expect(g.calls.filter((c) => c.startsWith("dir "))).toHaveLength(2);
    expect(g.calls.some((c) => c.endsWith("hook.token"))).toBe(true);
    expect(tools.some((c) => c.startsWith("schtasks"))).toBe(false);
  });

  it("agent-hub install stops at the access list, registers nothing and exits 1", async () => {
    const offset = await freeInstallOffset();
    writeConfig(t);
    const tools: string[] = [];
    const g = guardWith(() => ({ ok: false, reason: "whoami /user failed" }));
    const ctx: InstallContext = testContext(t, offset, {
      fileGuard: g.fileGuard,
      service: {
        platform: "win32",
        env: { SystemRoot: "C:\\Windows", USER: "u" },
        runnerPath: "C:\\hub\\service-runner.js",
        run: async (tool, args) => {
          const file = tool.replace(/^C:\\Windows\\System32\\(WindowsPowerShell\\v1\.0\\)?/, "");
          tools.push([file, ...args].join(" "));
          return {
            ok: true,
            code: "0",
            stdout: file === "whoami.exe" ? '"PC\\\\u","S-1-5-21-1-2-3-1001"\n' : "",
            stderr: "",
          };
        },
      },
    });
    const io = fakeIo();
    const code = await run(["install", "--yes"], io.io, ctx);
    expect(code).toBe(1);
    expect(io.text()).toContain("failed at access list: could not restrict access");
    expect(io.text()).toContain("whoami /user failed");
    expect(tools.some((c) => c.startsWith("schtasks"))).toBe(false);
    expect(g.calls[0]).toBe(`dir ${installPaths(ctx).stateDir}`);
    // It stopped before the plugins touched ~/.claude and before the manifest or the service.
    expect(existsSync(t.settings)).toBe(false);
    expect(existsSync(installPaths(ctx).manifest)).toBe(false);
  });

  it("the plan names the access list on Windows only", async () => {
    writeConfig(t);
    const offset = await freeInstallOffset();
    const plan = async (platform: string) => {
      const io = fakeIo();
      const ctx = testContext(t, offset, {
        service: {
          platform,
          env: { SystemRoot: "C:\\Windows", USER: "u" },
          run: async (file) => ({
            ok: true,
            code: "0",
            stdout: file.endsWith("whoami.exe") ? '"a","S-1-5-21-1-2-3-1001"' : "",
            stderr: "",
          }),
          release: () => "6.1.0",
        },
      });
      await run(["install", "--dry-run"], io.io, ctx);
      return io.text();
    };
    expect(await plan("win32")).toContain("access list (icacls, by SID)");
    expect(await plan("darwin")).not.toContain("access list");
  });
});
