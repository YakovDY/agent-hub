/**
 * FB-49 P12: the generic attention producer of a provider plugin that has none of its own
 * in-process. It turns the v2 events `attention.open`, `attention.update` and
 * `attention.resolved` into calls of the request store (`AttentionRequests.connect` gives it a
 * port bound to its provider) and vets the answers the store is about to deliver through the
 * plugin's `attention.answer` op.
 *
 * Rules (the plan's I/O matrix):
 * - a request needs a session the roster holds under this provider that is live and in the roster;
 * - the same key with the same content and session while open only refreshes its answerability;
 *   the same key with other content or another session ends the old request `gone` and opens a
 *   new one (nobody approves what they did not see);
 * - a resolved row of the same request (same content, by key or else by tool call) opens
 *   again under its own id;
 * - at most `MAX_OPEN` open requests per plugin;
 * - the content (detail) lives in the store's memory and the store's detail column only while
 *   open; this class keeps no content of its own, only the plugin's `answerAtCode` per key;
 * - an `onDemand` request (FB-83) carries no content: its identity is session, agent, kind, tool,
 *   key and `rev`, and the store asks for the detail when it needs it.
 *
 * Logs carry the provider id, the event name and a code, never keys, ids of unknown sessions or
 * content.
 */
import { createHash } from "node:crypto";
import {
  ATTENTION_INPUT_TEXT_BYTES,
  type AttentionDetail,
  type AttentionSuggestion,
  ErrorCodes,
} from "@agent-hub/contract";
import type { EventData, PluginAttentionDetail } from "@agent-hub/contract/provider/v2";
import type { AttentionRow } from "../../store/attention.ts";
import type { Roster } from "../roster.ts";
import {
  type AnswerAt,
  type AnswerInput,
  type AnswerOutcome,
  type AttentionPort,
  type AttentionProducer,
  type AttentionRequests,
  failure,
  type Held,
} from "./requests.ts";

/** Open requests one plugin may hold at once. */
export const MAX_OPEN_REQUESTS = 100;

const SCOPES: ReadonlySet<string> = new Set(["edits", "rules", "dirs", "mode", "other"]);

/** Reports a dropped event: one log line per provider, event and code (the caller dedupes). */
export type DropReport = (ev: string, code: string) => void;

export interface PluginAttentionOptions {
  provider: string;
  requests: Pick<AttentionRequests, "connect">;
  roster: Pick<Roster, "entry" | "isInRoster">;
  drop: DropReport;
  now?: () => number;
}

/** `text` cut to `maxBytes` UTF-8 bytes on a character boundary. */
export function cutUtf8(text: string, maxBytes: number): { text: string; cut: boolean } {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= maxBytes) return { text, cut: false };
  const decoded = new TextDecoder("utf-8").decode(bytes.subarray(0, maxBytes));
  // A character cut in the middle decodes to a replacement character at the end.
  const clean = decoded.endsWith("\uFFFD") ? decoded.slice(0, -1) : decoded;
  return { text: clean, cut: true };
}

type OpenData = EventData<"attention.open">;

/** A plugin's content as the store shows it: the text cut to the limit, an unknown scope `other`. */
export function detailOf(detail: PluginAttentionDetail): AttentionDetail {
  const input = cutUtf8(detail.inputText, ATTENTION_INPUT_TEXT_BYTES);
  const suggestions: AttentionSuggestion[] = detail.suggestions.map((s) => ({
    suggestionId: s.suggestionId,
    label: s.label,
    scope: (SCOPES.has(s.scope) ? s.scope : "other") as AttentionSuggestion["scope"],
    subject: s.subject,
  }));
  return {
    title: detail.title ?? null,
    description: detail.description ?? null,
    inputText: input.text,
    cut: input.cut || detail.cut === true,
    questions: detail.questions,
    suggestions,
  };
}

