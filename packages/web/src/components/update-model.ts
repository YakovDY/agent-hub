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
  /** FB-107: the device list could not be compared after a return; the user looks through it. */
  checkDevices: string | null;
  /** FB-108: the switch "install by itself"; null when the core has none. */
  auto: { on: boolean } | null;
  /** FB-108: "Оновлено з …"; null when the running version did not come by an update. */
  installed: string | null;
  /** Going back is possible (the quiet link of the card). */
  rollback: { version: string; losesData: boolean; settingsChanged: boolean } | null;
}

/** The words of a reason code; an unknown code says so and names the code. */
export function reasonText(code: string): string {
  const key = `updates.reason.${code}`;
  const message = (messages as Record<string, unknown>)[key];
  return typeof message === "string"
    ? t(key as "updates.reason.network")
    : t("updates.reason.unknown", { code });
}

const reasonSuffix = (code: string | null): string =>
  code === null ? "" : t("updates.reasonPrefix", { text: reasonText(code) });

const WAITING: Record<string, "updates.line.waiting.approval" | "updates.line.waiting.launch"> = {
  approval: "updates.line.waiting.approval",
  launch: "updates.line.waiting.launch",
};

/** States in which going back would race something else, or does not apply. */
const NO_ROLLBACK = new Set(["off", "checking", "downloading", "waiting", "installing"]);

/** The line of a `ready` version: what the switch does with it (FB-108). */
function readyLine(status: UpdateStatus, version: string): string {
  if (status.autoInstall !== true) return t("updates.line.ready", { version });
  if (status.offer?.settingsChanged) return t("updates.line.readyNeedsClick", { version });
  if (status.autoBlocked) return t("updates.line.readyBlocked", { version });
  return t("updates.line.readyAuto", { version });
}

function viewOf(
  status: UpdateStatus,
): Omit<UpdateView, "rollback" | "checkDevices" | "auto" | "installed"> {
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
      // A settings change whose list could not be made cannot be agreed to: check again.
      if (offer.settingsChanged && offer.settingsPlan === null) {
        return {
          ...base,
          tone: "warn",
          line: t("updates.line.noPlan", { version: offer.version }),
          button: check,
          notes: offer.notes ? { version: offer.version, text: offer.notes } : null,
        };
      }
      return {
        ...base,
        tone: "ok",
        line: readyLine(status, offer.version),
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
      // An unknown state of a newer core is never "up to date": only the version (the card's
      // own line) and the way to look again.
      return { ...base, tone: "quiet", line: "", lastCheck: null, button: check };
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
      checkDevices: null,
      auto: null,
      installed: null,
    };
  }
  const view = viewOf(status);
  const rollback =
    status.previous !== null && !NO_ROLLBACK.has(status.state)
      ? {
          version: status.previous.version,
          losesData: status.previous.losesData,
          settingsChanged: status.previous.settingsChanged === true,
        }
      : null;
  const checkDevices = status.devicesUnchecked === true ? t("updates.checkDevices") : null;
  const auto =
    status.autoInstall === undefined || status.state === "off" ? null : { on: status.autoInstall };
  const installed = status.lastInstalled
    ? t("updates.installed", {
        from: status.lastInstalled.from,
        time: formatDateTime(status.lastInstalled.at),
      })
    : null;
  return { ...view, rollback, checkDevices, auto, installed };
}

/** The words for a refusal code of the core (or `network`). */
export function updateErrorText(code: string): string {
  const key = `updates.error.${code}`;
  const message = (messages as Record<string, unknown>)[key];
  return typeof message === "string"
    ? t(key as "updates.error.update_busy")
    : t("updates.error.other", { code });
}
