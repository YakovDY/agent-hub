/**
 * E03 story 4 with a real agent (gated: `AGENT_HUB_E2E=1`, `--no-file-parallelism`): criteria 1,
 * 2, 4, 7 and 8. A dev core on a `/tmp` home; real `claude -p` stream-json sessions (model
 * haiku, default mode, a harmless `touch`) run as the stdio host in `sandbox/e2e/restart-a` and
 * leave every prompt pending, as the PhpStorm plugin would; hooks come only from `--settings` on
 * the dev shim. The harness answers only where a test says so, and every message it sent is
 * checked at the end. Timings go to `sandbox/e2e/restart-attention-timings.json`; every session
 * and held shim is gone afterwards.
 */
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AttentionEventData,
  type AttentionSummary,
  type EventEnvelope,
  ProjectsRegisterAccepted,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessSession, type PermissionPrompt, writeHarnessSettings } from "./harness.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { adminRequest, type EventStream, HubClient } from "./support/hub-client.ts";
import { E2E_ROOT, e2eDir } from "./support/paths.ts";
import { anyShims, heldShims, killAll } from "./support/processes.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const TURN_MS = 120_000;
/** Criterion 2: the request is re-classified this soon after `/api/meta` answers. */
const RECOVER_MS = 5000;
/** Cleanup waits: asserted to happen, not timed, so generous under load. */
const CLEANUP_MS = 30_000;
/** Criterion 4: the hold that expires after this many seconds. */
const HOLD_SEC = 20;
const FILES = ["restart-1.txt", "restart-wake.txt", "restart-hold.txt"];

