/**
 * The held `PermissionRequest` (E03 story 2, AD-52) against a real listening ingress and a
 * node-http fake shim: hold, decision bodies, release, client close, immediate 204, the
 * `attentionMaxHeld` limit, `releaseAll`, the input hash, and an opt-in 6-minute hold.
 */
import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HookSignal } from "../../domain/signals.ts";
import { createLogger } from "../../log.ts";
import { HeldHooks } from "./held.ts";
import { boundPort, type PermissionContent, startHookIngress } from "./ingress.ts";
import { canonicalJson } from "./meta.ts";

const TOKEN = "dGVzdHRva2VudGVzdHRva2VudGVzdHRva2VudGVzdHQ";
const S1 = "11111111-1111-4111-8111-111111111111";
const INPUT = { command: "touch secret-marker.txt", opts: { b: 1, a: [2, { z: 1, y: 2 }] } };
const SUGGESTION = { type: "setMode", mode: "acceptEdits", destination: "session" };

interface Reply {
  status: number;
  body: string;
  contentType: string | undefined;
}

/** A shim's POST: resolves with the response, or `closed` when the client aborts first. */
function post(port: number, event: string, body: unknown) {
  const text = JSON.stringify(body);
  let abort: () => void = () => {};
  const done = new Promise<Reply>((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: `/hook/v1/${event}`,
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(text),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
            contentType: res.headers["content-type"],
          }),
        );
      },
    );
    req.on("error", reject);
    abort = () => req.destroy();
    req.end(text);
  });
  done.catch(() => {});
  return { done, abort };
}

const permissionBody = (extra: Record<string, unknown> = {}) => ({
  hook_event_name: "PermissionRequest",
  session_id: S1,
  cwd: "/w/a",
  tool_name: "Bash",
  prompt_id: "p1",
  tool_input: INPUT,
  permission_suggestions: [SUGGESTION],
  ...extra,
});

function until(check: () => boolean, ms = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (check()) return resolve();
      if (Date.now() - start > ms) return reject(new Error("timeout"));
      setTimeout(tick, 5);
    };
    tick();
  });
}

