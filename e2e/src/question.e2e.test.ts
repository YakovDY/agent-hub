/**
 * E03 story 3 with a real agent (gated: `AGENT_HUB_E2E=1`, `--no-file-parallelism`): criteria
 * 1, 2 and 6 through the held `PermissionRequest` hook for an `AskUserQuestion`. A dev core on
 * a `/tmp` home; real `claude -p` stream-json sessions (model haiku, default mode) run as the
 * stdio host in `sandbox/e2e/question-a` and leave every prompt pending, as the PhpStorm plugin
 * would; hooks come only from `--settings` on the dev shim. Timings go to
 * `sandbox/e2e/question-timings.json`; every session and held shim is gone afterwards.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  Attention,
  AttentionAnswerAccepted,
  type AttentionEventData,
  type ConversationItem,
  ConversationPage,
  type EventEnvelope,
  ProjectsRegisterAccepted,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessSession, type PermissionPrompt, writeHarnessSettings } from "./harness.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { E2E_ROOT, e2eDir } from "./support/paths.ts";
import { anyShims, heldShims, killAll } from "./support/processes.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const TURN_MS = 120_000;
/** Criterion 6: an answer elsewhere reaches the hub this soon. */
const ELSEWHERE_MS = 5000;
const QUESTION = "Which colour should the spike use?";
const PROMPT = `Call the AskUserQuestion tool exactly once with one question: "${QUESTION}", header "Colour", multiSelect false, and exactly two options: label "Red" with description "A warm colour", and label "Blue" with description "A cool colour". Then reply with one sentence naming the colour that was chosen.`;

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
  "AskUserQuestion through the hub (real claude, haiku)",
  { timeout: 600_000 },
  () => {
    let core: DevCore;
    let client: HubClient;
    let events: EventStream;
    let settingsPath: string;
    const dir = ENABLED ? e2eDir("question-a") : "";
    const sessions: HarnessSession[] = [];
    const timings: Record<string, number> = {};

    const lastSeq = () => events.events.at(-1)?.seq ?? 0;
    const summaryOf = (event: EventEnvelope) => (event.data as AttentionEventData).attention;
    const receivedAt = (event: EventEnvelope) =>
      events.receivedAt[events.events.indexOf(event)] ?? 0;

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

    async function askPrompt(session: HarnessSession): Promise<PermissionPrompt> {
      return until("the AskUserQuestion prompt", TURN_MS, () =>
        session.prompts.find((p) => p.toolName === "AskUserQuestion"),
      );
    }

    async function opened(session: HarnessSession, from: number) {
      return events.waitFor(
        (e) =>
          e.seq > from &&
          e.type === "attention.opened" &&
          summaryOf(e).sessionId === session.sessionId,
        15_000,
      );
    }

    function resultText(session: HarnessSession): string {
      const result = session.messages.map((m) => m.message).find((m) => m.type === "result");
      return String(result?.result ?? "");
    }

    beforeAll(async () => {
      core = await startDevCore();
      client = await HubClient.pair(core.baseUrl, core.adminSock);
      const registered = await client.command("projects.register", { path: dir });
      expect(registered.status, JSON.stringify(registered.body)).toBe(200);
      ProjectsRegisterAccepted.parse(registered.body);
      const start0 = await client.snapshot();
      events = await client.events({ epoch: start0.epoch, seq: start0.seq });
      settingsPath = writeHarnessSettings(hookSettings(core.home), "question-hook");
    });

    afterAll(async () => {
      events?.close();
      await Promise.all(sessions.map((s) => s.close(3000)));
      killAll(anyShims(core?.home ?? "/nonexistent"));
      const leftovers = core ? anyShims(core.home) : [];
      await core?.dispose();
      writeFileSync(
        join(E2E_ROOT, "question-timings.json"),
        `${JSON.stringify({ timings, leftoverShims: leftovers.length }, null, 2)}\n`,
      );
    });

    it("criteria 1, 2: the question opens with its detail; the hub's answer reaches the agent", async () => {
      const session = start();
      const from = lastSeq();
      session.send(PROMPT);
      const prompt = await askPrompt(session);
      const event = await opened(session, from);
      timings.openMs = receivedAt(event) - prompt.at;
      const summary = summaryOf(event);
      expect(summary).toMatchObject({
        kind: "question",
        toolName: "AskUserQuestion",
        channel: "hook",
        answerable: true,
      });
      const read = Attention.parse(
        (await client.http("GET", `/api/v1/attention/${summary.id}`)).body,
      );
      expect(read.detail?.questions).toHaveLength(1);
      expect(read.detail?.questions[0]).toMatchObject({
        question: QUESTION,
        header: "Colour",
        multiSelect: false,
        options: [
          { label: "Red", description: "A warm colour" },
          { label: "Blue", description: "A cool colour" },
        ],
      });
      expect(heldShims(core.home)).toHaveLength(1);

      const answered = await client.command("attention.answer", {
        attentionId: summary.id,
        behavior: "allow",
        answers: { [QUESTION]: "Blue" },
      });
      expect(answered.status, JSON.stringify(answered.body)).toBe(200);
      expect(AttentionAnswerAccepted.parse(answered.body).result.attention).toMatchObject({
        state: "answered_in_hub",
        decision: "allow",
      });
      await until("control_cancel_request for the pending can_use_tool", 5000, () =>
        session.cancels.find((c) => c.requestId === prompt.requestId),
      );
      await session.waitForResult(TURN_MS);
      // The agent may answer in the user's language (e.g. "Синій.", "Синя").
      expect(resultText(session)).toMatch(/blue|син/i);
      await until("the held shim gone", 5000, () => heldShims(core.home).length === 0);
      await session.close();
    });

    it("criterion 6: answered at the harness, the request is answered_elsewhere within 5 s", async () => {
      const session = start();
      const from = lastSeq();
      session.send(PROMPT);
      const prompt = await askPrompt(session);
      const summary = summaryOf(await opened(session, from));
      expect(summary.kind).toBe("question");
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const answeredAt = Date.now();
      session.answer(prompt, {
        behavior: "allow",
        updatedInput: { ...prompt.input, answers: { [QUESTION]: "Red" } },
      });
      const event = await events.waitFor(
        (e) => e.seq > from && e.type === "attention.resolved" && summaryOf(e).id === summary.id,
        ELSEWHERE_MS + 1000,
      );
      timings.answeredElsewhereMs = receivedAt(event) - answeredAt;
      expect(timings.answeredElsewhereMs).toBeLessThanOrEqual(ELSEWHERE_MS);
      expect(summaryOf(event)).toMatchObject({
        state: "answered_elsewhere",
        resolvedBy: "elsewhere",
      });
      await until("the held shim gone", 5000, () => heldShims(core.home).length === 0);
      await session.waitForResult(TURN_MS);
      await session.close();
    });

    /** FB-85: the card's items of a session, read through the core's conversation route. */
    async function questionItems(
      session: HarnessSession,
      done: (items: ConversationItem[]) => boolean,
    ): Promise<ConversationItem[]> {
      return until("the question items in the conversation", 30_000, async () => {
        const answer = await client.http(
          "GET",
          `/api/v1/sessions/${session.sessionId}/conversation?limit=500`,
        );
        if (answer.status !== 200) return null;
        const items = ConversationPage.parse(answer.body).items.filter(
          (i) => i.kind === "question",
        );
        return done(items) ? items : null;
      });
    }

    it("FB-85: a question answered with the user's own text reads as answered, with that text", async () => {
      const session = start();
      const from = lastSeq();
      session.send(PROMPT);
      const prompt = await askPrompt(session);
      const summary = summaryOf(await opened(session, from));
      const OWN = "Teal, with a hint of grey";
      const answered = await client.command("attention.answer", {
        attentionId: summary.id,
        behavior: "allow",
        answers: { [QUESTION]: OWN },
      });
      expect(answered.status, JSON.stringify(answered.body)).toBe(200);
      await until("control_cancel_request", 5000, () =>
        session.cancels.find((c) => c.requestId === prompt.requestId),
      );
      await session.waitForResult(TURN_MS);
      const items = await questionItems(session, (list) =>
        list.some((i) => i.question?.state === "answered"),
      );
      expect(items[0]?.question).toMatchObject({ state: "waiting" });
      expect(items[0]?.question?.questions[0]?.question).toBe(QUESTION);
      const result = items.find((i) => i.question?.state === "answered");
      expect(result?.question?.answers).toEqual([{ question: QUESTION, answer: OWN }]);
      expect(result?.question?.answeredAt).toBe("hub");
      await session.close();
    });

    it("FB-85: a refused question reads as declined, never as an answer", async () => {
      const session = start();
      const from = lastSeq();
      session.send(PROMPT);
      const prompt = await askPrompt(session);
      await opened(session, from);
      session.answer(prompt, { behavior: "deny", message: "The user declined to answer." });
      await session.waitForResult(TURN_MS);
      const items = await questionItems(session, (list) =>
        list.some((i) => i.question?.state !== "waiting"),
      );
      const result = items.find((i) => i.question?.state !== "waiting");
      expect(result?.question).toMatchObject({ state: "declined", answers: [] });
      await until("the held shim gone", 5000, () => heldShims(core.home).length === 0);
      await session.close();
    });
  },
);
