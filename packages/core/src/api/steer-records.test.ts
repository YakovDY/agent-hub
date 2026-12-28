/**
 * FB-94 B1: what the hub keeps of a message (its record, its files, the chosen effort) when the
 * op fails, is answered late or races with the user, with the real stores behind the control port.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { OpArgs } from "@agent-hub/contract/provider/v2";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSandbox, type Sandbox } from "../../test/support/sandbox.ts";
import { AnswerLedger } from "../domain/metrics/answers.ts";
import { PluginTurns } from "../domain/plugin-turns.ts";
import { SessionSettings } from "../domain/session-settings.ts";
import { UploadService } from "../domain/uploads.ts";
import { createLogger } from "../log.ts";
import { mapProviderError } from "../providers/gateway.ts";
import { ProviderCallError } from "../providers/runtime/runtime.ts";
import { type Db, openStore } from "../store/db.ts";
import { gatewayControl } from "./steer-control.ts";

const LIVE = "11111111-1111-4111-8111-111111111111";
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const failure = (code: string, details?: Record<string, unknown>) =>
  mapProviderError("claude", new ProviderCallError(code, undefined, { details }));
const refusedWith = (status: number, code: string, details?: Record<string, unknown>) =>
  failure("refused", { status, code, message: "x", ...(details ? { details } : {}) });

describe("the hub's records of a message", () => {
  let sandbox: Sandbox;
  let db: Db;
  let uploads: UploadService;
  let settings: SessionSettings;
  let turns: PluginTurns;
  let now: number;
  /** What the plugin does with an op. */
  let answer: (op: string, args: Record<string, unknown>) => Promise<unknown>;
  let port: ReturnType<typeof gatewayControl>;

  beforeEach(async () => {
    sandbox = createSandbox("steer-records");
    db = await openStore({ path: join(sandbox.root, "hub.db"), backupDir: sandbox.root });
    db.exec("PRAGMA foreign_keys = OFF");
    now = Date.now();
    const log = createLogger({ dir: null, mirrorToStderr: true, stderr: () => undefined });
    uploads = new UploadService({
      db,
      log,
      root: join(sandbox.root, "uploads"),
      freeBytes: () => 1e15,
      sessionExists: () => true,
      isLive: () => false,
    });
    settings = new SessionSettings({ db });
    turns = new PluginTurns({
      answers: new AnswerLedger({ db, log, now: () => now }),
      roster: {
        entry: () => ({
          record: { provider: "claude", projectId: null, firstSeenAt: now, holder: "host" },
        }),
      } as never,
      clock: { wall: () => now },
      setTurnEnd: () => undefined,
      drop: () => undefined,
    });
    port = gatewayControl({
      gateway: {
        call: ((_target: unknown, op: string, args: Record<string, unknown>) =>
          answer(op, args)) as never,
        providerOf: (id) => (id === LIVE ? "claude" : null),
      },
      uploads,
      launch: { pick: async () => "claude" },
      rootOf: () => sandbox.root,
      ledger: (provider) => turns.ledgerFor(provider),
      traits: {
        of: () => ({ proposedIds: true, reapplyEffort: true }),
        coreSessionId: (_provider, own) => own,
      },
      effort: settings,
    });
  });

  afterEach(() => {
    db.close();
    sandbox.remove();
  });

  const file = async (): Promise<string> => {
    const stored = await uploads.receive({
      deviceId: "d",
      name: "a.txt",
      length: 2,
      sessionId: null,
      body: (async function* () {
        yield Buffer.from("hi");
      })(),
    });
    return stored.uploadId;
  };
  const row = (id: string) => {
    const found = uploads.get(id);
    if (found === null) throw new Error("no upload");
    return found;
  };
  const kinds = () =>
    (
      db
        .prepare("SELECT kind, matched_at IS NOT NULL AS matched FROM hub_messages ORDER BY rowid")
        .all() as Array<{ kind: string; matched: number }>
    ).map((one) => `${one.kind}${one.matched ? "+" : "-"}`);
  /** An op the hub gave up on: its refusal now, the plugin's answer when `settle` says. */
  const lateAnswer = () => {
    const late = Promise.withResolvers<unknown>();
    late.promise.catch(() => undefined);
    const error = failure("timeout");
    error.late = late.promise;
    return { error, settle: late };
  };
  const settledRecords = () => new Promise((resolve) => setTimeout(resolve, 50));

  it("a launch answered after its timeout: the agent keeps its files, the message is the hub's", async () => {
    const id = await file();
    const { error, settle } = lateAnswer();
    let sent = {} as OpArgs<"session.launch">;
    answer = async (_op, args) => {
      sent = args as never;
      throw error;
    };
    await expect(
      port.launch({ projectId: "p", prompt: "go", effort: "high", attachments: [id] }),
    ).resolves.toMatchObject({ ok: false, code: "channel_failed" });
    const sessionId = sent.sessionId as string;
    const path = sent.attachments[0]?.path as string;
    expect(existsSync(path)).toBe(true);
    // Nobody else gets the file while the agent may be reading it.
    await expect(
      port.launch({ projectId: "p", prompt: "again", attachments: [id] }),
    ).resolves.toMatchObject({ ok: false });
    expect(existsSync(path)).toBe(true);
    turns.started("claude", sessionId, new Date(now).toISOString(), sha("go"));
    settle.resolve({ sessionId });
    await settledRecords();
    expect(kinds()).toEqual(["launch+"]);
    expect(row(id)).toMatchObject({ sessionId, messageId: sent.hubMessageId });
    expect(row(id).sentAt).not.toBeNull();
    expect(settings.chosenEffort(sessionId)).toBe("high");
  });

  it("a launch that fails after its timeout gives the files back and records nothing", async () => {
    const id = await file();
    const { error, settle } = lateAnswer();
    answer = async () => {
      throw error;
    };
    await port.launch({ projectId: "p", prompt: "go", attachments: [id] });
    settle.reject(refusedWith(502, "launch_failed", { stage: "timeout" }));
    await settledRecords();
    expect(kinds()).toEqual([]);
    expect(row(id)).toMatchObject({ sessionId: null, sentAt: null });
    expect(existsSync(uploads.pathOf(row(id)))).toBe(true);
    answer = async (_op, args) => ({ sessionId: args.sessionId });
    await expect(
      port.launch({ projectId: "p", prompt: "go", attachments: [id] }),
    ).resolves.toMatchObject({ ok: true });
  });

  it.each(["gone", "invalid_result", "too_large"])(
    "a launch whose end nobody will tell (%s) does not take the files from the agent",
    async (code) => {
      const id = await file();
      let path = "";
      answer = async (_op, args) => {
        path = (args as OpArgs<"session.launch">).attachments[0]?.path ?? "";
        throw failure(code);
      };
      await port.launch({ projectId: "p", prompt: "go", attachments: [id] });
      expect(existsSync(path)).toBe(true);
      expect(kinds()).toEqual([]);
    },
  );

  it("a launch that fails before the agent is up leaves the files staged and nothing recorded", async () => {
    const id = await file();
    answer = async () => {
      throw refusedWith(502, "launch_failed", { stage: "init" });
    };
    await expect(
      port.launch({ projectId: "p", prompt: "go", effort: "high", attachments: [id] }),
    ).resolves.toMatchObject({ ok: false, status: 502, details: { stage: "init" } });
    expect(row(id)).toMatchObject({ sessionId: null, sentAt: null });
    expect(uploads.pathOf(row(id))).toContain("/staged/");
    expect(existsSync(uploads.pathOf(row(id)))).toBe(true);
    expect(kinds()).toEqual([]);
    expect(db.prepare("SELECT count(*) AS n FROM session_settings").get()).toEqual({ n: 0 });
  });

  it("a message answered after its timeout is recorded once, with its file", async () => {
    const id = await file();
    const { error, settle } = lateAnswer();
    answer = async () => {
      throw error;
    };
    await expect(
      port.message({ sessionId: LIVE, text: "see", attachments: [id] }),
    ).resolves.toMatchObject({ ok: false, code: "channel_failed" });
    turns.started("claude", LIVE, new Date(now).toISOString(), sha("see"));
    settle.resolve({ delivery: "host", messageId: "m" });
    await settledRecords();
    expect(kinds()).toEqual(["message+"]);
    expect(row(id).sentAt).not.toBeNull();
  });

  it("the prompt of a launch or take-over slower than the match window is still the hub's", async () => {
    answer = async (_op, args) => {
      now += 90_000;
      turns.started("claude", LIVE, new Date(now).toISOString(), sha("go on"));
      return { sessionId: args.sessionId };
    };
    await expect(port.continue({ sessionId: LIVE, text: "go on" })).resolves.toMatchObject({
      ok: true,
    });
    expect(kinds()).toEqual(["continue+"]);
  });

  it("an effort switched while the agent starts is not overwritten by the start's own", async () => {
    let launched = "";
    answer = async (op, args) => {
      const id = args.sessionId as string;
      if (op === "session.launch") launched = id;
      settings.chooseEffort(id, "low", null, null, true);
      return { sessionId: id };
    };
    await port.launch({ projectId: "p", prompt: "go", effort: "high" });
    expect(settings.chosenEffort(launched)).toBe("low");
    await port.continue({ sessionId: LIVE, text: "go", effort: "high" });
    expect(settings.chosenEffort(LIVE)).toBe("low");
  });

  it("an effort stays chosen when the launch failed after the message was delivered", async () => {
    let sessionId = "";
    answer = async (_op, args) => {
      sessionId = args.sessionId as string;
      throw refusedWith(502, "launch_failed", { stage: "timeout", delivered: true });
    };
    await expect(
      port.launch({ projectId: "p", prompt: "go", effort: "high" }),
    ).resolves.toMatchObject({ ok: false, details: { stage: "timeout" } });
    expect(settings.chosenEffort(sessionId)).toBe("high");
  });

  it("a delivered message whose files cannot be marked sent is not answered as failed", async () => {
    const id = await file();
    uploads.markSent = () => {
      throw new Error("disk");
    };
    answer = async () => ({ delivery: "host", messageId: "m" });
    await expect(
      port.message({ sessionId: LIVE, text: "see", attachments: [id] }),
    ).resolves.toMatchObject({ ok: true });
    expect(kinds()).toEqual(["message-"]);
  });
});
