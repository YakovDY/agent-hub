/**
 * CPU as a sign of life (E04 AD-63), pure of the clock and of I/O. A subagent's tool call runs
 * as a direct child of the session's CLI (`zsh -> bash -> command`). Each direct child of the CLI
 * (the CLI itself excluded) is given, by its start time, to the tool whose `PreToolUse` is the
 * latest at or before that start (1 s tolerance, `ps` shows whole seconds); its descendants
 * inherit it. A subagent is credited only with the CPU growth of processes given to its own
 * still-open tool: MCP servers started before the tool, the CLI's housekeeping, a parent's or a
 * sibling's tools and processes that outlive their tool credit nobody.
 */
import type { PsRow } from "../../providers/claude/process-probe.ts";

/** A tool call of any agent of a watched session (the main agent has `agentId` null). */
export interface ToolRecord {
  toolUseId: string;
  agentId: string | null;
  name: string;
  /** Wall ms of the `PreToolUse` the core received. */
  startWall: number;
  /** Wall ms of its end hook; null while open. */
  endWall: number | null;
  /**
   * Wall ms the tool could start running, when later than its `PreToolUse`: the end of a
   * permission wait (the approved tool's process starts only after the answer, AD-64).
   */
  readyWall?: number | null;
}

/** When a tool's process can start: its hook, or the end of its permission wait. */
const startOf = (record: ToolRecord): number => Math.max(record.startWall, record.readyWall ?? 0);

/** `ps` shows whole seconds and a hook arrives a little after the process starts. */
export const ATTRIBUTION_TOLERANCE_MS = 1_000;

export interface Attribution {
  /** `toolUseId`s the process is given to (several when different tools started <1 s apart). */
  ids: string[];
  /** True when tools of different agents share the process. */
  ambiguous: boolean;
}

/**
 * The tool(s) a process that started at `startMs` belongs to: the latest record that started at
 * or before `startMs + tolerance`, plus records that started less than the tolerance before it
 * (their processes cannot be told apart).
 */
export function attribute(records: readonly ToolRecord[], startMs: number): Attribution {
  // A tool that ended before the process started cannot own it.
  const live = records.filter((record) => record.endWall === null || record.endWall >= startMs);
  let latest: ToolRecord | null = null;
  for (const record of live) {
    if (startOf(record) > startMs + ATTRIBUTION_TOLERANCE_MS) continue;
    if (latest === null || startOf(record) >= startOf(latest)) latest = record;
  }
  if (latest === null) return { ids: [], ambiguous: false };
  const anchor = startOf(latest);
  const near = live.filter(
    (record) => startOf(record) <= anchor && anchor - startOf(record) < ATTRIBUTION_TOLERANCE_MS,
  );
  const agents = new Set(near.map((record) => record.agentId));
  return { ids: near.map((record) => record.toolUseId), ambiguous: agents.size > 1 };
}

interface Memo {
  startMs: number;
  attribution: Attribution;
}

export interface AmbiguousProcess {
  pid: number;
  /** The distinct agents (null = the main agent) whose tools share it. */
  agents: Array<string | null>;
  /** The subagent tool names that share it. */
  tools: string[];
}

export interface SessionCpu {
  /** CPU ms of growth since the previous sample credited to each subagent, by agent id. */
  byAgent: Map<string, number>;
  /** Processes shared by tools of different agents, each reported once. */
  ambiguous: AmbiguousProcess[];
}

/** Holds the previous sample's CPU per PID and the memoised attribution per process. */
export class CpuAttributor {
  private prev = new Map<number, number>();
  private memo = new Map<number, Memo>();
  private reported = new Set<number>();

  /** One sample: the rows indexed once, shared by every session's `session` call. */
  static index(rows: readonly PsRow[]): Map<number, PsRow[]> {
    const children = new Map<number, PsRow[]>();
    for (const row of rows) {
      if (row.ppid === row.pid) continue;
      const list = children.get(row.ppid);
      if (list) list.push(row);
      else children.set(row.ppid, [row]);
    }
    return children;
  }

  /**
   * The credited growth of one session's CLI tree at `sampledAt`. `records` holds the tool calls
   * the session's agents made (open and closed; memoised attributions outlive pruned ones).
   */
  session(
    children: ReadonlyMap<number, readonly PsRow[]>,
    cliPid: number,
    sampledAt: number,
    records: readonly ToolRecord[],
  ): SessionCpu {
    const byId = new Map(records.map((record) => [record.toolUseId, record]));
    const byAgent = new Map<string, number>();
    const ambiguous: AmbiguousProcess[] = [];
    for (const child of children.get(cliPid) ?? []) {
      if (child.elapsedMs === null) continue;
      const startMs = sampledAt - child.elapsedMs;
      let memo = this.memo.get(child.pid);
      if (!memo || Math.abs(memo.startMs - startMs) > 2 * ATTRIBUTION_TOLERANCE_MS + 500) {
        memo = { startMs, attribution: attribute(records, startMs) };
        this.memo.set(child.pid, memo);
      }
      const { attribution } = memo;
      if (attribution.ids.length === 0) continue;
      if (attribution.ambiguous && !this.reported.has(child.pid)) {
        this.reported.add(child.pid);
        const near = attribution.ids.flatMap((id) => byId.get(id) ?? []);
        ambiguous.push({
          pid: child.pid,
          agents: [...new Set(near.map((record) => record.agentId))],
          tools: near.filter((record) => record.agentId !== null).map((record) => record.name),
        });
      }
      const agents = new Set<string>();
      for (const id of attribution.ids) {
        const record = byId.get(id);
        if (record && record.endWall === null && record.agentId !== null) {
          agents.add(record.agentId);
        }
      }
      if (agents.size === 0) continue;
      const growth = this.treeGrowth(children, child);
      for (const agent of agents) byAgent.set(agent, (byAgent.get(agent) ?? 0) + growth);
    }
    return { byAgent, ambiguous };
  }

  /** Ends a sample: remembers every row's CPU and forgets processes that are gone. */
  finish(rows: readonly PsRow[]): void {
    this.prev = new Map(rows.map((row) => [row.pid, row.cpuMs]));
    for (const pid of this.memo.keys()) if (!this.prev.has(pid)) this.memo.delete(pid);
    for (const pid of this.reported) if (!this.prev.has(pid)) this.reported.delete(pid);
  }

  /** CPU growth of `root` and its descendants since the last sample (a new process: all it has). */
  private treeGrowth(children: ReadonlyMap<number, readonly PsRow[]>, root: PsRow): number {
    let total = 0;
    const seen = new Set<number>();
    const stack = [root];
    while (stack.length > 0) {
      const row = stack.pop() as PsRow;
      if (seen.has(row.pid)) continue;
      seen.add(row.pid);
      const before = this.prev.get(row.pid);
      total += before === undefined ? row.cpuMs : Math.max(0, row.cpuMs - before);
      for (const next of children.get(row.pid) ?? []) stack.push(next);
    }
    return total;
  }
}
