/**
 * The subagents of a machine (FB-83 R4): its own watchdog's verdicts as `subagent.report`, one
 * session at a time, and the two commands that go back to it. Nothing is clocked here.
 */
import type { SubagentSummary } from "@agent-hub/contract";
import {
  EventSchemas,
  type OpArgs,
  type OpValue,
  PROVIDER_V2_LIMITS,
  type ProviderContext,
  ProviderError,
  type ReportedSubagent,
} from "@agent-hub/contract/provider/v2";
import { isOnline, newCommandId, offline } from "./call.ts";
import { type ForwardHandle, ownSessionId, remoteSessionId } from "./forward.ts";
import { errorCodeOf, type HttpResponse, LinkError } from "./http.ts";
import type { RemoteLink } from "./link.ts";
import { createPacer, SUBAGENT_EVENTS } from "./pace.ts";

/** Changes are gathered this long, so a busy machine never floods the core. */
export const REPORT_INTERVAL_MS = 250;
/** Below the core's event limit (256 KiB). */
const REPORT_BYTES = 200 * 1024;
/** Below the core's op limit of a status ask (`hostCommandTimeoutMs` + 2 s). */
const COMMAND_MS = 6000;

/** A list cut into events the core takes: at most 500 items and 200 KiB each. */
export function chunksOf(summaries: readonly ReportedSubagent[]): ReportedSubagent[][] {
  const chunks: ReportedSubagent[][] = [[]];
  let bytes = 0;
  for (const summary of summaries) {
    const size = Buffer.byteLength(JSON.stringify(summary)) + 1;
    const last = chunks.at(-1) as ReportedSubagent[];
    if (
      last.length >= PROVIDER_V2_LIMITS.batchItems ||
      (last.length > 0 && bytes + size > REPORT_BYTES)
    ) {
      chunks.push([summary]);
      bytes = size;
    } else {
      last.push(summary);
      bytes += size;
    }
  }
  return chunks;
}

/** A summary the core takes, or null. */
function reportedOf(summary: SubagentSummary): ReportedSubagent | null {
  const { sessionId: _, projectId: __, ...rest } = summary;
  const parsed = EventSchemas["subagent.report"].safeParse({
    sessionId: "s",
    complete: false,
    summaries: [rest],
  });
  return parsed.success ? (parsed.data.summaries[0] ?? null) : null;
}

export interface MachineSubagents {
  ask(args: OpArgs<"subagent.ask">): Promise<OpValue<"subagent.ask">>;
  falseAlarm(args: OpArgs<"subagent.falseAlarm">): Promise<OpValue<"subagent.falseAlarm">>;
  stop(): void;
}

export function createSubagents(
  link: RemoteLink,
  ctx: ProviderContext,
  sessions: Pick<ForwardHandle, "delivered" | "onLive">,
): MachineSubagents {
  /** By our session id: what the core was last given, as text. */
  const sent = new Map<string, string>();
  /** Sessions told of, the longest ago first: they go first when there is not room for all. */
  const turns = new Set<string>();
  const pace = createPacer(SUBAGENT_EVENTS);
  let timer: NodeJS.Timeout | null = null;

  const look = (): void => {
    timer = null;
    if (!isOnline(link) || !link.state) return;
    const bySession = new Map<string, ReportedSubagent[]>();
    for (const summary of link.state.subagents.values()) {
      const sessionId = ownSessionId(summary.sessionId);
      if (sessionId === null || !sessions.delivered(sessionId)) continue;
      const item = reportedOf(summary);
      if (item === null) continue;
      const list = bySession.get(sessionId);
      if (list) list.push(item);
      else bySession.set(sessionId, [item]);
    }
    // A session that has none any more says so once.
    for (const sessionId of sent.keys()) {
      if (!bySession.has(sessionId) && sessions.delivered(sessionId)) bySession.set(sessionId, []);
    }
    for (const sessionId of [...turns]) if (!bySession.has(sessionId)) turns.delete(sessionId);
    const waiting = [...bySession.keys()].filter((sessionId) => !turns.has(sessionId));
    for (const sessionId of [...waiting, ...turns]) {
      const summaries = bySession.get(sessionId) as ReportedSubagent[];
      const json = JSON.stringify(summaries);
      if (sent.get(sessionId) === json) continue;
      const chunks = chunksOf(summaries);
      // No room: the session is told later, with what it has then.
      if (pace.room() < Math.min(chunks.length, SUBAGENT_EVENTS)) {
        soon();
        break;
      }
      turns.delete(sessionId);
      turns.add(sessionId);
      if (summaries.length === 0) sent.delete(sessionId);
      else sent.set(sessionId, json);
      for (const [index, chunk] of chunks.entries()) {
        const complete = index === 0;
        pace.now(() => ctx.emit("subagent.report", { sessionId, summaries: chunk, complete }));
      }
    }
  };

  const soon = (): void => {
    if (timer) return;
    timer = setTimeout(look, REPORT_INTERVAL_MS);
    timer.unref();
  };

  const stopStatus = link.onStatus((status) => {
    if (status.link === "online") soon();
    // The core drops them with its sleeping sessions: they are sent again on the return.
    else if (status.link !== "connecting") sent.clear();
  });
  const stopChanges = link.onChange((change) => {
    if (
      change.kind === "snapshot" ||
      change.type === "subagent.updated" ||
      change.type === "session.removed"
    ) {
      soon();
    }
  });
  const stopLive = sessions.onLive((ids) => {
    for (const id of ids) sent.delete(id);
    soon();
  });

  /** One command there; a refusal carries its status and code, never its words or details. */
  const command = async (
    name: string,
    body: Record<string, unknown>,
    refusal: string,
  ): Promise<Record<string, unknown>> => {
    if (!isOnline(link)) throw offline();
    const refused = (status: number, code: string) =>
      new ProviderError("refused", code, { details: { status, code, message: refusal } });
    let response: HttpResponse;
    try {
      response = await link.request(`/api/v1/commands/${name}`, {
        method: "POST",
        body: { commandId: newCommandId(), ...body },
        timeoutMs: COMMAND_MS,
      });
    } catch (error) {
      if (!(error instanceof LinkError)) throw error;
      throw refused(502, "channel_failed");
    }
    if (response.status !== 200) {
      const code = errorCodeOf(response);
      throw code.startsWith("http_")
        ? refused(502, "channel_failed")
        : refused(response.status, code.slice(0, 64));
    }
    const result = (response.body as { result?: unknown } | null)?.result;
    return typeof result === "object" && result !== null ? (result as Record<string, unknown>) : {};
  };

  return {
    async ask(args) {
      const result = await command(
        "subagents.askStatus",
        { sessionId: remoteSessionId(args.sessionId), agentId: args.agentId },
        "The other computer refused the status ask.",
      );
      return {
        delivery: typeof result.delivery === "string" ? result.delivery : "host",
        messageId: typeof result.messageId === "string" ? result.messageId : null,
      };
    },
    async falseAlarm(args) {
      await command(
        "subagents.markFalseAlarm",
        {
          sessionId: remoteSessionId(args.sessionId),
          agentId: args.agentId,
          episodeId: args.episodeId,
          falseAlarm: args.value,
        },
        "The other computer refused the mark.",
      );
      return {};
    },
    stop() {
      stopStatus();
      stopChanges();
      stopLive();
      pace.stop();
      if (timer) clearTimeout(timer);
      timer = null;
      sent.clear();
      turns.clear();
    },
  };
}
