/**
 * A harness for E04 story 3 (status ask) tests: a hub-launched session on the fake session host
 * (`fake-host.mjs`, so the router sees a linked host with `steer.message`), subagent hooks applied
 * with an injected watchdog clock, and fake trace files. No `claude` runs here.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type EventEnvelope,
  ProjectsRegisterAccepted,
  SessionsLaunchAccepted,
  SubagentEventData,
  type SubagentSummary,
} from "@agent-hub/contract";
import type { HookEventName } from "@agent-hub/provider-claude/hook-ingress/meta";
import type { HookSignal } from "@agent-hub/provider-claude/signals";
import type {
  SubagentFiles,
  SubagentMeta,
  SubagentRef,
} from "@agent-hub/provider-claude/transcript/subagent-files";
import type { AskOutcome, WatchdogConfig } from "@agent-hub/provider-claude/watchdog/domain";
import { loadSessionEvents } from "../../src/store/watchdog-events.ts";
import { createTestApi, pairedDevice, type TestApi, type TestApiOptions } from "./api.ts";
import { type DeviceClient, newCommandId } from "./device-client.ts";
import { createSandbox, type Sandbox } from "./sandbox.ts";

const FAKE_HOST = fileURLToPath(new URL("./fake-host.mjs", import.meta.url));

/** The scaled config of the story's scenarios (and of the e2e). */
export const ASK_SCALED: Partial<WatchdogConfig> = {
  silentMs: 15_000,
  askMs: 20_000,
  flagMs: 30_000,
  longRunningMs: 40_000,
  cpuLifeMs: 50,
};

export class NoFiles implements SubagentFiles {
  metaPath(ref: SubagentRef): string | null {
    return `/fake/${ref.sessionId}/agent-${ref.agentId}.meta.json`;
  }
  readMeta(): SubagentMeta | null {
    return null;
  }
  traceSize(): number | null {
    return null;
  }
}

export interface AskHarness {
  api: TestApi;
  client: DeviceClient;
  sandbox: Sandbox;
  root: string;
  projectId: string;
  /** The hub-launched session (host holder, idle). */
  sessionId: string;
  events: EventEnvelope[];
  wall(): number;
  mono(): number;
  advance(ms: number): void;
  /** Time passes, then one watchdog tick. */
  tick(ms: number): void;
  hook(
    event: HookEventName,
    meta?: Record<string, string>,
    subagent?: HookSignal["subagent"],
    advanceMs?: number,
  ): void;
  /** A background (default) or foreground subagent start, as the CLI orders the hooks. */
  startAgent(agentId: string, options?: { background?: boolean; toolUseId?: string }): void;
  /** A tool of the subagent (its trace stays silent from here). */
  agentTool(agentId: string, toolUseId: string, tool?: string): void;
  agentHook(event: HookEventName, agentId: string, extra?: Record<string, string>): void;
  one(agentId: string): SubagentSummary;
  logRows(): ReturnType<typeof loadSessionEvents>;
  kinds(agentId?: string): string[];
  asksRows(): Array<{ origin: string | null; detail: string | null; session_id: string }>;
  silenceRows(): Array<{ origin: string | null; detail: string | null; ended_at: number | null }>;
  /** Texts the fake host received (the launch prompt first). */
  hostMessages(): string[];
  /** Sends `text` through `sessions.sendMessage` (a marker like `[[long]]` steers the fake host). */
  userMessage(text: string): Promise<void>;
  /** Waits until the roster's state of the session is `state`. */
  untilState(state: string): Promise<void>;
  close(): Promise<void>;
}

