/**
 * FB-49 P5: the Claude plugin's read operations (AD-99): `conversation.page` (also a subagent
 * trace through `agentId`, and the live catch-up through `after`), `conversation.outline`,
 * `history.list`, `commands.list` and `models.list` (the per-cwd caches live in `commands/`).
 * The handlers are plain functions over a `ReadSide` the wiring builds in `prepare`, so a test
 * (or the core's test harness) can call them without a channel. Results are content-bearing and
 * never logged here (AD-18).
 */
import { toTime } from "@agent-hub/contract";
import type { OpArgs, OpValue } from "@agent-hub/contract/provider/v2";
import { ProviderError } from "@agent-hub/contract/provider/v2";
import {
  BadConversationCursor,
  SessionNotFound,
  SubagentNotFound,
  TranscriptUnavailable,
} from "@agent-hub/core/internal/domain/conversation";
import type { TranscriptReader } from "@agent-hub/core/internal/domain/transcript";
import type { ProjectModelsService } from "./commands/models.ts";
import type { SessionCommandsService } from "./commands/service.ts";
import type { ClaudeConversation } from "./conversation.ts";
import { folderTrustOf } from "./folder-trust.ts";

/** What the read ops need; built by `createClaudePhases` once `prepare` has built the parts. */
export interface ReadSide {
  conversation: Pick<ClaudeConversation, "page" | "outline" | "subagentPage">;
  transcriptReader: TranscriptReader;
  /** The session has a live record: it is not listed as history. */
  isLive: (sessionId: string) => boolean;
  commands: Pick<SessionCommandsService, "get" | "getByCwd">;
  models: Pick<ProjectModelsService, "get">;
}

/** The handlers keyed by op name, ready for `defineProvider({ ops })`. */
export interface ReadOps {
  "conversation.page": (args: OpArgs<"conversation.page">) => Promise<OpValue<"conversation.page">>;
  "conversation.outline": (
    args: OpArgs<"conversation.outline">,
  ) => Promise<OpValue<"conversation.outline">>;
  "history.list": (args: OpArgs<"history.list">) => Promise<OpValue<"history.list">>;
  "commands.list": (args: OpArgs<"commands.list">) => Promise<OpValue<"commands.list">>;
  "models.list": (args: OpArgs<"models.list">) => Promise<OpValue<"models.list">>;
}

/** The domain's read failures as the plugin protocol's result codes. */
function asProviderError(error: unknown): unknown {
  if (error instanceof SessionNotFound) return new ProviderError("session_not_found");
  if (error instanceof TranscriptUnavailable) return new ProviderError("transcript_unavailable");
  if (error instanceof SubagentNotFound) return new ProviderError("subagent_not_found");
  if (error instanceof BadConversationCursor) return new ProviderError("bad_request");
  return error;
}

async function mapped<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw asProviderError(error);
  }
}

function encodeHistoryCursor(at: number, sessionId: string): string {
  return Buffer.from(JSON.stringify({ t: at, id: sessionId }), "utf8").toString("base64url");
}

function decodeHistoryCursor(cursor: string): { t: number; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
      t?: unknown;
      id?: unknown;
    };
    if (
      typeof parsed.t === "number" &&
      Number.isFinite(parsed.t) &&
      typeof parsed.id === "string"
    ) {
      return { t: parsed.t, id: parsed.id };
    }
  } catch {
    // fall through
  }
  throw new ProviderError("bad_request", "bad cursor");
}

/**
 * FB-95: a project-level list runs with the project's own settings (hooks, MCP servers) only
 * for a folder the user trusted: the core's own record (`trusted`) or Claude Code's (its profile).
 */
function fullListing(args: { projectRoot: string; trusted?: boolean | undefined }): boolean {
  return args.trusted === true || folderTrustOf(args.projectRoot) === "trusted";
}

/** `side` is resolved per call: it is null until `prepare` has built the parts. */
export function createReadOps(side: () => ReadSide | null): ReadOps {
  const ready = (): ReadSide => {
    const value = side();
    if (value === null) throw new ProviderError("internal", "not prepared");
    return value;
  };
  return {
    "conversation.page": (args) =>
      mapped(async () => {
        const { conversation } = ready();
        if (args.agentId !== undefined) {
          if (args.after !== undefined) throw new ProviderError("bad_request");
          return conversation.subagentPage(args.sessionId, args.agentId, {
            before: args.before ?? null,
            limit: args.limit,
          });
        }
        return conversation.page(args.sessionId, {
          before: args.before ?? null,
          limit: args.limit,
          ...(args.after === undefined ? {} : { after: args.after }),
        });
      }),
    "conversation.outline": (args) =>
      mapped(() => ready().conversation.outline(args.sessionId, args.q ?? null)),
    "history.list": async (args) => {
      const { transcriptReader, isLive } = ready();
      let entries: Awaited<ReturnType<TranscriptReader["listSessions"]>>;
      try {
        entries = await transcriptReader.listSessions(args.projectRoot);
      } catch {
        throw new ProviderError("internal", "history unavailable");
      }
      const listed = entries
        .filter((entry) => !isLive(entry.sessionId))
        .sort((a, b) => b.lastModified - a.lastModified || (a.sessionId < b.sessionId ? -1 : 1));
      const after = args.cursor === undefined ? null : decodeHistoryCursor(args.cursor);
      const rest = after
        ? listed.filter(
            (entry) =>
              entry.lastModified < after.t ||
              (entry.lastModified === after.t && entry.sessionId > after.id),
          )
        : listed;
      const page = rest.slice(0, args.limit);
      const last = page.at(-1);
      return {
        items: page.map((entry) => ({
          sessionId: entry.sessionId,
          cwd: entry.cwd ?? args.projectRoot,
          title: entry.customTitle ?? entry.summary,
          state: "asleep" as const,
          lastActivityAt: toTime(entry.lastModified),
          createdAt: entry.createdAt === null ? null : toTime(entry.createdAt),
          gitBranch: entry.gitBranch,
        })),
        nextCursor:
          rest.length > page.length && last
            ? encodeHistoryCursor(last.lastModified, last.sessionId)
            : null,
      };
    },
    "commands.list": async (args) => {
      const { commands } = ready();
      if ("sessionId" in args) {
        const found = await commands.get(args.sessionId);
        if (found === null) throw new ProviderError("session_not_found");
        return found;
      }
      return commands.getByCwd(args.projectRoot, {
        refresh: args.refresh === true,
        full: fullListing(args),
      });
    },
    "models.list": async (args) =>
      ready().models.get(args.projectRoot, {
        refresh: args.refresh === true,
        full: fullListing(args),
      }),
  };
}
