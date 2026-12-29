import {
  type AttentionSummary,
  COMPACTION_SUMMARY_PREFIX,
  type ConversationItem,
  type ConversationSettingChange,
  type EffortLevel,
  injectedTag,
  type PermissionMode,
  type Session,
  type SessionContext,
  type SessionContextDetail,
  type SessionState,
  type SessionSuggestion,
  visibleText,
} from "@agent-hub/contract";
import {
  type ComponentProps,
  type FormEvent,
  Fragment,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { getSessionContext } from "../api/context.ts";
import { fetchConversation, fetchOutline, fetchSubagentConversation } from "../api/conversation.ts";
import { getComposerCommands } from "../api/session-commands.ts";
import {
  continueSession,
  interruptSession,
  restoreSession,
  sendMessage,
  stopSession,
} from "../api/sessions.ts";
import { getWatchdogLog } from "../api/watchdog.ts";
import { events, usageStore, useRoster } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { steerFailureText, steerReasonText } from "../command-text.ts";
import { AccountAlertBanner } from "../components/AccountAlert.tsx";
import { AttachmentChips } from "../components/AttachmentChips.tsx";
import {
  AttachButton,
  AttachmentStripView,
  useAttachments,
  useFileDrop,
} from "../components/AttachmentStrip.tsx";
import { kindLabel } from "../components/AttentionCard.tsx";
import { AttentionRequest } from "../components/AttentionRequest.tsx";
import { AttachmentsFailed } from "../components/attachments-model.ts";
import { BackgroundTasks } from "../components/BackgroundTasks.tsx";
import { type CommandsSource, CommandTextarea } from "../components/CommandTextarea.tsx";
import { OpenSessionThere } from "../components/ComputersMenu.tsx";
import { ContextRing } from "../components/ContextRing.tsx";
import { ConversationNav } from "../components/ConversationNav.tsx";
import {
  ConversationScroll,
  type ConversationScrollHandle,
} from "../components/ConversationScroll.tsx";
import { ConversationSkeleton } from "../components/ConversationSkeleton.tsx";
import { ConversationTitle } from "../components/ConversationTitle.tsx";
import {
  isEffortLevel,
  mergeOutline,
  type SettingEnd,
  settingChangeAria,
  settingEndParts,
  settingEnds,
  settingLabel,
  settingOutlineEntries,
} from "../components/composer-chip-model.ts";
import { DayDivider } from "../components/DayDivider.tsx";
import { sendFileText } from "../components/file-failure.ts";
import { headerSource } from "../components/header-source.ts";
import { ItemTime } from "../components/ItemTime.tsx";
import { MachineOsIcon } from "../components/MachineLabel.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { EFFORT_SCALE, glyphBarHeight } from "../components/model-effort-picker-model.ts";
import { NoticeRail, useSessionConditions } from "../components/NoticeRail.tsx";
import { tooOldForFiles, useNoFiles } from "../components/no-files.ts";
import { OutcomeNotice } from "../components/OutcomeNotice.tsx";
import { PendingList, usePendingMessages } from "../components/PendingMessages.tsx";
import { PermissionChangeView } from "../components/PermissionChangeView.tsx";
import { PermissionModeChip } from "../components/PermissionModeChip.tsx";
import { continueMode, modeName } from "../components/permission-mode-model.ts";
import {
  SettingNamesContext,
  useProjectSettingNames,
  useSettingNames,
} from "../components/project-models.ts";
import { QuestionCard } from "../components/QuestionCard.tsx";
import { ReadMark } from "../components/ReadMark.tsx";
import { RenameableHeading } from "../components/RenameForm.tsx";
import { SessionModelChip } from "../components/SessionModelChip.tsx";
import { relativeSince, useNow } from "../components/SessionRow.tsx";
import { SessionStateIcon, stateNote } from "../components/SessionStateIcon.tsx";
import {
  NO_MARK,
  type SearchMark,
  SearchMarkContext,
  splitMatches,
} from "../components/search-mark.ts";
import { composerSuggestion, hiddenSuggestions } from "../components/suggestion.ts";
import { TakeOverControl, useTakeOverRequest } from "../components/TakeOverControl.tsx";
import { UsageIndicator } from "../components/UsageIndicator.tsx";
import { WatchdogLog } from "../components/WatchdogLog.tsx";
import { formatShortDateTime, formatTime } from "../i18n/format.ts";
import { openLabel, type PlainKey, t } from "../i18n/uk.ts";
import { opensModelPicker } from "../keyboard.ts";
import {
  can,
  LEGACY_PROVIDER,
  onlyImages,
  providerOfSession,
  providerText,
  requestProviderId,
  uploadsImagesOnly,
  type WebProvider,
} from "../providers/capabilities.ts";
import { ProviderContext, useConversationProvider } from "../providers/context.ts";
import {
  machineAway,
  machineSessionText,
  machineSteerReason,
  type ProjectMachine,
  sessionMachine,
} from "../providers/machines.ts";
import { useProviders } from "../providers/use-providers.ts";
import { linkTo, sessionFilePath, sessionPath, subagentPath } from "../router.ts";
import { type ConversationState, ConversationStore } from "../state/conversation.ts";
import { withDays } from "../state/conversation-days.ts";
import {
  commandOf,
  groupItems,
  type ItemGroup,
  indexQuestions,
  type QuestionOutcome,
  visibleItems,
} from "../state/conversation-groups.ts";
import { loadDraft, removeDraft } from "../state/drafts.ts";
import { modePicks, useModePick } from "../state/mode-picks.ts";
import { notices } from "../state/notices.ts";
import { noteSent, pendingMessages, turnOver } from "../state/pending-messages.ts";
import { useMarkSeen } from "../state/seen.ts";
import { useDraftSaver } from "../state/use-draft-saver.ts";
import { outcomes, useOutcome } from "../state/use-outcome.ts";
import { useToday } from "../state/use-today.ts";
import { ArtifactsPanel } from "./ArtifactPage.tsx";
import { useCloseOnRemoval, useRefreshStatusOnLeave } from "./closeOnRemoval.ts";
import { continueFailureText, runRestoreAction } from "./continueFailure.ts";

export { steerFailureText, steerReasonText };

/** What a failed conversation read means to the user; the core's code is always shown. */
export function conversationFailureText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "session_not_found") {
      return t("errors.withCode", {
        text: t("errors.conversation.session_not_found"),
        code: error.code,
      });
    }
    if (error.code === "subagent_not_found") {
      return t("errors.withCode", {
        text: t("errors.conversation.subagent_not_found"),
        code: error.code,
      });
    }
    if (error.code === "transcript_missing") {
      return t("errors.withCode", {
        text: t("errors.conversation.transcript_missing"),
        code: error.code,
      });
    }
    if (error.code === "transcript_unavailable") {
      return t("errors.withCode", {
        text: t("errors.conversation.transcript_unavailable"),
        code: error.code,
      });
    }
    return t("errors.withCode", { text: t("errors.coreRefused"), code: error.code });
  }
  if (error instanceof NetworkError) return t("errors.networkDown");
  return t("errors.generic");
}

function time(item: ConversationItem, tabStop: boolean, ownsTooltip = false) {
  if (item.at === null) return null;
  return <ItemTime at={item.at} tabStop={tabStop} ownsTooltip={ownsTooltip} />;
}

/** The newest item of the flow that shows a time: it takes the list's one tab stop. */
function newestTimed(groups: readonly ItemGroup[]): string | null {
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    const group = groups[i];
    if (group?.type !== "item" || group.item.at === null) continue;
    const { kind, notice, itemId } = group.item;
    if (kind === "system_notice" && notice?.subtype !== "compact_boundary") continue;
    if (kind === "subagent_link") continue;
    return itemId;
  }
  return null;
}

const USER_LABEL = {
  hub: "conversation.user.hub",
  elsewhere: "conversation.user.elsewhere",
  agent: "conversation.user.agent",
} as const satisfies Record<string, PlainKey>;

function userLabel(origin: string | undefined): string {
  const key = origin !== undefined && Object.hasOwn(USER_LABEL, origin) ? origin : "elsewhere";
  return t(USER_LABEL[key as keyof typeof USER_LABEL]);
}

