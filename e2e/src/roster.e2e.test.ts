/**
 * Harness check for story 4, criteria 1 and 10 (gated: `AGENT_HUB_E2E=1`). It runs the real
 * `claude` only as idle stream-json sessions under `<repo>/sandbox/e2e/` (no model turn) and a
 * dev core on a temp home and offset ports.
 */
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Database } from "node:sqlite";
import {
  type EventEnvelope,
  ProjectsRegisterAccepted,
  type Session,
  type Snapshot,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessSession, writeHarnessSettings } from "./harness.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { E2E_ROOT, e2eDir, isUnder } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
/** Idle cadence (15 s) plus margin. */
const DISCOVERY_MS = 17_000;

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

function sessionOf(event: EventEnvelope): Session | null {
  const session = (event.data as { session?: Session }).session;
  return session ?? null;
}

describe.skipIf(!ENABLED)("roster by polling (harness, real claude)", { timeout: 120_000 }, () => {
  let core: DevCore;
  let client: HubClient;
  let stream: EventStream;
  const sessions: HarnessSession[] = [];
  const snapshots: Snapshot[] = [];

  beforeAll(async () => {
    core = await startDevCore();
    client = await HubClient.pair(core.baseUrl, core.adminSock);
  });
  afterAll(async () => {
    stream?.close();
    await Promise.all(sessions.map((s) => s.close()));
    await core?.dispose();
  });

  async function snapshot(): Promise<Snapshot> {
    const snap = await client.snapshot();
    snapshots.push(snap);
    return snap;
  }

  function readDb(): Array<{ session_id: string; project_id: string; cwd: string }> {
    const db = new Database(join(core.home, "hub.db"), { readOnly: true });
    try {
      return db
        .prepare("SELECT session_id, project_id, cwd FROM sessions ORDER BY session_id")
        .all() as Array<{ session_id: string; project_id: string; cwd: string }>;
    } finally {
      db.close();
    }
  }

  it("discovers sessions under registered roots only, recolours and removes", async () => {
    const projA = e2eDir("roster-a");
    const projB = e2eDir("roster-b");
    const outside = e2eDir("roster-outside");
    const e2eRoot = realpathSync(E2E_ROOT);

    const register = async (path: string) => {
      const answer = await client.command("projects.register", { path });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      return ProjectsRegisterAccepted.parse(answer.body).result.project;
    };
    const a = await register(projA);
    const b = await register(projB);
    const start = await snapshot();
    stream = await client.events({ epoch: start.epoch, seq: start.seq });

    // Criterion 1: one session per folder; proj-a and proj-b arrive, `outside` never does.
    const settingsPath = writeHarnessSettings({}, "roster");
    const startedAt = Date.now();
    const [sa, sb, so] = [projA, projB, outside].map((cwd) => {
      const session = HarnessSession.start({ cwd, settingsPath });
      sessions.push(session);
      return session;
    });
    if (!sa || !sb || !so) throw new Error("harness did not start");
    const addedA = await stream.waitFor(
      (e) => e.type === "session.added" && sessionOf(e)?.sessionId === sa.sessionId,
      DISCOVERY_MS,
    );
    const addedB = await stream.waitFor(
      (e) => e.type === "session.added" && sessionOf(e)?.sessionId === sb.sessionId,
      DISCOVERY_MS - (Date.now() - startedAt),
    );
    expect(Date.now() - startedAt).toBeLessThanOrEqual(DISCOVERY_MS);
    expect(sessionOf(addedA)).toMatchObject({ projectId: a.projectId, live: true, origin: "cli" });
    expect(sessionOf(addedB)).toMatchObject({ projectId: b.projectId, live: true });

    const found = await snapshot();
    const byId = new Map(found.sessions.map((s) => [s.sessionId, s]));
    expect(byId.get(sa.sessionId)).toMatchObject({ projectId: a.projectId, relativeCwd: "" });
    expect(byId.get(sb.sessionId)).toMatchObject({ projectId: b.projectId, relativeCwd: "" });
    expect(byId.has(so.sessionId)).toBe(false);
    expect(
      readDb()
        .map((r) => r.session_id)
        .sort(),
    ).toEqual([sa.sessionId, sb.sessionId].sort());

    // Criterion 10: recolour proj-a → project.updated within 1 s; its sessions resolve to it.
    const recolourAt = Date.now();
    await client.command("projects.update", { projectId: a.projectId, color: "#123456" });
    await stream.waitFor(
      (e) =>
        e.type === "project.updated" &&
        (e.data as { project?: { color?: string } }).project?.color === "#123456",
      1000,
    );
    expect(Date.now() - recolourAt).toBeLessThanOrEqual(1000);
    const recoloured = await snapshot();
    const colourOf = new Map(recoloured.projects.map((p) => [p.projectId, p.color]));
    for (const session of recoloured.sessions.filter((s) => s.projectId === a.projectId)) {
      expect(colourOf.get(session.projectId)).toBe("#123456");
    }

    // Remove proj-b: session.removed {project_removed}, no row, and the next poll keeps it out.
    await client.command("projects.remove", { projectId: b.projectId });
    const removed = await stream.waitFor(
      (e) =>
        e.type === "session.removed" &&
        (e.data as { sessionId?: string }).sessionId === sb.sessionId,
      1000,
    );
    expect(removed.data).toEqual({
      sessionId: sb.sessionId,
      projectId: b.projectId,
      reason: "project_removed",
    });
    expect(readDb().map((r) => r.session_id)).toEqual([sa.sessionId]);
    const lastPollAt = (await snapshot()).health.lastPollAt;
    const deadline = Date.now() + DISCOVERY_MS;
    let after = await snapshot();
    while (after.health.lastPollAt === lastPollAt && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      after = await snapshot();
    }
    expect(after.health.lastPollAt).not.toBe(lastPollAt);
    expect(after.sessions.map((s) => s.sessionId)).toEqual([sa.sessionId]);
    expect(readDb().map((r) => r.session_id)).toEqual([sa.sessionId]);
    expect(sb.running && so.running && sa.running).toBe(true);

    // Leak scan: the outside session and folder appear nowhere, and every cwd the hub holds
    // or sent is under sandbox/e2e.
    for (const row of readDb()) expect(isUnder(row.cwd, e2eRoot)).toBe(true);
    const sent = [...snapshots.flatMap((s) => s.sessions), ...stream.events.map(sessionOf)];
    for (const session of sent) {
      if (session) expect(isUnder(session.cwd, e2eRoot), session.cwd).toBe(true);
    }
    const wire = JSON.stringify([snapshots, stream.events]);
    expect(wire).not.toContain(so.sessionId);
    expect(wire).not.toContain(outside);

    expect(await core.stop()).toBe(0);
    for (const file of filesUnder(core.home)) {
      const bytes = readFileSync(file);
      for (const secret of [so.sessionId, outside]) {
        expect(bytes.includes(Buffer.from(secret)), `${secret} in ${file}`).toBe(false);
      }
    }
    const logs = filesUnder(join(core.home, "logs"))
      .map((file) => readFileSync(file, "utf8"))
      .join("");
    expect(logs).not.toContain(homedir());
    expect(logs).not.toContain(E2E_ROOT);
    expect(core.stderr()).not.toContain(so.sessionId);
  });
});
