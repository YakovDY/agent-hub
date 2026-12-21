/**
 * The session host against the fake CLI (E02 story 2, criteria 3, 6, 7 and 12): frames, acks
 * and codes, pending replay in `ready.pending`, interrupt while a request is pending,
 * `permission.answer` allow and deny by `requestId`, stop timing, exit codes 0/1/75, socket
 * mode 0600, token and busy refusals, the clean CLI env and no secret in argv or env.
 */
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import type { ReadyFrame } from "@agent-hub/contract/host";
import { afterEach, describe, expect, it } from "vitest";
import { HostServer } from "../src/server.ts";
import { alive, type HostClient, openClient, startHost, type TestHost, until } from "./support.ts";

const hosts: TestHost[] = [];
const clients: HostClient[] = [];

async function host(options: Parameters<typeof startHost>[0] = {}): Promise<TestHost> {
  const started = await startHost(options);
  hosts.push(started);
  return started;
}

async function connected(target: TestHost): Promise<HostClient> {
  // A reconnect right after `close()` can reach the host before it has seen the old socket
  // end; it then answers `error busy` and hangs up. Retry on exactly that frame (no sleep: the
  // next `connect()` already waits for the socket).
  for (let attempt = 0; ; attempt += 1) {
    const client = await target.connect();
    clients.push(client);
    const first = await client.waitFor((f) => f.t === "ready" || f.t === "error");
    if (first.t === "ready") return client;
    if (first.code !== "busy" || attempt >= 50) {
      throw new Error(`host refused the connection: ${JSON.stringify(first)}`);
    }
    await client.close().catch(() => {});
  }
}

/** Connects and waits for the SDK init (state idle). */
async function idle(target: TestHost): Promise<HostClient> {
  const client = await connected(target);
  const ready = client.frames.find((f) => f.t === "ready");
  if (ready?.state !== "idle") await client.waitFor((f) => f.t === "state" && f.state === "idle");
  return client;
}

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  // Hosts may share one folder (`same`): all of them end before any folder is removed, or a live
  // one still writes into the folder being deleted (ENOTEMPTY).
  const ending = hosts.splice(0);
  await Promise.all(ending.map((target) => target.kill()));
  for (const target of ending) await target.dispose();
});

