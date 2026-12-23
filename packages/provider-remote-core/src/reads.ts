/**
 * The read ops of a machine (FB-83 R4): conversation, outline, history, commands, models, usage
 * and context, each asked of the other hub's API v1 when the core asks, and kept nowhere. Times
 * come in this computer's clock and ids of sessions as this hub writes them. A project is named
 * to the other hub by the id it has there, found by its root in the mirror.
 */
import {
  Artifact,
  CORE_BYTES_FEATURE,
  ContextCategory,
  ConversationItem,
  ConversationOutline,
  ConversationPage,
  ErrorCodes,
  isWindowsDrivePath,
  ProjectHistory,
  ProjectModels,
  SessionCommands,
  SessionHistoryItem,
  UsageSnapshot,
} from "@agent-hub/contract";
import {
  type OpArgs,
  type OpValue,
  PROVIDER_V2_LIMITS,
  type ProviderContext,
  ProviderError,
} from "@agent-hub/contract/provider/v2";
import { assertFilesThere } from "./bytes.ts";
import { fetchThere, isOnline, newCommandId, refusedThere, sendThere } from "./call.ts";
import { ownSessionId, remoteSessionId } from "./forward.ts";
import type { RemoteLink } from "./link.ts";
import { shiftTimes, tolerantParse } from "./parse.ts";
import { notSent, refusal } from "./send.ts";

/** Below the core's op limits, so the plugin answers with its own error and not a timeout. */
const READ_MS = 9000;
const LIST_MS = 20_000;
const USAGE_MS = 12_000;
const CONTEXT_MS = 4000;
/** The longest cursor the core wraps once more. */
const CURSOR_MAX = 1024;
/** Heads remembered for the next subscription; the oldest goes first. */
const MAX_HEADS = 500;
/** An op's answer may be 8 MiB; the list is cut before that. */
const ARTIFACT_LIST_BYTES = 6 * 1024 * 1024;

type Raw = Record<string, unknown>;

const record = (value: unknown): Raw =>
  typeof value === "object" && value !== null ? (value as Raw) : {};

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

const enc = encodeURIComponent;

function query(params: Record<string, string | number | undefined>): string {
  const pairs = Object.entries(params).flatMap(([name, value]) =>
    value === undefined ? [] : [`${name}=${enc(String(value))}`],
  );
  return pairs.length === 0 ? "" : `?${pairs.join("&")}`;
}

export function sessionPath(sessionId: string): string {
  return `/api/v1/sessions/${enc(remoteSessionId(sessionId))}`;
}

/** `relativeCwd` of the other computer joined to its root, in the root's own spelling. */
export function joinForeign(root: string, relative: string): string {
  const parts = relative.split(/[\\/]+/).filter((part) => part !== "");
  if (parts.length === 0) return root;
  const separator = isWindowsDrivePath(root) ? "\\" : "/";
  return `${root.replace(/[\\/]+$/, "")}${separator}${parts.join(separator)}`;
}

/** The time of an item is `at`, which the general shift of `*At` keys does not move. */
function atHere<T extends { at?: string | null }>(value: T, offsetMs: number): T {
  if (offsetMs === 0 || typeof value.at !== "string") return value;
  const at = Date.parse(value.at) - offsetMs;
  return Number.isNaN(at) ? value : { ...value, at: new Date(at).toISOString() };
}

export interface Reads {
  page(args: OpArgs<"conversation.page">): Promise<OpValue<"conversation.page">>;
  outline(args: OpArgs<"conversation.outline">): Promise<OpValue<"conversation.outline">>;
  history(args: OpArgs<"history.list">): Promise<OpValue<"history.list">>;
  commands(args: OpArgs<"commands.list">): Promise<OpValue<"commands.list">>;
  models(args: OpArgs<"models.list">): Promise<OpValue<"models.list">>;
  usage(): Promise<OpValue<"usage.refresh">>;
  artifacts(args: OpArgs<"artifacts.list">): Promise<OpValue<"artifacts.list">>;
  context(args: OpArgs<"session.contextDetail">): Promise<OpValue<"session.contextDetail">>;
  /** The head of the last page read, for a subscription that starts where the reader is. */
  headOf(sessionId: string): string | null;
  stop(): void;
}

/** The other hub's own project of this root (depth one: never one it got from elsewhere). */
export function projectThere(link: RemoteLink, root: string): string | null {
  for (const project of link.state?.projects.values() ?? []) {
    if (project.provider === undefined && project.rootPath === root) return project.projectId;
  }
  return null;
}

