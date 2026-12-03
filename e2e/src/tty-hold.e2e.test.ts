/**
 * E03 story 2, risk 1 (gated: `AGENT_HUB_E2E=1`, `--no-file-parallelism`): does an interactive
 * terminal session still show its own permission dialog while the hub holds the hook? A dev core
 * on a `/tmp` home, real `claude` (haiku, default mode) in a pseudo-terminal (`script -q
 * /dev/null`) in `sandbox/e2e/proj-tty`, hooks only through `--settings` on the dev shim. The
 * request must open held (`channel hook`) AND the dialog must appear in the terminal output
 * within 5 s while it is held; answering at the terminal resolves it `answered_elsewhere`.
 * Outcome (the D2 decision input) goes to `sandbox/e2e/tty-hold.json`.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  openSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AttentionEventData,
  type AttentionSummary,
  ProjectsRegisterAccepted,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeHarnessSettings } from "./harness.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { type EventStream, HubClient } from "./support/hub-client.ts";
import { claudeBin, cleanClaudeEnv, E2E_ROOT, e2eDir } from "./support/paths.ts";
import { heldShims } from "./support/processes.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const DIALOG_MS = 5000;

/** Terminal output without escape sequences and control characters. */
function plain(text: string): string {
  return (
    text
      // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping terminal escapes
      .replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, "")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping terminal escapes
      .replace(/\x1b\][^\x07]*\x07/g, "")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping terminal escapes
      .replace(/\x1b[()][A-Za-z0-9]/g, "")
      // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping terminal escapes
      .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
  );
}

/** Lower-case text with every space removed: the dialog's words are cursor-positioned. */
function squash(text: string): string {
  return plain(text).replace(/\s+/g, "").toLowerCase();
}

/** Pids of processes whose working directory is `dir` (the interactive claude and its tree). */
function pidsInDir(dir: string): number[] {
  const listed = spawnSync("lsof", ["-d", "cwd", "-Fpn"], { encoding: "utf8" }).stdout ?? "";
  const pids: number[] = [];
  let current = 0;
  for (const line of listed.split("\n")) {
    if (line.startsWith("p")) current = Number(line.slice(1));
    else if (line.startsWith("n") && line.slice(1) === dir && current !== process.pid) {
      pids.push(current);
    }
  }
  return pids;
}