describe("session host", { timeout: 60_000 }, () => {
  it("serves a 0600 socket, answers hello with ready and runs a turn per message", async () => {
    const h = await host({ spec: { title: "My title", model: "fake-haiku" } });
    const client = await connected(h);
    expect(statSync(h.socketPath).mode & 0o777).toBe(0o600);
    expect(statSync(h.hostsDir).mode & 0o777).toBe(0o700);
    const ready = client.frames.find((f) => f.t === "ready");
    expect(ready).toMatchObject({
      v: 1,
      sessionId: h.sessionId,
      pid: h.child.pid,
      origin: "launch",
      projectRoot: h.projectDir,
      cwd: h.projectDir,
      model: "fake-haiku",
      pending: [],
      lastTurn: null,
    });
    expect(typeof ready?.claudePid).toBe("number");
    expect(["starting", "idle"]).toContain(ready?.state);

    const ack = await client.command({ t: "message", text: "hello", msgId: "msg_1" });
    expect(ack).toMatchObject({ ok: true, code: null });
    expect((ack.detail as { uuid: string }).uuid).toMatch(/^[0-9a-f-]{36}$/);
    await client.waitFor((f) => f.t === "turn" && f.phase === "started");
    await client.waitFor((f) => f.t === "state" && f.state === "working");
    const ended = await client.waitFor((f) => f.t === "turn" && f.phase === "ended");
    expect(ended).toMatchObject({ resultSubtype: "success", isError: false, numTurns: 1 });
    await client.waitFor(
      (f) => f.t === "state" && f.state === "idle",
      5000,
      client.frames.indexOf(ended),
    );

    // A second message is a second turn on the same CLI.
    const from = client.frames.length;
    await client.command({ t: "message", text: "again", msgId: "msg_2" });
    await client.waitFor((f) => f.t === "turn" && f.phase === "ended", 10_000, from);

    const record = h.record();
    expect(record.cwd).toBe(h.projectDir);
    expect(record.ppid).toBe(h.child.pid);
    expect(record.argv).toContain(`--session-id=${h.sessionId}`);
    expect(record.argv).toContain("--setting-sources=user,project,local");
    expect(record.argv).toContain("--permission-prompt-tool=stdio");
    // The process title names the session.
    expect(
      readFileSync(join(h.dir, "logs", readdirSync(join(h.dir, "logs"))[0] as string), "utf8"),
    ).toContain('"event":"host_started"');
  });

  it("refuses a first frame without the token, and a second connection as busy", async () => {
    const h = await host();
    const wrong = await h.connect("not-the-token");
    clients.push(wrong);
    await wrong.waitFor((f) => f.t === "error" && f.code === "unauthenticated");
    await wrong.closed;

    const silent = await h.connect(null);
    clients.push(silent);
    silent.send({ t: "ping" });
    await silent.waitFor((f) => f.t === "error" && f.code === "unauthenticated");
    await silent.closed;

    const first = await connected(h);
    const second = await h.connect();
    clients.push(second);
    await second.waitFor((f) => f.t === "error" && f.code === "busy");
    await second.closed;
    // The first connection is unaffected.
    first.send({ t: "ping" });
    await first.waitFor((f) => f.t === "pong");
  });

  it("acks a malformed command with bad_frame and keeps the connection", async () => {
    const h = await host();
    const client = await connected(h);
    client.send({ t: "message", id: "x1" });
    const ack = await client.waitFor((f) => f.t === "ack" && f.id === "x1");
    expect(ack).toMatchObject({ ok: false, code: "bad_frame" });
    client.sendRaw("not json\n");
    client.send({ t: "ping" });
    await client.waitFor((f) => f.t === "pong");
  });

  it("forwards a permission request, keeps it pending across reconnects and allows by requestId", async () => {
    const h = await host();
    let client = await idle(h);
    await client.command({ t: "message", text: "do it [[perm]]", msgId: "msg_1" });
    const request = await client.waitFor((f) => f.t === "permission.request");
    expect(request).toMatchObject({
      toolName: "Bash",
      agentId: null,
      input: { command: "touch fake-perm.txt" },
    });
    expect(request.toolUseId).toMatch(/^toolu_fake_/);
    expect(typeof request.requestId).toBe("string");
    expect(String(request.inputPreview)).toContain("touch fake-perm.txt");
    await client.waitFor(
      (f) => f.t === "state" && f.state === "waiting" && f.waitingFor === "permission_prompt",
    );

    // Reconnect: the open request is replayed in `ready.pending`.
    await client.close();
    client = await connected(h);
    const ready = client.frames.find((f) => f.t === "ready");
    expect(ready).toMatchObject({ state: "waiting", waitingFor: "permission_prompt" });
    expect(
      ((ready?.pending ?? []) as Array<{ requestId: string }>).map((p) => p.requestId),
    ).toEqual([request.requestId]);

    // The CLI's own session-scope suggestion reaches the core unchanged (E03 story 1) ...
    expect(request.suggestions).toEqual([
      { type: "setMode", mode: "acceptEdits", destination: "session" },
    ]);
    // ... and the core's allow (the request's own input plus exactly that suggestion) reaches
    // the CLI unchanged.
    const answer = await client.command({
      t: "permission.answer",
      requestId: request.requestId,
      behavior: "allow",
      updatedInput: request.input as Record<string, unknown>,
      updatedPermissions: [(request.suggestions as unknown[])[0]],
    });
    expect(answer).toMatchObject({ ok: true });
    await client.waitFor(
      (f) => f.t === "permission.closed" && f.reason === "answered" && f.by === "core",
    );
    await client.waitFor(
      (f) => f.t === "turn" && f.phase === "ended" && f.resultSubtype === "success",
    );
    expect(h.answers()).toEqual([
      expect.objectContaining({
        behavior: "allow",
        updatedInput: { command: "touch fake-perm.txt" },
        updatedPermissions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }],
        toolUseId: request.toolUseId,
      }),
    ]);

    // The request is gone: answering it again is `already_closed`, an unknown id `no_such_request`.
    expect(
      await client.command({
        t: "permission.answer",
        requestId: request.requestId,
        behavior: "deny",
      }),
    ).toMatchObject({ ok: false, code: "already_closed" });
    expect(
      await client.command({ t: "permission.answer", requestId: "nope", behavior: "deny" }),
    ).toMatchObject({ ok: false, code: "no_such_request" });
  });

  it("denies by requestId with the core's message", async () => {
    const h = await host();
    const client = await idle(h);
    await client.command({ t: "message", text: "[[perm]]", msgId: "msg_1" });
    const request = await client.waitFor((f) => f.t === "permission.request");
    await client.command({
      t: "permission.answer",
      requestId: request.requestId,
      behavior: "deny",
      message: "Not now.",
    });
    await client.waitFor((f) => f.t === "turn" && f.phase === "ended");
    expect(h.answers()).toEqual([
      expect.objectContaining({
        behavior: "deny",
        message: "Not now.",
        toolUseId: request.toolUseId,
      }),
    ]);
  });

  it("marks an AskUserQuestion request as a question", async () => {
    const h = await host();
    const client = await idle(h);
    await client.command({ t: "message", text: "[[ask]]", msgId: "msg_1" });
    await client.waitFor((f) => f.t === "permission.request" && f.toolName === "AskUserQuestion");
    await client.waitFor(
      (f) => f.t === "state" && f.state === "waiting" && f.waitingFor === "question",
    );
  });

  it("interrupt while a request is pending closes it as interrupted and ends the turn", async () => {
    const h = await host();
    const client = await idle(h);
    await client.command({ t: "message", text: "[[perm]]", msgId: "msg_1" });
    const request = await client.waitFor((f) => f.t === "permission.request");
    const ack = await client.command({ t: "interrupt" });
    expect(ack).toMatchObject({ ok: true });
    await client.waitFor(
      (f) =>
        f.t === "permission.closed" &&
        f.requestId === request.requestId &&
        f.reason === "interrupted",
    );
    const ended = await client.waitFor((f) => f.t === "turn" && f.phase === "ended");
    expect(ended).toMatchObject({ resultSubtype: "error_during_execution", isError: true });
    await client.waitFor(
      (f) => f.t === "state" && f.state === "idle",
      5000,
      client.frames.indexOf(ended),
    );
    expect(h.answers()).toEqual([expect.objectContaining({ interrupted: true })]);

    // Idle now: another interrupt is refused, a message still runs.
    expect(await client.command({ t: "interrupt" })).toMatchObject({
      ok: false,
      code: "not_accepting",
    });
    const from = client.frames.length;
    await client.command({ t: "message", text: "after", msgId: "msg_2" });
    await client.waitFor(
      (f) => f.t === "turn" && f.phase === "ended" && f.resultSubtype === "success",
      10_000,
      from,
    );
  });

  it("names the SDK's error code on a failed turn, and only then (FB-95)", async () => {
    const h = await host();
    const client = await idle(h);
    await client.command({ t: "message", text: "[[auth-fail]]", msgId: "msg_1" });
    const failed = await client.waitFor((f) => f.t === "turn" && f.phase === "ended");
    expect(failed).toMatchObject({ isError: true, errorKind: "authentication_failed" });
    const from = client.frames.length;
    await client.command({ t: "message", text: "after", msgId: "msg_2" });
    const ok = await client.waitFor((f) => f.t === "turn" && f.phase === "ended", 10_000, from);
    expect(ok).toMatchObject({ isError: false });
    expect(ok).not.toHaveProperty("errorKind");
  });

  it("a later main-agent message without `error` resets the remembered code (FB-95)", async () => {
    const h = await host();
    const client = await idle(h);
    await client.command({ t: "message", text: "[[err-then-ok]]", msgId: "msg_1" });
    const ended = await client.waitFor((f) => f.t === "turn" && f.phase === "ended");
    expect(ended).toMatchObject({ isError: true, errorKind: null });
  });

  it("interrupts a long tool call", async () => {
    const h = await host();
    const client = await idle(h);
    await client.command({ t: "message", text: "[[long]]", msgId: "msg_1" });
    await client.waitFor((f) => f.t === "state" && f.state === "working");
    const started = Date.now();
    expect(await client.command({ t: "interrupt" })).toMatchObject({ ok: true });
    await client.waitFor(
      (f) => f.t === "turn" && f.phase === "ended" && f.resultSubtype === "error_during_execution",
    );
    expect(Date.now() - started).toBeLessThan(8000);
  });

  it("stop ends the input, the CLI and the host within 10 s and removes the socket (exit 0)", async () => {
    const h = await host();
    const client = await idle(h);
    await client.command({ t: "message", text: "[[long]]", msgId: "msg_1" });
    await client.waitFor((f) => f.t === "state" && f.state === "working");
    const claudePid = h.record().pid;
    const started = Date.now();
    expect(await client.command({ t: "stop", interrupt: true })).toMatchObject({ ok: true });
    const exiting = await client.waitFor((f) => f.t === "exiting");
    expect(exiting).toMatchObject({ reason: "stop_command", code: 0 });
    expect(await h.exit).toBe(0);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(existsSync(h.socketPath)).toBe(false);
    await until("CLI gone", () => !alive(claudePid), 10_000);
  });

  it("a second host for the same session exits 75 and leaves the first one's socket", async () => {
    const first = await host();
    await first.waitForSocket();
    const second = await host({ same: first });
    expect(await second.exit).toBe(75);
    expect(existsSync(first.socketPath)).toBe(true);
    const client = await connected(first);
    client.send({ t: "ping" });
    await client.waitFor((f) => f.t === "pong");
  });

  it("a stale socket file is replaced", async () => {
    const first = await host();
    const client = await connected(first);
    await client.close();
    await first.kill(); // SIGKILL: the socket file stays behind
    expect(existsSync(first.socketPath)).toBe(true);
    const second = await host({ same: first });
    const next = await connected(second);
    expect(next.frames.find((f) => f.t === "ready")).toMatchObject({ pid: second.child.pid });
  });

  it("a CLI that exits before init ends the host with claude_exit (exit 1)", async () => {
    const h = await host({ spec: { model: "fake-exit-before-init" } });
    expect(await h.exit).toBe(1);
    expect(existsSync(h.socketPath)).toBe(false);
    const log = readFileSync(
      join(h.dir, "logs", readdirSync(join(h.dir, "logs"))[0] as string),
      "utf8",
    );
    expect(log).toContain('"reason":"claude_exit"');
  });

  it("a CLI that exits mid-turn sends exiting claude_exit (exit 1)", async () => {
    const h = await host();
    const client = await idle(h);
    await client.command({ t: "message", text: "[[exit-mid-turn]]", msgId: "msg_1" });
    const exiting = await client.waitFor((f) => f.t === "exiting");
    expect(exiting).toMatchObject({ reason: "claude_exit", code: 1 });
    expect(await h.exit).toBe(1);
    expect(existsSync(h.socketPath)).toBe(false);
  });

  it("opts in to skipping permissions exactly for a bypassPermissions launch", async () => {
    const argvOf = async (spec: Parameters<typeof startHost>[0]) => {
      const h = await host(spec);
      await idle(h);
      return h.record().argv;
    };
    const bypass = await argvOf({ spec: { permissionMode: "bypassPermissions" } });
    expect(bypass).toContain("--allow-dangerously-skip-permissions");
    expect(bypass).toContain("--permission-mode=bypassPermissions");
    for (const spec of [{ permissionMode: "default" as const }, {}]) {
      expect(await argvOf({ spec })).not.toContain("--allow-dangerously-skip-permissions");
    }
  });

  it("continues a session with SDK resume in the spec's cwd (E02 story 4)", async () => {
    const cwd = realpathSync(mkdtempSync("/tmp/ah-hc-"));
    try {
      const h = await host({ spec: { mode: "continue", cwd } });
      const client = await idle(h);
      expect(client.frames.find((f) => f.t === "ready")).toMatchObject({
        origin: "continue",
        sessionId: h.sessionId,
        cwd,
      });
      await client.command({ t: "message", text: "go on", msgId: "msg_c1" });
      await client.waitFor((f) => f.t === "turn" && f.phase === "ended");
      const record = h.record();
      expect(record.argv).toContain(`--resume=${h.sessionId}`);
      expect(record.argv.some((arg) => arg.startsWith("--session-id"))).toBe(false);
      expect(record.cwd).toBe(cwd);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("shows a turn the CLI starts on its own as working", async () => {
    const h = await host();
    const client = await idle(h);
    await client.command({ t: "message", text: "[[self-turn]]", msgId: "msg_1" });
    const first = await client.waitFor((f) => f.t === "turn" && f.phase === "ended");
    const from = client.frames.indexOf(first) + 1;
    // No message was pushed: the CLI's own turn still starts, shows working and ends.
    await client.waitFor((f) => f.t === "turn" && f.phase === "started", 5000, from);
    await client.waitFor((f) => f.t === "state" && f.state === "working", 5000, from);
    await client.waitFor((f) => f.t === "turn" && f.phase === "ended", 5000, from);
  });

  it("a message folded into the running turn causes no phantom turn after the result", async () => {
    const h = await host();
    const client = await idle(h);
    await client.command({ t: "message", text: "[[slow]]", msgId: "msg_1" });
    await client.waitFor((f) => f.t === "state" && f.state === "working");
    expect(
      await client.command({ t: "message", text: "also [[fold]]", msgId: "msg_2" }),
    ).toMatchObject({
      ok: true,
    });
    const ended = await client.waitFor((f) => f.t === "turn" && f.phase === "ended");
    // The CLI sends non-turn messages after the result; none of them starts a turn.
    await new Promise((resolve) => setTimeout(resolve, 600));
    const after = client.frames.slice(client.frames.indexOf(ended) + 1);
    expect(after.filter((f) => f.t === "turn")).toEqual([]);
    expect(after.filter((f) => f.t === "state").map((f) => f.state)).toEqual(["idle"]);
    // Interrupting the idle session is refused, as it should be.
    expect(await client.command({ t: "interrupt" })).toMatchObject({
      ok: false,
      code: "not_accepting",
    });
  });

  it("gives the CLI a clean env and no hub secret in argv or env", async () => {
    const h = await host({
      env: {
        CLAUDE_CODE_SESSION_ID: "parent-session",
        CLAUDE_CODE_MESSAGING_SOCKET: "/tmp/parent.sock",
        CLAUDE_CODE_MESSAGING_TOKEN: "parent-token",
        CLAUDE_CODE_ENTRYPOINT: "parent-entrypoint",
        CLAUDE_PID: "4242",
        CLAUDE_EFFORT: "high",
        CLAUDECODE: "1",
        AGENT_HUB_X: "1",
      },
    });
    const client = await idle(h);
    await client.command({ t: "message", text: "hi", msgId: "msg_1" });
    await client.waitFor((f) => f.t === "turn" && f.phase === "ended");
    const { env, argv } = h.record();
    for (const key of [
      "CLAUDE_PID",
      "CLAUDE_EFFORT",
      "CLAUDECODE",
      "CLAUDE_CODE_SESSION_ID",
      "CLAUDE_CODE_MESSAGING_SOCKET",
      "CLAUDE_CODE_MESSAGING_TOKEN",
      "AGENT_HUB_X",
    ]) {
      expect(env[key], key).toBeUndefined();
    }
    for (const key of Object.keys(env)) expect(key).not.toMatch(/^AGENT_HUB_/);
    // Only what the SDK sets itself is there: its entry point, not the parent's.
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBe("sdk-ts");
    expect(JSON.stringify(argv)).not.toContain(h.token);
    expect(JSON.stringify(env)).not.toContain(h.token);
    // The host's own log holds no message text.
    const logs = readdirSync(join(h.dir, "logs"))
      .map((name) => readFileSync(join(h.dir, "logs", name), "utf8"))
      .join("");
    expect(logs).not.toContain(h.token);
  });
});

describe("host server heartbeat", { timeout: 15_000 }, () => {
  it("drops a core that stops answering and keeps serving: a new connection gets ready", async () => {
    const dir = mkdtempSync("/tmp/ah-hb-");
    const socketPath = join(dir, "s.sock");
    const server = new HostServer({
      socketPath,
      token: "tok",
      log: { info() {}, warn() {}, error() {} },
      ready: () => ({ t: "ready" }) as unknown as ReadyFrame,
      onCommand: (frame) => ({ t: "ack", id: frame.id, ok: true, code: null, detail: null }),
      timings: { pingMs: 50, peerTimeoutMs: 300 },
    });
    try {
      expect(await server.listen()).toBe("ok");
      const silent = await openClient(socketPath);
      silent.send({ t: "hello", v: 1, token: "tok", coreEpoch: "x" });
      await silent.waitFor((f) => f.t === "ready");
      await silent.waitFor((f) => f.t === "ping");
      // This core never answers a ping and sends nothing more: it is dropped.
      const started = Date.now();
      await silent.closed;
      expect(Date.now() - started).toBeLessThan(2000);
      const next = await openClient(socketPath);
      next.send({ t: "hello", v: 1, token: "tok", coreEpoch: "y" });
      await next.waitFor((f) => f.t === "ready");
      await next.close();
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a tick that comes late after sleep resets the silence baseline instead of dropping the core", async () => {
    const dir = mkdtempSync("/tmp/ah-hb-");
    const socketPath = join(dir, "s.sock");
    // The interval never fires on its own here: the test drives `tick` with simulated times.
    const server = new HostServer({
      socketPath,
      token: "tok",
      log: { info() {}, warn() {}, error() {} },
      ready: () => ({ t: "ready" }) as unknown as ReadyFrame,
      onCommand: (frame) => ({ t: "ack", id: frame.id, ok: true, code: null, detail: null }),
      timings: { pingMs: 60_000, peerTimeoutMs: 300 },
    });
    try {
      expect(await server.listen()).toBe("ok");
      const core = await openClient(socketPath);
      core.send({ t: "hello", v: 1, token: "tok", coreEpoch: "x" });
      await core.waitFor((f) => f.t === "ready");
      const woke = Date.now() + 10 * 60_000; // ten minutes of sleep, far past the peer timeout
      server.tick(woke);
      await core.waitFor((f) => f.t === "ping");
      expect(core.socket.destroyed).toBe(false);
      // A tick on time with no answer for longer than the peer timeout does drop it.
      server.tick(woke + 1000);
      await core.closed;
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
