/**
 * Host lifecycle against the fake CLI (E02 story 3, criteria 6 and 7): idle stop after
 * `idleStopMin` (one real-time minute, plus fast variants through the test-only
 * `AGENT_HUB_HOST_IDLE_STOP_MS` knob), never with a pending request or a running turn, never
 * with `idleStopMin: 0`, restarted after a turn; SIGTERM and SIGINT stop the host within 10 s
 * with `exiting {signal}`, SIGHUP is ignored.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { alive, type HostClient, openClient, startHost, type TestHost, until } from "./support.ts";

const hosts: TestHost[] = [];
const clients: HostClient[] = [];

async function host(options: Parameters<typeof startHost>[0] = {}): Promise<TestHost> {
  const started = await startHost(options);
  hosts.push(started);
  return started;
}

/** Connects and waits until the host is idle after the SDK init. */
async function idle(target: TestHost): Promise<HostClient> {
  const client = await target.connect();
  clients.push(client);
  const ready = await client.waitFor((f) => f.t === "ready");
  if (ready.state !== "idle") await client.waitFor((f) => f.t === "state" && f.state === "idle");
  return client;
}

/** A host with the idle stop in ms (test knob). */
function fastIdle(ms: number, spec: Parameters<typeof startHost>[0] = {}): Promise<TestHost> {
  return host({ ...spec, env: { AGENT_HUB_HOST_IDLE_STOP_MS: String(ms), ...spec.env } });
}

function hostLog(target: TestHost): string {
  const dir = join(target.dir, "logs");
  return readdirSync(dir)
    .map((name) => readFileSync(join(dir, name), "utf8"))
    .join("");
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const target of hosts.splice(0)) await target.dispose();
});

describe("idle stop", { timeout: 30_000 }, () => {
  it("an idle host with nothing pending exits idle_stop (exit 0), its CLI and socket gone", async () => {
    const h = await fastIdle(600);
    const client = await idle(h);
    const claudePid = h.record().pid;
    const exiting = await client.waitFor((f) => f.t === "exiting", 5000);
    expect(exiting).toMatchObject({ reason: "idle_stop", code: 0 });
    expect(await h.exit).toBe(0);
    expect(existsSync(h.socketPath)).toBe(false);
    await until("CLI gone", () => !alive(claudePid), 3000);
    expect(hostLog(h)).toContain('"event":"idle_stop"');
  });

  it("a pending permission request outlasts the idle period", async () => {
    const h = await fastIdle(300);
    const client = await idle(h);
    await client.command({ t: "message", text: "[[perm]]", msgId: "msg_1" });
    await client.waitFor((f) => f.t === "permission.request");
    await sleep(1200);
    expect(h.child.exitCode).toBeNull();
    expect(client.frames.some((f) => f.t === "exiting")).toBe(false);
    expect(alive(h.record().pid)).toBe(true);
  });

  it("a running turn outlasts the idle period", async () => {
    const h = await fastIdle(300);
    const client = await idle(h);
    await client.command({ t: "message", text: "[[long]]", msgId: "msg_1" });
    await client.waitFor((f) => f.t === "state" && f.state === "working");
    await sleep(1200);
    expect(h.child.exitCode).toBeNull();
    expect(client.frames.some((f) => f.t === "exiting")).toBe(false);
  });

  it("restarts the idle period after a turn and after a message", async () => {
    const h = await fastIdle(1500);
    const client = await idle(h);
    // Just before the first period ends, a message (and its turn) restart it.
    await sleep(1000);
    await client.command({ t: "message", text: "hello", msgId: "msg_1" });
    const ended = await client.waitFor((f) => f.t === "turn" && f.phase === "ended");
    const endedAt = Date.now();
    await sleep(1000);
    expect(h.child.exitCode).toBeNull();
    const exiting = await client.waitFor(
      (f) => f.t === "exiting",
      5000,
      client.frames.indexOf(ended),
    );
    expect(exiting).toMatchObject({ reason: "idle_stop" });
    expect(Date.now() - endedAt).toBeGreaterThanOrEqual(1400);
    expect(await h.exit).toBe(0);
  });

  it("an idle period above the longest timer delay does not stop at once", async () => {
    const h = await fastIdle(3_000_000_000);
    const client = await idle(h);
    await sleep(1500);
    expect(h.child.exitCode).toBeNull();
    expect(client.frames.some((f) => f.t === "exiting")).toBe(false);
  });

  it("idleStopMin 0 never stops", async () => {
    const h = await host({ spec: { idleStopMin: 0 } });
    const client = await idle(h);
    await sleep(1500);
    expect(h.child.exitCode).toBeNull();
    client.send({ t: "ping" });
    await client.waitFor((f) => f.t === "pong");
  });

  it("idleStopMin 1 stops an idle host after one minute (real time)", {
    timeout: 90_000,
  }, async () => {
    const h = await host({ spec: { idleStopMin: 1 } });
    const client = await idle(h);
    const idleAt = Date.now();
    const claudePid = h.record().pid;
    await sleep(55_000);
    expect(h.child.exitCode).toBeNull();
    const exiting = await client.waitFor((f) => f.t === "exiting", 15_000);
    expect(exiting).toMatchObject({ reason: "idle_stop", code: 0 });
    expect(Date.now() - idleAt).toBeGreaterThanOrEqual(59_000);
    expect(await h.exit).toBe(0);
    expect(existsSync(h.socketPath)).toBe(false);
    await until("CLI gone", () => !alive(claudePid), 3000);
  });
});