/**
 * SHA-256 over what the user is asked to approve: session, agent, kind, tool and detail, and the
 * plugin's `rev` when it sends one (a request without a `rev` hashes as before P13). Without the
 * detail the key counts too: a `rev` tells contents apart only under its own key.
 */
export function contentHash(sessionId: string, data: OpenData): string {
  const { detail } = data;
  return createHash("sha256")
    .update(
      JSON.stringify([
        sessionId,
        data.agentId ?? null,
        data.kind,
        data.toolName,
        ...(detail === undefined
          ? ["onDemand", data.key]
          : [
              detail.inputText,
              detail.suggestions.map((s) => [s.suggestionId, s.label, s.scope, s.subject]),
              detail.questions.map((q) => [
                q.question,
                q.header,
                q.multiSelect,
                q.options.map((o) => [o.label, o.description]),
              ]),
              // Only when sent: a request without them hashes as it did before.
              ...(detail.title || detail.description || detail.cut
                ? [[detail.title ?? null, detail.description ?? null, detail.cut === true]]
                : []),
            ]),
        ...(data.rev === undefined ? [] : [data.rev]),
      ]),
      "utf8",
    )
    .digest("hex");
}

export class PluginAttention implements AttentionProducer {
  readonly provider: string;
  private readonly options: PluginAttentionOptions;
  private readonly port: AttentionPort;
  /** The plugin's `answerAtCode` per open request key. */
  private readonly codes = new Map<string, string>();
  /** The plugin's `rev` per open request key (kept as long as the request is open). */
  private readonly revs = new Map<string, string>();

  constructor(options: PluginAttentionOptions) {
    this.options = options;
    this.provider = options.provider;
    this.port = options.requests.connect(this);
  }

  // --- AttentionProducer -----------------------------------------------------------------

  deliveryFailed(): void {
    // The store logged it; the request stays open and the plugin keeps the truth.
  }

  answerAt(): AnswerAt {
    return "host";
  }

  answerAtCode(row: AttentionRow): string | null {
    const key = row.hostRequestId;
    return key === null ? null : (this.codes.get(key) ?? null);
  }

  revOf(row: AttentionRow): string | null {
    const key = row.hostRequestId;
    return key === null ? null : (this.revs.get(key) ?? null);
  }

  released(key: string, _why: "resolved" | "forgotten", row: AttentionRow): void {
    // A claimed request that was replaced under the same key releases late: keep the new code.
    const live = this.port.row(key);
    if (live === undefined || live.id === row.id) {
      this.codes.delete(key);
      this.revs.delete(key);
    }
  }

  projectForgotten(): void {}

  settle(): Held | null {
    return null;
  }

  reconciled(): void {}

  /** An unknown suggestion is refused before anything is delivered; the request stays open. */
  vet(
    _row: AttentionRow,
    detail: AttentionDetail,
    input: AnswerInput,
  ): Extract<AnswerOutcome, { ok: false }> | null {
    if (input.suggestionId === undefined) return null;
    if (detail.suggestions.some((s) => s.suggestionId === input.suggestionId)) return null;
    return failure(400, ErrorCodes.badRequest, "Unknown suggestion.") as Extract<
      AnswerOutcome,
      { ok: false }
    >;
  }

  // --- events ----------------------------------------------------------------------------

