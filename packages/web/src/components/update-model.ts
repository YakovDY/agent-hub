import type { UpdateStatus } from "@agent-hub/contract";
import { formatDateTime } from "../i18n/format.ts";
import { messages, t } from "../i18n/uk.ts";
import type { UpdateSupport } from "../state/updates.ts";

/** The one main button the card shows; none while something runs. */
export type UpdateButton = { kind: "check" } | { kind: "install"; version: string };

export interface UpdateView {
  /** `quiet`: nothing to do or no support; `busy`: something runs; `warn`: it needs a look. */
  tone: "quiet" | "ok" | "busy" | "warn";
  /** The one status line, plain Ukrainian. */
  line: string;
  /** "Остання перевірка: …"; null when there was none or it is not worth a line. */
  lastCheck: string | null;
  button: UpdateButton | null;
  /** The new version's notes, as text; null when none or none to show. */
  notes: { version: string; text: string } | null;
  /** The install needs the user's consent to a settings change first. */
  settingsPlan: { plan: string | null } | null;
  /** Going back is possible (the quiet link of the card). */
  rollback: { version: string; losesData: boolean } | null;
}

/** The words of a reason code; an unknown code is shown as it is. */
export function reasonText(code: string): string {
  const key = `updates.reason.${code}`;
  const message = (messages as Record<string, unknown>)[key];
  return typeof message === "string" ? t(key as "updates.reason.network") : code;
}

const reasonSuffix = (code: string | null): string =>
  code === null ? "" : t("updates.reasonPrefix", { text: reasonText(code) });

const WAITING: Record<string, "updates.line.waiting.approval" | "updates.line.waiting.launch"> = {
  approval: "updates.line.waiting.approval",
  launch: "updates.line.waiting.launch",
};

/** States in which going back would race something else, or does not apply. */
const NO_ROLLBACK = new Set(["off", "checking", "downloading", "waiting", "installing"]);

function viewOf(status: UpdateStatus): Omit<UpdateView, "rollback"> {
  const offer = status.offer;
  const lastCheck =
    status.checkedAt === null
      ? null
      : t("updates.lastCheck", { time: formatDateTime(status.checkedAt) });
  const check: UpdateButton = { kind: "check" };
  const base = { lastCheck, button: null, notes: null, settingsPlan: null };
  switch (status.state) {
    case "off":
      return { ...base, tone: "quiet", line: t("updates.line.off"), lastCheck: null };
    case "unknown":
      return { ...base, tone: "quiet", line: t("updates.line.unknown"), button: check };
    case "current":
      return { ...base, tone: "ok", line: t("updates.line.current"), button: check };
    case "cannot_check":
      // Never reads as up to date: the line says the opposite, the time is of the last answer.
      return {
        ...base,
        tone: "warn",
        line: t("updates.line.cannotCheck", { reason: reasonSuffix(status.reason) }),
        button: check,
      };
    case "checking":
      return { ...base, tone: "busy", line: t("updates.line.checking") };
    case "downloading":
      return {
        ...base,
        tone: "busy",
        line: t("updates.line.downloading", { version: offer?.version ?? null }),
      };
    case "ready": {
      if (offer === null)
        return { ...base, tone: "quiet", line: t("updates.line.unknown"), button: check };
      return {
        ...base,
        tone: "ok",
        line: t("updates.line.ready", { version: offer.version }),
        button: { kind: "install", version: offer.version },
        notes: offer.notes ? { version: offer.version, text: offer.notes } : null,
        settingsPlan: offer.settingsChanged ? { plan: offer.settingsPlan } : null,
      };
    }
    case "waiting": {
      const key = WAITING[status.reason ?? ""] ?? "updates.line.waiting.other";
      return { ...base, tone: "busy", line: t(key) };
    }
    case "installing":
      return {
        ...base,
        tone: "busy",
        line: t("updates.line.installing", { version: offer?.version ?? null }),
      };
    case "failed":
      return {
        ...base,
        tone: "warn",
        line: t("updates.line.failed", { reason: reasonSuffix(status.reason) }),
        button: check,
      };
    case "rolled_back":
      return {
        ...base,
        tone: "warn",
        line: t("updates.line.rolledBack", {
          failed: status.failedVersion,
          current: status.version,
          reason:
            status.reason === null
              ? ""
              : t("updates.rolledBackReason", { text: reasonText(status.reason) }),
        }),
        button: check,
      };
    default:
      // An unknown state of a newer core: shown as up to date, without a time.
      return {
        ...base,
        tone: "quiet",
        line: t("updates.line.current"),
        lastCheck: null,
        button: check,
      };
  }
}

/**
 * The card's content for the store's state. `support: "no"` (an old core without the route, or a
 * hub from a checkout) and `off` show one quiet line and no button; before the first answer
 * nothing is shown (null).
 */
export function updateView(input: {
  status: UpdateStatus | null;
  support: UpdateSupport;
}): UpdateView | null {
  const { status, support } = input;
  if (status === null) {
    if (support !== "no") return null;
    return {
      tone: "quiet",
      line: t("updates.line.off"),
      lastCheck: null,
      button: null,
      notes: null,
      settingsPlan: null,
      rollback: null,
    };
  }
  const view = viewOf(status);
  const rollback =
    status.previous !== null && !NO_ROLLBACK.has(status.state)
      ? { version: status.previous.version, losesData: status.previous.losesData }
      : null;
  return { ...view, rollback };
}

/** The words for a refusal code of the core (or `network`). */
export function updateErrorText(code: string): string {
  const key = `updates.error.${code}`;
  const message = (messages as Record<string, unknown>)[key];
  return typeof message === "string"
    ? t(key as "updates.error.update_busy")
    : t("updates.error.other", { code });
}
