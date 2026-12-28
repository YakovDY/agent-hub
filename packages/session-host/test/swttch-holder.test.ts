/**
 * FB-7: the session host as a Swttch holder, against the real host process and the fake CLI:
 * the entry (shape, mode, lifecycle, stale sweep), the control route (every matrix row of the
 * plan) and the registration gates (missing dir, failed `ps` check).
 */
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { macOnly } from "../../../test-support/platform.ts";
import { hostTitle, SwttchHolder } from "../src/swttch-holder.ts";
import { alive, type HostClient, startHost, type TestHost, until } from "./support.ts";

const gated = macOnly("Swttch holder protocol is macOS-only (U5)");

const hosts: TestHost[] = [];
const clients: HostClient[] = [];
const dirs: string[] = [];

function registryDir(): string {
  const dir = realpathSync(mkdtempSync("/tmp/ah-reg-"));
  dirs.push(dir);
  return dir;
}

async function host(
  registry: string,
  options: Parameters<typeof startHost>[0] = {},
): Promise<TestHost> {
  const started = await startHost({
    ...options,
    spec: { swttchHolder: { registryDir: registry }, ...options.spec },
  });
  hosts.push(started);
  return started;
}

interface Entry {
  pid: number;
  sessionId: string;
  workingDir: string;
  startedAt: string;
  owner: { pid: number; argv1: string };
  control: { port: number; token: string };
}

function entryFiles(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.endsWith(".json"));
}

/** Waits for the host's entry and returns it with its path. */
async function entryOf(target: TestHost, dir: string): Promise<{ entry: Entry; path: string }> {
  await until("holder entry", () => entryFiles(dir).length > 0 || target.child.exitCode !== null);
  const path = join(dir, entryFiles(dir)[0] as string);
  return { entry: JSON.parse(readFileSync(path, "utf8")) as Entry, path };
}

async function call(
  entry: Entry,
  body: Record<string, unknown>,
  options: { token?: string | null; method?: string; url?: string; raw?: string } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  const token = options.token === undefined ? entry.control.token : options.token;
  if (token !== null) headers["x-ccg-token"] = token;
  const response = await fetch(
    `http://127.0.0.1:${entry.control.port}${options.url ?? "/internal/session-control"}`,
    {
      method: options.method ?? "POST",
      headers,
      ...((options.method ?? "POST") === "POST"
        ? { body: options.raw ?? JSON.stringify({ sessionId: entry.sessionId, ...body }) }
        : {}),
    },
  );
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: response.status, body: parsed };
}

async function connected(target: TestHost): Promise<HostClient> {
  const client = await target.connect();
  clients.push(client);
  await client.waitFor((f) => f.t === "ready");
  return client;
}

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const target of hosts.splice(0)) await target.dispose();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the host's process title", () => {
  const id = "11111111-2222-4333-8444-555555555555";

  it("names the version from a bundle, and keeps the holder's owner title in front", () => {
    expect(hostTitle(id, null)).toBe("agent-hub-host 11111111");
    expect(hostTitle(id, "1.2.3")).toBe("agent-hub-host 11111111 1.2.3");
  });
});