async function until<T>(
  what: string,
  ms: number,
  check: () => T | null | undefined | false,
): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value !== null && value !== undefined && value !== false) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe.skipIf(!ENABLED)(
  "terminal session held by the hub (real claude, pty)",
  { timeout: 240_000 },
  () => {
    let core: DevCore;
    let client: HubClient;
    let stream: EventStream | undefined;
    let pty: ChildProcess | undefined;
    let fifo = "";
    let fifoFd = -1;
    const dir = ENABLED ? e2eDir("proj-tty") : "";
    const made = join(dir, "tty-made.txt");

    beforeAll(async () => {
      core = await startDevCore();
      client = await HubClient.pair(core.baseUrl, core.adminSock);
    });
    afterAll(async () => {
      stream?.close();
      // The whole tree (sh, cat, script, the interactive claude): one process group.
      if (pty?.pid) {
        try {
          process.kill(-pty.pid, "SIGKILL");
        } catch {
          // already gone
        }
      }
      spawnSync("pkill", ["-f", `cat ${tmpdir()}/ah-tty-`]);
      // A `claude` that left the group (its own session) is found by its working directory.
      for (const pid of pidsInDir(dir)) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // already gone
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(pidsInDir(dir), "processes left in the tty sandbox").toEqual([]);
      if (fifoFd >= 0) closeSync(fifoFd);
      if (fifo) rmSync(fifo, { force: true });
      await core?.dispose();
      if (ENABLED) rmSync(made, { force: true });
    });

    it("shows its own permission dialog while the hook is held and accepts an answer there", async () => {
      rmSync(made, { force: true });
      const registered = await client.command("projects.register", { path: dir });
      expect(registered.status, JSON.stringify(registered.body)).toBe(200);
      ProjectsRegisterAccepted.parse(registered.body);
      const start = await client.snapshot();
      stream = await client.events({ epoch: start.epoch, seq: start.seq });
      const events = stream;
      const settingsPath = writeHarnessSettings(hookSettings(core.home), "tty-hold");
      const sessionId = randomUUID();

      // `script` needs a real pipe or tty on stdin (a Node pipe is a socket): feed it from a
      // FIFO through `cat`, and read what it prints from the child's stdout.
      fifo = join(tmpdir(), `ah-tty-${process.pid}-${Date.now()}`);
      spawnSync("mkfifo", [fifo]);
      fifoFd = openSync(fifo, constants.O_RDWR);
      const type = (keys: string) => writeSync(fifoFd, keys);
      let output = "";
      pty = spawn(
        "sh",
        [
          "-c",
          'cat "$0" | script -q /dev/null "$@"',
          fifo,
          claudeBin(),
          "--model",
          "haiku",
          "--permission-mode",
          "default",
          "--session-id",
          sessionId,
          "--settings",
          settingsPath,
          "Use the Bash tool to run exactly: touch tty-made.txt . Then reply with the word done.",
        ],
        {
          cwd: dir,
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
          env: { ...cleanClaudeEnv(), TERM: "xterm-256color" },
        },
      );
      pty.stdout?.setEncoding("utf8");
      pty.stdout?.on("data", (chunk: string) => {
        output += chunk;
      });
      pty.stderr?.resume();
      // Start-up dialogs of a new folder (trust, external CLAUDE.md imports) are never answered:
      // accepting one writes into the user's real ~/.claude.json, and an isolated config dir
      // cannot be used because it loses the login. The sandbox sits under the trusted checkout,
      // so none should appear; if one does, fail fast instead of touching the real config.
      let blockedByStartup = "";
      const startupTimer = setInterval(() => {
        const text = squash(output);
        if (/(doyoutrustthefiles|externalclaude\.md)/.test(text) && !/doyouwantto/.test(text)) {
          blockedByStartup = plain(output).slice(-800);
        }
      }, 1000);

      let opened: AttentionSummary;
      try {
        const event = await Promise.race([
          events.waitFor(
            (e) =>
              e.type === "attention.opened" &&
              (e.data as AttentionEventData).attention.sessionId === sessionId,
            150_000,
          ),
          new Promise<never>((_, reject) => {
            const watch = setInterval(() => {
              if (blockedByStartup) {
                clearInterval(watch);
                reject(
                  new Error(
                    `claude stopped at a start-up dialog (trust it once by hand, never from a test):\n${blockedByStartup}`,
                  ),
                );
              }
            }, 500);
            setTimeout(() => clearInterval(watch), 151_000);
          }),
        ]);
        opened = (event.data as AttentionEventData).attention;
      } catch (error) {
        writeFileSync(
          join(E2E_ROOT, "tty-hold.json"),
          JSON.stringify(
            { outcome: "no request opened", tail: plain(output).slice(-1500) },
            null,
            2,
          ),
        );
        throw error;
      } finally {
        clearInterval(startupTimer);
      }
      const openedAt = Date.now();
      expect(opened).toMatchObject({ channel: "hook", state: "open", toolName: "Bash" });

      // The dialog is Claude Code's own ("Do you want to proceed?" and its numbered options).
      const dialogSeen = () => /doyouwantto|1\.?yes|yes,and/.test(squash(output));
      let dialog = true;
      try {
        await until("the terminal's own permission dialog", DIALOG_MS, dialogSeen);
      } catch {
        dialog = false;
      }
      const tail = plain(output).slice(-1200);
      writeFileSync(
        join(E2E_ROOT, "tty-hold.json"),
        JSON.stringify(
          {
            outcome: dialog ? "dialog shown while held" : "dialog NOT shown while held",
            dialogMsAfterOpen: dialog ? Date.now() - openedAt : null,
            tail,
          },
          null,
          2,
        ),
      );
      expect(dialog, `terminal output tail:\n${tail}`).toBe(true);

      // Answer "Yes" at the terminal.
      type("1");
      await until("the file made by the terminal-approved command", 60_000, () => existsSync(made));
      const resolved = await events.waitFor(
        (e) =>
          e.type === "attention.resolved" &&
          (e.data as AttentionEventData).attention.id === opened.id,
        5000,
      );
      const logs = core
        .logs()
        .filter(
          (l) =>
            String(l.event).startsWith("attention") ||
            String(l.event).startsWith("hold") ||
            l.event === "hook_received" ||
            l.event === "attention_session_gone" ||
            String(l.event).startsWith("roster"),
        );
      expect(
        (resolved.data as AttentionEventData).attention,
        JSON.stringify(logs, null, 1),
      ).toMatchObject({ state: "answered_elsewhere" });
      await until("the shim of the prompt gone", 5000, () =>
        heldShims(core.home).length === 0 ? true : null,
      );
    });
  },
);
