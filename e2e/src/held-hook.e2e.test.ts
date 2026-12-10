/**
 * E03 story 2 with a real agent (gated: `AGENT_HUB_E2E=1`, `--no-file-parallelism`): criteria
 * 1–5 and 10 through the held `PermissionRequest` hook. A dev core on a `/tmp` home; real
 * `claude -p` stream-json sessions (model haiku, default mode, harmless `touch`/Write prompts)
 * run as the stdio host in `sandbox/e2e/held-a` and leave every permission prompt pending, as
 * the PhpStorm plugin would; hooks come only from `--settings` on the dev shim. The harness
 * only hashes the settings files of the sandbox project, the repo and `$HOME/.claude`.
 * Timings and the suggestion shapes go to `sandbox/e2e/held-hook-timings.json`; every session
 * and held shim is gone afterwards.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  Attention,
  AttentionAnswerAccepted,
  type AttentionEventData,
  type AttentionSummary,
  CommandRejected,
  type EventEnvelope,
  ProjectsRegisterAccepted,
} from "@agent-hub/contract";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { HarnessSession, type PermissionPrompt, writeHarnessSettings } from "./harness.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { E2E_ROOT, e2eDir, REPO_ROOT } from "./support/paths.ts";
import { anyShims, heldCurls, heldShims, killAll } from "./support/processes.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const TURN_MS = 120_000;
/** Criterion 1: the request opens this soon after the CLI's prompt. */
const OPEN_MS = 2000;
/** Criteria 3 and 4: an answer elsewhere reaches the hub this soon. */
const ELSEWHERE_MS = 5000;
/** Cleanup waits (a hook curl exiting, a cancel request arriving): asserted to happen, not timed, so generous under load. */
const CLEANUP_MS = 30_000;
const DENY_MESSAGE = "use the tmp folder";
const FILES = [
  "held-allow.txt",
  "held-deny.txt",
  "held-elsewhere-allow.txt",
  "held-elsewhere-deny.txt",
  "held-closed.txt",
  "held-shutdown.txt",
  "held-w1.txt",
  "held-w2.txt",
];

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

function hashes(dir: string, match: (name: string) => boolean): Record<string, string> {
  if (!existsSync(dir)) return {};
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir).filter(match).sort()) {
    const path = join(dir, name);
    try {
      out[path] = createHash("sha256").update(readFileSync(path)).digest("hex");
    } catch {
      out[path] = "(unreadable)";
    }
  }
  return out;
}

