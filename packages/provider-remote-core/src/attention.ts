/**
 * The open requests of a machine (FB-83 R4). They come `onDemand`: the key is the request's id
 * there, the `rev` that id with the time it opened there, so a `rev` never names other content,
 * also after a restart of this plugin. The content is read for one read or answer and kept
 * nowhere. An answer goes on as the other hub's command and is never queued; its command id is
 * made of the request and the answer, so a repeat after an unknown outcome is the same command.
 *
 * While the machine cannot be reached its requests stay, not answerable (`machine_offline`); on
 * its return each is answerable again, or resolved as that computer says.
 */
import { createHash } from "node:crypto";
import { Attention, type AttentionSummary, type MachineLink } from "@agent-hub/contract";
import {
  type OpArgs,
  type OpValue,
  type ProviderContext,
  ProviderError,
} from "@agent-hub/contract/provider/v2";
import { commandIdOf, isOnline, offline, sendThere } from "./call.ts";
import { type ForwardHandle, ownSessionId } from "./forward.ts";
import { errorCodeOf, type HttpResponse, LinkError } from "./http.ts";
import type { RemoteLink } from "./link.ts";
import { tolerantParse } from "./parse.ts";

export const CODE_OFFLINE = "machine_offline";
/** Links over which nothing is answered; `connecting` is a short loss and changes nothing. */
const AWAY: ReadonlySet<MachineLink> = new Set([
  "offline",
  "unpaired",
  "outdated",
  "main_outdated",
]);
/** Below the core's op limits. */
const DETAIL_MS = 8000;
const ANSWER_MS = 8000;
/** A request whose end could not be read is asked again after this. */
export const RECHECK_MS = 5000;

/** Where a request is answered when not through this hub: a code of the manifest's texts. */
export const ANSWER_THERE = ["phpstorm", "terminal", "background", "host"] as const;

export function revOf(id: string, openedAtThere: number): string {
  return `${id}:${openedAtThere}`;
}

interface Held {
  sessionId: string;
  rev: string;
  answerable: boolean;
  code: string | null;
}

type ResolvedThere = "elsewhere" | "gone";

const cut = (value: string, max: number): string =>
  value.length > max ? value.slice(0, max) : value;

/** The other hub's detail within the bounds of the plugin protocol. */
export function detailOfThere(
  detail: NonNullable<Attention["detail"]>,
): Extract<OpValue<"attention.detail">, { detail: unknown }>["detail"] {
  return {
    inputText: detail.inputText,
    cut: detail.cut,
    title: detail.title === null ? null : cut(detail.title, 1000),
    description: detail.description === null ? null : cut(detail.description, 4000),
    suggestions: detail.suggestions.slice(0, 20).map((s) => ({
      suggestionId: s.suggestionId,
      label: cut(s.label, 300),
      scope: s.scope,
      subject: s.subject === null ? null : cut(s.subject, 1000),
    })),
    // A question and its options are answered by their exact text, so they are never cut here.
    questions: detail.questions.slice(0, 10),
  };
}

export interface MachineAttention {
  detail(args: OpArgs<"attention.detail">): Promise<OpValue<"attention.detail">>;
  answer(args: OpArgs<"attention.answer">): Promise<OpValue<"attention.answer">>;
  stop(): void;
}

