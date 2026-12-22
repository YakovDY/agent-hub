/**
 * Harness check for story 5, criteria 6, 7 and 8 plus the core-down silence check (gated:
 * `AGENT_HUB_E2E=1`). It runs the real `claude` (two short model turns) as stream-json
 * sessions under `<repo>/sandbox/e2e/`, hooks only through the harness `--settings` file
 * pointing at the repo's dev shim and a dev core on a temp home and offset ports.
 *
 * The session folder is `sandbox/e2e/hooks-a` (the story's "proj-a" role), so this file can
 * run alongside `roster.e2e.test.ts`, whose core registers `proj-a` itself.
 */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type EventEnvelope, ProjectsRegisterAccepted, type Session } from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessSession, writeHarnessSettings } from "./harness.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { e2eDir } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const TURN_MS = 180_000;
/** Criteria 6 and 7: each change reaches the client within 1 s of the ingress receiving the hook. */
const HOOK_TO_CLIENT_MS = 1000;
/** An event published this long after a hook's receipt came from that hook (not the poll). */
const SAME_APPLY_MS = 50;
/** How long the permission prompt waits before it is allowed. */
const ALLOW_AFTER_MS = 3000;

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

function sessionOf(event: EventEnvelope): Session | null {
  return (event.data as { session?: Session }).session ?? null;
}

interface HookLog {
  hook: string;
  sessionId: string;
  /** The ingress receive time (`receivedAt` of `hook_received`). */
  receivedAt: number;
}

function hookLogs(core: DevCore, sessionId: string): HookLog[] {
  return core
    .logs()
    .filter((line) => line.event === "hook_received" && line.sessionId === sessionId)
    .map((line) => ({
      hook: String(line.hook),
      sessionId,
      receivedAt: Number(line.receivedAt),
    }))
    .sort((a, b) => a.receivedAt - b.receivedAt);
}

