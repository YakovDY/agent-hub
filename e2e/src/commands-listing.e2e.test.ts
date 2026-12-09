/**
 * FB-24 over the real path (gated: `AGENT_HUB_E2E=1`; no model call): a dev core lists the
 * commands of a session it does not host by running a no-prompt `claude` at the session's cwd.
 * The sandbox project holds a project command and `.claude/settings.local.json` with the hub's
 * hooks, so the listing run fires them: they must be ignored (no phantom roster session), the
 * list must be served as `listing` then `cache`, and no command name may reach a log, the store
 * or an event.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type EventEnvelope,
  ProjectsRegisterAccepted,
  type Session,
  SessionCommands,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessSession, writeHarnessSettings } from "./harness.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { e2eDir } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const DISCOVERY_MS = 20_000;

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

function sessionOf(event: EventEnvelope): Session | null {
  return (event.data as { session?: Session }).session ?? null;
}

describe.skipIf(!ENABLED)(
  "command listing (real claude, no model turn)",
  { timeout: 120_000 },
  () => {
    let core: DevCore;
    let client: HubClient;
    let stream: EventStream | undefined;
    let session: HarnessSession | undefined;
    const dir = ENABLED ? e2eDir("fb24-proj") : "";

    beforeAll(async () => {
      core = await startDevCore();
      client = await HubClient.pair(core.baseUrl, core.adminSock);
    });
    afterAll(async () => {
      stream?.close();
      await session?.close();
      await core?.dispose();
      if (ENABLED) rmSync(join(dir, ".claude"), { recursive: true, force: true });
    });

    it("lists a non-hosted session's commands, ignores the run's hooks and leaks no name", async () => {
      const name = `fb24cmd${randomUUID().slice(0, 8)}`;
      mkdirSync(join(dir, ".claude", "commands"), { recursive: true });
      writeFileSync(
        join(dir, ".claude", "commands", `${name}.md`),
        "---\ndescription: Synthetic probe command\n---\nDo nothing.\n",
      );
      // Project-local settings: the hub's hooks fire in every claude started at this folder,
      // the listing run included.
      writeFileSync(
        join(dir, ".claude", "settings.local.json"),
        `${JSON.stringify(hookSettings(core.home), null, 2)}\n`,
      );
      const registered = await client.command("projects.register", { path: dir });
      expect(registered.status, JSON.stringify(registered.body)).toBe(200);
      ProjectsRegisterAccepted.parse(registered.body);
      const start = await client.snapshot();
      stream = await client.events({ epoch: start.epoch, seq: start.seq });
      const events = stream;

      // An idle session the hub does not host (as a terminal or PhpStorm one).
      session = HarnessSession.start({ cwd: dir, settingsPath: writeHarnessSettings({}, "fb24") });
      const mine = session.sessionId;
      await events.waitFor(
        (e) => e.type === "session.added" && sessionOf(e)?.sessionId === mine,
        DISCOVERY_MS,
      );

      const first = await client.http("GET", `/api/v1/sessions/${mine}/commands`);
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      const listed = SessionCommands.parse(first.body);
      expect(listed.source).toBe("listing");
      const found = listed.commands.find((command) => command.name === name);
      expect(found).toMatchObject({ kind: "project", description: "Synthetic probe command" });
      expect(listed.commands.some((command) => command.kind === "builtin")).toBe(true);

      const second = SessionCommands.parse(
        (await client.http("GET", `/api/v1/sessions/${mine}/commands`)).body,
      );
      expect(second.source).toBe("cache");

      // The run's hooks (SessionStart and friends) arrive after the answer; give them time, then
      // check that the roster still holds only the harness session.
      await new Promise((resolve) => setTimeout(resolve, 4_000));
      const snapshot = await client.snapshot();
      expect(snapshot.sessions.map((s) => s.sessionId)).toEqual([mine]);
      expect(
        events.events.filter((e) => e.type === "session.added").map((e) => sessionOf(e)?.sessionId),
      ).toEqual([mine]);
      expect(core.logs().some((line) => line.event === "hook_ignored")).toBe(true);
      expect(core.logs().some((line) => line.event === "commands_listed")).toBe(true);

      // Privacy: the name is in no log line, no stored byte, no event and no snapshot.
      expect(core.stderr()).not.toContain(name);
      expect(JSON.stringify([events.events, snapshot])).not.toContain(name);
      expect(await core.stop()).toBe(0);
      for (const file of filesUnder(core.home)) {
        expect(readFileSync(file).includes(Buffer.from(name)), `${name} in ${file}`).toBe(false);
      }
    });
  },
);
