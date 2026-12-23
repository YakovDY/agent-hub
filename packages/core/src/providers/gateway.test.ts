/** FB-49 P2: the provider gateway: routing, id mapping, the capability gate and the error map (AD-106). */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "../api/errors.ts";
import { mapProviderError, ProviderGateway } from "./gateway.ts";
import { ProviderCallError, ProviderRuntime } from "./runtime/runtime.ts";
import { recordingLog, until, V2_PRELUDE } from "./runtime/test-support.ts";

describe("mapProviderError", () => {
  it("passes another computer's 403 on as a refusal, never a sign-in code (FB-104)", () => {
    const refusal = (code: string) =>
      mapProviderError(
        "pc",
        new ProviderCallError("refused", undefined, { details: { status: 403, code } }),
      );
    for (const code of ["right_missing", "path_not_readable", "role_forbidden"]) {
      expect(refusal(code)).toMatchObject({ statusCode: 403, code });
    }
    expect(refusal("device_unknown")).toMatchObject({ statusCode: 502, code: "channel_failed" });
  });

  const map = (code: string, details?: Record<string, unknown>) =>
    mapProviderError("demo", new ProviderCallError(code, undefined, { details }));

  it.each([
    ["bad_request", 400, "bad_request"],
    ["not_found", 404, "session_not_found"],
    ["session_not_found", 404, "session_not_found"],
    ["not_live", 409, "session_not_live"],
    ["busy", 409, "channel_busy"],
    ["not_working", 409, "session_not_working"],
    ["live", 409, "session_live"],
    ["limit", 409, "host_limit_reached"],
    ["unsupported", 422, "unsupported"],
    ["unknown_op", 422, "unsupported"],
    ["transcript_unavailable", 503, "transcript_unavailable"],
    ["subagent_not_found", 404, "subagent_not_found"],
    ["launch_failed", 502, "launch_failed"],
    ["timeout", 502, "channel_failed"],
    ["gone", 502, "channel_failed"],
    ["something_else", 502, "channel_failed"],
  ])("%s becomes %i %s", (code, status, apiCode) => {
    const error = map(code);
    expect(error).toBeInstanceOf(ApiError);
    expect([error.statusCode, error.code]).toEqual([status, apiCode]);
  });

  it("passes busy's reason and the launch stage, and names provider and code on channel_failed", () => {
    expect(map("busy", { reason: "warming" }).details).toEqual({ reason: "warming" });
    expect(map("launch_failed", { stage: "spawn" }).details).toEqual({ stage: "spawn" });
    expect(map("timeout").details).toEqual({ provider: "demo", code: "timeout" });
    expect(map("weird_code").details).toEqual({ provider: "demo", code: "weird_code" });
  });
});

