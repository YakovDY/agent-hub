/** FB-99: turning the hub's own address on and off, on a fake `tailscale`. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  allowedServeArgs,
  RemoteAccessService,
  type ServeExec,
  serveArgs,
  type TakenPort,
} from "./remote-access.ts";

const NAME = "desk.tail-test.ts.net";
const API = 47800;

/** A `tailscale` with a serve table: port → loopback port it proxies to. */
function fakeTailscale() {
  const fake = {
    state: "Running",
    certs: [NAME] as string[] | null,
    served: new Map<number, number>(),
    funnel: new Set<number>(),
    calls: [] as string[],
    /** What `serve --bg` answers instead of serving. */
    refuse: null as { code: number; stderr: string } | null,
  };
  const exec: ServeExec = async (args) => {
    expect(allowedServeArgs(args), args.join(" ")).toBe(true);
    const line = args.join(" ");
    const ok = (body: unknown) => ({ code: 0, stdout: JSON.stringify(body), stderr: "" });
    if (line === "status --json") {
      return ok({
        BackendState: fake.state,
        Self: { DNSName: `${NAME}.` },
        CertDomains: fake.certs,
      });
    }
    if (line === "serve status --json") {
      const ports = [...fake.served];
      return ok({
        TCP: Object.fromEntries(ports.map(([port]) => [port, { HTTPS: true }])),
        Web: Object.fromEntries(
          ports.map(([port, api]) => [
            `${NAME}:${port}`,
            { Handlers: { "/": { Proxy: `http://127.0.0.1:${api}` } } },
          ]),
        ),
        AllowFunnel: Object.fromEntries([...fake.funnel].map((port) => [`${NAME}:${port}`, true])),
      });
    }
    fake.calls.push(line);
    if (args[1] === "--bg") {
      if (fake.refuse) return { ...fake.refuse, stdout: "" };
      fake.served.set(Number(args[2]?.split("=")[1]), Number(args[3]?.split(":").at(-1)));
    } else {
      fake.served.delete(Number(args[1]?.split("=")[1]));
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  return { fake, exec };
}

describe("allowedServeArgs", () => {
  it("lets through the four commands of the hub and nothing else", () => {
    for (const args of [
      serveArgs.status(),
      serveArgs.serveStatus(),
      serveArgs.on(47843, API),
      serveArgs.off(47852),
    ]) {
      expect(allowedServeArgs(args), args.join(" ")).toBe(true);
    }
    for (const line of [
      "serve reset",
      "funnel --https=47843 off",
      "serve --https=443 off",
      "serve --bg --https=443 http://127.0.0.1:47800",
      "serve --bg --https=47843 http://0.0.0.0:47800",
      "serve --bg --https=47843 http://127.0.0.1:47800 --set-path=/x",
      "serve --https=47843 off --yes",
      "up",
    ]) {
      expect(allowedServeArgs(line.split(" ")), line).toBe(false);
    }
  });
});

describe("RemoteAccessService", () => {
  let dir: string;
  let configPath: string;
  let origin: string | null;
  let taken: TakenPort | null;
  let tailscale: ReturnType<typeof fakeTailscale>;
  let lines: string[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-remote-"));
    configPath = join(dir, "config.json");
    writeFileSync(configPath, JSON.stringify({ apiPort: API, somethingNew: { a: 1 } }));
    origin = null;
    taken = null;
    lines = [];
    tailscale = fakeTailscale();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const config = () => JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;

  function service(overrides: { configPath?: string; cli?: null; platform?: string } = {}) {
    const say = (message: string, fields?: unknown) =>
      lines.push(`${message} ${JSON.stringify(fields)}`);
    return new RemoteAccessService({
      origin: () => origin,
      setOrigin: (next) => {
        origin = next;
      },
      apiPort: () => API,
      configPath: overrides.configPath ?? configPath,
      taken: {
        load: () => taken,
        save: (next) => {
          taken = next;
        },
      },
      log: { debug: say, info: say, warn: say, error: say } as never,
      cli: () => (overrides.cli === null ? null : { exec: tailscale.exec, windows: false }),
      platform: overrides.platform ?? "darwin",
    });
  }

  it("takes the first free port, writes the origin keeping every key, and turns only it off", async () => {
    tailscale.fake.served.set(47843, 9999);
    const remote = service();
    const on = await remote.enable();
    expect(on).toEqual({ ok: true, remote: { origin: `https://${NAME}:47844`, managed: true } });
    expect(tailscale.fake.calls).toEqual([`serve --bg --https=47844 http://127.0.0.1:${API}`]);
    expect(config()).toEqual({
      apiPort: API,
      somethingNew: { a: 1 },
      remoteOrigin: `https://${NAME}:47844`,
    });
    // Once more: nothing to do.
    expect((await remote.enable()).ok).toBe(true);
    expect(tailscale.fake.calls).toHaveLength(1);

    expect(await remote.disable()).toEqual({ ok: true, remote: { origin: null, managed: false } });
    expect([...tailscale.fake.served]).toEqual([[47843, 9999]]);
    expect(config()).toEqual({ apiPort: API, somethingNew: { a: 1 } });
    expect([origin, taken]).toEqual([null, null]);
    expect(lines.join("\n")).not.toContain(NAME);
  });

  it("leaves an address the user set up alone", async () => {
    origin = "https://mine.example.org";
    const remote = service();
    expect(await remote.enable()).toEqual({ ok: true, remote: { origin, managed: false } });
    expect(await remote.disable()).toEqual({
      ok: false,
      problem: { reason: "not_managed", fix: null },
    });
    expect(tailscale.fake.calls).toEqual([]);
  });

  it("uses a mapping of the hub that is already there, and does not claim it", async () => {
    tailscale.fake.served.set(47845, API);
    const on = await service().enable();
    expect(on).toEqual({ ok: true, remote: { origin: `https://${NAME}:47845`, managed: false } });
    expect(tailscale.fake.calls).toEqual([]);
  });

  it("does not turn off a port somebody else took over", async () => {
    const remote = service();
    await remote.enable();
    tailscale.fake.served.set(47843, 3000);
    expect((await remote.disable()).ok).toBe(true);
    expect([...tailscale.fake.served]).toEqual([[47843, 3000]]);
  });

  it("names what is in the way", async () => {
    const problem = async (overrides: Parameters<typeof service>[0] = {}) => {
      const result = await service(overrides).enable();
      return result.ok ? null : result.problem;
    };
    expect(await problem({ cli: null })).toEqual({ reason: "cli_missing", fix: null });
    tailscale.fake.state = "Stopped";
    expect(await problem()).toEqual({ reason: "not_running", fix: "tailscale up" });
    tailscale.fake.state = "NeedsLogin";
    expect(await problem()).toEqual({ reason: "not_signed_in", fix: "tailscale up" });
    tailscale.fake.state = "Running";
    tailscale.fake.certs = null;
    expect((await problem())?.reason).toBe("https_disabled");
    tailscale.fake.certs = [NAME];
    tailscale.fake.funnel.add(47843);
    expect((await problem())?.reason).toBe("funnel_on");
    tailscale.fake.funnel.clear();
    tailscale.fake.refuse = {
      code: -1,
      stderr: "Serve is not enabled.\n  https://login.tailscale.com/f/serve?node=abc\n",
    };
    expect(await problem()).toEqual({
      reason: "https_disabled",
      fix: "https://login.tailscale.com/f/serve?node=abc",
    });
    tailscale.fake.refuse = { code: 1, stderr: "Access denied: serve config denied" };
    expect(await problem({ platform: "linux" })).toEqual({
      reason: "operator_required",
      fix: "sudo tailscale set --operator=$USER",
    });
    expect(taken).toBeNull();
    tailscale.fake.refuse = null;
    for (let port = 47843; port <= 47852; port += 1) tailscale.fake.served.set(port, 1);
    expect((await problem())?.reason).toBe("no_free_port");
    expect(config().remoteOrigin).toBeUndefined();
  });

  it("turns off a port that a crash left behind before the origin was written", async () => {
    tailscale.fake.served.set(47843, API);
    taken = { port: 47843, apiPort: API, origin: `https://${NAME}:47843` };
    expect((await service().disable()).ok).toBe(true);
    expect([...tailscale.fake.served]).toEqual([]);
    expect(taken).toBeNull();
  });

  it("runs two calls one after the other: one port, one mapping", async () => {
    const remote = service();
    const [first, second] = await Promise.all([remote.enable(), remote.enable()]);
    expect(first).toEqual(second);
    expect([...tailscale.fake.served]).toEqual([[47843, API]]);
  });

  it("rolls the port back when the config cannot be written", async () => {
    writeFileSync(configPath, "not json");
    const result = await service().enable();
    expect(result).toEqual({ ok: false, problem: { reason: "config_failed", fix: null } });
    expect(tailscale.fake.served.size).toBe(0);
    expect([origin, taken]).toEqual([null, null]);
    expect(readFileSync(configPath, "utf8")).toBe("not json");
  });
});