/** One end of a change item: the value in bold, the default's level quieter after it. */
function SettingEndView({ end }: { end: SettingEnd }) {
  return (
    <>
      <b>{end.value}</b>
      {end.note !== null && <span className="setting-note"> ({end.note})</span>}
    </>
  );
}

/**
 * FB-72: a model or effort switch, a user-side dashed pill at its moment; never an agent message
 * and never folded into an actions group. A hub switch says which device made it.
 */
function SettingChangeView({
  item,
  setting,
  highlight,
  tabStop,
}: {
  item: ConversationItem;
  setting: ConversationSettingChange;
  tabStop: boolean;
  highlight: { query: string; strong: boolean } | null;
}) {
  const names = useSettingNames();
  const provider = useConversationProvider();
  const { from, to } = settingEnds(setting, names);
  const parts = settingEndParts(setting, names);
  const label = settingLabel(setting);
  const source =
    setting.source === "hub"
      ? t("setting.from.hub")
      : (providerText(provider, "setting.from_elsewhere") ?? t("setting.from.elsewhere"));
  const when = item.at === null ? source : `${formatShortDateTime(item.at)} · ${source}`;
  // The glyph shows the level switched to; back to the default, the default's level.
  const target = setting.to ?? names.defaultEffort;
  const level = setting.axis === "effort" && isEffortLevel(target) ? target : null;
  const text = `${label} ${from} → ${to}`;
  const tooltip = [text, when].join(" · ");
  // FB-75: one line; values that do not fit end in "…", so the whole text is in the tooltip.
  return (
    <div className="item item-setting" role="note" title={tooltip}>
      <span className="visually-hidden">
        {settingChangeAria(setting, names)}
        {item.at !== null ? `, ${formatTime(item.at)}` : ""}
      </span>
      <span aria-hidden="true" className="setting-glyph">
        {setting.axis === "model" ? (
          "⇄"
        ) : (
          <span className="eg">
            {EFFORT_SCALE.map((l, index) => (
              <i
                key={l}
                className={
                  level !== null && index <= EFFORT_SCALE.indexOf(level) ? "on" : undefined
                }
                style={{ height: glyphBarHeight(l) }}
              />
            ))}
          </span>
        )}
      </span>
      <span aria-hidden="true" className="setting-text">
        {highlight === null ? (
          <>
            <span className="setting-label">{label} </span>
            <SettingEndView end={parts.from} /> → <SettingEndView end={parts.to} />
          </>
        ) : (
          splitMatches(text, highlight.query).map((part, at) =>
            part.match ? (
              <mark
                // biome-ignore lint/suspicious/noArrayIndexKey: parts are static per render
                key={at}
                className={highlight.strong ? "search-mark search-mark-current" : "search-mark"}
              >
                {part.text}
              </mark>
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: parts are static per render
              <Fragment key={at}>{part.text}</Fragment>
            ),
          )
        )}
      </span>
      {time(item, tabStop, true)}
    </div>
  );
}

/** Whether the session's files can be opened here: always this computer's (FB-83 R6). */
export function filesOpen(provider: WebProvider): boolean {
  return provider.machine === undefined || can(provider, "artifacts");
}

/** A message typed in the hub, drawn as one: only these carry a read mark (FB-128). */
export function sentFromHub(item: ConversationItem): boolean {
  const text = item.text ?? "";
  return (
    item.kind === "user_text" &&
    item.origin === "hub" &&
    (commandOf(item) !== null || injectedTag(text) === null) &&
    !text.trimStart().startsWith(COMPACTION_SUMMARY_PREFIX)
  );
}

/** One item as the core sent it; agent content renders as text or safe Markdown only. */
export function ConversationItemView({
  item,
  sessionId,
  results,
  questions,
  staleQuestions,
  tabStop = false,
  read,
  pop = false,
}: {
  item: ConversationItem;
  sessionId: string;
  /** FB-128: the mark of a message sent from the hub; none in a subagent trace. */
  read?: "latest" | "older" | undefined;
  /** FB-128: it turned read while on screen. */
  pop?: boolean;
  /** FB-109: this item's time takes the list's one tab stop. */
  tabStop?: boolean;
  /** `isError` of the held `tool_result` items by `toolUseId` (a link's later status). */
  results?: ReadonlyMap<string, boolean>;
  /** FB-85: how each held question call ended, by `toolUseId`. */
  questions?: ReadonlyMap<string, QuestionOutcome>;
  /** FB-85: question calls with no result that the conversation has moved past. */
  staleQuestions?: ReadonlySet<string>;
}) {
  const cut = item.cut ? <span className="tag">{t("conversation.cut")}</span> : null;
  const found = useContext(SearchMarkContext);
  const provider = useConversationProvider();
  const highlight =
    found.query === null ? null : { query: found.query, strong: found.current === item.itemId };
  switch (item.kind) {
    case "user_text": {
      const command = commandOf(item);
      const text = command === null ? (item.text ?? "") : command.args;
      const tag = command === null ? injectedTag(text) : null;
      if (tag !== null || (item.text ?? "").trimStart().startsWith(COMPACTION_SUMMARY_PREFIX)) {
        // A command echo or the compaction summary: an action, shown as inert text.
        return (
          <details className="item item-collapsed">
            <summary>
              {tag !== null ? t("conversation.command", { tag }) : t("conversation.compaction")}
            </summary>
            <pre>{item.text}</pre>
          </details>
        );
      }
      return (
        <div className="item item-user">
          <div className="item-head">
            <strong>{userLabel(item.origin ?? undefined)}</strong> {time(item, tabStop)} {cut}
            {read !== undefined && sentFromHub(item) && (
              <ReadMark
                state="read"
                latest={read === "latest"}
                tabStop={read === "latest"}
                pop={pop}
              />
            )}
          </div>
          {command !== null && <p className="typed-command">{command.name}</p>}
          {text !== "" && <Markdown text={text} breaks highlight={highlight} />}
          {item.attachments !== undefined && item.attachments.length > 0 && (
            <AttachmentChips attachments={item.attachments} sessionId={sessionId} />
          )}
        </div>
      );
    }
    case "assistant_text":
      return (
        <div className={`item item-assistant${item.update === true ? " item-update" : ""}`}>
          <div className="item-head">
            <strong>
              {providerText(provider, "assistant.name") ?? t("conversation.assistant")}
            </strong>{" "}
            {time(item, tabStop)} {cut}
          </div>
          <Markdown text={item.text ?? ""} breaks highlight={highlight} />
        </div>
      );
    case "thinking":
      return (
        <details className="item item-collapsed">
          <summary>
            {t("conversation.thinking")}
            {item.thinking?.redacted ? t("conversation.thinkingRedacted") : ""}
            {item.thinking && item.thinking.chars > 0
              ? t("conversation.thinkingChars", { n: item.thinking.chars })
              : ""}
          </summary>
          <p className="muted small">{t("conversation.thinkingHidden")}</p>
        </details>
      );
    case "tool_call":
      return (
        <details className="item item-collapsed">
          <summary>
            {t("conversation.tool")} · {item.tool?.name ?? "?"} {cut}
          </summary>
          <pre>{item.tool?.inputPreview ?? ""}</pre>
          {item.tool?.filePaths && item.tool.filePaths.length > 0 && (
            <ul className="file-paths">
              {item.tool.filePaths.map((path) => (
                <li key={path} className="path">
                  {/* Opened through the confined /file route, in the artifact viewer; FB-83: a
                      computer whose hub cannot pass files on leaves only the name. */}
                  {filesOpen(provider) ? (
                    <a
                      href={sessionFilePath(sessionId, path)}
                      onClick={linkTo(sessionFilePath(sessionId, path))}
                    >
                      {path}
                    </a>
                  ) : (
                    path
                  )}
                </li>
              ))}
            </ul>
          )}
        </details>
      );
    case "tool_result":
      return (
        <details className="item item-collapsed">
          <summary>
            {t("conversation.result")}
            {item.result?.isError ? t("conversation.resultError") : ""} {cut}
          </summary>
          <pre>{item.result?.summary ?? ""}</pre>
        </details>
      );
    case "subagent_link": {
      const sub = item.subagent;
      const label = sub?.description ?? sub?.agentType ?? t("conversation.subagent");
      // A link streamed while running is never re-sent: a later result held here ends it.
      const resultError = sub ? results?.get(sub.toolUseId) : undefined;
      const status =
        sub?.status === "running" && resultError !== undefined
          ? resultError
            ? "failed"
            : "done"
          : (sub?.status ?? "running");
      return (
        <div className="item item-subagent">
          <span className={`state-chip subagent-${status}`}>
            {openLabel("subagentLink", status)}
          </span>{" "}
          {sub?.agentId ? (
            <a
              href={subagentPath(sessionId, sub.agentId)}
              onClick={linkTo(subagentPath(sessionId, sub.agentId))}
            >
              {t("conversation.subagentLabel", { label })}
            </a>
          ) : (
            <span>
              {t("conversation.subagentLabel", { label })}{" "}
              {status === "running" ? t("conversation.traceNotYet") : t("conversation.traceReload")}
            </span>
          )}
          {sub?.agentType ? <span className="muted small"> · {sub.agentType}</span> : null}
        </div>
      );
    }
    case "question":
      return (
        <QuestionCard
          item={item}
          outcome={item.question ? questions?.get(item.question.toolUseId) : undefined}
          stale={item.question ? staleQuestions?.has(item.question.toolUseId) === true : false}
          time={time(item, tabStop)}
        />
      );
    case "setting_change":
      if (item.permissionChange) {
        return (
          <PermissionChangeView
            item={item}
            change={item.permissionChange}
            provider={provider}
            highlight={highlight}
          />
        );
      }
      return item.setting ? (
        <SettingChangeView
          item={item}
          setting={item.setting}
          highlight={highlight}
          tabStop={tabStop}
        />
      ) : null;
    case "system_notice":
      if (item.notice?.subtype === "compact_boundary") {
        // FB-93: the earlier part of the session ends here; the long summary that follows is
        // folded as before.
        return (
          <div className="item item-notice item-divider muted small">
            <span>{t("conversation.contextCompacted")}</span> {time(item, tabStop)}
          </div>
        );
      }
      if (item.notice?.subtype === "reply_not_saved") {
        return (
          <div className="item item-notice muted small">
            {provider.name === ""
              ? t("conversation.replyNotSavedGeneric")
              : t("conversation.replyNotSaved", { name: provider.name })}
          </div>
        );
      }
      return (
        <div className="item item-notice muted small">
          [{item.notice?.subtype ?? t("conversation.notice")}]{item.text ? ` ${item.text}` : ""}
        </div>
      );
    default:
      return (
        <div className="item item-notice muted small">
          {t("conversation.unrecognized", {
            type: item.raw?.type ?? "?",
            sub: item.raw?.subtype ? item.raw.subtype : null,
          })}
        </div>
      );
  }
}