describe("held PermissionRequest (real listener)", () => {
  let app: FastifyInstance;
  let port: number;
  let held: HeldHooks;
  let applied: HookSignal[];
  let contents: PermissionContent[];
  let holdIds: Array<string | null>;
  let closedIds: string[];
  let verdict: { admitted: boolean; hold: boolean };
  let logLines: string[];

  async function start(maxHeld = 200): Promise<void> {
    app = await startHookIngress({
      port: 0,
      token: TOKEN,
      onHook: (signal) => {
        applied.push(signal);
        return true;
      },
      onPermissionRequest: (signal, content, hold) => {
        applied.push(signal);
        contents.push(content);
        holdIds.push(hold.holdId);
        return hold.holdId === null ? { admitted: true, hold: false } : verdict;
      },
      held,
      maxHeld,
      onHeldClosed: (holdId) => closedIds.push(holdId),
      log: createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => logLines.push(l) }),
    });
    port = boundPort(app);
  }

  beforeEach(() => {
    held = new HeldHooks();
    applied = [];
    contents = [];
    holdIds = [];
    closedIds = [];
    logLines = [];
    verdict = { admitted: true, hold: true };
  });
  afterEach(async () => {
    held.releaseAll();
    await app.close();
  });

  it("holds the connection until the core decides, then answers 200 with the body", async () => {
    await start();
    const shim = post(port, "PermissionRequest", permissionBody());
    await until(() => held.size === 1);
    const state = await Promise.race([
      shim.done,
      new Promise((r) => setTimeout(() => r("held"), 100)),
    ]);
    expect(state).toBe("held");
    const id = holdIds[0] as string;
    const decision = JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "allow", updatedInput: INPUT, updatedPermissions: [SUGGESTION] },
      },
    });
    expect(held.decide(id, decision)).toBe(true);
    const reply = await shim.done;
    expect(reply.status).toBe(200);
    expect(reply.contentType).toContain("application/json");
    expect(JSON.parse(reply.body)).toEqual(JSON.parse(decision));
    expect(held.size).toBe(0);
    // A second decision on the same hold writes nothing.
    expect(held.decide(id, "{}")).toBe(false);
  });

  it("deny body passes through unchanged", async () => {
    await start();
    const shim = post(port, "PermissionRequest", permissionBody());
    await until(() => held.size === 1);
    const body = JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "deny", message: "use tmp" },
      },
    });
    held.decide(holdIds[0] as string, body);
    expect((await shim.done).body).toBe(body);
  });

  it("release answers 204 with an empty body", async () => {
    await start();
    const shim = post(port, "PermissionRequest", permissionBody());
    await until(() => held.size === 1);
    expect(held.release(holdIds[0] as string)).toBe(true);
    const reply = await shim.done;
    expect(reply).toMatchObject({ status: 204, body: "" });
  });

  it("hands tool_input and suggestions to the core once; the signal keeps only the hash", async () => {
    await start();
    const shim = post(port, "PermissionRequest", permissionBody());
    await until(() => held.size === 1);
    held.release(holdIds[0] as string);
    await shim.done;
    const expected = createHash("sha256").update(canonicalJson(INPUT), "utf8").digest("hex");
    expect(contents[0]).toEqual({
      toolInput: INPUT,
      suggestions: [SUGGESTION],
      toolInputSha256: expected,
    });
    const signal = applied[0] as HookSignal;
    expect(signal.toolInputSha256).toBe(expected);
    expect(JSON.stringify(signal)).not.toContain("secret-marker");
    expect(signal.fields).toContain("tool_input");
    expect(logLines.join("\n")).not.toContain("secret-marker");
  });

  it("PreToolUse carries the same hash for the same input (key order does not matter)", async () => {
    await start();
    const reordered = { opts: { a: [2, { y: 2, z: 1 }], b: 1 }, command: INPUT.command };
    const reply = await post(port, "PreToolUse", {
      hook_event_name: "PreToolUse",
      session_id: S1,
      cwd: "/w/a",
      tool_name: "Bash",
      tool_use_id: "toolu_1",
      tool_input: reordered,
    }).done;
    expect(reply.status).toBe(204);
    await until(() => applied.length === 1);
    const hash = createHash("sha256").update(canonicalJson(INPUT), "utf8").digest("hex");
    expect(applied[0]?.toolInputSha256).toBe(hash);
    expect(JSON.stringify(applied[0])).not.toContain("secret-marker");
  });

  it("a client that closes first: onHeldClosed once, the hold is gone", async () => {
    await start();
    const shim = post(port, "PermissionRequest", permissionBody());
    await until(() => held.size === 1);
    const id = holdIds[0] as string;
    shim.abort();
    await until(() => closedIds.length === 1);
    expect(closedIds).toEqual([id]);
    expect(held.size).toBe(0);
    expect(held.decide(id, "{}")).toBe(false);
    await shim.done.catch(() => {});
  });

  it("a verdict of no hold answers 204 at once (host session, not admitted, question)", async () => {
    verdict = { admitted: true, hold: false };
    await start();
    const reply = await post(port, "PermissionRequest", permissionBody()).done;
    expect(reply).toMatchObject({ status: 204, body: "" });
    expect(held.size).toBe(0);
    verdict = { admitted: false, hold: false };
    expect((await post(port, "PermissionRequest", permissionBody()).done).status).toBe(204);
  });

  it("attentionMaxHeld: beyond it 204 at once, hold_refused logged, no hold id offered", async () => {
    await start(2);
    const first = post(port, "PermissionRequest", permissionBody());
    const second = post(port, "PermissionRequest", permissionBody());
    await until(() => held.size === 2);
    const third = await post(port, "PermissionRequest", permissionBody()).done;
    expect(third.status).toBe(204);
    expect(holdIds[2]).toBeNull();
    expect(logLines.some((line) => line.includes("hold_refused"))).toBe(true);
    expect(held.size).toBe(2);
    held.releaseAll();
    expect([(await first.done).status, (await second.done).status]).toEqual([204, 204]);
  });

  it("releaseAll frees every held connection with 204 before the server closes", async () => {
    await start();
    const shims = [1, 2, 3].map(() => post(port, "PermissionRequest", permissionBody()));
    await until(() => held.size === 3);
    expect(held.releaseAll()).toBe(3);
    const replies = await Promise.all(shims.map((shim) => shim.done));
    expect(replies.map((r) => r.status)).toEqual([204, 204, 204]);
    await app.close();
    app = await startHookIngress({
      port: 0,
      token: TOKEN,
      onHook: () => true,
      log: createLogger({ dir: null }),
    });
  });

  it("without onPermissionRequest every PermissionRequest is 204 at once (E01 behaviour)", async () => {
    app = await startHookIngress({
      port: 0,
      token: TOKEN,
      onHook: (signal) => {
        applied.push(signal);
        return true;
      },
      log: createLogger({ dir: null }),
    });
    const reply = await post(boundPort(app), "PermissionRequest", permissionBody()).done;
    expect(reply.status).toBe(204);
    await until(() => applied.length === 1);
  });

  it.skipIf(process.env.AGENT_HUB_SLOW !== "1")(
    "a hold outlives Node's 300 s request timeout (6 minutes)",
    async () => {
      await start();
      const shim = post(port, "PermissionRequest", permissionBody());
      await until(() => held.size === 1);
      await new Promise((resolve) => setTimeout(resolve, 6 * 60_000));
      expect(held.size).toBe(1);
      expect(closedIds).toEqual([]);
      held.decide(holdIds[0] as string, '{"ok":true}');
      expect((await shim.done).status).toBe(200);
    },
    7 * 60_000,
  );
});