describe("signals", { timeout: 30_000 }, () => {
  it("SIGTERM during a turn ends the input, takes the CLI down within 10 s and removes the socket (exit 0)", async () => {
    const h = await host();
    const client = await idle(h);
    await client.command({ t: "message", text: "[[long]]", msgId: "msg_1" });
    await client.waitFor((f) => f.t === "state" && f.state === "working");
    const claudePid = h.record().pid;
    const started = Date.now();
    process.kill(h.child.pid as number, "SIGTERM");
    const exiting = await client.waitFor((f) => f.t === "exiting", 12_000);
    expect(exiting).toMatchObject({ reason: "signal", code: 0 });
    expect(await h.exit).toBe(0);
    await until("CLI gone", () => !alive(claudePid), Math.max(1, 10_000 - (Date.now() - started)));
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(existsSync(h.socketPath)).toBe(false);
  });

  it("SIGINT on an idle host stops it the same way; a second signal is ignored", async () => {
    const h = await host();
    const client = await idle(h);
    const claudePid = h.record().pid;
    const started = Date.now();
    process.kill(h.child.pid as number, "SIGINT");
    process.kill(h.child.pid as number, "SIGINT");
    const exiting = await client.waitFor((f) => f.t === "exiting", 12_000);
    expect(exiting).toMatchObject({ reason: "signal", code: 0 });
    expect(await h.exit).toBe(0);
    await until("CLI gone", () => !alive(claudePid), 10_000);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(existsSync(h.socketPath)).toBe(false);
    expect(client.frames.filter((f) => f.t === "exiting")).toHaveLength(1);
  });

  it("SIGHUP is ignored: host and CLI stay alive and answer", async () => {
    const h = await host();
    const client = await idle(h);
    const claudePid = h.record().pid;
    process.kill(h.child.pid as number, "SIGHUP");
    await sleep(500);
    expect(h.child.exitCode).toBeNull();
    expect(alive(claudePid)).toBe(true);
    const from = client.frames.length;
    await client.command({ t: "message", text: "still there?", msgId: "msg_1" });
    await client.waitFor((f) => f.t === "turn" && f.phase === "ended", 10_000, from);
    expect(hostLog(h)).toContain('"signal":"SIGHUP"');
  });
});

describe("busy refusals", { timeout: 30_000 }, () => {
  it("drops a refused second connection, so a later stop still exits at once", async () => {
    const h = await host();
    const client = await idle(h);
    // A second core connection (e.g. a wake re-read racing the old link) that never closes.
    const second = await openClient(h.socketPath);
    clients.push(second);
    second.send({ t: "hello", v: 1, token: h.token, coreEpoch: "ep_2" });
    await second.waitFor((f) => f.t === "error" && f.code === "busy");
    await second.closed;
    const started = Date.now();
    await client.command({ t: "stop", interrupt: false });
    expect(await h.exit).toBe(0);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