describe("ProviderGateway", { timeout: 20_000 }, () => {
  let dir: string;
  let runtime: ProviderRuntime;
  let gateway: ProviderGateway;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-gw-"));
    const file = join(dir, "p.mjs");
    writeFileSync(
      file,
      `${V2_PRELUDE}
export default define({
  manifest: manifest("demo", { capabilities: { sessions: true, message: true, models: {}, launch: true } }),
  ops: {
    start: () => ({}),
    "session.message": async (a) => {
      if (a.text.startsWith("slow")) await new Promise((r) => setTimeout(r, 2300));
      if (a.text === "slow no") throw new Err("busy");
      return { delivery: a.sessionId + "|" + a.text, messageId: null };
    },
    "session.launch": () => ({ sessionId: "fresh" }),
    "models.list": () => { throw new Err("busy", { reason: "warming" }); },
    "launch.describe": () => new Promise(() => {}),
  },
});`,
    );
    runtime = new ProviderRuntime({
      specifiers: [file],
      providerOptions: { demo: { hostCommandTimeoutMs: 1 } },
      log: recordingLog([]),
      coreVersion: "1",
      startMs: 3000,
      projects: () => [],
      onSession: () => {},
      onOff: () => {},
    });
    runtime.startWorkers();
    await until("on", () => runtime.info()[0]?.state === "on");
    gateway = new ProviderGateway({
      runtime,
      roster: {
        entry: (id) => (id === "demo:s1" ? { record: { provider: "demo" } } : undefined),
      },
    });
  });
  afterEach(async () => {
    await runtime.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it("strips the prefix going in and adds it to a launched session coming out", async () => {
    await expect(
      gateway.call({ sessionId: "demo:s1" }, "session.message", {
        sessionId: "demo:s1",
        text: "hi",
        attachments: [],
        origin: "user",
        hubMessageId: "m",
      }),
    ).resolves.toEqual({ delivery: "s1|hi", messageId: null });
    await expect(
      gateway.call({ provider: "demo" }, "session.launch", {
        projectRoot: "/w/a",
        prompt: "go",
        attachments: [],
        options: {},
      }),
    ).resolves.toEqual({ sessionId: "demo:fresh" });
    expect(gateway.providerOf("demo:s1")).toBe("demo");
    expect(gateway.providerOf("nope")).toBeNull();
  });

  it("serves a named provider's session the roster does not know, by its prefix (P14)", async () => {
    expect(gateway.providerByPrefix("demo:h1")).toBe("demo");
    expect(gateway.providerByPrefix("other:h1")).toBeNull();
    expect(gateway.providerByPrefix("h1")).toBeNull();
    await expect(
      gateway.call({ provider: "demo", sessionId: "demo:h1" }, "session.message", {
        sessionId: "demo:h1",
        text: "hi",
        attachments: [],
        origin: "user",
        hubMessageId: "m",
      }),
    ).resolves.toEqual({ delivery: "h1|hi", messageId: null });
    // Another provider's id never reaches this provider.
    await expect(
      gateway.call({ provider: "demo", sessionId: "other:h1" }, "session.message", {
        sessionId: "other:h1",
        text: "hi",
        attachments: [],
        origin: "user",
        hubMessageId: "m",
      }),
    ).rejects.toMatchObject({ statusCode: 404, code: "session_not_found" });
  });

  it("refuses an unknown session, a missing capability and an unconnected provider", async () => {
    await expect(
      gateway.call({ sessionId: "gone:x" }, "session.stop", {
        sessionId: "gone:x",
        interrupt: false,
      }),
    ).rejects.toMatchObject({ statusCode: 404, code: "session_not_found" });
    await expect(
      gateway.call({ sessionId: "demo:s1" }, "session.stop", {
        sessionId: "demo:s1",
        interrupt: false,
      }),
    ).rejects.toMatchObject({ statusCode: 422, code: "unsupported" });
    await expect(
      gateway.call({ provider: "nobody" }, "models.list", { projectRoot: "/w/a" }),
    ).rejects.toMatchObject({ statusCode: 422, code: "unsupported" });
  });

  it("maps a plugin's busy and a timeout", async () => {
    await expect(
      gateway.call({ provider: "demo" }, "models.list", { projectRoot: "/w/a" }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "channel_busy",
      details: { reason: "warming" },
    });
    const slow = runtime.call(
      "demo",
      "launch.describe",
      { projectRoot: "/w/a" },
      { timeoutMs: 50 },
    );
    await expect(slow).rejects.toMatchObject({ code: "timeout" });
    expect(mapProviderError("demo", await slow.catch((e) => e))).toMatchObject({
      statusCode: 502,
      code: "channel_failed",
      details: { provider: "demo", code: "timeout" },
    });
  });

  it("hands the answer a message still gets after its timeout to the caller (FB-94)", async () => {
    const send = (text: string) =>
      gateway
        .call({ sessionId: "demo:s1" }, "session.message", {
          sessionId: "demo:s1",
          text,
          attachments: [],
          origin: "user",
          hubMessageId: "m",
        })
        .catch((error: ApiError) => error);
    const [yes, no] = (await Promise.all([send("slow yes"), send("slow no")])) as ApiError[];
    expect(yes).toMatchObject({ code: "channel_failed", details: { code: "timeout" } });
    await expect(yes?.late).resolves.toEqual({ delivery: "s1|slow yes", messageId: null });
    await expect(no?.late).rejects.toMatchObject({ statusCode: 409, code: "channel_busy" });
  });
});
