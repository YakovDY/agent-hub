/**
 * Harness check for E04 story 1 (gated: `AGENT_HUB_E2E=1`). It runs the real `claude` (haiku, one
 * short turn that starts one foreground general-purpose subagent running `echo hi`) as a
 * stream-json session under `<repo>/sandbox/e2e/subagents-a`, hooks only through the harness
 * `--settings` file pointing at the repo's dev shim and a dev core on a temp home and offset ports.
 *
 * The subagent shows in the snapshot within 5 s of `SubagentStart`, linked to the session's Agent
 * `tool_use_id` as a foreground one, then finishes; it survives a `kill -9` of the core; and the
 * prompt text is in neither `hub.db` nor the core log.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ProjectsRegisterAccepted, type SubagentSummary } from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessSession, writeHarnessSettings } from "./harness.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { HubClient } from "./support/hub-client.ts";
import { e2eDir } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const TURN_MS = 180_000;
/** The subagent is in the snapshot this long after `SubagentStart` reached the ingress. */
const VISIBLE_MS = 5000;
/** A phrase that must never reach `hub.db` or the core log (privacy, AD-27). */
const MARKER = "zebra-quartz-7731";

function subagentsOf(snapshot: { subagents: SubagentSummary[] }, sessionId: string) {
  return snapshot.subagents.filter((s) => s.sessionId === sessionId);
}

/** The `tool_use_id`s of the Agent/Task calls the session made. */
function agentToolUseIds(session: HarnessSession): string[] {
  const ids: string[] = [];
  for (const { message } of session.messages) {
    if (message.type !== "assistant") continue;
    const content = (message.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content as Array<{ type?: string; name?: string; id?: string }>) {
      if (
        block.type === "tool_use" &&
        (block.name === "Agent" || block.name === "Task") &&
        block.id
      )
        ids.push(block.id);
    }
  }
  return ids;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!ENABLED)("subagent tree (harness, real claude)", { timeout: 420_000 }, () => {
  let core: DevCore;
  let client: HubClient;
  let session: HarnessSession | undefined;
  const dir = ENABLED ? e2eDir("subagents-a") : "";

  beforeAll(async () => {
    core = await startDevCore();
    client = await HubClient.pair(core.baseUrl, core.adminSock);
  });
  afterAll(async () => {
    await session?.close();
    await core?.dispose();
  });

  it("tracks a foreground subagent, restores it after kill -9, and keeps the prompt out of storage", async () => {
    const registered = await client.command("projects.register", { path: dir });
    expect(registered.status, JSON.stringify(registered.body)).toBe(200);
    ProjectsRegisterAccepted.parse(registered.body);

    const settingsPath = writeHarnessSettings(hookSettings(core.home), "subagents");
    session = HarnessSession.start({
      cwd: dir,
      settingsPath,
      maxTurns: 8,
      extraArgs: ["--model", "haiku", "--allowedTools", "Bash", "Agent"],
      onPermission: () => ({ behavior: "allow" }),
    });
    const sessionId = session.sessionId;
    session.send(
      "Use the Agent tool exactly once, with subagent_type general-purpose, in the foreground, " +
        `to run the Bash command \`echo hi\` (reference ${MARKER}). Then reply with the word: done.`,
    );

    // Visible within 5 s of SubagentStart reaching the ingress.
    let seen: SubagentSummary | undefined;
    let startedAt = 0;
    let seenAt = 0;
    const deadline = Date.now() + TURN_MS;
    while (Date.now() < deadline && !seen) {
      const hook = core
        .logs()
        .find(
          (l) =>
            l.event === "hook_received" && l.hook === "SubagentStart" && l.sessionId === sessionId,
        );
      if (hook && startedAt === 0) startedAt = Number(hook.receivedAt);
      seen = subagentsOf(await client.snapshot(), sessionId)[0];
      if (seen) seenAt = Date.now();
      else await sleep(100);
    }
    expect(seen, "a subagent in the snapshot").toBeDefined();
    // The ingress logged SubagentStart (poll briefly: the log line may trail the snapshot).
    for (let i = 0; i < 20 && startedAt === 0; i += 1) {
      const hook = core
        .logs()
        .find(
          (l) =>
            l.event === "hook_received" && l.hook === "SubagentStart" && l.sessionId === sessionId,
        );
      if (hook) startedAt = Number(hook.receivedAt);
      else await sleep(100);
    }
    expect(startedAt, "hook_received SubagentStart in the core log").toBeGreaterThan(0);
    expect(seenAt - startedAt).toBeLessThanOrEqual(VISIBLE_MS);
    await session.waitForResult(TURN_MS);

    const toolUseIds = agentToolUseIds(session);
    expect(toolUseIds.length).toBeGreaterThan(0);
    let finished: SubagentSummary | undefined;
    for (let i = 0; i < 100 && finished === undefined; i += 1) {
      const sub = subagentsOf(await client.snapshot(), sessionId)[0];
      if (sub?.state === "finished") finished = sub;
      else await sleep(100);
    }
    if (finished === undefined) throw new Error("timed out: the subagent did not finish");
    expect(finished.shape).toBe("foreground");
    expect(toolUseIds).toContain(finished.parentToolUseId);

    // kill -9 and restart on the same home and ports: the subagent is still there, finished.
    const { home, offset } = core;
    const firstStderr = core.stderr();
    await core.kill();
    core = await startDevCore({}, { reuse: { home, offset } });
    await client.signIn();
    const restored = subagentsOf(await client.snapshot(), sessionId);
    expect(restored).toHaveLength(1);
    expect(restored[0]?.agentId).toBe(finished.agentId);
    expect(restored[0]?.state).toBe("finished");

    // Privacy: the prompt text is in neither the database files nor the core logs.
    const files = readdirSync(home).filter((f) => f.startsWith("hub.db"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(readFileSync(join(home, file)).includes(MARKER), file).toBe(false);
    }
    // Both cores' stderr (the first core saw the turn's hooks) and every file in the log folder.
    expect(firstStderr.includes(MARKER)).toBe(false);
    expect(core.stderr().includes(MARKER)).toBe(false);
    const logFiles = readdirSync(join(home, "logs"), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
    expect(logFiles.length).toBeGreaterThan(0);
    for (const file of logFiles) {
      expect(readFileSync(file).includes(MARKER), file).toBe(false);
    }
  });
});