/**
 * The panel's status line with a Reload of the newest page (for the session panel too: it
 * resolves subagent links streamed before their trace existed).
 */
export function ConversationStatus({
  state,
  onReload,
  inline = false,
  short = false,
}: {
  state: Pick<ConversationState, "live" | "stream" | "truncated">;
  onReload: () => void;
  /** A `span` for a row of its own parent's, instead of a paragraph. */
  inline?: boolean;
  /** Row 2 of the header: only whether the session is live and followed (FB-22). */
  short?: boolean;
}) {
  const Tag = inline ? "span" : "p";
  const refused = state.stream.status === "refused";
  const following = state.stream.status === "active" ? t("conversation.following") : "";
  const live = state.live ? t("conversation.live") : t("conversation.notLive");
  return (
    <Tag
      className="muted small conversation-status"
      {...(short ? { "data-live": String(state.live), title: `${live}${following}` } : {})}
    >
      {live}
      {/* FB-70 D9: the chip says "активна"; "· стежимо" stays for tooltips and screen readers. */}
      {short ? <span className="visually-hidden">{following}</span> : following}
      {!short && refused
        ? t("conversation.streamRefused", {
            reason: state.stream.reason ?? t("conversation.unknownReason"),
          })
        : ""}
      {!short && state.truncated ? t("conversation.truncated") : ""}
      {!short && (
        <>
          {" · "}
          <button type="button" className="link-button" onClick={onReload}>
            {t("conversation.reload")}
          </button>
        </>
      )}
    </Tag>
  );
}

/** What the stream refusal says; null when the stream is fine. */
export function streamRefusedText(state: Pick<ConversationState, "stream">): string | null {
  if (state.stream.status !== "refused") return null;
  return t("conversation.streamRefused", {
    reason: state.stream.reason ?? t("conversation.unknownReason"),
  }).replace(/^ · /, "");
}

/** The long status details of the tools panel: what was cut, and Reload. */
export function ConversationStatusDetails({
  state,
  onReload,
}: {
  state: Pick<ConversationState, "truncated">;
  onReload: () => void;
}) {
  return (
    <p className="muted small conversation-status-details">
      {state.truncated && <span>{t("conversation.truncatedNote")} </span>}
      <button type="button" className="link-button" onClick={onReload}>
        {t("conversation.reload")}
      </button>
    </p>
  );
}

/** The items in order, with "load earlier" while an older page exists. */
export function ConversationItems({
  items,
  sessionId,
  hasEarlier,
  loadingEarlier,
  onLoadEarlier,
  live,
  marks = false,
  turnedRead,
}: {
  items: readonly ConversationItem[];
  /** FB-128: draw the read marks (not in a subagent trace). */
  marks?: boolean;
  /** FB-128: ids of the messages that were seen waiting here. */
  turnedRead?: ReadonlySet<string> | undefined;
  sessionId: string;
  hasEarlier: boolean;
  loadingEarlier: boolean;
  onLoadEarlier: () => void;
  /** Whether the session is live; a question with no result of one that is not is "no answer". */
  live?: boolean;
}) {
  const index = indexQuestions(items, live === undefined ? {} : { live });
  const questions = index.outcomes;
  const results = new Map<string, boolean>();
  for (const held of items) {
    if (held.kind === "tool_result" && held.result) {
      results.set(held.result.toolUseId, held.result.isError);
    }
  }
  const groups = groupItems(items);
  const newest = newestTimed(groups);
  const newestRead = marks ? items.findLast(sentFromHub)?.itemId : undefined;
  const today = useToday();
  return (
    <>
      {hasEarlier && (
        <button
          type="button"
          className="load-earlier"
          disabled={loadingEarlier}
          onClick={onLoadEarlier}
        >
          {loadingEarlier ? t("common.loading") : t("conversation.loadEarlier")}
        </button>
      )}
      <ol className="conversation">
        {withDays(groups).map(({ group, day }) => (
          <Fragment key={group.type === "item" ? group.item.itemId : group.items[0]?.itemId}>
            {day !== null && <DayDivider day={day} today={today} />}
            {group.type === "item" ? (
              <li data-item-id={group.item.itemId} data-kind={group.item.kind}>
                <ConversationItemView
                  tabStop={group.item.itemId === newest}
                  read={marks ? (group.item.itemId === newestRead ? "latest" : "older") : undefined}
                  pop={turnedRead?.has(
                    group.item.itemId.slice(0, group.item.itemId.lastIndexOf(":")),
                  )}
                  item={group.item}
                  sessionId={sessionId}
                  results={results}
                  questions={questions}
                  staleQuestions={index.stale}
                />
              </li>
            ) : (
              // Keyed by the first item so a group that grows while streaming keeps its open state.
              <li data-group-id={group.items[0]?.itemId} data-kind="actions">
                <details className="item item-actions">
                  <summary>{t("conversation.actions", { n: group.items.length })}</summary>
                  <ol>
                    {group.items.map((item) => (
                      <li key={item.itemId} data-item-id={item.itemId} data-kind={item.kind}>
                        <ConversationItemView
                          item={item}
                          sessionId={sessionId}
                          results={results}
                          questions={questions}
                          staleQuestions={index.stale}
                        />
                      </li>
                    ))}
                  </ol>
                </details>
              </li>
            )}
          </Fragment>
        ))}
      </ol>
    </>
  );
}

/**
 * FB-90: a live session that the roster lacks was removed from the list (the page says it
 * runs): offers the way back. The session then arrives as `session.added` and its composer.
 */
