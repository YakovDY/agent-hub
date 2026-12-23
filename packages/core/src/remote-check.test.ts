import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkRemote,
  findTailscaleBin,
  REMOTE_RETRY_MS,
  RemoteMonitor,
  type TailscaleExec,
  tailscaleExecFor,
} from "./remote-check.ts";

const HOST = "desk.tail1234.ts.net";
const ORIGIN = `https://${HOST}:47843`;
const NOW = () => new Date("2026-12-14T10:00:00.000Z");

const status = (state: string) =>
  JSON.stringify({ BackendState: state, Self: { DNSName: `${HOST}.`, HostName: "desk" } });
const serve = (extra: Record<string, unknown> = {}, proxy = "http://127.0.0.1:47800") =>
  JSON.stringify({
    TCP: { "47843": { HTTPS: true } },
    Web: { [`${HOST}:47843`]: { Handlers: { "/": { Proxy: proxy } } } },
    ...extra,
  });

function fake(o: { status?: string; serve?: string; statusCode?: number; serveCode?: number }) {
  const calls: string[] = [];
  const exec: TailscaleExec = async (args) => {
    calls.push(args.join(" "));
    if (args[0] === "status") return { code: o.statusCode ?? 0, stdout: o.status ?? "" };
    return { code: o.serveCode ?? 0, stdout: o.serve ?? "" };
  };
  return { exec, calls };
}

const run = (exec: TailscaleExec | null, remoteOrigin: string | null = ORIGIN) =>
  checkRemote({ remoteOrigin, apiPort: 47800, exec }, NOW);

