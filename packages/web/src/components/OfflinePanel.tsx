import { useEffect, useState } from "react";
import { useRoster, useSession } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { AWAY_AFTER_MS, COLD_AFTER_MS, watchCore } from "../computers/core-watch.ts";
import { type RememberedComputer, readRemembered } from "../computers/remembered.ts";
import { t } from "../i18n/uk.ts";
import { updateInstalling, useUpdates } from "../state/updates.ts";

/** This hub's name as its address has it; null for a loopback one. */
export function hubName(hostname: string): string | null {
  if (/^[\d.]+$|^\[|^localhost$/.test(hostname)) return null;
  return hostname.split(".")[0] ?? null;
}

export function OfflineView({
  name,
  computers,
  phone,
}: {
  name: string | null;
  computers: readonly RememberedComputer[];
  phone: boolean;
}) {
  return (
    <aside className={phone ? "offline-panel offline-panel-phone" : "offline-panel"} role="status">
      <p className="offline-title">
        {name === null ? t("offline.titleThis") : t("offline.title", { name })}
      </p>
      <p className="muted small">{t("offline.open")}</p>
      <ul>
        {computers.map((computer) => (
          <li key={computer.coreId}>
            <a href={`${computer.pageOrigin}${phone ? "/m/" : "/"}`} rel="noreferrer">
              {computer.label}
            </a>
          </li>
        ))}
      </ul>
    </aside>
  );
}

/**
 * FB-116 (AD-130): when the own core does not answer, the other computers this device remembers,
 * as plain links. It goes away when the core answers.
 */
export function OfflinePanel({ phone }: { phone: boolean }) {
  const state = useSession();
  const { banner } = useRoster();
  const updates = useUpdates();
  const [away, setAway] = useState(false);
  const cold = state.status === "offline" || state.status === "failed";
  const lost = state.status === "ready" && banner !== null && banner.kind !== "resyncing";
  const trouble = (cold || lost) && !updateInstalling(updates);

  useEffect(() => {
    if (!trouble) {
      setAway(false);
      return;
    }
    return watchCore({ after: cold ? COLD_AFTER_MS : AWAY_AFTER_MS, onChange: setAway });
  }, [trouble, cold]);

  // Back again after a start without it: sign in by itself.
  useEffect(() => {
    if (!cold) return;
    return watchCore({
      after: COLD_AFTER_MS,
      onChange: (gone) => {
        if (!gone && session.getState().status === "offline") void session.start();
      },
    });
  }, [cold]);

  if (!away) return null;
  const computers = readRemembered();
  if (computers.length === 0) return null;
  return (
    <OfflineView name={hubName(window.location.hostname)} computers={computers} phone={phone} />
  );
}