export async function createAskHarness(
  options: {
    config?: Partial<WatchdogConfig> | null;
    send?: (sessionId: string, text: string) => Promise<AskOutcome>;
    api?: Partial<TestApiOptions>;
  } = {},
): Promise<AskHarness> {
  const sandbox = createSandbox("ask");
  let wall = Date.now();
  let mono = 100_000;
  const api = await createTestApi({
    homeDir: sandbox.dir("home"),
    subagentFiles: new NoFiles(),
    launcher: { sessionHostEntry: FAKE_HOST, launchTimeoutMs: 5000 },
    watchdog: options.config === null ? {} : { ...ASK_SCALED, ...options.config },
    watchdogClock: { wall: () => wall, mono: () => mono },
    ...(options.send ? { watchdogSend: options.send } : {}),
    ...options.api,
  });
  const client = await pairedDevice(api);
  const root = sandbox.dir("home/proj");
  const projectId = ProjectsRegisterAccepted.parse(
    (await client.command("projects.register", { commandId: newCommandId(), path: root })).body,
  ).result.project.projectId;
  const events: EventEnvelope[] = [];
  api.bus.subscribe((event) => events.push(event));
  const launched = SessionsLaunchAccepted.parse(
    (
      await client.command("sessions.launch", {
        commandId: newCommandId(),
        projectId,
        prompt: "Hello there",
      })
    ).body,
  ).result;
  const sessionId = launched.sessionId;
  const state = () => api.roster.entry(sessionId)?.record.state;

  async function untilState(expected: string): Promise<void> {
    const deadline = Date.now() + 5000;
    while (state() !== expected) {
      if (Date.now() > deadline) throw new Error(`timed out: state ${expected}, is ${state()}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  await untilState("idle");
  // The host reports `idle` when it is ready, then for the launch prompt's turn `working`, a
  // `turn` ended frame and a separate `state idle` frame (the fake host ends the turn 50 ms after
  // it starts). Stopping at the first `idle` lets those late frames land over the hooks the test
  // applies next. Wait for the turn end (the roster stamps `lastTurnEndAt` on `working` ->
  // `idle`), then for a round trip on the link: the host answers an `interrupt` of an idle
  // session with a refusal, and its ack follows every frame the host sent before it.
  {
    const deadline = Date.now() + 5000;
    while (api.roster.entry(sessionId)?.record.lastTurnEndAt == null) {
      if (Date.now() > deadline) throw new Error(`launch turn never ended, state is ${state()}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await api.links.get(sessionId)?.command({ t: "interrupt" });
    await untilState("idle");
  }

  const hook: AskHarness["hook"] = (event, meta = {}, subagent, advanceMs = 10) => {
    wall += advanceMs;
    mono += advanceMs;
    api.apply({
      kind: "hook",
      event,
      meta: {
        hook_event_name: event,
        session_id: sessionId,
        cwd: root,
        transcript_path: `${root}/.t/${sessionId}.jsonl`,
        ...meta,
      },
      fields: [],
      pid: process.pid,
      at: { wall, mono },
      ...(subagent ? { subagent } : {}),
    });
  };
  const agentHook: AskHarness["agentHook"] = (event, agentId, extra = {}) =>
    hook(event, { agent_id: agentId, agent_type: "general-purpose", ...extra });
  const one = (agentId: string): SubagentSummary => {
    const found = api.watchdog.summaries(wall).find((s) => s.agentId === agentId);
    if (!found) throw new Error(`no subagent ${agentId}`);
    return found;
  };
  const logRows = () => loadSessionEvents(api.db, sessionId);

  return {
    api,
    client,
    sandbox,
    root,
    projectId,
    sessionId,
    events,
    wall: () => wall,
    mono: () => mono,
    advance(ms) {
      wall += ms;
      mono += ms;
    },
    tick(ms) {
      wall += ms;
      mono += ms;
      api.watchdog.tick();
    },
    hook,
    startAgent(agentId, opts = {}) {
      const toolUseId = opts.toolUseId ?? `toolu_${agentId}`;
      const background = opts.background ?? true;
      hook(
        "PreToolUse",
        { tool_name: "Agent", tool_use_id: toolUseId },
        { runInBackground: background },
      );
      hook("SubagentStart", { agent_id: agentId, agent_type: "general-purpose" });
      // A background call returns at once; a foreground one stays open (the parent is blocked).
      if (background) hook("PostToolUse", { tool_name: "Agent", tool_use_id: toolUseId });
    },
    agentTool(agentId, toolUseId, tool = "Bash") {
      agentHook("PreToolUse", agentId, { tool_name: tool, tool_use_id: toolUseId });
    },
    agentHook,
    one,
    logRows,
    kinds: (agentId) =>
      logRows()
        .filter((row) => agentId === undefined || row.agentId === agentId)
        .map((row) => row.kind),
    asksRows: () =>
      api.db
        .prepare(
          "SELECT session_id, origin, detail FROM metric_events WHERE name = 'subagent.ask' ORDER BY id",
        )
        .all() as never,
    silenceRows: () =>
      api.db
        .prepare(
          "SELECT origin, detail, ended_at FROM metric_events WHERE name = 'subagent.silence' ORDER BY id",
        )
        .all() as never,
    hostMessages() {
      try {
        const text = readFileSync(
          join(api.hostHome.logs, `fake-${sessionId}.messages.jsonl`),
          "utf8",
        );
        return text
          .split("\n")
          .filter((line) => line.length > 0)
          .map((line) => (JSON.parse(line) as { text: string }).text);
      } catch {
        return [];
      }
    },
    async userMessage(text) {
      await client.command("sessions.sendMessage", { commandId: newCommandId(), sessionId, text });
    },
    untilState,
    async close() {
      for (const line of api.logLines) {
        const parsed = JSON.parse(line) as { event?: string; hostPid?: number | null };
        if (parsed.event === "host_spawned" && typeof parsed.hostPid === "number") {
          try {
            process.kill(-parsed.hostPid, "SIGKILL");
          } catch {
            // gone
          }
        }
      }
      await api.close();
      sandbox.remove();
    },
  };
}

export { SubagentEventData };
