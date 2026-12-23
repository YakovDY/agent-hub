/**
 * FB-49 P5: the Claude plugin's read operations (AD-99): `conversation.page` (also a subagent
 * trace through `agentId`, and the live catch-up through `after`), `conversation.outline`,
 * `history.list`, `commands.list` and `models.list` (the per-cwd caches live in `commands/`).
 * The handlers are plain functions over a `ReadSide` the wiring builds in `prepare`, so a test
 * (or the core's test harness) can call them without a channel. Results are content-bearing and
 * never logged here (AD-18).
 */
import { isAbsoluteAnyOs, toTime } from "@agent-hub/contract";
import type { OpArgs, OpValue } from "@agent-hub/contract/provider/v2";
import { ProviderError } from "@agent-hub/contract/provider/v2";
import type { ProjectModelsService } from "./commands/models.ts";
import type { SessionCommandsService } from "./commands/service.ts";
import type { ClaudeConversation } from "./conversation.ts";
import { folderTrustOf } from "./folder-trust.ts";
import { listSessionsIn } from "./transcript/history.ts";
import type { TranscriptReader } from "./transcript/types.ts";

/** What the read ops need; built by `createClaudePhases` once `prepare` has built the parts. */
export interface ReadSide {
  conversation: Pick<ClaudeConversation, "page" | "outline" | "subagentPage">;
  transcriptReader: TranscriptReader;
  /** A title the plugin holds for the session and never reported with it (FB-94), or null. */
  heldTitle: (sessionId: string) => string | null;
  /** A history read succeeded or failed (drives `health.history`). */
  onHistory: (ok: boolean) => void;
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

/** One project's sessions, newest first. */
type Listing = Awaited<ReturnType<typeof listSessionsIn>>;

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
  /**
   * The list a paged read of one project goes on with: the hub follows the cursors at once, so
   * the directories are listed for the first page only. One per project root.
   */
  const listings = new Map<string, { dirs: string; listing: Listing }>();
  const ready = (): ReadSide => {
    const value = side();
    if (value === null) throw new ProviderError("internal", "not prepared");
    return value;
  };
  return {
    "conversation.page": async (args) => {
      const { conversation, heldTitle } = ready();
      const { sessionId, limit, at, hub } = args;
      const before = args.before ?? null;
      let page: OpValue<"conversation.page">;
      if (args.agentId !== undefined) {
        if (args.after !== undefined) throw new ProviderError("bad_request");
        page = await conversation.subagentPage(sessionId, args.agentId, { before, limit, at });
      } else {
        page = await conversation.page(sessionId, {
          before,
          limit,
          at,
          hub,
          ...(args.after === undefined ? {} : { after: args.after }),
        });
      }
      const held = heldTitle(sessionId);
      return held === null ? page : { ...page, heldTitle: held };
    },
    "conversation.outline": async (args) =>
      ready().conversation.outline(args.sessionId, args.q ?? null, {
        at: args.at,
        hub: args.hub,
      }),
    "history.list": async (args) => {
      const { transcriptReader, heldTitle, onHistory } = ready();
      const dirs = [args.projectRoot, ...(args.folders ?? [])];
      const key = JSON.stringify(dirs);
      const held = args.cursor === undefined ? undefined : listings.get(args.projectRoot);
      let listing = held?.dirs === key ? held.listing : undefined;
      if (listing === undefined) {
        try {
          // One transcript with a folder that is no absolute path must not refuse the whole page.
          listing = (await listSessionsIn(transcriptReader, dirs))
            .filter((entry) => isAbsoluteAnyOs(entry.cwd))
            .sort(
              (a, b) => b.lastModified - a.lastModified || (a.sessionId < b.sessionId ? -1 : 1),
            );
        } catch {
          onHistory(false);
          throw new ProviderError("internal", "history unavailable");
        }
        onHistory(true);
      }
      const after = args.cursor === undefined ? null : decodeHistoryCursor(args.cursor);
      const rest = after
        ? listing.filter(
            (entry) =>
              entry.lastModified < after.t ||
              (entry.lastModified === after.t && entry.sessionId > after.id),
          )
        : listing;
      const page = rest.slice(0, args.limit);
      const last = page.at(-1);
      const more = rest.length > page.length && last !== undefined;
      if (more) listings.set(args.projectRoot, { dirs: key, listing });
      else listings.delete(args.projectRoot);
      return {
        items: page.map((entry) => ({
          sessionId: entry.sessionId,
          cwd: entry.cwd,
          title: entry.customTitle ?? entry.summary,
          // A name the hub's own titles give way to: Claude's, else the one only held here.
          customTitle: entry.customTitle ?? heldTitle(entry.sessionId),
          state: "asleep" as const,
          lastActivityAt: toTime(entry.lastModified),
          createdAt: entry.createdAt === null ? null : toTime(entry.createdAt),
          gitBranch: entry.gitBranch,
        })),
        nextCursor: more ? encodeHistoryCursor(last.lastModified, last.sessionId) : null,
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
