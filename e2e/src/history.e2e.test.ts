/**
 * Harness check for story 9, criteria 1, 3 and 5 (gated: `AGENT_HUB_E2E=1`). It runs the real
 * `claude` as stream-json sessions under `<repo>/sandbox/e2e/history-b` (four short model
 * turns and one resume), hooks only through the harness `--settings` file pointing at the
 * repo's dev shim, and a dev core on a temp home. Ports use `AGENT_HUB_PORT_OFFSET` when set
 * (1900–1999), else a free random offset; never 47800/47801.
 *
 * 1. An asleep session (one turn, then exited) and a live idle one (one turn) are removed:
 *    accepted, `session.removed {user}`, gone from the snapshot, the live process still runs
 *    and the asleep transcript keeps its SHA-256 (the live one keeps its earlier bytes as a prefix).
 * 2. The core is killed and restarted; polls run; neither returns.
 * 3. History lists the asleep one as removed (title, `lastActivityAt`) and the live one as removed
 *    with `live: true` (FB-90: it has no other way back).
 * 4. Resuming the asleep one (`--resume`) alone keeps it removed (FB-88); a turn in it and a new
 *    turn in the live one bring both back through `session.added`.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type EventEnvelope,
  ProjectHistory,
  ProjectsRegisterAccepted,
  type Session,
  SessionRemovedData,
  SessionsRemoveAccepted,
  type Snapshot,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessSession, writeHarnessSettings } from "./harness.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { e2eDir } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const TURN_MS = 180_000;
const STATE_MS = 30_000;
/** Fast polls so X1 and the restart checks do not wait 15 s per poll. */
const CONFIG = { pollIdleMs: 2000, pollBusyMs: 2000 };
const PROMPT = "Reply with the single word: ok. Do not use any tool.";

function envOffset(): number | undefined {
  const raw = process.env.AGENT_HUB_PORT_OFFSET;
  if (raw === undefined || raw === "") return undefined;
  const offset = Number(raw);
  if (!Number.isInteger(offset) || offset < 1900 || offset > 1999) {
    throw new Error("AGENT_HUB_PORT_OFFSET must be 1900–1999 for e2e checks");
  }
  return offset;
}