describe.skipIf(!ENABLED)(
  "held PermissionRequest hook (real claude, haiku)",
  {
    timeout: 900_000,
  },
  () => {
    let core: DevCore;
    let client: HubClient;
    let events: EventStream;
    let projectId: string;
    let settingsPath: string;
    const dir = ENABLED ? e2eDir("held-a") : "";
    const sessions: HarnessSession[] = [];
    const timings: Record<string, number> = {};
    const observations: Record<string, unknown> = {};
    const hookPort = () => core.apiPort + 1;

    const settingsHashes = (): Record<string, string> => {
      const settings = (name: string) => /^settings.*\.json$/.test(name);
      return {
        ...hashes(join(dir, ".claude"), () => true),
        ...hashes(join(REPO_ROOT, ".claude"), settings),
        ...hashes(join(homedir(), ".claude"), settings),
      };
    };

    const lastSeq = () => events.events.at(-1)?.seq ?? 0;
    const summaryOf = (event: EventEnvelope) => (event.data as AttentionEventData).attention;
    const receivedAt = (event: EventEnvelope) =>
      events.receivedAt[events.events.indexOf(event)] ?? 0;

    const attentionEvent =
      (type: string, sessionId: string, from: number, extra?: (a: AttentionSummary) => boolean) =>
      (event: EventEnvelope) =>
        event.seq > from &&
        event.type === type &&
        summaryOf(event).sessionId === sessionId &&
        (extra?.(summaryOf(event)) ?? true);

    /** A session that leaves every prompt pending (the plugin's role); stopped in `afterAll`. */
    function start(): HarnessSession {
      const session = HarnessSession.start({
        cwd: dir,
        settingsPath,
        extraArgs: ["--model", "haiku", "--include-hook-events"],
        onPermission: () => null,
      });
      sessions.push(session);
      return session;
    }

    async function nextPrompt(session: HarnessSession, index: number): Promise<PermissionPrompt> {
      return until(
        `prompt ${index} of ${session.sessionId}`,
        TURN_MS,
        () => session.prompts[index],
      );
    }

    async function opened(session: HarnessSession, from: number, prompt: PermissionPrompt) {
      const event = await events.waitFor(
        attentionEvent("attention.opened", session.sessionId, from),
        15_000,
      );
      timings[`open_${Object.keys(timings).length}`] = receivedAt(event) - prompt.at;
      return event;
    }

    async function resolved(sessionId: string, id: string, from: number, ms: number) {
      return events.waitFor(
        (e) =>
          e.seq > from &&
          e.type === "attention.resolved" &&
          summaryOf(e).id === id &&
          summaryOf(e).sessionId === sessionId,
        ms,
      );
    }

    const answer = (body: Record<string, unknown>) => client.command("attention.answer", body);

    async function detail(id: string) {
      const read = await client.http("GET", `/api/v1/attention/${id}`);
      expect(read.status).toBe(200);
      return Attention.parse(read.body);
    }

    beforeAll(async () => {
      for (const name of FILES) rmSync(join(dir, name), { force: true });
      core = await startDevCore();
      client = await HubClient.pair(core.baseUrl, core.adminSock);
      const registered = await client.command("projects.register", { path: dir });
      expect(registered.status, JSON.stringify(registered.body)).toBe(200);
      projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
      const start0 = await client.snapshot();
      events = await client.events({ epoch: start0.epoch, seq: start0.seq });
      settingsPath = writeHarnessSettings(hookSettings(core.home), "held-hook");
    });

    afterAll(async () => {
      events?.close();
      await Promise.all(sessions.map((s) => s.close(3000)));
      killAll(anyShims(core?.home ?? "/nonexistent"));
      const leftovers = core ? anyShims(core.home) : [];
      await core?.dispose();
      for (const name of FILES) rmSync(join(dir, name), { force: true });
      writeFileSync(
        join(E2E_ROOT, "held-hook-timings.json"),
        `${JSON.stringify({ timings, observations, leftoverShims: leftovers.length }, null, 2)}\n`,
      );
    });

    // A failed test must not leave its held shim to fail the next one.
    afterEach(async () => {
      await Promise.all(sessions.map((s) => s.close(3000)));
    });

    it("criteria 1, 2: a held prompt opens a matched hook request; allow in the hub runs the tool", async () => {
      const session = start();
      const from = lastSeq();
      session.send(
        "Use the Bash tool to run exactly: touch held-allow.txt . Then reply with the single word: done.",
      );
      const prompt = await nextPrompt(session, 0);
      const event = await opened(session, from, prompt);
      const summary = summaryOf(event);
      expect(summary).toMatchObject({
        projectId,
        kind: "permission",
        toolName: "Bash",
        channel: "hook",
        state: "open",
        answerable: true,
        agentId: null,
      });
      expect(summary.toolUseId).toBe(prompt.toolUseId);
      expect(receivedAt(event) - prompt.at).toBeLessThanOrEqual(OPEN_MS);
      expect(heldShims(core.home)).toHaveLength(1);
      const read = await detail(summary.id);
      expect(read.detail?.inputText).toContain("touch held-allow.txt");

      const answered = await answer({ attentionId: summary.id, behavior: "allow" });
      expect(answered.status, JSON.stringify(answered.body)).toBe(200);
      expect(AttentionAnswerAccepted.parse(answered.body).result.attention).toMatchObject({
        state: "answered_in_hub",
        decision: "allow",
      });
      await until("control_cancel_request for the pending can_use_tool", CLEANUP_MS, () =>
        session.cancels.find((c) => c.requestId === prompt.requestId),
      );
      await session.waitForResult(TURN_MS);
      expect(existsSync(join(dir, "held-allow.txt"))).toBe(true);
      await until("the held shim gone", CLEANUP_MS, () => heldShims(core.home).length === 0);
      await session.close();
    });

    it("criterion 2: deny with a message returns it as an error and runs nothing", async () => {
      const session = start();
      const from = lastSeq();
      session.send(
        "Use the Bash tool to run exactly: touch held-deny.txt . Then reply with the single word: done.",
      );
      const prompt = await nextPrompt(session, 0);
      const summary = summaryOf(await opened(session, from, prompt));
      const answered = await answer({
        attentionId: summary.id,
        behavior: "deny",
        message: DENY_MESSAGE,
      });
      expect(answered.status, JSON.stringify(answered.body)).toBe(200);
      // Checked before the model's next turn: it may retry the denied call and hold a new shim.
      await until("the held shim gone", CLEANUP_MS, () => heldShims(core.home).length === 0);
      await until("control_cancel_request", CLEANUP_MS, () =>
        session.cancels.find((c) => c.requestId === prompt.requestId),
      );
      // The retry's prompt stays pending, so the error tool_result is awaited, not the turn result.
      await until("the deny message as an error tool_result", TURN_MS, () =>
        session.lines.some((line) => line.includes(DENY_MESSAGE) && line.includes("is_error")),
      );
      expect(existsSync(join(dir, "held-deny.txt"))).toBe(false);
      await session.close();
    });

    it("criterion 3: allowed elsewhere resolves it within 5 s, releases the shim, rejects a later answer", async () => {
      const session = start();
      const from = lastSeq();
      session.send(
        "Use the Bash tool to run exactly: touch held-elsewhere-allow.txt . Then reply with the single word: done.",
      );
      const prompt = await nextPrompt(session, 0);
      const summary = summaryOf(await opened(session, from, prompt));
      const answeredAt = Date.now();
      session.answer(prompt, { behavior: "allow" });
      const event = await resolved(session.sessionId, summary.id, from, ELSEWHERE_MS + 1000);
      timings.allowedElsewhereMs = receivedAt(event) - answeredAt;
      expect(timings.allowedElsewhereMs).toBeLessThanOrEqual(ELSEWHERE_MS);
      expect(summaryOf(event)).toMatchObject({
        state: "answered_elsewhere",
        resolvedBy: "elsewhere",
      });
      await until("the held shim gone", CLEANUP_MS, () => heldShims(core.home).length === 0);
      const late = await answer({ attentionId: summary.id, behavior: "allow" });
      expect(late.status).toBe(409);
      expect(CommandRejected.parse(late.body).error.code).toBe("already_resolved");
      await session.waitForResult(TURN_MS);
      await session.close();
    });

    it("criterion 4: denied elsewhere resolves it within 5 s and releases the shim", async () => {
      const session = start();
      const from = lastSeq();
      session.send(
        "Use the Bash tool to run exactly: touch held-elsewhere-deny.txt . Then reply with the single word: done.",
      );
      const prompt = await nextPrompt(session, 0);
      const summary = summaryOf(await opened(session, from, prompt));
      const answeredAt = Date.now();
      session.answer(prompt, { behavior: "deny", message: "denied elsewhere" });
      const event = await resolved(session.sessionId, summary.id, from, ELSEWHERE_MS + 1000);
      timings.deniedElsewhereMs = receivedAt(event) - answeredAt;
      expect(timings.deniedElsewhereMs).toBeLessThanOrEqual(ELSEWHERE_MS);
      expect(summaryOf(event).state).toBe("answered_elsewhere");
      await until("the held shim gone", CLEANUP_MS, () => heldShims(core.home).length === 0);
      // The model may retry the denied call and leave a new prompt pending, so no turn result is awaited.
      expect(existsSync(join(dir, "held-elsewhere-deny.txt"))).toBe(false);
      await session.close();
    });

    it("criterion 5: a closed connection is not an answer; the later answer elsewhere resolves it", async () => {
      const session = start();
      const from = lastSeq();
      session.send(
        "Use the Bash tool to run exactly: touch held-closed.txt . Then reply with the single word: done.",
      );
      const prompt = await nextPrompt(session, 0);
      const summary = summaryOf(await opened(session, from, prompt));
      // The harness kills the held hook's curl: the core sees the connection close.
      const curls = heldCurls(hookPort());
      expect(curls.length).toBeGreaterThan(0);
      killAll(curls);
      const updated = await events.waitFor(
        attentionEvent(
          "attention.updated",
          session.sessionId,
          from,
          (a) => a.id === summary.id && a.channel === "none",
        ),
        10_000,
      );
      expect(summaryOf(updated)).toMatchObject({ state: "open", answerable: false });
      expect(["terminal", "phpstorm", "background"]).toContain(summaryOf(updated).answerAt);
      // The prompt is still pending at its host, so the session still waits: the request stays open.
      await new Promise((resolve) => setTimeout(resolve, 6000));
      const still = (await client.snapshot()).attention.find((a) => a.id === summary.id);
      expect(still).toMatchObject({ state: "open", channel: "none" });
      const refused = await answer({ attentionId: summary.id, behavior: "allow" });
      expect(refused.status).toBe(422);
      session.answer(prompt, { behavior: "allow" });
      const event = await resolved(session.sessionId, summary.id, from, ELSEWHERE_MS + 1000);
      expect(summaryOf(event).state).toBe("answered_elsewhere");
      await session.waitForResult(TURN_MS);
      await session.close();
    });

    it("criterion 10: a session-scope suggestion becomes updatedPermissions; the second write asks nothing; no settings file changes", async () => {
      const before = settingsHashes();
      const session = start();
      const from = lastSeq();
      session.send(
        "Use the Write tool to create held-w1.txt containing the word one. Then reply with the single word: done.",
      );
      const prompt = await nextPrompt(session, 0);
      observations.writeSuggestionsFromCli = prompt.suggestions.map((s) => {
        const r = s as Record<string, unknown>;
        return `${String(r.type)}:${String(r.destination)}[${Object.keys(r).sort().join(",")}]`;
      });
      const summary = summaryOf(await opened(session, from, prompt));
      expect(summary.toolName).toBe("Write");
      const read = await detail(summary.id);
      const offered = read.detail?.suggestions ?? [];
      const sessionSuggestions = prompt.suggestions.filter(
        (s) => (s as Record<string, unknown>).destination === "session",
      );
      expect(
        sessionSuggestions.length,
        "Claude Code sent a session-scope suggestion",
      ).toBeGreaterThan(0);
      expect(offered).toHaveLength(sessionSuggestions.length);
      const answered = await answer({
        attentionId: summary.id,
        behavior: "allow",
        suggestionId: offered[0]?.suggestionId,
      });
      expect(answered.status, JSON.stringify(answered.body)).toBe(200);
      await until("first write done", TURN_MS, () => existsSync(join(dir, "held-w1.txt")));
      await session.waitForResult(TURN_MS);
      // A second write in the same session: no new PermissionRequest, no can_use_tool.
      const promptsBefore = session.prompts.length;
      const seqBefore = lastSeq();
      session.send(
        "Use the Write tool to create held-w2.txt containing the word two. Then reply with the single word: done.",
      );
      await session.waitForResult(TURN_MS);
      observations.secondWriteExists = existsSync(join(dir, "held-w2.txt"));
      expect(
        existsSync(join(dir, "held-w2.txt")),
        "updatedPermissions applied for the session",
      ).toBe(true);
      expect(session.prompts.length).toBe(promptsBefore);
      expect(
        events.events.filter(
          (e) =>
            e.seq > seqBefore &&
            e.type === "attention.opened" &&
            summaryOf(e).sessionId === session.sessionId,
        ),
      ).toHaveLength(0);
      expect(settingsHashes()).toEqual(before);
      await session.close();
    });

    it("shutdown (SIGTERM) mid-hold ends on time; the held shim exits", async () => {
      const session = start();
      const from = lastSeq();
      session.send(
        "Use the Bash tool to run exactly: touch held-shutdown.txt . Then reply with the single word: done.",
      );
      const prompt = await nextPrompt(session, 0);
      await opened(session, from, prompt);
      expect(heldShims(core.home)).toHaveLength(1);
      const stoppedAt = Date.now();
      const code = await core.stop();
      timings.shutdownMs = Date.now() - stoppedAt;
      expect(code).toBe(0);
      expect(timings.shutdownMs).toBeLessThan(5000);
      await until(
        "the held shim gone after shutdown",
        CLEANUP_MS,
        () => heldShims(core.home).length === 0,
      );
      // The released hook is a plain no-decision exit: code 0, nothing printed, no hook error.
      const response = await session.waitFor(
        (m) =>
          m.type === "system" &&
          m.subtype === "hook_response" &&
          m.hook_event === "PermissionRequest",
        10_000,
        0,
      );
      expect(response.message).toMatchObject({ outcome: "success", exit_code: 0, stdout: "" });
      expect(existsSync(join(dir, "held-shutdown.txt"))).toBe(false);
      await session.close(3000);
    });
  },
);
