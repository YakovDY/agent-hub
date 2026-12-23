/**
 * FB-110: a switch of the permission mode made in the hub, the same pill as a model switch.
 */
import type { ConversationItem, ConversationPermissionChange } from "@agent-hub/contract";
import { Fragment } from "react";
import { formatShortDateTime, formatTime } from "../i18n/format.ts";
import { t } from "../i18n/uk.ts";
import type { WebProvider } from "../providers/capabilities.ts";
import { PermissionModeGlyph } from "./PermissionModeGlyph.tsx";
import { modeChangeEnds, modeChangeText, modeName } from "./permission-mode-model.ts";
import { splitMatches } from "./search-mark.ts";

export function PermissionChangeView({
  item,
  change,
  provider,
  highlight,
}: {
  item: ConversationItem;
  change: ConversationPermissionChange;
  provider: WebProvider;
  highlight: { query: string; strong: boolean } | null;
}) {
  const name = (mode: string) => modeName(provider, mode);
  const ends = modeChangeEnds(change, name);
  const text = modeChangeText(change, name);
  const source = change.source === "hub" ? t("setting.from.hub") : t("setting.from.elsewhere");
  const when = item.at === null ? source : [formatShortDateTime(item.at), source].join(" · ");
  return (
    <div className="item item-setting" role="note" title={[text, when].join(" · ")}>
      <span className="visually-hidden">
        {t("mode.changeAria", ends)}
        {item.at !== null ? `, ${formatTime(item.at)}` : ""}
      </span>
      <span aria-hidden="true" className="setting-glyph">
        <PermissionModeGlyph mode={change.to} />
      </span>
      <span aria-hidden="true" className="setting-text">
        {highlight === null ? (
          <>
            <span className="setting-label">{t("mode.changeLabel")} </span>
            <b>{ends.from}</b> → <b>{ends.to}</b>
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
      {item.at !== null && (
        <time dateTime={item.at} className="item-time">
          {formatTime(item.at)}
        </time>
      )}
    </div>
  );
}
