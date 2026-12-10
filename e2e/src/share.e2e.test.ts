/**
 * Harness check for E02 story 6, criteria 2 and 7 live (gated: `AGENT_HUB_E2E=1`, run with
 * `--no-file-parallelism`). A dev core on a `/tmp` home hands its session hosts the dev share
 * server through config `devMcpServers` (the source of `packages/mcp-share`, never the user's
 * registration) and runs in hook record mode. A real `claude` (model haiku, a harmless prompt)
 * launched in `<repo>/sandbox/e2e/proj-share` (its own git repo; the dev-shim hooks and the
 * share tool's allow rule in `.claude/settings.local.json`, which git ignores) writes `out.md`
 * with a marker and shares it, then shares a file outside the project (not
 * `/etc/hosts`: the model may decline to share a system file; the core unit tests cover it).
 *
 * Checks: `artifact.shared` reaches the client within 5 s of the share's `PostToolUse`, with
 * the realpath, relative path, title, size, sha256, `text/markdown` and the tool_use_id; the
 * content opens with the safe headers; the outside file leaves no row; `hub.db` holds no marker;
 * `git status --porcelain` of proj-share lists only `out.md`. With `AGENT_HUB_RECORD=1` it also
 * rewrites `packages/core/fixtures/claude-2.1.333/share-hooks.json` from the record (sandbox
 * hooks only, `$SANDBOX` paths). Every host it started is stopped.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  ArtifactEventData,
  ArtifactList,
  ProjectsRegisterAccepted,
  type Session,
  SessionsLaunchAccepted,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { filterHookRecords, parseRecordLines, writeFixture } from "./fixture-filter.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { claudeBin, e2eDir, FIXTURES_ROOT, REPO_ROOT, SANDBOX_ROOT } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const SHARE_TOOL = "mcp__agent-hub__share_artifact";
const MARKER = "SHARE-E2E-MARKER-4b7e";
const TURN_MS = 180_000;
const SHARE_SERVER = join(REPO_ROOT, "packages", "mcp-share", "src", "main.ts");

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
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

describe.skipIf(!ENABLED)(
  "agents share artifacts for review (real claude, haiku)",
  { timeout: 600_000 },
  () => {
    let core: DevCore | undefined;
    let client: HubClient;
    let events: EventStream;
    let project: string;
    let recordDir: string;
    let sessionId: string | undefined;

    function hostPids(): number[] {
      return (core?.logs() ?? []).flatMap((line) =>
        line.event === "host_spawned" && typeof line.hostPid === "number" ? [line.hostPid] : [],
      );
    }

    beforeAll(async () => {
      project = e2eDir("proj-share");
      // A clean repo of its own: the harness files are committed or ignored first.
      rmSync(join(project, ".git"), { recursive: true, force: true });
      rmSync(join(project, "out.md"), { force: true });
      writeFileSync(
        join(project, "CLAUDE.md"),
        "# proj-share (agent-hub e2e sandbox)\n\nA scratch project. Do only what you are asked.\n",
      );
      writeFileSync(join(project, ".gitignore"), ".claude/settings.local.json\n");
      git(project, ["init", "-q"]);
      git(project, ["add", "CLAUDE.md", ".gitignore"]);
      git(project, [
        "-c",
        "user.name=agent-hub e2e",
        "-c",
        "user.email=e2e@agent-hub.invalid",
        "commit",
        "-q",
        "-m",
        "sandbox",
      ]);

      const home = mkdtempSync("/tmp/ah-e2e-");
      recordDir = join(home, "record");
      mkdirSync(join(project, ".claude"), { recursive: true });
      writeFileSync(
        join(project, ".claude", "settings.local.json"),
        `${JSON.stringify(hookSettings(home, { allow: [SHARE_TOOL] }), null, 2)}\n`,
      );
      core = await startDevCore(
        {
          claudeBin: claudeBin(),
          pollIdleMs: 2000,
          pollBusyMs: 2000,
          devMcpServers: {
            "agent-hub": {
              type: "stdio",
              command: process.execPath,
              args: ["--conditions=development", SHARE_SERVER],
            },
          },
        },
        { home, env: { AGENT_HUB_HOOK_RECORD_DIR: recordDir } },
      );
      client = await HubClient.pair(core.baseUrl, core.adminSock);
      const registered = await client.command("projects.register", { path: project });
      ProjectsRegisterAccepted.parse(registered.body);
      events = await client.events();
    });

    afterAll(async () => {
      if (sessionId) {
        const snap = await client.snapshot().catch(() => null);
        const session = snap?.sessions.find((s: Session) => s.sessionId === sessionId);
        if (session?.holder === "host") {
          await client.command("sessions.stop", { sessionId }).catch(() => {});
        }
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
    });

    it("records the share from the hook within 5 s, serves it safely, refuses a file outside the project and writes nothing else (criteria 2 and 7)", async () => {
      const registered = (await client.snapshot()).projects[0];
      if (!registered) throw new Error("no project");
      writeFileSync(join(project, "..", "share-outside.md"), "outside the project\n");
      const answer = await client.command("sessions.launch", {
        projectId: registered.projectId,
        title: "E2E share",
        permissionMode: "acceptEdits",
        model: "haiku",
        prompt: [
          `Create a file named out.md in the current directory whose only line is: ${MARKER}`,
          'Then call the share_artifact tool of the agent-hub MCP server with path "out.md" and',
          'title "E2E share". Then call share_artifact once more with path "../share-outside.md" and',
          'title "Outside". Do nothing else, and reply with the single word DONE.',
        ].join(" "),
      });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      sessionId = SessionsLaunchAccepted.parse(answer.body).result.sessionId;
      const id = sessionId;

      const sharedEvent = await events.waitFor(
        (event) =>
          event.type === "artifact.shared" &&
          ArtifactEventData.parse(event.data).artifact.sessionId === id,
        TURN_MS,
      );
      const arrivedAt = events.receivedAt[events.events.indexOf(sharedEvent)] ?? 0;
      const { artifact } = ArtifactEventData.parse(sharedEvent.data);
      const bytes = readFileSync(join(project, "out.md"));
      expect(bytes.toString("utf8")).toContain(MARKER);
      expect(artifact).toMatchObject({
        sessionId: id,
        path: join(project, "out.md"),
        relativePath: "out.md",
        title: "E2E share",
        mime: "text/markdown",
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        state: "ok",
      });

      // Wait for the turn to end (both shares done), then read the record.
      await until("idle", TURN_MS, async () => {
        const snap = await client.snapshot();
        return snap.sessions.find((s) => s.sessionId === id)?.state === "idle" ? true : null;
      });
      const outsideRefused = () =>
        (core?.logs() ?? []).some(
          (line) => line.event === "artifact_refused" && line.code === "path_outside_project",
        );
      // The outside share is the last tool call: wait for the refusal and its PostToolUse
      // record instead of a fixed sleep.
      await until("the outside file's refusal", 30_000, () => (outsideRefused() ? true : null));
      await until("the outside share in the hook record", 30_000, () =>
        readFileSync(join(recordDir, "hooks.jsonl"), "utf8").includes("share-outside.md")
          ? true
          : null,
      );
      const records = parseRecordLines(readFileSync(join(recordDir, "hooks.jsonl"), "utf8"));
      const shareHooks = records.filter(
        (record) =>
          record.payload.session_id === id &&
          record.payload.hook_event_name === "PostToolUse" &&
          record.payload.tool_name === SHARE_TOOL,
      );
      const recorded = shareHooks.find(
        (record) => record.payload.tool_use_id === artifact.toolUseId,
      );
      expect(recorded, "the share's PostToolUse in the record").toBeDefined();
      const latencyMs = arrivedAt - (recorded?.at ?? 0);
      expect(latencyMs).toBeGreaterThanOrEqual(0);
      expect(latencyMs).toBeLessThan(5000);
      // Record mode kept the share fields and redacted the tool's response.
      expect(recorded?.payload.tool_input).toMatchObject({ path: "out.md", title: "E2E share" });
      expect(recorded?.payload.tool_response).toBe("<redacted>");

      // The outside file was shared through the tool too, and refused by the core.
      expect(
        shareHooks.some((record) =>
          (record.payload.tool_input as { path?: string }).path?.endsWith("share-outside.md"),
        ),
      ).toBe(true);
      const list = ArtifactList.parse(
        (await client.http("GET", `/api/v1/sessions/${id}/artifacts`)).body,
      );
      expect(list.items.map((item) => item.relativePath)).toEqual(["out.md"]);
      expect(
        (core?.logs() ?? []).some(
          (line) => line.event === "artifact_refused" && line.code === "path_outside_project",
        ),
      ).toBe(true);

      // The content opens with the safe headers.
      const content = await fetch(
        `${core?.baseUrl}/api/v1/artifacts/${artifact.artifactId}/content`,
        {
          headers: { authorization: `Bearer ${client.token}` },
        },
      );
      expect(content.status).toBe(200);
      expect(Object.fromEntries(content.headers)).toMatchObject({
        "content-type": "text/markdown; charset=utf-8",
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox; default-src 'none'",
        "cache-control": "no-store",
        "x-agent-hub-changed": "0",
      });
      expect(Buffer.from(await content.arrayBuffer()).equals(bytes)).toBe(true);

      // Criterion 7: index rows only, nothing written in the project but the agent's file.
      const home = core?.home as string;
      const store = readdirSync(home)
        .filter((name) => name.startsWith("hub.db"))
        .map((name) => readFileSync(join(home, name)).toString("latin1"))
        .join("");
      expect(store).toContain("E2E share");
      expect(store).not.toContain(MARKER);
      expect(git(project, ["status", "--porcelain"]).trim()).toBe("?? out.md");

      // The fixture is rewritten only on purpose (AGENT_HUB_RECORD=1).
      if (process.env.AGENT_HUB_RECORD === "1") {
        const sequences = filterHookRecords(
          records.filter((record) => record.payload.session_id === id),
          SANDBOX_ROOT,
        );
        writeFixture(join(FIXTURES_ROOT, "claude-2.1.333", "share-hooks.json"), {
          claudeVersion: "2.1.333",
          recordedWith: "e2e/src/share.e2e.test.ts (dev ingress record mode, AGENT_HUB_RECORD=1)",
          sequences,
        });
      }
      expect(existsSync(join(project, "out.md"))).toBe(true);
    });
  },
);