async function until<T>(
  what: string,
  ms: number,
  check: () => Promise<T | null | undefined | false> | T | null | undefined | false,
): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value !== null && value !== undefined && value !== false) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe.skipIf(!ENABLED)(
  "prompts survive restart, wake and hook expiry (real claude, haiku)",
  { timeout: 900_000 },
  () => {
    let core: DevCore;
    let client: HubClient;
    let projectId = "";
    const streams: EventStream[] = [];
    const sessions: HarnessSession[] = [];
    const timings: Record<string, number> = {};
    const dir = ENABLED ? e2eDir("restart-a") : "";
    let leftoverShims = -1;

    const summaryOf = (event: EventEnvelope) => (event.data as AttentionEventData).attention;

    /** A session that leaves every prompt pending (the plugin's role). */
    function start(settingsPath: string): HarnessSession {
      const session = HarnessSession.start({
        cwd: dir,
        settingsPath,
        extraArgs: ["--model", "haiku", "--include-hook-events"],
        onPermission: () => null,
      });
      sessions.push(session);
      return session;
    }

    async function openPrompt(
      session: HarnessSession,
      stream: EventStream,
      file: string,
    ): Promise<{ prompt: PermissionPrompt; summary: AttentionSummary }> {
      session.send(
        `Use the Bash tool to run exactly: touch ${file} . Then reply with the single word: done.`,
      );
      const prompt = await until("the CLI's prompt", TURN_MS, () => session.prompts[0]);
      const event = await stream.waitFor(
        (e) => e.type === "attention.opened" && summaryOf(e).sessionId === session.sessionId,
        15_000,
      );
      return { prompt, summary: summaryOf(event) };
    }

    const snapshotAttention = async (id: string) =>
      (await client.snapshot()).attention.find((a) => a.id === id);

    beforeAll(async () => {
      for (const name of FILES) rmSync(join(dir, name), { force: true });
      core = await startDevCore();
      client = await HubClient.pair(core.baseUrl, core.adminSock);
      const registered = await client.command("projects.register", { path: dir });
      expect(registered.status, JSON.stringify(registered.body)).toBe(200);
      projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
    });

    afterAll(async () => {
      for (const stream of streams) stream.close();
      await Promise.all(sessions.map((s) => s.close(3000)));
      // Count first, clean up, then fail: a leak must not be hidden by the cleanup.
      leftoverShims = core ? anyShims(core.home).length : 0;
      killAll(anyShims(core?.home ?? "/nonexistent"));
      await core?.dispose();
      for (const name of FILES) rmSync(join(dir, name), { force: true });
      writeFileSync(
        join(E2E_ROOT, "restart-attention-timings.json"),
        `${JSON.stringify({ timings, leftoverShims }, null, 2)}\n`,
      );
      expect(leftoverShims).toBe(0);
    });

    it("criteria 1, 2, 8: kill -9 mid-hold leaves the prompt pending; the restart keeps it open on channel none and the harness answer resolves it elsewhere", async () => {
      const settingsPath = writeHarnessSettings(hookSettings(core.home), "restart-hook");
      const session = start(settingsPath);
      const before = await client.snapshot();
      const stream = await client.events({ epoch: before.epoch, seq: before.seq });
      streams.push(stream);
      const { prompt, summary } = await openPrompt(session, stream, "restart-1.txt");
      expect(summary).toMatchObject({ projectId, channel: "hook", state: "open" });
      expect(heldShims(core.home)).toHaveLength(1);

      // Criterion 1: the hook ends without a notice and the prompt stays answerable.
      await core.kill();
      const response = await session.waitFor(
        (m) =>
          m.type === "system" &&
          m.subtype === "hook_response" &&
          m.hook_event === "PermissionRequest",
        10_000,
        0,
      );
      expect(response.message).toMatchObject({ outcome: "success", exit_code: 0, stdout: "" });
      expect(
        session.messages.some(
          (m) => m.message.type === "system" && m.message.subtype === "notification",
        ),
      ).toBe(false);
      expect(session.running).toBe(true);

      // Criterion 2: same request, re-classified within 5 s of /api/meta.
      core = await startDevCore({}, { reuse: { home: core.home, offset: core.offset } });
      await client.signIn();
      const reclassified = await until("request re-classified", RECOVER_MS, async () => {
        const found = await snapshotAttention(summary.id);
        return found?.state === "open" && found.channel === "none" ? found : null;
      });
      timings.reclassifyMs = Date.now() - core.upAt;
      expect(timings.reclassifyMs).toBeLessThanOrEqual(RECOVER_MS);
      expect(reclassified).toMatchObject({ answerable: false, answerAt: "terminal" });
      const snap = await client.snapshot();
      const replay = await client.events({ epoch: snap.epoch, seq: 0 });
      streams.push(replay);
      const updated = await replay.waitFor(
        (e) =>
          e.type === "attention.updated" &&
          summaryOf(e).id === summary.id &&
          summaryOf(e).channel === "none",
        2000,
      );
      expect(summaryOf(updated)).toMatchObject({ state: "open", answerAt: "terminal" });

      // The harness answers at its own prompt: resolved elsewhere within 5 s.
      const answeredAt = Date.now();
      session.answer(prompt, { behavior: "allow" });
      await replay.waitFor(
        (e) =>
          e.type === "attention.resolved" &&
          summaryOf(e).id === summary.id &&
          summaryOf(e).state === "answered_elsewhere",
        RECOVER_MS,
      );
      timings.elsewhereMs = Date.now() - answeredAt;
      await session.waitForResult(TURN_MS);
      expect(existsSync(join(dir, "restart-1.txt"))).toBe(true);

      // Criterion 8: the harness saw only its own message, and no hub answer or cancel.
      expect(session.sent).toHaveLength(1);
      expect(session.prompts).toHaveLength(1);
      expect(session.cancels).toEqual([]);
      await until("the held shim gone", CLEANUP_MS, () => heldShims(core.home).length === 0);
      await session.close();
    });

    it("criterion 7: a wake reconcile keeps a held hook on channel hook and a hub Allow still runs the tool", async () => {
      const settingsPath = writeHarnessSettings(hookSettings(core.home), "restart-hook");
      const session = start(settingsPath);
      const position = await client.snapshot();
      const stream = await client.events({ epoch: position.epoch, seq: position.seq });
      streams.push(stream);
      const { summary } = await openPrompt(session, stream, "restart-wake.txt");
      expect(summary.channel).toBe("hook");
      const jump = await adminRequest(core.adminSock, "POST", "/admin/v1/debug/clock-jump", {
        ms: 60_000,
      });
      expect(jump).toEqual({ status: 202, body: {} });
      await stream.waitForControl((f) => f.op === "resync" && f.reason === "reconcile", RECOVER_MS);
      expect(await snapshotAttention(summary.id)).toMatchObject({
        state: "open",
        channel: "hook",
        answerable: true,
      });
      const answered = await client.command("attention.answer", {
        attentionId: summary.id,
        behavior: "allow",
      });
      expect(answered.status, JSON.stringify(answered.body)).toBe(200);
      await session.waitForResult(TURN_MS);
      expect(existsSync(join(dir, "restart-wake.txt"))).toBe(true);
      await until("the held shim gone", CLEANUP_MS, () => heldShims(core.home).length === 0);
      await session.close();
    });

    it(`criterion 4: a hold that expires after ${HOLD_SEC} s turns channel none and the request stays open until the harness answers`, async () => {
      const settingsPath = writeHarnessSettings(
        hookSettings(core.home, { holdSec: HOLD_SEC }),
        "restart-hold",
      );
      const session = start(settingsPath);
      const position = await client.snapshot();
      const stream = await client.events({ epoch: position.epoch, seq: position.seq });
      streams.push(stream);
      const { prompt, summary } = await openPrompt(session, stream, "restart-hold.txt");
      const openedAt = Date.now();
      expect(summary.channel).toBe("hook");
      const expired = await stream.waitFor(
        (e) =>
          e.type === "attention.updated" &&
          summaryOf(e).id === summary.id &&
          summaryOf(e).channel === "none",
        (HOLD_SEC + 20) * 1000,
      );
      timings.expiryMs = Date.now() - openedAt;
      expect(summaryOf(expired)).toMatchObject({ state: "open", answerAt: "terminal" });
      expect(await snapshotAttention(summary.id)).toMatchObject({ state: "open", channel: "none" });
      await until("the held shim gone", CLEANUP_MS, () => heldShims(core.home).length === 0);
      session.answer(prompt, { behavior: "allow" });
      await stream.waitFor(
        (e) =>
          e.type === "attention.resolved" &&
          summaryOf(e).id === summary.id &&
          summaryOf(e).state === "answered_elsewhere",
        RECOVER_MS,
      );
      await session.waitForResult(TURN_MS);
      expect(session.sent).toHaveLength(1);
      expect(session.cancels).toEqual([]);
      await session.close();
    });
  },
);