export function createAttention(
  link: RemoteLink,
  ctx: ProviderContext,
  sessions: Pick<ForwardHandle, "delivered" | "onLive">,
): MachineAttention {
  /** What the core holds, by key, as last told. */
  const held = new Map<string, Held>();
  /** Requests answered from here (by `rev`), until the mirror forgets them: never sent again. */
  const settled = new Map<string, string>();
  /** Definite refusals per answer, so that the next try of it is a new command there. */
  const attempts = new Map<string, number>();
  const checking = new Set<string>();
  let recheck: NodeJS.Timeout | null = null;
  let stopped = false;

  /** The time the request opened by the other computer's clock. */
  const openedThere = (summary: AttentionSummary): number =>
    Date.parse(summary.openedAt) + link.clockOffsetMs;

  const current = (key: string): AttentionSummary | undefined => link.state?.attention.get(key);

  const emitResolved = (key: string, by: ResolvedThere): void => {
    held.delete(key);
    ctx.emit("attention.resolved", { key, by });
  };

  /** Tells the core of one request of the mirror: new, or changed in how it can be answered. */
  const show = (summary: AttentionSummary): void => {
    const sessionId = ownSessionId(summary.sessionId);
    if (sessionId === null || !sessions.delivered(sessionId)) return;
    const rev = revOf(summary.id, openedThere(summary));
    if (settled.get(summary.id) === rev) return;
    const answerable = summary.answerable;
    const code =
      !answerable && ANSWER_THERE.some((where) => where === summary.answerAt)
        ? `there.${summary.answerAt}`
        : null;
    const before = held.get(summary.id);
    held.set(summary.id, { sessionId, rev, answerable, code });
    if (before === undefined || before.rev !== rev) {
      ctx.emit("attention.open", {
        key: summary.id,
        sessionId,
        ...(summary.agentId ? { agentId: cut(summary.agentId, 200) } : {}),
        kind: summary.kind,
        toolName: cut(summary.toolName, 256) || "?",
        ...(summary.toolUseId ? { toolUseId: cut(summary.toolUseId, 200) } : {}),
        answerable,
        answerAtCode: code,
        rev,
        onDemand: true,
      });
    } else if (before.answerable !== answerable || before.code !== code) {
      ctx.emit("attention.update", { key: summary.id, answerable, answerAtCode: code });
    }
  };

  /** A request that left the mirror without saying how: the other hub is asked. */
  const check = async (key: string): Promise<void> => {
    if (checking.has(key)) return;
    checking.add(key);
    try {
      const response = await sendThere(link, `/api/v1/attention/${encodeURIComponent(key)}`, {
        interactive: false,
      });
      if (!held.has(key) || current(key) !== undefined) return;
      if (response.status === 404) emitResolved(key, "gone");
      else if (response.status === 200) {
        const state = (response.body as { summary?: { state?: unknown } } | null)?.summary?.state;
        if (state === "open") return;
        emitResolved(key, state === "gone" ? "gone" : "elsewhere");
      } else later();
    } catch {
      later();
    } finally {
      checking.delete(key);
    }
  };

  const later = (): void => {
    if (recheck || stopped) return;
    recheck = setTimeout(() => {
      recheck = null;
      look();
    }, RECHECK_MS);
    recheck.unref();
  };

  const look = (): void => {
    if (!isOnline(link) || !link.state) return;
    for (const summary of link.state.attention.values()) show(summary);
    for (const key of [...held.keys()]) {
      if (!link.state.attention.has(key)) void check(key);
    }
    for (const key of [...settled.keys()]) {
      if (!link.state.attention.has(key)) settled.delete(key);
    }
  };

  /** Nothing can be answered now; the requests stay until the computer says what became of them. */
  const block = (): void => {
    for (const [key, one] of held) {
      if (one.code === CODE_OFFLINE) continue;
      one.answerable = false;
      one.code = CODE_OFFLINE;
      ctx.emit("attention.update", { key, answerable: false, answerAtCode: CODE_OFFLINE });
    }
  };

  const stopStatus = link.onStatus((status) => {
    if (status.link === "online") look();
    else if (AWAY.has(status.link)) block();
  });
  const stopChanges = link.onChange((change) => {
    if (change.kind === "snapshot") {
      look();
      return;
    }
    if (!change.type.startsWith("attention.")) return;
    const { attention } = change.data as { attention: AttentionSummary };
    if (change.type === "attention.resolved") {
      attempts.clear();
      settled.delete(attention.id);
      if (held.has(attention.id)) {
        emitResolved(attention.id, attention.state === "gone" ? "gone" : "elsewhere");
      }
    } else if (isOnline(link)) show(attention);
  });
  const stopLive = sessions.onLive((ids) => {
    if (!isOnline(link)) return;
    const fresh = new Set(ids);
    // The core may have ended or never taken them: open them again, whole. They stay held, so
    // one that was resolved meanwhile is still asked about.
    for (const one of held.values()) if (fresh.has(one.sessionId)) one.rev = "";
    look();
  });

  const settle = (key: string, rev: string): void => {
    settled.set(key, rev);
    held.delete(key);
  };

  return {
    async detail(args) {
      if (!isOnline(link)) throw offline();
      const summary = current(args.key);
      if (!summary || revOf(summary.id, openedThere(summary)) !== args.rev) return { gone: true };
      const response = await sendThere(link, `/api/v1/attention/${encodeURIComponent(args.key)}`, {
        timeoutMs: DETAIL_MS,
      });
      if (response.status === 404) return { gone: true };
      if (response.status !== 200) throw new ProviderError("internal", "detail_failed");
      const found = tolerantParse(Attention, response.body);
      if (found === null) throw new ProviderError("internal", "bad_answer");
      // The other hub's own times, not shifted: this is the `rev` as it was made.
      if (
        found.summary.state !== "open" ||
        found.detail === null ||
        revOf(found.summary.id, Date.parse(found.summary.openedAt)) !== args.rev
      ) {
        return { gone: true };
      }
      return { detail: detailOfThere(found.detail) };
    },

    async answer(args) {
      if (!isOnline(link)) return { failed: { why: CODE_OFFLINE } };
      const summary = current(args.key);
      if (!summary) return { gone: { code: "resolved_there", resolvedBy: "elsewhere" } };
      const rev = revOf(summary.id, openedThere(summary));
      if (rev !== args.rev) throw new ProviderError("bad_request", "stale_rev");
      const answer = {
        behavior: args.behavior,
        ...(args.message === undefined ? {} : { message: args.message }),
        ...(args.answers === undefined ? {} : { answers: args.answers }),
        ...(args.suggestionId === undefined ? {} : { suggestionId: args.suggestionId }),
      };
      const same = createHash("sha256")
        .update(JSON.stringify([rev, answer, Object.entries(args.answers ?? {}).sort()]))
        .digest("hex");
      const attempt = attempts.get(same) ?? 0;
      const commandId = commandIdOf(createHash("sha256").update(`${same}:${attempt}`).digest());

      let response: HttpResponse;
      try {
        response = await link.request("/api/v1/commands/attention.answer", {
          method: "POST",
          body: { commandId, attentionId: args.key, ...answer },
          timeoutMs: ANSWER_MS,
        });
      } catch (error) {
        if (!(error instanceof LinkError)) throw error;
        // It may have arrived: the request stays until that computer says what happened.
        return { failed: { why: "unknown_outcome" } };
      }
      if (response.status === 200) {
        settle(args.key, rev);
        return {};
      }
      const body = response.body as {
        error?: { code?: unknown; details?: Record<string, unknown> };
      } | null;
      // Not the hub's own words (a tunnel's page, say): nobody knows whether it arrived.
      if (typeof body?.error?.code !== "string") return { failed: { why: "unknown_outcome" } };
      const code = errorCodeOf(response);
      const details = body.error.details;
      if (code === "already_resolved" || code === "attention_not_found") {
        settle(args.key, rev);
        const state = details?.state;
        // Said first: the core then keeps "answered elsewhere" and not merely "gone".
        if (state === "answered_elsewhere" || state === "answered_in_hub") {
          ctx.emit("attention.resolved", { key: args.key, by: "elsewhere" });
        }
        const by = details?.resolvedBy;
        return {
          gone: {
            code,
            resolvedBy:
              by === "session_end" || by === "interrupt" || by === "reconcile" ? by : "elsewhere",
          },
        };
      }
      attempts.set(same, attempt + 1);
      if (response.status === 400 || response.status === 422) {
        const answerAt = details?.answerAt;
        throw new ProviderError("refused", code, {
          details: {
            status: response.status,
            code,
            message: "The other computer refused the answer.",
            ...(typeof answerAt === "string" ? { details: { answerAt: cut(answerAt, 64) } } : {}),
          },
        });
      }
      return { failed: { why: cut(code, 64) } };
    },

    stop() {
      stopped = true;
      stopStatus();
      stopChanges();
      stopLive();
      if (recheck) clearTimeout(recheck);
      recheck = null;
      held.clear();
      settled.clear();
      attempts.clear();
    },
  };
}
