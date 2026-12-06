import type { Health, Session } from "@agent-hub/contract";
import { t } from "../i18n/uk.ts";

/** No hook for this long while sessions are live means the hooks are probably not installed. */
export const NO_HOOK_MS = 10 * 60_000;

export interface HealthBannerProps {
  health: Health;
  sessions: readonly Session[];
  /** `core.startedAt` of the snapshot: a core that just started has not missed hooks yet. */
  coreStartedAt: string | null;
  now: number;
}

/**
 * True when sessions are live but the core has received no hook for `NO_HOOK_MS`, counted
 * from the later of the last hook and the core's start. It only compares times the core sent.
 */
export function hooksSilent(
  health: Health,
  sessions: readonly Session[],
  coreStartedAt: string | null,
  now: number,
): boolean {
  if (!sessions.some((session) => session.live)) return false;
  const times = [health.lastHookAt, coreStartedAt]
    .map((value) => (value === null ? Number.NaN : Date.parse(value)))
    .filter((value) => Number.isFinite(value));
  if (times.length === 0) return false;
  return now - Math.max(...times) > NO_HOOK_MS;
}

/**
 * The health banner: shown while the core's `claude agents --json` polls fail, or while
 * sessions are live and no hook has arrived for 10 minutes.
 */
export function HealthBanner({ health, sessions, coreStartedAt, now }: HealthBannerProps) {
  const pollFailing = health.agentsPoll === "failing";
  const silent = hooksSilent(health, sessions, coreStartedAt, now);
  if (!pollFailing && !silent) return null;
  return (
    <>
      {pollFailing && (
        <div className="banner health" role="alert" data-banner="agents-poll-failing">
          <strong>{t("banner.pollFailing.title")}</strong>{" "}
          <span className="muted">
            {t("banner.pollFailing.before")}
            <code>claude agents --json</code>
            {t("banner.pollFailing.after")}
          </span>
        </div>
      )}
      {silent && (
        <div className="banner health" role="alert" data-banner="no-hooks">
          <strong>{t("banner.noHooks.title")}</strong>{" "}
          <span className="muted">
            {t("banner.noHooks.before")}
            <code>agent-hub install</code>
            {t("banner.noHooks.after")}
          </span>
        </div>
      )}
    </>
  );
}