export function restoreNoticeShown(
  rosterSession: Session | undefined,
  rosterPhase: string,
  page: Pick<ConversationState, "phase" | "live" | "removed">,
): boolean {
  return (
    !rosterSession && rosterPhase === "live" && page.phase === "ready" && page.live && page.removed
  );
}

export function RestoreNotice({
  sessionId,
  onRestored,
}: {
  sessionId: string;
  onRestored?: () => void;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <p className="muted small restore-notice">
      {t("conversation.removedLive")}{" "}
      <button
        type="button"
        className="btn-ghost"
        onClick={() =>
          runRestoreAction(
            () =>
              session
                .authed((token) => restoreSession(token, sessionId))
                .then(() => onRestored?.()),
            setFailed,
          )
        }
      >
        {t("history.restore")}
      </button>
      {failed && (
        <span className="error" role="alert">
          {" "}
          {t("history.restoreFailed")}
        </span>
      )}
    </p>
  );
}

/** `steer` of a session the conversation page shows but the roster does not (from history). */
export const CONTINUE_ONLY: Session["steer"] = Object.freeze({
  message: false,
  interrupt: false,
  continue: true,
  stop: false,
  reason: "not_live",
});

/**
 * What the conversation panel shows under the items: the warning banner of a roster session
 * (null without one), and the composer's input — the roster session itself, a continue-only
 * composer for a session opened from history that the roster lacks once its page loaded as
 * not live, or none (a subagent trace, a page still loading or failed, or a live session the
 * roster does not show yet).
 */
export function panelControls(
  agentId: string | null,
  rosterSession: Session | undefined,
  page: Pick<ConversationState, "phase" | "live">,
  /** FB-49 P14: the provider of a history-only session declares `continue`. */
  canContinue = true,
): { warning: string | null; composer: Pick<Session, "steer"> | null } {
  if (agentId !== null) return { warning: null, composer: null };
  if (rosterSession) return { warning: rosterSession.warning, composer: rosterSession };
  if (page.phase === "ready" && !page.live && canContinue) {
    return { warning: null, composer: { steer: CONTINUE_ONLY } };
  }
  return { warning: null, composer: null };
}

/** `steer` while the session's computer cannot be reached: no control is offered. */
export const AWAY_STEER: Session["steer"] = Object.freeze({
  message: false,
  interrupt: false,
  continue: false,
  stop: false,
  reason: "machine_offline",
});

/** FB-83 R5: the composer's session: `composer` itself unless its computer is away. */
export function composerFor<T extends Pick<Session, "steer">>(
  composer: T | null,
  machine: ProjectMachine | null,
  now: number,
): T | null {
  if (composer === null || !machineAway(machine, now)) return composer;
  return { ...composer, steer: AWAY_STEER };
}

/**
 * With nothing to write into, why is plain text in the composer's place, never a line on the
 * rail that waits or closes.
 */
export function explainedInPlace(composer: Pick<Session, "steer"> | null): boolean {
  return composer === null || composerMode(composer.steer, true) === "none";
}

/** What the composer does: message a live session, continue a resting one, or nothing. */
export type ComposerMode = "message" | "continue" | "none";

export function composerMode(steer: Session["steer"], canContinue: boolean): ComposerMode {
  if (steer.message) return "message";
  if (steer.continue && canContinue) return "continue";
  return "none";
}

/**
 * The command the composer's button sends for `text` in `mode`, or null when there is nothing
 * to send: `continue` posts `sessions.continue` and never a message.
 */
export function composerAction(
  mode: ComposerMode,
  text: string,
  handlers: {
    onSend: (text: string, attachments?: string[], commandId?: string) => Promise<unknown>;
    onContinue?:
      | ((text: string, attachments?: string[], commandId?: string) => Promise<unknown>)
      | undefined;
  },
  hasAttachments = false,
): ((attachments?: string[], commandId?: string) => Promise<unknown>) | null {
  if (text.trim().length === 0 && !hasAttachments) return null;
  const { onSend, onContinue } = handlers;
  // FB-62: the upload ids go as a second argument only when there are some.
  const withIds = (
    send: (text: string, attachments?: string[], commandId?: string) => Promise<unknown>,
  ) => {
    return (ids?: string[], commandId?: string) => {
      const files = ids && ids.length > 0 ? ids : undefined;
      if (commandId !== undefined) return send(text, files, commandId);
      return files ? send(text, files) : send(text);
    };
  };
  if (mode === "message") return withIds(onSend);
  if (mode === "continue" && onContinue) return withIds(onContinue);
  return null;
}

/**
 * Composer, Interrupt and Stop for a roster session, enabled only as its `steer` says; when
 * a control is disabled the panel shows `steer.reason` (arch-epic Web client additions). A
 * session that cannot take a message but can be continued (`steer.continue`) keeps the
 * composer: its button reads "Continue" and posts `sessions.continue` with the text, never a
 * message (a message to an asleep session is a continue request, R2).
 */