gated.describe("holder entry", { timeout: 30_000 }, () => {
  it("is written after ready with Swttch's shape, mode 0600 and the host's owner title", async () => {
    const dir = registryDir();
    const h = await host(dir);
    const { entry, path } = await entryOf(h, dir);
    expect(entry.pid).toBe(h.record().pid);
    expect(path).toBe(join(dir, `${entry.pid}.json`));
    expect(entry.sessionId).toBe(h.sessionId);
    expect(entry.workingDir).toBe(h.projectDir);
    expect(new Date(entry.startedAt).toISOString()).toBe(entry.startedAt);
    expect(entry.owner).toEqual({
      pid: h.child.pid,
      argv1: `agent-hub-host ${h.sessionId.slice(0, 8)}`,
    });
    expect(entry.control.port).toBeGreaterThan(0);
    expect(entry.control.token.length).toBeGreaterThanOrEqual(48);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    // No temp file left behind.
    expect(readdirSync(dir)).toEqual([`${entry.pid}.json`]);
    // The token is in the entry only: never in the host's log.
    const logs = readdirSync(join(h.dir, "logs"))
      .map((name) => readFileSync(join(h.dir, "logs", name), "utf8"))
      .join("");
    expect(logs).not.toContain(entry.control.token);
  });

  it("does not announce itself without the spec field", async () => {
    const h = await startHost();
    hosts.push(h);
    const client = await connected(h);
    if (client.frames.find((f) => f.t === "ready")?.state !== "idle") {
      await client.waitFor((f) => f.t === "state" && f.state === "idle");
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    const log = readdirSync(join(h.dir, "logs"))
      .map((name) => readFileSync(join(h.dir, "logs", name), "utf8"))
      .join("");
    expect(log).toContain('"event":"sdk_initialized"');
    expect(log).not.toContain("swttch_holder");
  });

  it("is skipped, without creating the dir, when the registry dir is missing", async () => {
    const dir = join(registryDir(), "missing");
    const h = await host(dir);
    const client = await connected(h);
    await client.waitFor((f) => f.t === "state" && f.state === "idle").catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(existsSync(dir)).toBe(false);
    const log = readdirSync(join(h.dir, "logs"))
      .map((name) => readFileSync(join(h.dir, "logs", name), "utf8"))
      .join("");
    expect(log).toContain('"event":"swttch_holder_skipped"');
    expect(log).toContain("registry_dir_missing");
  });

  it("removes the entry on stop", async () => {
    const dir = registryDir();
    const h = await host(dir);
    await entryOf(h, dir);
    const client = await connected(h);
    await client.command({ t: "stop", interrupt: false });
    expect(await h.exit).toBe(0);
    expect(entryFiles(dir)).toEqual([]);
  });

  it("removes the entry on idle stop", async () => {
    const dir = registryDir();
    const h = await host(dir, { env: { AGENT_HUB_HOST_IDLE_STOP_MS: "800" } });
    await entryOf(h, dir);
    expect(await h.exit).toBe(0);
    expect(entryFiles(dir)).toEqual([]);
  });

  it("removes the entry on SIGTERM", async () => {
    const dir = registryDir();
    const h = await host(dir);
    await entryOf(h, dir);
    process.kill(h.child.pid as number, "SIGTERM");
    expect(await h.exit).toBe(0);
    expect(entryFiles(dir)).toEqual([]);
  });

  it("removes the entry when the CLI crashes", async () => {
    const dir = registryDir();
    const h = await host(dir);
    const { entry } = await entryOf(h, dir);
    expect((await call(entry, { action: "send_message", text: "[[exit-mid-turn]]" })).status).toBe(
      200,
    );
    expect(await h.exit).toBe(1);
    expect(entryFiles(dir)).toEqual([]);
  });

  it("sweeps a dead session host's entry, and leaves foreign and live entries alone", async () => {
    const dir = registryDir();
    const entryJson = (pid: number, ownerPid: number, argv1: string) =>
      JSON.stringify({
        pid,
        sessionId: "x",
        workingDir: "/x",
        owner: { pid: ownerPid, argv1 },
        control: { port: 1, token: "t" },
      });
    // A dead owner pid: a short-lived child that exited.
    const dead = 2_000_000_000;
    expect(alive(dead)).toBe(false);
    writeFileSync(join(dir, "11.json"), entryJson(11, dead, "agent-hub-host deadbeef"));
    writeFileSync(
      join(dir, "12.json"),
      entryJson(12, dead, "/x/claude-code-gui/0.39.4/backend/backend.mjs"),
    );
    writeFileSync(join(dir, "13.json"), entryJson(13, process.pid, "agent-hub-host livehost"));
    const h = await host(dir);
    await until("own entry", () => {
      try {
        return existsSync(join(dir, `${h.record().pid}.json`));
      } catch {
        return false;
      }
    });
    await until("sweep", () => !existsSync(join(dir, "11.json")));
    expect(existsSync(join(dir, "12.json"))).toBe(true);
    expect(existsSync(join(dir, "13.json"))).toBe(true);
  });
});

gated.describe("holder route", { timeout: 40_000 }, () => {
  it("answers capabilities with the supported actions", async () => {
    const dir = registryDir();
    const h = await host(dir);
    const { entry } = await entryOf(h, dir);
    expect(await call(entry, { action: "capabilities" })).toEqual({
      status: 200,
      body: {
        ok: true,
        actions: ["interrupt", "send_message", "activity", "await_turn_end", "release"],
      },
    });
    // Any session id.
    const other = await call(entry, { action: "capabilities", sessionId: "other" });
    expect(other.status).toBe(200);
  });

  it("refuses a bad or missing token with 401, other paths and methods with 404", async () => {
    const dir = registryDir();
    const h = await host(dir);
    const { entry } = await entryOf(h, dir);
    expect((await call(entry, { action: "activity" }, { token: "wrong" })).status).toBe(401);
    expect((await call(entry, { action: "activity" }, { token: null })).status).toBe(401);
    expect((await call(entry, {}, { method: "GET" })).status).toBe(404);
    expect((await call(entry, { action: "activity" }, { url: "/other" })).status).toBe(404);
    const log = readdirSync(join(h.dir, "logs"))
      .map((name) => readFileSync(join(h.dir, "logs", name), "utf8"))
      .join("");
    expect(log).toContain('"event":"route_refused"');
    expect(log).not.toContain("wrong");
  });

  it("answers 404 for another session, 400 for a bad body and unknown actions, 413 for a big one", async () => {
    const dir = registryDir();
    const h = await host(dir);
    const { entry } = await entryOf(h, dir);
    const other = await call(entry, { action: "activity", sessionId: "other" });
    expect(other.status).toBe(404);
    expect(other.body).toEqual({ error: "This backend holds no process for that session" });
    expect((await call(entry, {}, { raw: "{nope" })).status).toBe(400);
    for (const action of [
      "answer_tool",
      "set_model",
      "set_permission_mode",
      "rename",
      "start_session",
      "nope",
    ]) {
      const result = await call(entry, { action });
      expect(result.status).toBe(400);
      expect(String(result.body.error)).toContain("Unknown action");
    }
    const big = await call(
      entry,
      {},
      { raw: JSON.stringify({ text: "x".repeat(1024 * 1024 + 10) }) },
    );
    expect(big.status).toBe(413);
  });

  it("reports activity idle, then runs a forwarded message and answers await_turn_end", async () => {
    const dir = registryDir();
    const h = await host(dir);
    const { entry } = await entryOf(h, dir);
    const client = await connected(h);
    const idle = await call(entry, { action: "activity" });
    expect(idle).toEqual({
      status: 200,
      body: { ok: true, activity: "idle", turnStartedAt: null, inputMode: "default" },
    });
    expect((await call(entry, { action: "send_message" })).status).toBe(400);
    expect((await call(entry, { action: "send_message", text: "" })).status).toBe(400);
    expect(
      (await call(entry, { action: "send_message", text: "hi", attachments: [{ a: 1 }] })).status,
    ).toBe(400);
    expect((await call(entry, { action: "send_message", text: "[[slow]] hello" })).status).toBe(
      200,
    );
    // A second message while the first runs is refused, also before its turn shows.
    const busy = await call(entry, { action: "send_message", text: "again" });
    expect(busy.status).toBe(409);
    const running = await call(entry, { action: "activity" });
    expect(running.body.activity).toBe("running");
    expect(typeof running.body.turnStartedAt).toBe("number");
    const ended = await call(entry, { action: "await_turn_end", after: 0, waitMs: 20_000 });
    expect(ended).toEqual({ status: 200, body: { ok: true, ended: true, turnEnds: 1 } });
    // The turn reached the core as any host turn.
    await client.waitFor((f) => f.t === "turn" && f.phase === "ended");
    const timeout = await call(entry, { action: "await_turn_end", after: 1, waitMs: 200 });
    expect(timeout.body).toEqual({ ok: true, ended: false, turnEnds: 1 });
    // Non-numbers: after 0 (already ended), so it answers at once.
    expect(
      (await call(entry, { action: "await_turn_end", after: "x", waitMs: "y" })).body,
    ).toMatchObject({
      ended: true,
    });
  });

  it("interrupts a running turn and treats idle as a no-op", async () => {
    const dir = registryDir();
    const h = await host(dir);
    const { entry } = await entryOf(h, dir);
    const client = await connected(h);
    expect((await call(entry, { action: "interrupt" })).status).toBe(200);
    expect((await call(entry, { action: "send_message", text: "[[long]]" })).status).toBe(200);
    await client.waitFor((f) => f.t === "state" && f.state === "working");
    expect((await call(entry, { action: "interrupt" })).status).toBe(200);
    await client.waitFor((f) => f.t === "turn" && f.phase === "ended");
    expect((await call(entry, { action: "activity" })).body.activity).toBe("idle");
  });

  it("reports awaiting while a permission request is pending", async () => {
    const dir = registryDir();
    const h = await host(dir);
    const { entry } = await entryOf(h, dir);
    const client = await connected(h);
    await call(entry, { action: "send_message", text: "[[perm]]" });
    await client.waitFor((f) => f.t === "permission.request");
    expect((await call(entry, { action: "activity" })).body.activity).toBe("awaiting");
    expect((await call(entry, { action: "send_message", text: "x" })).status).toBe(409);
  });

  it("reports the current permission mode", async () => {
    const dir = registryDir();
    const h = await host(dir, { spec: { permissionMode: "plan" } });
    const { entry } = await entryOf(h, dir);
    expect((await call(entry, { action: "activity" })).body.inputMode).toBe("plan");
  });

  it("release at idle ends the host as released, removes the entry and answers 200 first", async () => {
    const dir = registryDir();
    const h = await host(dir);
    const { entry, path } = await entryOf(h, dir);
    const client = await connected(h);
    const claudePid = h.record().pid;
    const reply = await call(entry, { action: "release", interrupt: false });
    expect(reply).toEqual({ status: 200, body: { ok: true } });
    const exiting = await client.waitFor((f) => f.t === "exiting");
    expect(exiting).toMatchObject({ reason: "released", code: 0 });
    expect(existsSync(path)).toBe(false);
    expect(await h.exit).toBe(0);
    await until("CLI gone", () => !alive(claudePid), 3000);
  });

  it("release without interrupt waits for the turn to end; with interrupt it cuts it short", async () => {
    const dir = registryDir();
    const h = await host(dir);
    const { entry } = await entryOf(h, dir);
    const client = await connected(h);
    await call(entry, { action: "send_message", text: "[[wait:1500]]" });
    await client.waitFor((f) => f.t === "state" && f.state === "working");
    const started = Date.now();
    const reply = await call(entry, { action: "release", interrupt: false });
    expect(reply.status).toBe(200);
    expect(Date.now() - started).toBeGreaterThan(500);
    expect(client.frames.some((f) => f.t === "turn" && f.phase === "ended")).toBe(true);
    expect(await h.exit).toBe(0);

    const dir2 = registryDir();
    const h2 = await host(dir2);
    const { entry: entry2 } = await entryOf(h2, dir2);
    const client2 = await connected(h2);
    await call(entry2, { action: "send_message", text: "[[long]]" });
    await client2.waitFor((f) => f.t === "state" && f.state === "working");
    const t2 = Date.now();
    expect((await call(entry2, { action: "release", interrupt: true })).status).toBe(200);
    expect(Date.now() - t2).toBeLessThan(8000);
    expect(await h2.exit).toBe(0);
    expect(entryFiles(dir2)).toEqual([]);
  });

  it("release right after send_message lets the turn finish before the host stops", async () => {
    const dir = registryDir();
    const h = await host(dir);
    const { entry } = await entryOf(h, dir);
    const client = await connected(h);
    expect((await call(entry, { action: "send_message", text: "[[slow]] hello" })).status).toBe(
      200,
    );
    const reply = await call(entry, { action: "release", interrupt: false });
    expect(reply.status).toBe(200);
    const types = client.frames.map((f) => `${f.t}:${String(f.phase ?? f.reason ?? "")}`);
    const ended = types.indexOf("turn:ended");
    const exiting = types.indexOf("exiting:released");
    expect(ended).toBeGreaterThanOrEqual(0);
    expect(exiting).toBeGreaterThan(ended);
    expect(await h.exit).toBe(0);
  });

  it("refuses send_message while stopping and answers a second release 200", async () => {
    const dir = registryDir();
    const h = await host(dir);
    const { entry } = await entryOf(h, dir);
    const client = await connected(h);
    await call(entry, { action: "send_message", text: "[[long]]" });
    await client.waitFor((f) => f.t === "state" && f.state === "working");
    const first = call(entry, { action: "release", interrupt: true });
    const refused = await call(entry, { action: "send_message", text: "late" });
    expect(refused.status).toBe(409);
    const second = await call(entry, { action: "release", interrupt: false });
    expect(second).toEqual({ status: 200, body: { ok: true } });
    expect((await first).status).toBe(200);
    expect(await h.exit).toBe(0);
  });
});

describe("holder registration gates", () => {
  it("does not register when the owner or CLI args do not match", async () => {
    const dir = registryDir();
    const logs: string[] = [];
    const log = {
      info: (event: string) => logs.push(event),
      warn: (event: string, fields?: Record<string, unknown>) =>
        logs.push(`${event}:${String(fields?.reason)}`),
      error: (event: string) => logs.push(event),
    };
    const base = {
      registryDir: dir,
      sessionId: "11111111-2222-4333-8444-555555555555",
      cwd: "/x",
      host: {} as never,
      log,
    };
    const ownerBad = new SwttchHolder({
      ...base,
      ps: async (pid) =>
        pid === 1 ? "node something-else" : "claude --resume 11111111-2222-4333-8444-555555555555",
      ownerPid: 1,
    });
    expect(await ownerBad.start(2)).toBe(false);
    const cliBad = new SwttchHolder({
      ...base,
      ps: async (pid) => (pid === 1 ? "agent-hub-host 11111111" : "claude --resume other"),
      ownerPid: 1,
    });
    expect(await cliBad.start(2)).toBe(false);
    const psFails = new SwttchHolder({ ...base, ps: async () => null, ownerPid: 1 });
    expect(await psFails.start(2)).toBe(false);
    expect(logs).toEqual([
      "swttch_holder_skipped:owner_args_mismatch",
      "swttch_holder_skipped:cli_args_mismatch",
      "swttch_holder_skipped:owner_args_mismatch",
    ]);
    expect(readdirSync(dir)).toEqual([]);
  });
});