  /** `attention.open`; `sessionId` is the core's id. */
  open(sessionId: string, data: OpenData): void {
    const now = (this.options.now ?? Date.now)();
    const entry = this.options.roster.entry(sessionId);
    if (
      entry === undefined ||
      entry.record.provider !== this.provider ||
      !entry.record.live ||
      !this.options.roster.isInRoster(sessionId, now)
    ) {
      this.options.drop("attention.open", "session_unknown");
      return;
    }
    const sha = contentHash(sessionId, data);
    const channel = data.answerable ? "host" : "none";
    const current = this.port.row(data.key);
    if (current !== undefined) {
      if (current.sessionId === sessionId && current.inputSha256 === sha) {
        this.port.reaffirm(data.key);
        this.refresh(data.key, data.answerable, data.answerAtCode);
        return;
      }
      // Other content or another session under the same key: the old request ends, a new opens.
      this.port.resolve(data.key, { state: "gone", resolvedBy: "interrupt" });
    }
    if (current === undefined && this.port.keys().length >= MAX_OPEN_REQUESTS) {
      this.options.drop("attention.open", "too_many");
      return;
    }
    const reopen = this.port.reopenCandidate(sessionId, data.key, sha, data.toolUseId ?? null);
    if (data.answerAtCode !== undefined && data.answerAtCode !== null) {
      this.codes.set(data.key, data.answerAtCode);
    } else this.codes.delete(data.key);
    if (data.rev !== undefined) this.revs.set(data.key, data.rev);
    else this.revs.delete(data.key);
    this.port.open({
      key: data.key,
      ...(reopen ? { reopenId: reopen.id } : {}),
      sessionId,
      projectId: entry.record.projectId,
      agentId: data.agentId ?? null,
      kind: data.kind,
      toolName: data.toolName,
      toolUseId: data.toolUseId ?? null,
      channel,
      match: { promptId: null, inputSha256: sha, hostRequestId: data.key },
      detail: data.detail === undefined ? null : detailOf(data.detail),
      stored: data.detail === undefined ? null : { input: {}, suggestions: null },
      source: this.provider,
      logFields: { provider: this.provider },
    });
  }

  /** `attention.update`: answerability and the answer-at code of an open request. */
  update(data: EventData<"attention.update">): void {
    if (this.port.row(data.key) === undefined) {
      this.options.drop("attention.update", "request_unknown");
      return;
    }
    this.refresh(data.key, data.answerable, data.answerAtCode);
  }

  /** `attention.resolved`: answered elsewhere, or gone with its session. */
  resolved(data: EventData<"attention.resolved">): void {
    if (this.port.row(data.key) === undefined) return;
    this.port.resolve(
      data.key,
      data.by === "elsewhere"
        ? { state: "answered_elsewhere", resolvedBy: "elsewhere" }
        : { state: "gone", resolvedBy: "interrupt" },
    );
  }

  private refresh(
    key: string,
    answerable: boolean | undefined,
    code: string | null | undefined,
  ): void {
    const row = this.port.row(key);
    if (row === undefined) return;
    let changed = false;
    if (code !== undefined) {
      const before = this.codes.get(key) ?? null;
      if (before !== code) {
        if (code === null) this.codes.delete(key);
        else this.codes.set(key, code);
        changed = true;
      }
    }
    if (answerable !== undefined) {
      const channel = answerable ? "host" : "none";
      if (channel !== row.channel) {
        // The store publishes `attention.updated` itself.
        this.port.setChannel(key, channel);
        return;
      }
    }
    if (changed && row.channel === "none") this.port.refresh(key);
  }

  // --- the end of a session, a plugin or a capability ------------------------------------

  /** The session is not live any more (asleep, ended, forgotten): its requests end `gone`. */
  sessionGone(sessionId: string): void {
    for (const key of this.port.ofSession(sessionId)) {
      this.port.resolve(key, { state: "gone", resolvedBy: "session_end" });
    }
  }

  /** The plugin withdrew a kind of attention: its open requests of that kind end `gone`. */
  kindGone(kind: "permission" | "question", resolvedBy: "reconcile"): void {
    for (const key of this.port.keys()) {
      if (this.port.row(key)?.kind === kind) {
        this.port.resolve(key, { state: "gone", resolvedBy });
      }
    }
  }

  /** The plugin crashed or is off: everything it holds ends `gone` (`session_end`). */
  allGone(resolvedBy: "session_end" | "reconcile"): void {
    for (const key of this.port.keys()) this.port.resolve(key, { state: "gone", resolvedBy });
  }
}
