/**
 * Harness check for E03 story 1, criteria 1, 2, 3 and 10 with a real agent (gated:
 * `AGENT_HUB_E2E=1`, run with `--no-file-parallelism`). A dev core on a `/tmp` home launches
 * real `claude` sessions (model haiku, default permission mode, harmless prompts) through the
 * session host in `<repo>/sandbox/e2e/proj-att`; their permission prompts are answered in the
 * hub through `attention.answer`. Settings files of the sandbox project (and of the repo and
 * `$HOME/.claude`) are only hashed, never written. Timings and the suggestion shapes Claude
 * Code sent go to `sandbox/e2e/attention-timings.json`; every host is stopped afterwards.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  Attention,
  AttentionAnswerAccepted,
  type AttentionEventData,
  type AttentionSummary,
  ConversationPage,
  type EventEnvelope,
  ProjectsRegisterAccepted,
  type Session,
  SessionsLaunchAccepted,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { claudeBin, e2eDir, REPO_ROOT, SANDBOX_ROOT } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const TURN_MS = 120_000;
const DENY_MESSAGE = "use the tmp folder";
const FILES = [
  "att-allow.txt",
  "att-deny.txt",
  "att-write-1.txt",
  "att-write-2.txt",
  "att-write-3.txt",
];

async function until<T>(
  what: string,
  ms: number,
  check: () => Promise<T | null> | T | null,
): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** sha256 of every file directly in `dir` whose name matches, by path (read-only). */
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
  "approve a hub agent's prompts in the hub (real claude, haiku)",
  { timeout: 900_000 },
  () => {
    let core: DevCore | undefined;
    let client: HubClient;
    let events: EventStream;
    let projectId: string;
    let project: string;
    const sessionIds: string[] = [];
    const timings: Record<string, number> = {};
    const observations: Record<string, unknown> = {};

    function settingsHashes(): Record<string, string> {
      const settings = (name: string) => /^settings.*\.json$/.test(name);
      return {
        ...hashes(join(project, ".claude"), () => true),
        ...hashes(join(REPO_ROOT, ".claude"), settings),
        ...hashes(join(homedir(), ".claude"), settings),
      };
    }

    function lastSeq(): number {
      return events.events.at(-1)?.seq ?? 0;
    }

    function attentionEvent(type: string, sessionId: string, from: number) {
      return (event: EventEnvelope) =>
        event.seq > from &&
        event.type === type &&
        (event.data as AttentionEventData).attention.sessionId === sessionId;
    }

    function summaryOf(event: EventEnvelope): AttentionSummary {
      return (event.data as AttentionEventData).attention;
    }

    function receivedAt(event: EventEnvelope): number {
      return events.receivedAt[events.events.indexOf(event)] ?? 0;
    }

    async function snapshotSession(sessionId: string): Promise<Session | undefined> {
      return (await client.snapshot()).sessions.find((s) => s.sessionId === sessionId);
    }

    async function detail(id: string): Promise<Attention> {
      const read = await client.http("GET", `/api/v1/attention/${id}`);
      expect(read.status).toBe(200);
      return Attention.parse(read.body);
    }

    async function conversation(sessionId: string) {
      const answer = await client.http(
        "GET",
        `/api/v1/sessions/${sessionId}/conversation?limit=500`,
      );
      if (answer.status !== 200) return null;
      return ConversationPage.parse(answer.body).items;
    }

    function hostLog(sessionId: string): Array<Record<string, unknown>> {
      const dir = join(core?.home as string, "logs");
      return readdirSync(dir)
        .filter((name) => name.startsWith(`host-${sessionId}-`))
        .flatMap((name) => readFileSync(join(dir, name), "utf8").split("\n"))
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    }

    function hostPids(): number[] {
      return (core?.logs() ?? []).flatMap((line) =>
        line.event === "host_spawned" && typeof line.hostPid === "number" ? [line.hostPid] : [],
      );
    }

    async function launch(prompt: string, title: string): Promise<string> {
      const answer = await client.command("sessions.launch", {
        projectId,
        prompt,
        title,
        permissionMode: "default",
        model: "haiku",
      });
      expect(answer.status).toBe(200);
      const { sessionId } = SessionsLaunchAccepted.parse(answer.body).result;
      sessionIds.push(sessionId);
      return sessionId;
    }

    async function idle(sessionId: string): Promise<void> {
      await until("idle", TURN_MS, async () =>
        (await snapshotSession(sessionId))?.state === "idle" ? true : null,
      );
    }

    /**
     * Waits for the turn started after event `from` (taken before the action that starts it) to
     * end: a `working` session event after `from`, then idle. Any request opened after `from`
     * and not in `skip` is denied (no retry loops) and counted.
     */
    async function settle(sessionId: string, from: number, skip: string[] = []): Promise<number> {
      let extra = 0;
      const handled = new Set<string>(skip);
      await until("the turn to end", TURN_MS, async () => {
        const started = events.events.some(
          (event) =>
            event.seq > from &&
            (event.type === "session.updated" || event.type === "session.added") &&
            (event.data as { session: Session }).session.sessionId === sessionId &&
            (event.data as { session: Session }).session.state === "working",
        );
        for (const event of events.events.filter(
          attentionEvent("attention.opened", sessionId, from),
        )) {
          const { id } = summaryOf(event);
          if (handled.has(id)) continue;
          handled.add(id);
          extra += 1;
          await client.command("attention.answer", {
            attentionId: id,
            behavior: "deny",
            message: "Do not retry. End your turn now.",
          });
        }
        if (!started) return null;
        return (await snapshotSession(sessionId))?.state === "idle" ? true : null;
      });
      return extra;
    }

    beforeAll(async () => {
      project = e2eDir("proj-att");
      writeFileSync(
        join(project, "CLAUDE.md"),
        "# proj-att (agent-hub e2e sandbox)\n\nA scratch folder for permission tests. Do only what you are asked.\n",
      );
      for (const name of FILES) rmSync(join(project, name), { force: true });
      // A /tmp home: host socket paths stay under 103 bytes.
      core = await startDevCore(
        { claudeBin: claudeBin(), pollIdleMs: 2000, pollBusyMs: 2000 },
        { home: mkdtempSync("/tmp/ah-e2e-") },
      );
      client = await HubClient.pair(core.baseUrl, core.adminSock);
      const registered = await client.command("projects.register", { path: project });
      projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
      events = await client.events();
    });

    afterAll(async () => {
      for (const sessionId of sessionIds) {
        const session = await snapshotSession(sessionId).catch(() => undefined);
        if (session?.holder === "host")
          await client.command("sessions.stop", { sessionId }).catch(() => {});
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
      for (const pid of hostPids()) {
        try {
          process.kill(-pid, "SIGTERM");
        } catch {
          // gone
        }
      }
      events?.close();
      await core?.dispose();
      for (const name of FILES) rmSync(join(project, name), { force: true });
      writeFileSync(
        join(SANDBOX_ROOT, "e2e", "attention-timings.json"),
        `${JSON.stringify({ ...timings, observations }, null, 2)}\n`,
      );
    });

    it("shows a Bash prompt within 2 s and Allow in the hub runs it (criteria 1, 2)", async () => {
      const from = lastSeq();
      const sessionId = await launch(
        "Use the Bash tool to run exactly: touch att-allow.txt — then reply with one word: done.",
        "E2E attention allow",
      );
      const openedEvent = await events.waitFor(
        attentionEvent("attention.opened", sessionId, from),
        60_000,
      );
      const summary = summaryOf(openedEvent);
      const request = await until("permission_request in the host log", 10_000, () => {
        return hostLog(sessionId).find((line) => line.event === "permission_request") ?? null;
      });
      timings.openedAfterRequestMs = receivedAt(openedEvent) - Date.parse(String(request.at));
      expect(timings.openedAfterRequestMs).toBeLessThan(2000);
      expect(summary).toMatchObject({
        kind: "permission",
        toolName: "Bash",
        toolUseId: request.toolUseId,
        channel: "host",
        answerable: true,
        state: "open",
      });
      expect(JSON.stringify(openedEvent)).not.toContain("att-allow");
      expect((await client.snapshot()).attention).toEqual([summary]);
      expect((await snapshotSession(sessionId))?.attentionCount).toBe(1);
      const open = await detail(summary.id);
      expect(open.detail?.inputText).toContain("touch att-allow.txt");
      observations.bashSuggestions = {
        offered: open.detail?.suggestions ?? [],
        shapes:
          core?.logs().find((line) => line.event === "attention_opened" && line.id === summary.id)
            ?.suggestionShapes ?? null,
      };

      const started = Date.now();
      const answer = await client.command("attention.answer", {
        attentionId: summary.id,
        behavior: "allow",
      });
      timings.allowAcceptedMs = Date.now() - started;
      expect(answer.status).toBe(200);
      expect(AttentionAnswerAccepted.parse(answer.body).result.attention).toMatchObject({
        state: "answered_in_hub",
        decision: "allow",
        deviceName: expect.any(String),
      });
      await until("the file", 30_000, () =>
        existsSync(join(project, "att-allow.txt")) ? true : null,
      );
      timings.fileAfterAllowMs = Date.now() - started;
      expect((await detail(summary.id)).detail).toBeNull();
      await idle(sessionId);
      expect((await snapshotSession(sessionId))?.attentionCount).toBe(0);
    });

    it("Deny with a message reaches the agent as the tool error; no file; it keeps working (criterion 3)", async () => {
      const sessionId = sessionIds[0] as string;
      const from = lastSeq();
      await client.command("sessions.sendMessage", {
        sessionId,
        text: "Use the Bash tool to run exactly: touch att-deny.txt — then reply with one word: done.",
      });
      const summary = summaryOf(
        await events.waitFor(attentionEvent("attention.opened", sessionId, from), 60_000),
      );
      const answer = await client.command("attention.answer", {
        attentionId: summary.id,
        behavior: "deny",
        message: DENY_MESSAGE,
      });
      expect(answer.status).toBe(200);
      observations.promptsAfterDeny = await settle(sessionId, from, [summary.id]);
      expect(existsSync(join(project, "att-deny.txt"))).toBe(false);
      const items = await until("the denied tool result", 30_000, async () => {
        const read = await conversation(sessionId);
        return read?.some(
          (item) =>
            item.kind === "tool_result" &&
            item.result?.toolUseId === summary.toolUseId &&
            item.result.isError,
        )
          ? read
          : null;
      });
      const result = items.find((item) => item.result?.toolUseId === summary.toolUseId);
      expect(result?.result?.summary).toContain(DENY_MESSAGE);

      // The agent keeps working: it answers a follow-up (any reply after the follow-up counts;
      // whether it is the asked word, and any retry it denied, are recorded).
      const before = lastSeq();
      const followUp = "Do not use any tool. Reply with only the word AFTER.";
      await client.command("sessions.sendMessage", { sessionId, text: followUp });
      observations.promptsInFollowUp = await settle(sessionId, before);
      const replies = await until("a reply to the follow-up", 30_000, async () => {
        const read = (await conversation(sessionId)) ?? [];
        const asked = read.findLastIndex(
          (i) => i.kind === "user_text" && (i.text ?? "").includes(followUp),
        );
        const after = asked < 0 ? [] : read.slice(asked + 1);
        return after.some((i) => i.kind === "assistant_text") ? after : null;
      });
      observations.followUpSaidAfter = replies.some(
        (i) => i.kind === "assistant_text" && /AFTER/i.test(i.text ?? ""),
      );
      expect(existsSync(join(project, "att-deny.txt"))).toBe(false);
      // The message is stored nowhere: not in the core's stderr log, not in the store files
      // (hub.db, its WAL and shared memory), not in any file under <home>/logs (core and host
      // logs).
      expect(JSON.stringify(core?.logs() ?? [])).not.toContain(DENY_MESSAGE);
      const home = core?.home as string;
      const logsDir = join(home, "logs");
      const scanned = [
        ...["hub.db", "hub.db-wal", "hub.db-shm"].map((name) => join(home, name)),
        ...(readdirSync(logsDir, { recursive: true }) as string[]).map((name) =>
          join(logsDir, name),
        ),
      ].filter((path) => existsSync(path) && statSync(path).isFile());
      observations.denyMessageScannedFiles = scanned.map((path) => path.slice(home.length + 1));
      for (const path of scanned) {
        expect(readFileSync(path).toString("latin1"), path).not.toContain(DENY_MESSAGE);
      }
    });

    it("Allow for the session: the next write asks nothing, a new session still asks, no settings file changes (criterion 10)", async () => {
      const before = settingsHashes();
      observations.settingsFilesHashed = Object.keys(before).length;
      const from = lastSeq();
      const sessionId = await launch(
        "Use the Write tool to create the file att-write-1.txt containing the word one. Then reply with one word: done.",
        "E2E attention session allow",
      );
      const summary = summaryOf(
        await events.waitFor(attentionEvent("attention.opened", sessionId, from), 60_000),
      );
      const open = await detail(summary.id);
      const shapes =
        core?.logs().find((line) => line.event === "attention_opened" && line.id === summary.id)
          ?.suggestionShapes ?? null;
      observations.writeSuggestions = {
        toolName: summary.toolName,
        offered: open.detail?.suggestions ?? [],
        shapes,
      };
      expect(summary.toolName).toBe("Write");
      const offered = open.detail?.suggestions ?? [];
      expect(offered.length).toBeGreaterThan(0);
      const suggestion = offered[0] as { suggestionId: string; label: string };

      const answer = await client.command("attention.answer", {
        attentionId: summary.id,
        behavior: "allow",
        suggestionId: suggestion.suggestionId,
      });
      expect(answer.status).toBe(200);
      expect(AttentionAnswerAccepted.parse(answer.body).result.attention.state).toBe(
        "answered_in_hub",
      );
      await until("att-write-1.txt", 30_000, () =>
        existsSync(join(project, "att-write-1.txt")) ? true : null,
      );
      await settle(sessionId, from, [summary.id]);

      // The same kind of write again in that session raises no new permission request.
      const again = lastSeq();
      await client.command("sessions.sendMessage", {
        sessionId,
        text: "Use the Write tool to create the file att-write-2.txt containing the word two. Then reply with one word: done.",
      });
      const extra = await settle(sessionId, again);
      expect(extra).toBe(0);
      expect(existsSync(join(project, "att-write-2.txt"))).toBe(true);
      expect(hostLog(sessionId).filter((line) => line.event === "permission_request")).toHaveLength(
        1,
      );

      // A new session in the same project still asks.
      const fresh = lastSeq();
      const other = await launch(
        "Use the Write tool to create the file att-write-3.txt containing the word three. Then reply with one word: done.",
        "E2E attention fresh session",
      );
      const asked = summaryOf(
        await events.waitFor(attentionEvent("attention.opened", other, fresh), 60_000),
      );
      expect(asked.toolName).toBe("Write");
      await client.command("attention.answer", {
        attentionId: asked.id,
        behavior: "deny",
        message: "Not needed. End your turn now.",
      });
      await settle(other, fresh, [asked.id]);
      expect(existsSync(join(project, "att-write-3.txt"))).toBe(false);

      // Every settings file is byte-for-byte unchanged, and none appeared.
      expect(settingsHashes()).toEqual(before);
    });
  },
);
