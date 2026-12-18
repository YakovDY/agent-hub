/**
 * Harness check for E02 story 1, criteria 4, 5, 8 and the no-spawn part of 9 (gated:
 * `AGENT_HUB_E2E=1`). A real `claude` stream-json session in `<repo>/sandbox/e2e/conversation`
 * (hooks only through the harness `--settings` file pointing at the repo's dev shim) and a dev
 * core on a temp home,.
 *
 * 4. Subscribed after the page head, a turn with a reply and a Bash call streams every new
 *    item within 5 s of its transcript timestamp, in order, none twice, equal to a page read.
 * 5. The socket drops while two more messages are written; a resubscribe with the last
 *    itemId held gets exactly the missed items; an unknown itemId gets `reset`; a fifth
 *    subscription on one socket is refused.
 * 8. A marker in the conversation is absent from `hub.db`, the logs, every event and the
 *    replay buffer.
 * 9. While subscribed, every child process of the core is a `claude agents --json` poll: the
 *    dev core's `claudeBin` is a wrapper that logs its PID and arguments before it execs the
 *    real `claude`, and every child PID sampled from `ps` must be one of those logged polls.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  ConversationFrame,
  type ConversationItem,
  ConversationPage,
  ProjectsRegisterAccepted,
  SubscriptionFrame,
} from "@agent-hub/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HarnessSession, writeHarnessSettings } from "./harness.ts";
import { type DevCore, startDevCore } from "./support/dev-core.ts";
import { hookSettings } from "./support/hook-settings.ts";
import { type EventStream, type FrameStream, HubClient } from "./support/hub-client.ts";
import { claudeBin, e2eDir } from "./support/paths.ts";

const ENABLED = process.env.AGENT_HUB_E2E === "1";
const TURN_MS = 180_000;
const STATE_MS = 30_000;
const run = promisify(execFile);

async function until<T>(what: string, ms: number, check: () => Promise<T | null>): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** The PIDs of `pid`'s direct children. */
/** Direct children of `pid` with their command name (`comm`). */
async function childPids(pid: number): Promise<Array<[number, string]>> {
  const { stdout } = await run("ps", ["-A", "-o", "pid=,ppid=,comm="], { maxBuffer: 8 << 20 });
  return stdout.split("\n").flatMap((line) => {
    const [childText, parentText, ...comm] = line.trim().split(/\s+/);
    const child = Number(childText);
    return Number(parentText) === pid && childText
      ? [[child, comm.join(" ")] as [number, string]]
      : [];
  });
}

/** A `claude` wrapper that logs `<pid> <args>` per call, then execs the real binary. */
function loggingClaude(home: string): { bin: string; calls: () => Array<[number, string]> } {
  const log = join(home, "claude-calls.log");
  const bin = join(home, "claude-logged");
  const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;
  writeFileSync(bin, `#!/bin/sh\necho "$$ $*" >> ${quote(log)}\nexec ${quote(claudeBin())} "$@"\n`);
  chmodSync(bin, 0o700);
  return {
    bin,
    calls: () =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .split("\n")
            .filter((line) => line.length > 0)
            .map((line) => {
              const space = line.indexOf(" ");
              return [Number(line.slice(0, space)), line.slice(space + 1)] as [number, string];
            })
        : [],
  };
}

const isConversation = (sessionId: string) => (frame: Record<string, unknown>) =>
  frame.op === "conversation" && frame.sessionId === sessionId;
const isSubscription = (sessionId: string) => (frame: Record<string, unknown>) =>
  frame.op === "subscription" && frame.sessionId === sessionId;

/** Items of the conversation frames of `stream` from index `from`, with arrival times. */
function streamed(stream: FrameStream, sessionId: string, from = 0) {
  const out: Array<{ item: ConversationItem; receivedAt: number }> = [];
  stream.frames.forEach((frame, index) => {
    if (index < from || !isConversation(sessionId)(frame)) return;
    const parsed = ConversationFrame.parse(frame);
    expect(parsed.reset).toBe(false);
    for (const item of parsed.items) {
      out.push({ item, receivedAt: stream.receivedAt[index] ?? 0 });
    }
  });
  return out;
}