async function until(what: string, ms: number, check: () => boolean): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe.skipIf(!ENABLED)("hooks fast path (harness, real claude)", { timeout: 420_000 }, () => {
  let core: DevCore;
  let client: HubClient;
  let stream: EventStream | undefined;
  const sessions: HarnessSession[] = [];
  const dir = ENABLED ? e2eDir("hooks-a") : "";
  const notes = join(dir, "hooks-notes.txt");
  const made = join(dir, "hooks-made.txt");

  beforeAll(async () => {
    core = await startDevCore();
    client = await HubClient.pair(core.baseUrl, core.adminSock);
  });
  afterAll(async () => {
    stream?.close();
    await Promise.all(sessions.map((s) => s.close()));
    await core?.dispose();
    if (ENABLED) {
      rmSync(notes, { force: true });
      rmSync(made, { force: true });
    }
  });

  it("criteria 6, 7, 8: hooks drive discovery, states and activity; no content gets in", async () => {
    const marker = `AHMARK${randomUUID().replaceAll("-", "")}`;
    writeFileSync(notes, "alpha line\nbeta line\n");
    rmSync(made, { force: true });
    const registered = await client.command("projects.register", { path: dir });
    expect(registered.status, JSON.stringify(registered.body)).toBe(200);
    const project = ProjectsRegisterAccepted.parse(registered.body).result.project;
    const start = await client.snapshot();
    stream = await client.events({ epoch: start.epoch, seq: start.seq });
    const events = stream;

    const settingsPath = writeHarnessSettings(
      hookSettings(core.home, { allow: ["Read", "Edit"] }),
      "hooks",
    );
    const session = HarnessSession.start({
      cwd: dir,
      settingsPath,
      extraArgs: ["--include-hook-events"],
      onPermission: () => ({ behavior: "allow", delayMs: ALLOW_AFTER_MS }),
    });
    sessions.push(session);
    const sid = session.sessionId;
    const ofSession = (e: EventEnvelope) => sessionOf(e)?.sessionId === sid;

    // Criterion 6: SessionStart makes the session appear live and idle within 1 s.
    const added = await events.waitFor((e) => e.type === "session.added" && ofSession(e), 10_000);
    expect(sessionOf(added)).toMatchObject({
      projectId: project.projectId,
      state: "idle",
      live: true,
    });
    await until("hook_received SessionStart", 5000, () =>
      hookLogs(core, sid).some((h) => h.hook === "SessionStart"),
    );
    const startHook = hookLogs(core, sid).find((h) => h.hook === "SessionStart");
    const addedAt = events.receivedAt[events.events.indexOf(added)] ?? 0;
    expect(addedAt - (startHook?.receivedAt ?? 0)).toBeLessThanOrEqual(HOOK_TO_CLIENT_MS);

    // Criterion 7: one turn: Read, Edit, then Bash (asks; allowed after 3 s), then idle.
    const from = events.events.length;
    session.send(
      [
        "Do these steps in order, one tool call per step:",
        "1) Use the Read tool to read hooks-notes.txt.",
        `2) Use the Edit tool to replace the word 'beta' with 'gamma ${marker}' in hooks-notes.txt.`,
        "3) Use the Bash tool to run exactly: touch hooks-made.txt",
        "Then reply with the single word: done.",
      ].join("\n"),
    );
    await session.waitForResult(TURN_MS);
    // Other facts of the session (measured here: model and effort, origin and start time, the
    // attention count) are published in their own `session.updated`, at any time. Only an event
    // that changes the state or the activity belongs to a hook.
    const stateOf = (s: Session | null) =>
      s && JSON.stringify([s.state, s.activity.kind, s.activity.tool, s.waitingFor]);
    const stateChanges = () => {
      let last: string | null = null;
      return events.events.flatMap((event, index) => {
        if (!ofSession(event)) return [];
        const now = stateOf(sessionOf(event));
        if (now === last) return [];
        last = now;
        return index >= from && event.type === "session.updated" ? [index] : [];
      });
    };
    await until("idle after the turn", 10_000, () =>
      stateChanges().some((i) => sessionOf(events.events[i] as EventEnvelope)?.state === "idle"),
    );

    const steps: Array<[string, (s: Session) => boolean]> = [
      ["working/thinking", (s) => s.state === "working" && s.activity.kind === "thinking"],
      [
        "working/searching Read",
        (s) =>
          s.state === "working" && s.activity.kind === "searching" && s.activity.tool === "Read",
      ],
      [
        "working/writing Edit",
        (s) => s.state === "working" && s.activity.kind === "writing" && s.activity.tool === "Edit",
      ],
      [
        "working/running Bash",
        (s) => s.state === "working" && s.activity.kind === "running" && s.activity.tool === "Bash",
      ],
      [
        "waiting/calling_user permission_prompt",
        (s) =>
          s.state === "waiting" &&
          s.activity.kind === "calling_user" &&
          s.waitingFor === "permission_prompt",
      ],
      ["working", (s) => s.state === "working"],
      ["idle", (s) => s.state === "idle"],
    ];
    const hooks = hookLogs(core, sid);
    let cursor = from;
    for (const [name, matches] of steps) {
      const index =
        stateChanges().find((i) => {
          const s = i >= cursor ? sessionOf(events.events[i] as EventEnvelope) : null;
          return s !== null && matches(s);
        }) ?? -1;
      const seen = events.events
        .slice(from)
        .filter((e) => e.type === "session.updated" && ofSession(e))
        .map((e) => {
          const s = sessionOf(e);
          return `${s?.state}/${s?.activity.kind}/${s?.activity.tool ?? ""}/${s?.waitingFor ?? ""}`;
        });
      expect(index, `${name} in ${JSON.stringify(seen)}`).toBeGreaterThanOrEqual(0);
      const event = events.events[index] as EventEnvelope;
      // The hook that caused this event: the last one the ingress received before it was
      // published. The client's lag is measured from that receipt.
      const publishedAt = Date.parse(event.at);
      const cause = hooks.filter((h) => h.receivedAt <= publishedAt).at(-1);
      expect(cause, `${name}: no hook received before its publish`).toBeDefined();
      // Between the allow and the end of the tool the harness sends no hook. A poll that falls
      // there is the first to know that the session works again, and rightly says so.
      const polled =
        name === "working" &&
        ["PermissionRequest", "Notification"].includes(cause?.hook ?? "") &&
        publishedAt - (cause?.receivedAt ?? 0) >= ALLOW_AFTER_MS;
      const causedAt = polled ? publishedAt : (cause?.receivedAt ?? 0);
      expect(publishedAt - causedAt, `${name} came from a hook`).toBeLessThanOrEqual(SAME_APPLY_MS);
      const lag = (events.receivedAt[index] ?? 0) - causedAt;
      expect(lag, `${name}: client lag`).toBeLessThanOrEqual(HOOK_TO_CLIENT_MS);
      cursor = index + 1;
    }

    // Criterion 8: the PermissionRequest hook got 204 at once (empty output, success) and the
    // session's own permission prompt still reached the harness.
    expect(session.prompts.map((p) => p.toolName)).toContain("Bash");
    expect(hooks.some((h) => h.hook === "PermissionRequest")).toBe(true);
    const permissionHook = session.messages
      .map((m) => m.message)
      .find(
        (m) =>
          m.type === "system" &&
          m.subtype === "hook_response" &&
          m.hook_event === "PermissionRequest",
      );
    expect(permissionHook).toMatchObject({ outcome: "success", exit_code: 0, stdout: "" });
    expect(readFileSync(notes, "utf8")).toContain("gamma");

    // No content gets in: the marker was in the prompt, the Edit input and the file.
    const wire = JSON.stringify([events.events, await client.snapshot()]);
    expect(wire).not.toContain(marker);
    expect(core.stderr()).not.toContain(marker);
    await session.close();

    // High-risk check: with the core stopped, one turn shows no hook error and no hook notice.
    expect(await core.stop()).toBe(0);
    for (const file of filesUnder(core.home)) {
      expect(readFileSync(file).includes(Buffer.from(marker)), file).toBe(false);
    }
    const down = HarnessSession.start({
      cwd: dir,
      settingsPath,
      extraArgs: ["--include-hook-events"],
    });
    sessions.push(down);
    down.send("Reply with the single word: ok.");
    await down.waitForResult(TURN_MS);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await down.close();
    const messages = down.messages.map((m) => m.message);
    const responses = messages.filter((m) => m.type === "system" && m.subtype === "hook_response");
    expect(responses.length).toBeGreaterThan(0);
    for (const response of responses) {
      expect(response.outcome, String(response.hook_name)).not.toBe("error");
      if (response.outcome === "success") {
        expect(response.stdout).toBe("");
        expect(response.stderr).toBe("");
      }
    }
    // A hook problem shows as a `system/notification` (launch-probe spike, `http` hooks).
    // 2.1.339+: `commands_changed` is a stream-only command list; its commands include /hooks.
    const quiet = new Set(["init", "hook_started", "hook_response", "commands_changed"]);
    const notices = messages.filter(
      (m) =>
        m.type === "system" &&
        !quiet.has(String(m.subtype)) &&
        (m.subtype === "notification" || JSON.stringify(m).toLowerCase().includes("hook")),
    );
    expect(notices).toEqual([]);
  });
});