export function createReads(link: RemoteLink, ctx: ProviderContext): Reads {
  const heads = new Map<string, string>();

  const projectOf = (root: string) => projectThere(link, root);

  /**
   * FB-83 R7: which agent's lists to read there: the one named, else the one of the session, as
   * the mirror holds it or as its id says. Undefined: that hub's own default.
   */
  const agentFor = (args: { agent?: string | undefined; sessionId?: string | undefined }) => {
    if (args.agent !== undefined) return args.agent;
    if (args.sessionId === undefined) {
      // That hub reads Claude's by itself; without a Claude there it would answer with nothing.
      const agents = [...(link.state?.providers.values() ?? [])].filter(
        (info) => info.machine === undefined,
      );
      return agents.some((info) => info.id === "claude") ? undefined : agents[0]?.id;
    }
    const id = remoteSessionId(args.sessionId);
    const colon = id.indexOf(":");
    return link.state?.sessions.get(id)?.provider ?? (colon < 0 ? undefined : id.slice(0, colon));
  };

  /** An agent there that is known to have no such list is not asked: it would refuse. */
  const has = (agent: string | undefined, what: "commands" | "models"): boolean => {
    const info = agent === undefined ? undefined : link.state?.providers.get(agent);
    return info === undefined || Boolean(info.capabilities[what]);
  };

  /** Claude's usage there, else of the first agent there that reports one. */
  const usageProvider = (): string | null => {
    const with_ = [...(link.state?.providers.values() ?? [])].filter(
      (info) => info.capabilities.usage === true,
    );
    return (with_.find((info) => info.id === "claude") ?? with_[0])?.id ?? null;
  };

  const shifted = <T>(value: T): T => shiftTimes(value, link.clockOffsetMs);

  const emitUsage = (usage: unknown): void => {
    const parsed = tolerantParse(UsageSnapshot, usage);
    if (parsed !== null) ctx.emit("usage.updated", parsed);
  };

  /** What the other hub has cached, once the link is up: the battery does not wait 5 minutes. */
  const readCached = async (): Promise<void> => {
    const provider = usageProvider();
    if (provider === null) return;
    const response = await sendThere(link, `/api/v1/providers/${enc(provider)}/usage`, {
      interactive: false,
    });
    if (response.status === 200) emitUsage(shifted(response.body));
  };

  const stopStatus = link.onStatus((status) => {
    if (status.link === "online") void readCached().catch(() => {});
  });
  const stopChanges = link.onChange((change) => {
    if (change.kind !== "event" || change.type !== "provider.usage") return;
    const data = change.data as { provider: string; usage: unknown };
    // The mirror shifted its times already.
    if (data.provider === usageProvider()) emitUsage(data.usage);
  });

  return {
    async page(args) {
      const base = sessionPath(args.sessionId);
      const path =
        args.agentId === undefined
          ? `${base}/conversation`
          : `${base}/subagents/${enc(args.agentId)}/conversation`;
      const body = record(
        await fetchThere(
          link,
          `${path}${query({ limit: args.limit, before: args.before, after: args.after })}`,
          { timeoutMs: READ_MS },
        ),
      );
      if (!Array.isArray(body.items)) throw new ProviderError("internal", "bad_answer");
      const offset = link.clockOffsetMs;
      // Without the way of the bytes a thumbnail would be asked for and not come.
      const previews = link.features.includes(CORE_BYTES_FEATURE);
      const items = body.items.flatMap((raw) => {
        const item = tolerantParse(ConversationItem, raw);
        if (item === null) return [];
        const here = atHere(shiftTimes(item, offset), offset);
        return here.attachments && !previews
          ? [{ ...here, attachments: here.attachments.map((a) => ({ ...a, preview: false })) }]
          : [here];
      });
      const headItemId = text(body.headItemId);
      const cursor = text(body.olderCursor);
      const startsAt = text(body.historyStartsAt);
      const historyStartsAt =
        startsAt !== null && ConversationPage.shape.historyStartsAt.safeParse(startsAt).success
          ? shiftTimes({ historyStartsAt: startsAt }, offset).historyStartsAt
          : null;
      if (args.agentId === undefined && args.before === undefined && headItemId !== null) {
        heads.delete(args.sessionId);
        heads.set(args.sessionId, headItemId);
        if (heads.size > MAX_HEADS) heads.delete(heads.keys().next().value as string);
      }
      return {
        sessionId: args.sessionId,
        agentId: args.agentId ?? null,
        items,
        olderCursor: cursor !== null && cursor.length <= CURSOR_MAX ? cursor : null,
        headItemId,
        live: body.live === true,
        truncated: body.truncated === true,
        ...(historyStartsAt === null ? {} : { historyStartsAt }),
        ...(typeof body.reset === "boolean" ? { reset: body.reset } : {}),
      };
    },

    async outline(args) {
      const body = await fetchThere(
        link,
        `${sessionPath(args.sessionId)}/conversation/outline${query({ q: args.q })}`,
        { timeoutMs: READ_MS },
      );
      const parsed = tolerantParse(ConversationOutline, body);
      if (parsed === null) throw new ProviderError("internal", "bad_answer");
      const offset = link.clockOffsetMs;
      return {
        sessionId: args.sessionId,
        entries: parsed.entries.map((entry) => atHere(entry, offset)),
        more: parsed.more,
      };
    },

    async artifacts(args) {
      assertFilesThere(link);
      if (!isOnline(link)) throw notSent();
      const response = await sendThere(link, `${sessionPath(args.sessionId)}/artifacts`, {
        timeoutMs: READ_MS,
      });
      if (response.status === 404) {
        throw refusal(404, ErrorCodes.sessionNotFound, "Unknown session.");
      }
      if (response.status !== 200) throw refusedThere(response);
      const listed = record(response.body).items;
      if (!Array.isArray(listed)) throw new ProviderError("internal", "bad_answer");
      const items: Artifact[] = [];
      let bytes = 0;
      for (const raw of listed) {
        const item = tolerantParse(Artifact, raw);
        if (item === null) continue;
        const here = { ...shifted(item), sessionId: args.sessionId };
        bytes += Buffer.byteLength(JSON.stringify(here)) + 1;
        if (items.length >= PROVIDER_V2_LIMITS.artifactItems || bytes > ARTIFACT_LIST_BYTES) break;
        items.push(here);
      }
      return { items };
    },

    async history(args) {
      const empty = { items: [], nextCursor: null };
      if (!link.state) throw new ProviderError("busy", "machine_offline");
      const projectId = projectOf(args.projectRoot);
      if (projectId === null) return empty;
      const body = record(
        await fetchThere(
          link,
          `/api/v1/projects/${enc(projectId)}/history${query({ limit: args.limit, cursor: args.cursor })}`,
          { timeoutMs: READ_MS },
        ),
      );
      if (!Array.isArray(body.items)) throw new ProviderError("internal", "bad_answer");
      const items = body.items.flatMap((raw) => {
        const item = tolerantParse(SessionHistoryItem, raw);
        const sessionId = item === null ? null : ownSessionId(item.sessionId);
        // A removed session that still works there is not a session of the past.
        if (item === null || sessionId === null || item.live === true) return [];
        const here = shifted(item);
        return [
          {
            sessionId,
            cwd: joinForeign(args.projectRoot, here.relativeCwd),
            title: here.title,
            state: here.state,
            lastActivityAt: here.lastActivityAt,
            createdAt: here.createdAt,
            gitBranch: here.gitBranch,
          },
        ];
      });
      const next = ProjectHistory.shape.nextCursor.safeParse(body.nextCursor);
      return { items, nextCursor: next.success ? next.data : null };
    },

    async commands(args) {
      const none = { source: "none" as const, fetchedAt: null, commands: [] };
      let path: string;
      if ("sessionId" in args) {
        path = `${sessionPath(args.sessionId)}/commands`;
      } else {
        const projectId = projectOf(args.projectRoot);
        const provider = agentFor({ agent: args.agent, sessionId: args.forSessionId });
        if (projectId === null || !has(provider, "commands")) return none;
        // Whether that folder is trusted is for that computer to say, never for this one.
        path = `/api/v1/projects/${enc(projectId)}/commands${query({ refresh: args.refresh ? 1 : undefined, provider })}`;
      }
      const parsed = tolerantParse(
        SessionCommands,
        await fetchThere(link, path, { timeoutMs: LIST_MS }),
      );
      if (parsed === null) throw new ProviderError("internal", "bad_answer");
      return shifted(parsed);
    },

    async models(args) {
      const projectId = projectOf(args.projectRoot);
      const provider = agentFor(args);
      if (projectId === null || !has(provider, "models")) {
        return { source: "none", fetchedAt: null, models: [], defaultEffort: null };
      }
      const parsed = tolerantParse(
        ProjectModels,
        await fetchThere(
          link,
          `/api/v1/projects/${enc(projectId)}/models${query({ refresh: args.refresh ? 1 : undefined, provider })}`,
          { timeoutMs: LIST_MS },
        ),
      );
      if (parsed === null) throw new ProviderError("internal", "bad_answer");
      return shifted(parsed);
    },

    async usage() {
      const provider = usageProvider();
      if (provider === null) return null;
      const response = await sendThere(link, "/api/v1/commands/providers.refreshUsage", {
        method: "POST",
        body: { commandId: newCommandId(), provider },
        timeoutMs: USAGE_MS,
      });
      if (response.status !== 200) throw refusedThere(response);
      const usage = record(record(response.body).result).usage;
      const parsed = tolerantParse(UsageSnapshot, usage);
      return parsed === null ? null : shifted(parsed);
    },

    async context(args) {
      const response = await sendThere(link, `${sessionPath(args.sessionId)}/context`, {
        timeoutMs: CONTEXT_MS,
      });
      // No breakdown there for this session.
      if (response.status === 404 || response.status === 422) return null;
      if (response.status !== 200) throw refusedThere(response);
      const categories = record(response.body).categories;
      if (!Array.isArray(categories)) throw new ProviderError("internal", "bad_answer");
      return {
        categories: categories.flatMap((raw) => {
          const parsed = tolerantParse(ContextCategory, raw);
          return parsed === null ? [] : [parsed];
        }),
      };
    },

    headOf: (sessionId) => heads.get(sessionId) ?? null,

    stop() {
      stopStatus();
      stopChanges();
      heads.clear();
    },
  };
}