describe("checkRemote", () => {
  it("is ok when Tailscale runs and serve maps the origin to the API port", async () => {
    const f = fake({ status: status("Running"), serve: serve() });
    expect(await run(f.exec)).toMatchObject({ state: "ok", reason: null, fix: null });
  });

  it("is not configured, running nothing, without an origin or with another tunnel", async () => {
    const f = fake({});
    expect((await run(f.exec, null)).state).toBe("notConfigured");
    expect((await run(f.exec, "https://hub.example.com")).state).toBe("notConfigured");
    expect(f.calls).toEqual([]);
  });

  it("is down with cliMissing and no fix when the CLI is not found", async () => {
    expect(await run(null)).toMatchObject({ state: "down", reason: "cliMissing", fix: null });
  });

  it("is down with `tailscale up` when stopped, logged out, or the daemon does not answer", async () => {
    for (const state of ["Stopped", "NeedsLogin", "Starting"]) {
      const f = fake({ status: status(state), serve: serve() });
      expect(await run(f.exec)).toMatchObject({ reason: "notRunning", fix: "tailscale up" });
      expect(f.calls).toEqual(["status --json"]);
    }
    expect((await run(fake({ statusCode: 1 }).exec)).reason).toBe("notRunning");
    expect((await run(fake({ statusCode: -1 }).exec)).reason).toBe("notRunning");
  });

  it("is down with the serve command when the entry is missing or maps another port", async () => {
    const fix = "tailscale serve --bg --https=47843 http://127.0.0.1:47800";
    for (const out of ["{}", serve({}, "http://127.0.0.1:9999"), JSON.stringify({ Web: {} })]) {
      const f = fake({ status: status("Running"), serve: out });
      expect(await run(f.exec)).toMatchObject({ state: "down", reason: "serveMissing", fix });
    }
    const other = JSON.stringify({
      Web: { [`${HOST}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:47800" } } } },
    });
    const f = fake({ status: status("Running"), serve: other });
    expect((await run(f.exec)).reason).toBe("serveMissing");
  });

  it("is down when Funnel is on, even with the serve entry present", async () => {
    const on = fake({
      status: status("Running"),
      serve: serve({ AllowFunnel: { [`${HOST}:47843`]: true } }),
    });
    expect(await run(on.exec)).toMatchObject({ reason: "funnelOn" });
    const off = fake({
      status: status("Running"),
      serve: serve({ AllowFunnel: { [`${HOST}:47843`]: false } }),
    });
    expect((await run(off.exec)).state).toBe("ok");
  });

  it("is down as unreadable for output that is not the expected shape", async () => {
    expect((await run(fake({ status: "not json" }).exec)).reason).toBe("unreadable");
    expect((await run(fake({ status: "{}" }).exec)).reason).toBe("unreadable");
    expect((await run(fake({ status: status("Running"), serve: "nope" }).exec)).reason).toBe(
      "unreadable",
    );
    expect((await run(fake({ status: status("Running"), serveCode: 1 }).exec)).reason).toBe(
      "unreadable",
    );
  });
});

describe("RemoteMonitor", () => {
  const monitorFor = (exec: TailscaleExec, onChange: (state: string) => void) =>
    new RemoteMonitor({
      remoteOrigin: ORIGIN,
      apiPort: () => 47800,
      pathEnv: "",
      exec,
      now: NOW,
      onChange: (health) => onChange(health.state),
    });

  it("reports on the first check and on every change only", async () => {
    let state = "Running";
    const exec: TailscaleExec = async (args) =>
      args[0] === "status" ? { code: 0, stdout: status(state) } : { code: 0, stdout: serve() };
    const seen: string[] = [];
    const monitor = monitorFor(exec, (s) => seen.push(s));
    await monitor.tick();
    await monitor.tick();
    state = "Stopped";
    await monitor.tick();
    await monitor.tick();
    state = "Running";
    await monitor.tick();
    expect(seen).toEqual(["ok", "down", "ok"]);
    expect(monitor.current?.state).toBe("ok");
  });

  it("does not overlap two checks", async () => {
    let calls = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const exec: TailscaleExec = async (args) => {
      if (args[0] !== "status") return { code: 0, stdout: serve() };
      calls += 1;
      await gate;
      return { code: 0, stdout: status("Stopped") };
    };
    const monitor = monitorFor(exec, () => {});
    const first = monitor.tick();
    await monitor.tick();
    release();
    await first;
    expect(calls).toBe(1);
  });
});

describe("a call with no answer (FB-112)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const SILENT = { code: -1, stdout: "", timedOut: true };
  function world() {
    const w = { silent: null as null | "status" | "serve", state: "Running", calls: 0 };
    const exec: TailscaleExec = async (args) => {
      const which = args[0] === "status" ? "status" : "serve";
      if (which === "status") w.calls += 1;
      if (w.silent === which) return SILENT;
      return { code: 0, stdout: which === "status" ? status(w.state) : serve() };
    };
    const seen: string[] = [];
    const monitor = new RemoteMonitor({
      remoteOrigin: ORIGIN,
      apiPort: () => 47800,
      pathEnv: "",
      exec,
      now: NOW,
      onChange: (health) => seen.push(`${health.state} ${health.reason} ${health.fix}`),
    });
    return { w, seen, monitor };
  }

  it("keeps the last verdict, looks again soon, and says unreadable only the third time", async () => {
    vi.useFakeTimers();
    for (const [silent, fix] of [
      ["status", "tailscale status"],
      ["serve", "tailscale serve status"],
    ] as const) {
      const { w, seen, monitor } = world();
      monitor.start();
      await vi.advanceTimersByTimeAsync(0);
      w.silent = silent;
      await monitor.tick();
      await vi.advanceTimersByTimeAsync(REMOTE_RETRY_MS);
      expect(seen).toEqual(["ok null null"]);
      expect(monitor.current?.state).toBe("ok");
      await vi.advanceTimersByTimeAsync(REMOTE_RETRY_MS);
      expect(seen).toEqual(["ok null null", `down unreadable ${fix}`]);
      // After the verdict the pace is the usual one again.
      const asked = w.calls;
      await vi.advanceTimersByTimeAsync(REMOTE_RETRY_MS);
      expect(w.calls).toBe(asked);
      monitor.stop();
    }
  });

  it("an answer in between starts the count again, and a real 'no' counts at once", async () => {
    vi.useFakeTimers();
    const { w, seen, monitor } = world();
    for (const silent of ["status", "status", null, "status", "status"] as const) {
      w.silent = silent;
      await monitor.tick();
    }
    expect(seen).toEqual(["ok null null"]);
    w.silent = null;
    w.state = "Stopped";
    await monitor.tick();
    expect(seen).toEqual(["ok null null", "down notRunning tailscale up"]);
    monitor.stop();
    await vi.advanceTimersByTimeAsync(10 * REMOTE_RETRY_MS);
    expect(w.calls).toBe(6);
  });

  it.skipIf(process.platform === "win32")("a killed program is not a numeric exit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ts-"));
    try {
      const run = (body: string) => {
        const bin = join(dir, "tailscale");
        writeFileSync(bin, `#!/bin/sh\n${body}\n`);
        chmodSync(bin, 0o755);
        return tailscaleExecFor(bin)(["status", "--json"]);
      };
      expect(await run("kill -KILL $$")).toEqual({ code: -1, stdout: "", timedOut: true });
      expect(await run("exit 1")).toEqual({ code: 1, stdout: "" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the printed command follows the CLI that was found (FB-82 X10)", () => {
  const fixOf = async (bin: string) => {
    let fix: string | null | undefined;
    const monitor = new RemoteMonitor({
      remoteOrigin: ORIGIN,
      apiPort: () => 47800,
      pathEnv: "",
      findBin: () => bin,
      now: NOW,
      onChange: (health) => {
        fix = health.fix;
      },
    });
    await monitor.tick();
    return fix;
  };

  it("tailscale.exe when the Windows host's CLI is the one found (WSL)", async () => {
    expect(await fixOf("/mnt/c/Program Files/Tailscale/tailscale.exe")).toBe("tailscale.exe up");
  });

  it("tailscale otherwise", async () => {
    expect(await fixOf("/nonexistent/bin/tailscale")).toBe("tailscale up");
  });
});

describe("findTailscaleBin per OS (FB-82 X10)", () => {
  const only = (...known: string[]) => ({
    isExecutable: (p: string) => known.includes(p),
    isFile: (p: string) => known.includes(p),
  });

  it("macOS: PATH first (relative entries included, as before), then the Standalone app", () => {
    expect(
      findTailscaleBin("/usr/bin:/opt/bin", { platform: "darwin", ...only("/opt/bin/tailscale") }),
    ).toBe("/opt/bin/tailscale");
    expect(findTailscaleBin("rel", { platform: "darwin", ...only("rel/tailscale") })).toBe(
      "rel/tailscale",
    );
    const app = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
    expect(findTailscaleBin("/usr/bin", { platform: "darwin", ...only(app) })).toBe(app);
    expect(findTailscaleBin(undefined, { platform: "darwin", ...only() })).toBeNull();
  });

  it("Windows: the injected PATH is the one read, with PATHEXT; then the installer's folder", () => {
    expect(
      findTailscaleBin("C:\\Tools;C:\\Program Files\\Tailscale", {
        platform: "win32",
        env: { Path: "C:\\Other", PATHEXT: ".EXE" },
        ...only("C:\\Program Files\\Tailscale\\tailscale.exe"),
      }),
    ).toBe("C:\\Program Files\\Tailscale\\tailscale.exe");
    expect(
      findTailscaleBin("", {
        platform: "win32",
        env: { ProgramFiles: "C:\\Program Files" },
        ...only("C:\\Program Files\\Tailscale\\tailscale.exe"),
      }),
    ).toBe("C:\\Program Files\\Tailscale\\tailscale.exe");
  });

  it("Linux: the package folders when PATH has none", () => {
    expect(findTailscaleBin("/nowhere", { platform: "linux", ...only("/usr/bin/tailscale") })).toBe(
      "/usr/bin/tailscale",
    );
  });
});