/** Claude Code's transcript of a session: `~/.claude/projects/<cwd, non-alnum → ->/<id>.jsonl`. */
function transcriptPath(cwd: string, sessionId: string): string {
  return join(
    homedir(),
    ".claude",
    "projects",
    cwd.replace(/[^A-Za-z0-9]/g, "-"),
    `${sessionId}.jsonl`,
  );
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function sessionOf(event: EventEnvelope): Session | null {
  return (event.data as { session?: Session }).session ?? null;
}

async function until<T>(what: string, ms: number, check: () => Promise<T | null>): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

describe.skipIf(!ENABLED)("remove and history (harness, real claude)", { timeout: 600_000 }, () => {
  let core: DevCore | undefined;
  let client: HubClient;
  const streams: EventStream[] = [];
  const sessions: HarnessSession[] = [];

  beforeAll(async () => {
    const offset = envOffset();
    core = await startDevCore(CONFIG, offset === undefined ? {} : { offset });
    client = await HubClient.pair(core.baseUrl, core.adminSock);
  });
  afterAll(async () => {
    for (const stream of streams) stream.close();
    await Promise.all(sessions.map((s) => s.close()));
    await core?.dispose();
  });

  async function snapshot(): Promise<Snapshot> {
    return client.snapshot();
  }

  async function sessionIn(id: string): Promise<Session | null> {
    return (await snapshot()).sessions.find((s) => s.sessionId === id) ?? null;
  }

  async function nextPolls(count: number): Promise<void> {
    let last = (await snapshot()).health.lastPollAt;
    for (let seen = 0; seen < count; seen += 1) {
      last = await until("a poll", STATE_MS, async () => {
        const at = (await snapshot()).health.lastPollAt;
        return at !== null && at !== last ? at : null;
      });
    }
  }

  it("removes asleep and live idle sessions; they stay off across a restart and a resume until they work", async () => {
    if (!core) throw new Error("no core");
    const dir = e2eDir("history-b");
    const registered = await client.command("projects.register", { path: dir });
    expect(registered.status, JSON.stringify(registered.body)).toBe(200);
    const projectId = ProjectsRegisterAccepted.parse(registered.body).result.project.projectId;
    const settingsPath = writeHarnessSettings(hookSettings(core.home), "history");

    // One turn each: both get a transcript. Then `asleep` exits; `live` stays idle.
    const asleep = HarnessSession.start({ cwd: dir, settingsPath });
    const live = HarnessSession.start({ cwd: dir, settingsPath });
    sessions.push(asleep, live);
    await Promise.all(
      [asleep, live].map(async (s) => {
        s.send(PROMPT);
        await s.waitForResult(TURN_MS);
      }),
    );
    await asleep.close();
    await until("asleep session asleep", STATE_MS, async () => {
      const s = await sessionIn(asleep.sessionId);
      return s && !s.live && s.state === "asleep" ? s : null;
    });
    await until("live session idle", STATE_MS, async () => {
      const s = await sessionIn(live.sessionId);
      return s?.live && s.state === "idle" ? s : null;
    });

    const transcripts = [asleep, live].map((s) => transcriptPath(dir, s.sessionId));
    for (const path of transcripts) expect(existsSync(path), "transcript exists").toBe(true);
    // The asleep transcript has no writer: it must keep its hash. The live CLI may still append
    // its own records, so the live one must keep its earlier bytes as a prefix.
    const before = transcripts.map(sha256);
    const liveBefore = readFileSync(transcripts[1] as string);
    const untouched = (): void => {
      expect(sha256(transcripts[0] as string)).toBe(before[0]);
      const liveNow = readFileSync(transcripts[1] as string);
      expect(
        liveNow.subarray(0, liveBefore.length).equals(liveBefore),
        "live transcript prefix",
      ).toBe(true);
    };

    // Criterion 1: remove both.
    const start = await snapshot();
    const stream = await client.events({ epoch: start.epoch, seq: start.seq });
    streams.push(stream);
    for (const s of [asleep, live]) {
      const answer = await client.command("sessions.remove", { sessionId: s.sessionId });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      SessionsRemoveAccepted.parse(answer.body);
      const removed = await stream.waitFor(
        (e) =>
          e.type === "session.removed" &&
          (e.data as { sessionId?: string }).sessionId === s.sessionId,
        2000,
      );
      expect(SessionRemovedData.parse(removed.data)).toEqual({
        sessionId: s.sessionId,
        projectId,
        reason: "user",
      });
    }
    const ids = (await snapshot()).sessions.map((s) => s.sessionId);
    expect(ids).not.toContain(asleep.sessionId);
    expect(ids).not.toContain(live.sessionId);
    expect(live.running).toBe(true);
    untouched();

    // Criterion 3, first half: kill the core, restart it on the same home; polls bring nothing.
    await core.kill();
    core = await startDevCore(CONFIG, { home: core.home, offset: core.offset });
    await client.signIn();
    const restarted = await snapshot();
    const after = await client.events({ epoch: restarted.epoch, seq: restarted.seq });
    streams.push(after);
    await nextPolls(2);
    const kept = (await snapshot()).sessions.map((s) => s.sessionId);
    expect(kept).not.toContain(asleep.sessionId);
    expect(kept).not.toContain(live.sessionId);
    expect(after.events.filter((e) => e.type === "session.added")).toEqual([]);
    expect(live.running).toBe(true);

    // Criterion 5 (harness part): history lists the asleep one as removed, not the live one.
    const read = await client.http("GET", `/api/v1/projects/${projectId}/history`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const history = ProjectHistory.parse(read.body);
    const item = history.items.find((i) => i.sessionId === asleep.sessionId);
    expect(item).toMatchObject({ projectId, state: "asleep", removed: true, relativeCwd: "" });
    expect(item?.title).toBeTruthy();
    expect(Date.parse(item?.lastActivityAt ?? "")).toBeGreaterThan(Date.now() - 3_600_000);
    expect(history.items.find((i) => i.sessionId === live.sessionId)).toMatchObject({
      removed: true,
      live: true,
    });
    untouched();

    // Criterion 3, second half: resume the asleep one, start a turn in the live one.
    const resumed = HarnessSession.start({ cwd: dir, settingsPath, resume: asleep.sessionId });
    sessions.push(resumed);
    // FB-90: a removed live record stays listed, marked `live`: the asleep one is flagged once its process is seen.
    const seenBy = Date.now() + STATE_MS;
    for (;;) {
      const now = await client.http("GET", `/api/v1/projects/${projectId}/history`);
      const seen = ProjectHistory.parse(now.body).items.find(
        (i) => i.sessionId === asleep.sessionId,
      );
      if (seen?.live === true) break;
      expect(Date.now(), "the resumed process was not seen").toBeLessThan(seenBy);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    expect((await snapshot()).sessions.map((s) => s.sessionId)).not.toContain(asleep.sessionId);
    resumed.send(PROMPT);
    const back = await after.waitFor(
      (e) => e.type === "session.added" && sessionOf(e)?.sessionId === asleep.sessionId,
      STATE_MS,
    );
    expect(sessionOf(back)).toMatchObject({ live: true, projectId });
    await resumed.waitForResult(TURN_MS);
    live.send(PROMPT);
    const working = await after.waitFor(
      (e) => e.type === "session.added" && sessionOf(e)?.sessionId === live.sessionId,
      TURN_MS,
    );
    expect(sessionOf(working)?.state).toMatch(/^(working|waiting)$/);
    await live.waitForResult(TURN_MS);
    const final = (await snapshot()).sessions.map((s) => s.sessionId);
    expect(final).toContain(asleep.sessionId);
    expect(final).toContain(live.sessionId);
  });
});