describe.skipIf(!ENABLED)(
  "follow a conversation (harness, real claude)",
  { timeout: 900_000 },
  () => {
    let core: DevCore | undefined;
    let client: HubClient;
    const sessions: HarnessSession[] = [];
    const streams: FrameStream[] = [];
    const eventStreams: EventStream[] = [];
    let claude: ReturnType<typeof loggingClaude>;

    beforeAll(async () => {
      const home = mkdtempSync(join(tmpdir(), "ah-e2e-"));
      claude = loggingClaude(home);
      core = await startDevCore(
        { pollIdleMs: 2000, pollBusyMs: 2000, claudeBin: claude.bin },
        { home },
      );
      client = await HubClient.pair(core.baseUrl, core.adminSock);
    });
    afterAll(async () => {
      for (const stream of eventStreams) stream.close();
      for (const stream of streams) await stream.close().catch(() => {});
      await Promise.all(sessions.map((s) => s.close()));
      await core?.dispose();
    });

    async function page(sessionId: string): Promise<ConversationPage> {
      const answer = await client.http(
        "GET",
        `/api/v1/sessions/${sessionId}/conversation?limit=500`,
      );
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      return ConversationPage.parse(answer.body);
    }

    it("streams new items live, catches up after a drop, keeps content out of the store", async () => {
      if (!core) throw new Error("no core");
      const dir = e2eDir("conversation");
      const registered = await client.command("projects.register", { path: dir });
      expect(registered.status, JSON.stringify(registered.body)).toBe(200);
      ProjectsRegisterAccepted.parse(registered.body);
      const marker = `MARKER-${randomBytes(6).toString("hex")}`;
      const settingsPath = writeHarnessSettings(
        hookSettings(core.home, { allow: ["Bash(echo:*)"] }),
        "conversation",
      );
      const session = HarnessSession.start({
        cwd: dir,
        settingsPath,
        onPermission: (prompt) =>
          prompt.toolName === "Bash"
            ? { behavior: "allow" }
            : { behavior: "deny", message: "denied by the e2e harness" },
      });
      sessions.push(session);
      const id = session.sessionId;
      const start = await client.snapshot();
      const events = await client.events({ epoch: start.epoch, seq: start.seq });
      eventStreams.push(events);

      // Turn 1, then the page: its head is where the subscription starts.
      session.send(
        `Reply with one short sentence that contains the word ${marker}. Do not use any tool.`,
      );
      await session.waitForResult(TURN_MS);
      await until("session in the roster", STATE_MS, async () => {
        const found = (await client.snapshot()).sessions.find((s) => s.sessionId === id);
        return found?.live ? found : null;
      });
      const first = await page(id);
      expect(first.live).toBe(true);
      expect(first.items.length).toBeGreaterThanOrEqual(2);
      const head = first.headItemId;

      // Criterion 4: subscribe after the head; a reply with a Bash call streams live.
      const socket = await client.frames();
      streams.push(socket);
      socket.send({ op: "subscribe", sessionId: id, after: head });
      expect(SubscriptionFrame.parse(await socket.waitFor(isSubscription(id), 5000)).status).toBe(
        "active",
      );
      const children = new Map<number, string>();
      const corePid = core.child.pid ?? 0;
      const sampler = setInterval(() => {
        void childPids(corePid).then((pids) => {
          for (const [pid, comm] of pids) children.set(pid, comm);
        });
      }, 100);
      session.send(
        `Use the Bash tool to run exactly: echo ${marker}\nThen reply with one short sentence.`,
      );
      await session.waitForResult(TURN_MS);
      // The last items reach the socket within 5 s of the transcript write.
      await new Promise((resolve) => setTimeout(resolve, 5000));
      clearInterval(sampler);
      const live = streamed(socket, id);
      const afterTurn = await page(id);
      const headIndex = afterTurn.items.findIndex((i) => i.itemId === head);
      expect(headIndex).toBeGreaterThanOrEqual(0);
      const expected = afterTurn.items.slice(headIndex + 1);
      expect(live.map((l) => l.item.itemId)).toEqual(expected.map((i) => i.itemId));
      expect(live.map((l) => l.item.kind)).toContain("tool_call");
      expect(live.map((l) => l.item.kind)).toContain("tool_result");
      expect(live.map((l) => l.item.kind)).toContain("assistant_text");
      const lags = live.map((l) => l.receivedAt - Date.parse(l.item.at ?? ""));
      for (const lag of lags) expect(lag).toBeLessThanOrEqual(5000);
      process.stdout.write(
        `conversation e2e: ${live.length} live items, lag ms max ${Math.max(...lags)}, median ${
          [...lags].sort((a, b) => a - b)[Math.floor(lags.length / 2)]
        }\n`,
      );
      // Criterion 9 (no-spawn part): reads spawned nothing; every child was a logged poll, or the
      // one no-turn usage run a connected client starts (FB-49 P8; the next is due after 5 min).
      const calls = new Map(claude.calls());
      expect(calls.size).toBeGreaterThan(0);
      const isUsageRun = (args: string | undefined) =>
        args?.includes("--setting-sources= ") === true && args.includes("--no-session-persistence");
      const others = [...calls.values()].filter((args) => args !== "agents --json");
      expect(others.filter((args) => !isUsageRun(args))).toEqual([]);
      expect(others.length).toBeLessThanOrEqual(1);
      // A poll runs as `/usr/bin/time -p <claude> agents --json` (E01 story 10 counts its CPU), so a
      // direct child is either the logged claude itself or that `time` wrapper around it.
      for (const [pid, comm] of children) {
        // `ps` shows an exiting process in parentheses, e.g. "(time)".
        const name = comm.replace(/^\((.*)\)$/, "$1");
        if (name.endsWith("/time") || name === "time") continue;
        // The core's own process sampling (liveness probe, load samples) runs `ps`; not a read.
        if (name.endsWith("/ps") || name === "ps") continue;
        // A zombie sampled after exit has lost its name ("<defunct>"); its live samples were checked.
        if (name === "<defunct>") continue;
        if (isUsageRun(calls.get(pid))) continue;
        expect(calls.get(pid), `child ${pid} (${comm})`).toBe("agents --json");
      }

      // Criterion 5: drop the socket, write two more messages, resubscribe with the last item.
      const held = live.at(-1)?.item.itemId ?? head;
      await socket.close();
      session.send("Reply with the single word: two. Do not use any tool.");
      await session.waitForResult(TURN_MS);
      const again = await client.frames();
      streams.push(again);
      again.send({ op: "subscribe", sessionId: id, after: held });
      await again.waitFor(isSubscription(id), 5000);
      const catchUpFrame = ConversationFrame.parse(await again.waitFor(isConversation(id), 10_000));
      const afterDrop = await page(id);
      const heldIndex = afterDrop.items.findIndex((i) => i.itemId === held);
      expect(catchUpFrame.reset).toBe(false);
      expect(catchUpFrame.items.map((i) => i.itemId)).toEqual(
        afterDrop.items.slice(heldIndex + 1).map((i) => i.itemId),
      );
      expect(catchUpFrame.items.length).toBeGreaterThanOrEqual(2);

      const resetFrom = again.frames.length;
      again.send({
        op: "subscribe",
        sessionId: id,
        after: "00000000-0000-4000-8000-000000000000:0",
      });
      expect(
        ConversationFrame.parse(await again.waitFor(isConversation(id), 10_000, resetFrom)).reset,
      ).toBe(true);

      // A fifth subscription on one socket is refused (four unknown ids are pending at once).
      const burst = await client.frames();
      streams.push(burst);
      const ids = Array.from({ length: 5 }, (_, i) => `00000000-0000-4000-8000-00000000000${i}`);
      for (const sessionId of ids) burst.send({ op: "subscribe", sessionId, after: null });
      expect(
        SubscriptionFrame.parse(await burst.waitFor(isSubscription(ids[4] ?? ""), 5000)),
      ).toEqual({
        op: "subscription",
        sessionId: ids[4],
        status: "refused",
        reason: "too_many_subscriptions",
      });

      // Criterion 8: the marker is nowhere in the store, the logs, the events or the replay buffer.
      expect(JSON.stringify(afterDrop.items)).toContain(marker);
      const home = core.home;
      const stored = readdirSync(home)
        .filter((name) => name.startsWith("hub.db"))
        .map((name) => readFileSync(join(home, name)).toString("latin1"))
        .join("");
      expect(stored.length).toBeGreaterThan(0);
      expect(stored).not.toContain(marker);
      expect(stored).not.toContain(".jsonl");
      const logDir = join(home, "logs");
      const logs =
        core.stderr() +
        readdirSync(logDir)
          .map((name) => readFileSync(join(logDir, name), "utf8"))
          .join("");
      expect(logs).not.toContain(marker);
      expect(logs).not.toContain(`${id}.jsonl`);
      expect(JSON.stringify(events.events)).not.toContain(marker);
      const replay = await client.frames({ epoch: start.epoch, seq: 0 });
      streams.push(replay);
      expect(JSON.stringify(replay.frames)).not.toContain(marker);
      expect(JSON.stringify(replay.frames)).not.toContain(`${id}.jsonl`);
    });
  },
);