export function SteerControls({
  session: target,
  onSend,
  onInterrupt,
  onStop,
  onContinue,
  showInterrupt = true,
  commands,
  hideTerminalOnly = false,
  sessionId,
  chipSession,
  context,
  loadContext,
  onSettingsApplied,
  phone = false,
  provider = LEGACY_PROVIDER,
  suggestion,
  state,
}: {
  session: Pick<Session, "steer">;
  /** FB-129: the session's state, for the icon that stands in for Interrupt and Stop. */
  state?: SessionState | undefined;
  /** FB-115: the message the agent proposes next (the empty composer offers it). */
  suggestion?: SessionSuggestion | null | undefined;
  /** FB-49: the session's provider: uploads, autocomplete and the chip need its capabilities. */
  provider?: WebProvider;
  /** FB-72: the roster session the model chip reads; without it the composer has no chip. */
  chipSession?:
    | (ComponentProps<typeof SessionModelChip>["session"] &
        ComponentProps<typeof PermissionModeChip>["session"])
    | undefined;
  /** FB-49 P11: the session's context fill (the ring; none: nothing is drawn). */
  context?: SessionContext | null | undefined;
  /** FB-49 P11: reads the category breakdown the ring's popover shows. */
  loadContext?: () => Promise<SessionContextDetail>;
  /** FB-72: a model or effort switch was applied (the conversation page is read again). */
  onSettingsApplied?: () => void;
  /** The phone: the chip opens as a sheet and ⌥M is off. */
  phone?: boolean;
  onSend: (text: string, attachments?: string[], commandId?: string) => Promise<unknown>;
  onInterrupt: () => Promise<unknown>;
  onStop: () => Promise<unknown>;
  onContinue?: (
    text: string,
    attachments?: string[],
    settings?: { model?: string; effort?: EffortLevel; permissionMode?: PermissionMode },
    commandId?: string,
  ) => Promise<unknown>;
  /** FB-62: the session the files upload to; without it the composer has no attach control. */
  sessionId?: string;
  /** The phone header carries Interrupt, so the composer hides its own there. */
  showInterrupt?: boolean;
  /** FB-24: the session's slash commands for the autocomplete menu (none: a plain textarea). */
  commands?: CommandsSource;
  /** The phone hides commands that need the terminal. */
  hideTerminalOnly?: boolean;
}) {
  const { steer } = target;
  // FB-79: the composer is keyed by session, so the draft is read once when it mounts.
  const [draft] = useState(() => (sessionId === undefined ? null : loadDraft(sessionId)));
  const [text, setText] = useState(draft?.text ?? "");
  const [busy, setBusy] = useState(false);
  // FB-131: the results of the user's actions are drawn by the session's rail.
  const fallbackScope = useId();
  const scope = sessionId ?? fallbackScope;
  const fail = useCallback(
    (id: ResultNotice, text: string | null) => {
      if (text === null) notices.clear(scope, id);
      else notices.report(scope, id, "error", text);
    },
    [scope],
  );
  const setError = useCallback((text: string | null) => fail("error", text), [fail]);
  const setSettingError = useCallback((text: string | null) => fail("setting", text), [fail]);
  const reason = steerReasonText(steer.reason, provider);
  const now = useNow(15_000);
  const mode = composerMode(steer, onContinue !== undefined);
  // FB-72: a resting session's model/effort choice rides the continue; ⌥M opens the chip.
  const [choice, setChoice] = useState<{ model?: string; effort?: EffortLevel } | null>(null);
  // FB-110: the user's mode pick for the next continue (null: none yet, "": the settings).
  // Kept by session id: the meadow and the history send the same pick.
  const pickKey = chipSession?.sessionId ?? sessionId ?? "";
  const modeChoice = useModePick(pickKey);
  const setModeChoice = (mode: string | null) => modePicks.set(pickKey, mode);
  // A running session's mode is switched at once: a pick made while it rested is over.
  useEffect(() => {
    if (steer.message) modePicks.set(pickKey, null);
  }, [steer.message, pickKey]);
  // What the resting chip shows is what continue sends; no chip, nothing sent.
  const permissionMode =
    chipSession && can(provider, "permissionMode")
      ? continueMode(modeChoice, chipSession.permissionMode)
      : undefined;
  const settings =
    choice === null && permissionMode === undefined
      ? undefined
      : { ...choice, ...(permissionMode === undefined ? {} : { permissionMode }) };
  const [openRequest, setOpenRequest] = useState(0);
  const continueWith = onContinue
    ? async (text: string, ids?: string[], commandId?: string) => {
        const done = await (commandId === undefined
          ? onContinue(text, ids, settings)
          : onContinue(text, ids, settings, commandId));
        modePicks.set(pickKey, null);
        return done;
      }
    : undefined;
  const continuing = mode === "continue";
  // FB-83 R5: a command of another computer is tracked until its end is known.
  const machine = (provider as WebProvider).machine;
  // Another computer says since when it is away.
  const sentence =
    (machine === undefined
      ? null
      : machineSessionText(
          { id: (provider as WebProvider).id, label: machine.label, status: machine },
          now,
          steer.reason,
        )) ?? reason;
  const farName = machine === undefined ? null : machine.label || t("machines.unnamed");
  const attach = useAttachments(sessionId ?? null, draft?.uploads, { machine: farName });
  const canAttach = mode !== "none" && sessionId !== undefined && can(provider, "uploads");
  const imagesOnly = uploadsImagesOnly(provider);
  /** FB-83 R6: the words of a refused send; one about its files marks those the core lost. */
  function sendFailure(failure: unknown): string {
    if (failure instanceof AttachmentsFailed) return failure.message;
    if (
      failure instanceof ApiError &&
      (failure.code === "upload_expired" || failure.code === "upload_not_found")
    ) {
      // A restored file the core no longer has: mark the unchecked ones "термін минув".
      attach.controller.expireUnverified();
    }
    const far = farName === null ? null : sendFileText(failure, farName);
    return far ?? (continuing ? continueFailureText : steerFailureText)(failure);
  }
  const noFiles = useNoFiles(canAttach ? undefined : machine, (text) => fail("files", text));
  // Files can go now, or the link changed: the old refusal is over.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the link's change clears it
  useEffect(() => {
    notices.clear(scope, "files");
  }, [canAttach, machine?.link, scope]);
  const outcome = useOutcome(sessionId ?? null, machine, {
    onDelivered: (_response, sent) => {
      setError(null);
      setText((now) => (now === sent ? "" : now));
      attach.controller.clear();
    },
    onRejected: (failure) => setError(sendFailure(failure)),
  });
  const { held } = outcome;
  // FB-115: a suggestion dismissed, taken or passed over is not offered again.
  const [hiddenAt, setHiddenAt] = useState(() => hiddenSuggestions.get(pickKey) ?? null);
  const suggests = can(provider, "suggestions");
  const offered = composerSuggestion(suggestion, {
    capable: suggests,
    mode,
    held,
    busy,
    hiddenAt,
  });
  function hideSuggestion() {
    if (!suggestion) return;
    hiddenSuggestions.set(pickKey, suggestion.at);
    setHiddenAt(suggestion.at);
  }
  // While a command is on its way its files are its own: none is added or taken back.
  const addFiles = (files: File[]) => {
    if (!held) attach.controller.add(imagesOnly ? onlyImages(files) : files);
  };
  const drop = useFileDrop(addFiles, canAttach);
  // Another computer that went away keeps its files in sight: they are still there.
  const showFiles =
    canAttach || (machine !== undefined && sessionId !== undefined && attach.items.length > 0);
  const attached = showFiles ? attach.items : [];
  // The box with an unsettled or unanswered text stays, whatever the session can do by now.
  const unanswered = outcome.state?.phase === "never" || outcome.state?.phase === "unknown";
  const writable = mode !== "none" || held || (unanswered && (text !== "" || attached.length > 0));
  useDraftSaver(sessionId, text, showFiles ? attach.controller.draftUploads() : []);

  async function run(
    action: () => Promise<unknown>,
    after?: () => void,
    describe: (failure: unknown) => string = steerFailureText,
  ) {
    setBusy(true);
    try {
      await action();
      // A send may answer "not delivered" without throwing: its own `after` clears then.
      if (after) after();
      else setError(null);
    } catch (failure) {
      setError(describe(failure));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const action =
      busy || held
        ? null
        : composerAction(mode, text, { onSend, onContinue: continueWith }, attached.length > 0);
    if (action === null) return;
    // What was proposed before this message is stale, even while the roster still carries it.
    hideSuggestion();
    let delivered = true;
    // FB-120: a message is kept under the chat until the agent has read it.
    const sent = attached.map((item) => item.name);
    const act = async (files?: string[], commandId?: string) => {
      const answer = await (commandId === undefined ? action(files) : action(files, commandId));
      if (mode === "message" && sessionId !== undefined) {
        noteSent(pendingMessages, sessionId, answer, text, sent);
      }
      return answer;
    };
    const send = async () => {
      // Send waits for the uploads still running (FB-62) and then sends their ids.
      const files = attached.length > 0 ? await attach.controller.ready() : undefined;
      if (machine === undefined || sessionId === undefined) {
        await act(files);
        return;
      }
      const kept = attach.controller.draftUploads();
      delivered = (await outcomes.send(sessionId, text, (id) => act(files, id), kept)).delivered;
    };
    void run(
      send,
      () => {
        if (!delivered) return;
        setError(null);
        setSettingError(null);
        notices.clear(scope, "files");
        setText("");
        attach.controller.clear();
        if (sessionId !== undefined) removeDraft(sessionId);
      },
      sendFailure,
    );
  }

  return (
    <form
      className="composer"
      onSubmit={submit}
      aria-label={continuing ? t("composer.continueForm") : t("composer.messageForm")}
      onKeyDown={(event) => {
        // Option+M / Alt+M.
        if (chipSession && !phone && opensModelPicker(event)) {
          event.preventDefault();
          setOpenRequest((n) => n + 1);
        }
      }}
      {...drop.handlers}
      {...noFiles.handlers}
      data-dropping={drop.dragging ? "true" : undefined}
    >
      {showFiles && (
        <AttachmentStripView
          items={attached}
          machine={farName}
          locked={held}
          onRemove={(id) => attach.controller.remove(id)}
        />
      )}
      {drop.dragging && <p className="attach-drop muted small">{t("attach.dropHere")}</p>}
      {writable && (
        <CommandTextarea
          value={text}
          placeholder={
            continuing ? t("composer.continuePlaceholder") : t("composer.messagePlaceholder")
          }
          onChange={setText}
          readOnly={held}
          source={can(provider, "commands") ? commands : undefined}
          hideTerminalOnly={hideTerminalOnly}
          suggestion={suggests ? offered : undefined}
          onDismissSuggestion={hideSuggestion}
        />
      )}
      <div className="composer-actions">
        {canAttach && (
          <AttachButton
            disabled={busy || held}
            onFiles={addFiles}
            {...(imagesOnly ? { accept: "image/*" } : {})}
          />
        )}
        {!canAttach && mode !== "none" && tooOldForFiles(machine) && (
          <AttachButton onFiles={addFiles} onRefused={noFiles.refuse} />
        )}
        {chipSession && (
          <SessionModelChip
            session={chipSession}
            provider={provider}
            canContinue={onContinue !== undefined}
            phone={phone}
            locked={busy || held}
            openRequest={openRequest}
            onContinueChoice={setChoice}
            onApplied={() => onSettingsApplied?.()}
            onError={setSettingError}
          />
        )}
        {chipSession && (
          <PermissionModeChip
            session={chipSession}
            provider={provider}
            resting={continuing}
            locked={busy || held}
            choice={modeChoice}
            phone={phone}
            onContinueChoice={setModeChoice}
            onApplied={() => onSettingsApplied?.()}
            onError={setSettingError}
          />
        )}
        <ContextRing
          provider={provider}
          sessionId={sessionId}
          context={context}
          {...(loadContext ? { load: loadContext } : {})}
        />
        {/* FB-129: nothing to interrupt or stop: one icon says why. */}
        {!steer.interrupt && !steer.stop && writable && (
          <SessionStateIcon
            {...stateNote({ state, reasonCode: steer.reason, reason, continues: continuing })}
          />
        )}
        {showInterrupt && steer.interrupt && (
          <ComposerIconButton
            kind="interrupt"
            label={t("composer.interrupt")}
            disabled={busy}
            onClick={() => void run(onInterrupt)}
          />
        )}
        {(steer.stop || (writable && steer.interrupt)) && (
          <ComposerIconButton
            kind="stop"
            label={t("composer.stop")}
            disabled={!steer.stop || busy}
            reason={steer.stop ? null : reason}
            onClick={() => void run(onStop)}
          />
        )}
        {writable && (
          <ComposerIconButton
            kind="send"
            label={continuing ? t("composer.continue") : t("composer.send")}
            disabled={
              busy || held || mode === "none" || (text.trim().length === 0 && attached.length === 0)
            }
          />
        )}
      </div>
      {/* Without a composer the sentence is all that explains the empty place (FB-129). */}
      {mode === "none" && sentence && <p className="muted small steer-reason">{sentence}</p>}
      <OutcomeNotice
        state={outcome.state}
        machine={machine}
        text={text}
        hasFiles={attached.length > 0}
        onDrop={outcome.drop}
        onDismiss={outcome.dismiss}
      />
    </form>
  );
}

/** Why another computer's session without a composer takes no commands. */
export function AwayLine({ machine, reason }: { machine: ProjectMachine; reason: string | null }) {
  const text = machineSessionText(machine, useNow(15_000), reason);
  return text === null ? null : <p className="muted small steer-reason">{text}</p>;
}

/** FB-131: the rail's results that the composer reports. */
type ResultNotice = "error" | "setting" | "files";

/** FB-75: the composer's icons, drawn like the paperclip (24-unit box, 18 px, currentColor). */
const COMPOSER_ICONS = {
  // A paper plane: Send, and Continue for a resting session.
  send: (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
      <path
        d="M20.5 3.5 10.2 13.8M20.5 3.5 14 20.5l-3.8-6.7L3.5 10z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ),
  // Two bars: interrupt the running turn, the session stays.
  interrupt: (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
      <rect x="6.5" y="5" width="3.8" height="14" rx="1.2" fill="currentColor" />
      <rect x="13.7" y="5" width="3.8" height="14" rx="1.2" fill="currentColor" />
    </svg>
  ),
  // A square: stop the session's process.
  stop: (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
      <rect x="5.5" y="5.5" width="13" height="13" rx="2.5" fill="currentColor" />
    </svg>
  ),
} as const;

/**
 * FB-75: a compact icon button of the composer row. Its name is the accessible name and the
 * tooltip (hover and keyboard focus); a disabled button's tooltip adds why. Send is the form's
 * submit button and keeps the accent.
 */
export function ComposerIconButton({
  kind,
  label,
  disabled,
  reason = null,
  onClick,
}: {
  kind: keyof typeof COMPOSER_ICONS;
  label: string;
  disabled: boolean;
  /** Why the button is off; shown in the tooltip and as its description. */
  reason?: string | null;
  /** Absent for Send, which submits the form. */
  onClick?: () => void;
}) {
  const tip = disabled && reason ? `${label} · ${reason}` : label;
  return (
    <button
      type={kind === "send" ? "submit" : "button"}
      className={`icon-btn has-tip composer-${kind}`}
      aria-label={label}
      aria-description={disabled && reason ? reason : undefined}
      data-tip={tip}
      disabled={disabled}
      onClick={onClick}
    >
      {COMPOSER_ICONS[kind]}
    </button>
  );
}

/**
 * Every open request of the session (its subagents' included), pinned above the composer as the
 * same card as `/attention/:id` (E03 story 3, AD-55): it is gone once the request leaves the
 * open list.
 */
export function PinnedRequests({
  sessionId,
  attention,
  renderRequest = (id) => <AttentionRequest attentionId={id} variant="pinned" />,
}: {
  sessionId: string;
  attention: readonly AttentionSummary[];
  /** The card of one request (a test stand-in for the live `AttentionRequest`). */
  renderRequest?: (attentionId: string) => ReactNode;
}) {
  const now = useNow(15_000);
  const mine = attention.filter((a) => a.sessionId === sessionId && a.state === "open");
  if (mine.length === 0) return null;
  return (
    <section className="pinned-requests" aria-label={t("conversation.pinnedLabel")}>
      {mine.map((request, index) => (
        <div key={request.id} className="pinned-request" data-attention-id={request.id}>
          {index === 0 ? (
            renderRequest(request.id)
          ) : (
            // The others wait collapsed to one line each and open in place.
            <details className="pinned-collapsed">
              <summary>
                {kindLabel(request.kind)} · {visibleText(request.toolName)} ·{" "}
                {t("attention.waiting")} {relativeSince(request.openedAt, now)}
              </summary>
              {renderRequest(request.id)}
            </details>
          )}
        </div>
      ))}
    </section>
  );
}

/** The conversation store of a session or subagent, started while mounted, and its state. */
export function useConversation(
  sessionId: string,
  agentId: string | null,
): { store: ConversationStore; state: ConversationState } {
  const store = useMemo(
    () =>
      new ConversationStore({
        sessionId,
        agentId,
        loadPage: (before, limit) =>
          session.authed((token) =>
            agentId === null
              ? fetchConversation(token, sessionId, { before, limit })
              : fetchSubagentConversation(token, sessionId, agentId, { before, limit }),
          ),
        ...(agentId === null ? { socket: events } : {}),
        describeError: conversationFailureText,
      }),
    [sessionId, agentId],
  );
  useEffect(() => {
    store.start();
    return () => store.stop();
  }, [store]);
  const state = useSyncExternalStore(store.subscribe, store.getState);
  return { store, state };
}

/**
 * FB-85: whether the session is live for its question cards. The roster follows the session as it
 * is continued or stops, the page flag is only as old as the newest page; a subagent trace and a
 * session the roster lacks keep the page flag.
 */
export function questionsLive(
  agentId: string | null,
  rosterSession: Pick<Session, "live"> | undefined,
  pageLive: boolean,
): boolean {
  return agentId === null && rosterSession ? rosterSession.live : pageLive;
}

/**
 * The status word of a session's header ("активна" / "неактивна"): the roster's word when it
 * lists the session, so it follows a continue or a stop without a reload of the page.
 */
export function headerStatus(
  rosterSession: Pick<Session, "live"> | undefined,
  state: Pick<ConversationState, "live" | "stream" | "truncated">,
): Pick<ConversationState, "live" | "stream" | "truncated"> {
  return { ...state, live: questionsLive(null, rosterSession, state.live) };
}

/** The page's error; while its computer is away it says so, never that the log may be deleted. */
export function conversationErrorText(
  error: string | null,
  provider: Pick<WebProvider, "machine">,
): string | null {
  const { machine } = provider;
  if (error === null || machine === undefined || machine.link === "online") return error;
  return t("machines.conversationAway", { name: machine.label });
}

/**
 * The conversation proper, shared by the desktop panel and the phone page: status line, the
 * error, anchors and search (a session's own conversation only), and the scroll area with the
 * items. The caller puts it in a column whose height is bounded; the area scrolls by itself.
 */
export function ConversationView({
  store,
  state,
  sessionId,
  agentId,
  navExtra,
  navStart,
  navActions,
  statusInHeader = false,
  projectId,
  provider = LEGACY_PROVIDER,
  rosterSession,
}: {
  /** FB-85: the roster's session; its `live` decides which questions are still open. */
  rosterSession?: Pick<Session, "live" | "state"> | undefined;
  /** FB-49: the session's provider: the outline, search and texts follow its capabilities. */
  provider?: WebProvider;
  store: ConversationStore;
  state: ConversationState;
  sessionId: string;
  agentId: string | null;
  /** FB-72: the session's project, for the model names of setting-change items. */
  projectId?: string | undefined;
  /** Shown in the tools panel under the search and the lists (shared files, the desktop link). */
  navExtra?: ReactNode;
  /** FB-70: first in row 2 (the desktop header's tabs). */
  navStart?: ReactNode;
  /** FB-70: between the steps and the tools toggle (the phone's Interrupt). */
  navActions?: ReactNode;
  /** FB-70: the header shows the status chip itself, so row 2 leaves it out. */
  statusInHeader?: boolean;
}) {
  const scroll = useRef<ConversationScrollHandle>(null);
  const shown = useMemo(() => visibleItems(state.items), [state.items]);
  const pending = usePendingMessages({
    sessionId: agentId === null ? sessionId : null,
    items: state.items,
    hasOlder: state.olderCursor !== null,
    ready: state.phase === "ready",
    quiet: turnOver(rosterSession),
    read: () => session.authed((token) => fetchConversation(token, sessionId, { before: null })),
    reload: () => void store.reload(),
  });
  // FB-128: the tick pops only for a message this view has seen waiting.
  const waited = useRef({ sessionId, ids: new Set<string>() });
  if (waited.current.sessionId !== sessionId) waited.current = { sessionId, ids: new Set() };
  for (const message of pending) waited.current.ids.add(message.agentMessageId);
  const jumps = useRef(0);
  const [mark, setMark] = useState<SearchMark>(NO_MARK);
  const jump = useCallback(
    async (itemId: string) => {
      const mine = ++jumps.current;
      let result = await store.loadUntil(itemId);
      if (result === "missing" && mine === jumps.current) {
        // Not in any older page: it may be newer than the newest held (a lagging stream).
        await store.reload();
        result = await store.loadUntil(itemId);
      }
      if (result === "held" && mine === jumps.current) {
        // After the commit that put the older items on top.
        requestAnimationFrame(() => {
          if (mine === jumps.current) scroll.current?.scrollToItem(itemId);
        });
      }
      return result;
    },
    [store],
  );
  const reload = () => void store.reload();
  const refused = streamRefusedText(state);
  // FB-83 R5: a page that failed while its computer was away is read again when it is back:
  // the user is told to look there before sending a text again.
  const away = provider.machine !== undefined && provider.machine.link !== "online";
  const failed = state.error !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the link's return reads again
  useEffect(() => {
    if (provider.machine !== undefined && !away && failed) void store.reload();
  }, [away, store]);
  const errorText = conversationErrorText(state.error, provider);
  const names = useProjectSettingNames(
    projectId,
    undefined,
    requestProviderId(provider),
    provider.machine === undefined ? undefined : sessionId,
  );
  // FB-72: setting-change items are ↑↓ stops and search hits; the core's outline lacks them.
  const held = useRef(state.items);
  held.current = state.items;
  const heldNames = useRef(names);
  heldNames.current = names;
  const settingCount = state.items.filter((item) => item.kind === "setting_change").length;
  const heldProvider = useRef(provider);
  heldProvider.current = provider;
  const loadOutline = useCallback(
    async (q?: string) => {
      const outline = await session.authed((token) => fetchOutline(token, sessionId, q));
      return mergeOutline(
        outline,
        settingOutlineEntries(held.current, heldNames.current, q ?? null, (mode) =>
          modeName(heldProvider.current, mode),
        ),
        q ?? null,
      );
    },
    [sessionId],
  );
  return (
    <ProviderContext.Provider value={provider}>
      <SettingNamesContext.Provider value={names}>
        {/* A subagent trace has no navigation: its status line, with Reload, stands alone. */}
        {agentId !== null && <ConversationStatus state={state} onReload={reload} />}
        {agentId === null && (
          <ConversationNav
            start={navStart}
            leading={
              statusInHeader ? undefined : (
                <ConversationStatus
                  state={headerStatus(rosterSession, state)}
                  onReload={reload}
                  inline
                  short
                />
              )
            }
            actions={navActions}
            extra={
              <>
                <ConversationStatusDetails state={state} onReload={reload} />
                {navExtra}
              </>
            }
            disabled={state.phase !== "ready"}
            loadOutline={loadOutline}
            onJump={jump}
            onHighlight={setMark}
            getPositions={() => scroll.current?.userPositions() ?? null}
            headItemId={`${state.items.at(-1)?.itemId ?? ""}|${settingCount}`}
            headAt={state.items.at(-1)?.at ?? null}
            describeError={conversationFailureText}
            outline={can(provider, "conversation.outline")}
            assistantName={providerText(provider, "assistant.name") ?? undefined}
          />
        )}
        {/* A refused stream and a read error never hide in the closed panel (FB-22). */}
        {agentId === null && (state.error || refused !== null) && (
          <p className="conversation-warning small" role="alert">
            {errorText ? <span className="error">{errorText}</span> : refused}
            {" · "}
            <button type="button" className="link-button" onClick={reload}>
              {t("conversation.reload")}
            </button>
          </p>
        )}
        {agentId !== null && state.error && (
          <p className="error" role="alert">
            {errorText}
          </p>
        )}
        <SearchMarkContext.Provider value={mark}>
          <ConversationScroll ref={scroll} items={shown}>
            {state.phase === "loading" && <ConversationSkeleton />}
            {state.phase === "ready" && state.items.length === 0 && pending.length === 0 && (
              <p className="muted conversation-empty">{t("conversation.empty")}</p>
            )}
            <ConversationItems
              items={state.items}
              sessionId={sessionId}
              hasEarlier={state.olderCursor !== null}
              loadingEarlier={state.loadingEarlier}
              onLoadEarlier={() => void store.loadEarlier()}
              live={questionsLive(agentId, rosterSession, state.live)}
              marks={agentId === null}
              turnedRead={waited.current.ids}
            />
            <PendingList messages={pending} />
          </ConversationScroll>
        </SearchMarkContext.Provider>
      </SettingNamesContext.Provider>
    </ProviderContext.Provider>
  );
}

/** FB-70: the Розмова / Сторож tabs, first in row 2 of the desktop header. */
function ConversationTabs({
  tab,
  onTab,
}: {
  tab: "conversation" | "watchdog";
  onTab: (tab: "conversation" | "watchdog") => void;
}) {
  return (
    <div className="conversation-tabs" role="tablist" aria-label={t("conversation.viewsLabel")}>
      {(["conversation", "watchdog"] as const).map((name) => (
        <button
          key={name}
          type="button"
          role="tab"
          aria-selected={tab === name}
          className={tab === name ? "tab active" : "tab"}
          onClick={() => onTab(name)}
        >
          {name === "conversation"
            ? t("conversation.tabConversation")
            : t("conversation.tabWatchdog")}
        </button>
      ))}
    </div>
  );
}

/** FB-70 D4: the tools panel's visible path to renaming (touch and keyboard users). */
export function RenameItem({ onRename }: { onRename: () => void }) {
  return (
    <p className="rename-item">
      <button type="button" className="link-button" onClick={onRename}>
        {t("rename.action")}
      </button>
    </p>
  );
}

/**
 * `/sessions/:sessionId` (live, beside the sidebar) and `/sessions/:id/subagents/:agentId`
 * (read-only trace): the core's pages, then live items appended as they arrive.
 */
export function ConversationPanel({
  sessionId,
  agentId,
}: {
  sessionId: string;
  agentId: string | null;
}) {
  const { sessions, attention, subagents, projects, phase: rosterPhase } = useRoster();
  const [pickedTab, setTab] = useState<"conversation" | "watchdog">("conversation");
  // FB-70: the heading's rename field, opened by a double click, F2/Enter or the tools panel.
  const [renaming, setRenaming] = useState(false);
  const agentTypes = useMemo(
    () =>
      new Map(
        subagents.filter((a) => a.sessionId === sessionId).map((a) => [a.agentId, a.agentType]),
      ),
    [subagents, sessionId],
  );
  const { store, state } = useConversation(sessionId, agentId);
  const rosterSession = sessions.find((s) => s.sessionId === sessionId);
  const providers = useProviders();
  const provider = providerOfSession(providers, rosterSession, sessionId);
  // A history-only session of a provider that is not connected is still shown (read-only, neutral texts).
  const hasConversation =
    can(provider, "conversation") || (rosterSession === undefined && provider.id === "");
  // The watchdog log belongs to providers that track subagents (FB-49).
  const hasWatchdog = can(provider, "subagents");
  // Without a conversation view the watchdog log is the only tab there is.
  const tab = !hasConversation && hasWatchdog ? "watchdog" : pickedTab;
  const {
    project,
    projectId: headerProjectId,
    title,
  } = headerSource(sessionId, rosterSession, state.session, projects);
  const projectName = project?.name;
  const fullTitle = `${title}${
    agentId !== null ? t("conversation.subagentHeading", { id: agentId.slice(0, 8) }) : ""
  }`;
  // FB-83: another computer's session; its controls follow `steer` like any other.
  const machine = sessionMachine(providers, provider, project);
  const now = useNow(15_000);
  const controls = panelControls(agentId, rosterSession, state, can(provider, "continue"));
  const composer = composerFor(controls.composer, machine, now);
  const conditions = useSessionConditions({
    warning: controls.warning,
    provider,
    machine: explainedInPlace(composer) ? null : machine,
    reason: machineSteerReason(provider, controls.composer?.steer),
  });
  const takeOverOpen = useTakeOverRequest(sessionPath(sessionId));
  // FB-26: showing the main conversation on a visible page marks its update seen.
  useMarkSeen(
    sessionId,
    rosterSession?.unseenTurnEndAt,
    agentId === null && tab === "conversation",
  );
  // FB-16: the conversation closes with its session (also from one of its subagent traces).
  useCloseOnRemoval(sessionId, "/");
  useRefreshStatusOnLeave(
    sessionId,
    rosterSession !== undefined,
    () => void store.refreshStatus(),
    agentId === null,
  );

  return (
    <section className="conversation-panel" aria-label={t("conversation.panelLabel")}>
      <header className="conversation-head">
        {agentId === null ? (
          <a
            className="conversation-back"
            href="/"
            onClick={linkTo("/")}
            aria-label={t("conversation.closeLabel")}
            title={t("conversation.closeLabel")}
          >
            {t("conversation.close")}
          </a>
        ) : (
          <a
            className="conversation-back"
            href={sessionPath(sessionId)}
            onClick={linkTo(sessionPath(sessionId))}
            aria-label={t("conversation.backToSessionLabel")}
            title={t("conversation.backToSessionLabel")}
          >
            {t("conversation.backToSession")}
          </a>
        )}
        <ConversationTitle
          title={fullTitle}
          projectName={projectName}
          projectColor={project?.color}
          machineLabel={machine?.label}
          machineIcon={machine && <MachineOsIcon machine={machine} />}
          usage={
            agentId === null ? <UsageIndicator provider={provider} store={usageStore} /> : undefined
          }
          status={
            agentId === null ? (
              <ConversationStatus
                state={headerStatus(rosterSession, state)}
                onReload={() => void store.reload()}
                inline
                short
              />
            ) : undefined
          }
        >
          {agentId === null && rosterSession ? (
            <RenameableHeading
              session={rosterSession}
              heading={fullTitle}
              editing={renaming}
              onEditingChange={setRenaming}
              provider={provider}
            />
          ) : null}
        </ConversationTitle>
      </header>
      {agentId === null && rosterSession && (
        <TakeOverControl
          key={sessionId}
          session={composerFor(rosterSession, machine, now) ?? rosterSession}
          initialOpen={takeOverOpen}
          provider={provider}
          onTakeOver={(text, commandId, settings) =>
            session.authed((token) =>
              continueSession(token, { sessionId, text, takeOver: true, ...settings }, commandId),
            )
          }
        />
      )}
      {agentId === null && hasWatchdog && tab === "watchdog" && (
        <div className="conversation-nav conversation-nav-compact">
          <div className="conversation-nav-bar">
            <ConversationTabs tab={tab} onTab={setTab} />
          </div>
        </div>
      )}
      {agentId === null && hasWatchdog && tab === "watchdog" && (
        <div className="panel-scroll">
          <WatchdogLog
            sessionId={sessionId}
            loadPage={(before) =>
              session.authed((token) => getWatchdogLog(token, sessionId, { before }))
            }
            socket={events}
            agentTypes={agentTypes}
            phase={rosterPhase}
          />
        </div>
      )}
      {(agentId !== null || tab === "conversation" || !hasWatchdog) && (
        <>
          {hasConversation && (
            <ConversationView
              store={store}
              state={state}
              sessionId={sessionId}
              agentId={agentId}
              statusInHeader={true}
              projectId={headerProjectId}
              rosterSession={rosterSession}
              provider={provider}
              navStart={
                agentId === null && hasWatchdog ? (
                  <ConversationTabs tab={tab} onTab={setTab} />
                ) : undefined
              }
              navExtra={
                agentId === null ? (
                  <>
                    {rosterSession && <RenameItem onRename={() => setRenaming(true)} />}
                    <OpenSessionThere sessionId={sessionId} />
                    <BackgroundTasks tasks={rosterSession?.backgroundTasks} />
                    {(machine === null || can(provider, "artifacts")) && (
                      <details className="shared-files">
                        <summary>
                          {rosterSession
                            ? t("conversation.sharedFilesCount", { n: rosterSession.artifactCount })
                            : t("conversation.sharedFiles")}
                        </summary>
                        <ArtifactsPanel
                          sessionId={sessionId}
                          {...(machine === null
                            ? {}
                            : {
                                far: {
                                  name: machine.label || t("machines.unnamed"),
                                  link: machine.status?.link,
                                  count: rosterSession?.artifactCount,
                                },
                              })}
                        />
                      </details>
                    )}
                  </>
                ) : undefined
              }
            />
          )}
          <div className="panel-foot">
            {agentId === null && (
              <AccountAlertBanner alert={rosterSession?.alert} provider={provider} />
            )}
            {agentId === null && restoreNoticeShown(rosterSession, rosterPhase, state) && (
              <RestoreNotice sessionId={sessionId} onRestored={() => void store.refreshStatus()} />
            )}
            {agentId === null && <PinnedRequests sessionId={sessionId} attention={attention} />}
            {agentId === null && (
              <NoticeRail key={`notices:${sessionId}`} scope={sessionId} conditions={conditions} />
            )}
            {agentId === null && composer === null && machine !== null && (
              <AwayLine
                machine={machine}
                reason={machineSteerReason(provider, controls.composer?.steer)}
              />
            )}
            {composer !== null && (
              <SteerControls
                key={sessionId}
                session={composer}
                state={rosterSession?.state}
                sessionId={sessionId}
                onSend={(text, attachments, commandId) =>
                  session.authed((token) =>
                    sendMessage(token, sessionId, text, attachments, commandId),
                  )
                }
                commands={{
                  sessionId,
                  load: () =>
                    session.authed((token) =>
                      getComposerCommands(
                        token,
                        sessionId,
                        rosterSession !== undefined,
                        headerProjectId,
                        requestProviderId(provider),
                      ),
                    ),
                  socket: events,
                }}
                onInterrupt={() => session.authed((token) => interruptSession(token, sessionId))}
                onStop={() => session.authed((token) => stopSession(token, sessionId))}
                onContinue={(text, attachments, settings, commandId) =>
                  session.authed((token) =>
                    continueSession(
                      token,
                      {
                        sessionId,
                        text,
                        ...(attachments ? { attachments } : {}),
                        ...settings,
                      },
                      commandId,
                    ),
                  )
                }
                chipSession={rosterSession}
                suggestion={rosterSession?.suggestion}
                context={rosterSession?.context}
                loadContext={() => session.authed((token) => getSessionContext(token, sessionId))}
                provider={provider}
                onSettingsApplied={() => void store.reload()}
              />
            )}
          </div>
        </>
      )}
    </section>
  );
}
