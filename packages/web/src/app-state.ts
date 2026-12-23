import { readEventData } from "@agent-hub/client/internal";
import { DeviceUpdatedData, EventTypes, visibleText } from "@agent-hub/contract";
import { useSyncExternalStore } from "react";
import { listDevices } from "./api/devices.ts";
import { EventSocket } from "./api/events.ts";
import { fetchSnapshot } from "./api/projects.ts";
import { fetchPushKey, pushSubscribe, pushTest, pushUnsubscribe } from "./api/push.ts";
import { getProviderUsage, refreshProviderUsage } from "./api/usage.ts";
import { type SessionState, session } from "./auth/session.ts";
import { browserNotifierDeps, DesktopNotifier } from "./notify/desktop.ts";
import { browserPushApi, PushAlerts } from "./notify/push.ts";
import { isPhonePath } from "./phone/routes.ts";
import { effectiveProviders } from "./providers/capabilities.ts";
import { projectTitleById } from "./providers/machines.ts";
import { navigate } from "./router.ts";
import { isProjectActive } from "./state/inactive.ts";
import { modePicks } from "./state/mode-picks.ts";
import { type RosterState, RosterStore } from "./state/roster.ts";
import { UsageStore } from "./state/usage.ts";

/** The one event socket of the app; it resumes from the roster store's position. */
export const events = new EventSocket({ session, resume: () => roster.position() });

/** The one roster store: snapshot, then the event socket (started by the store). */
export const roster: RosterStore = new RosterStore({
  socket: events,
  loadSnapshot: async () => {
    const snapshot = await session.authed((token) => fetchSnapshot(token));
    // A `device.updated` may have been missed (held bus, resync): read this device's push state.
    const before = session.corePush();
    void session
      .authed((token) => listDevices(token))
      .then((items) => {
        const self = items.find((device) => device.current);
        // Anything newer (the switch, an event) that arrived meanwhile wins over this answer.
        if (self && session.corePush() === before) session.applyDeviceUpdate(self);
      })
      .catch(() => {});
    return snapshot;
  },
});

// FB-110: a pick for a resting session's continue is over once the session runs.
roster.subscribe(() => modePicks.forgetRunning(roster.getState().sessions));

/** FB-49 P8: usage snapshots per provider (memory only), for the composer's indicator. */
export const usageStore = new UsageStore({
  socket: events,
  authed: (action) => session.authed(action),
  fetch: getProviderUsage,
  refresh: refreshProviderUsage,
});

/**
 * Desktop notifications of this window (E03 AD-57): one per `attention.opened` from the event
 * socket (never from the snapshot), while unfocused and opted in; closed on resolve.
 */
export const desktopNotifier = new DesktopNotifier(
  browserNotifierDeps({
    enabled: () => session.notifyStored(),
    // One alert per device: a device the core holds a push subscription for shows none itself.
    pushCovered: () => session.corePush() === "on",
    projectName: (projectId) => {
      const { projects, providers } = roster.getState();
      const title = projectTitleById(projects, effectiveProviders(providers), projectId);
      // A name of another computer may hold characters that reorder the line it is shown in.
      return title === null ? null : visibleText(title);
    },
    projectActive: (projectId) => isProjectActive(roster.getState().projects, projectId),
    open: (path) => {
      window.focus();
      navigate(path);
    },
  }),
);
events.onEvent((event) => {
  void desktopNotifier.handle(event);
  // `device.updated` carries the device's new push state (E06 AD-75).
  if (event.type === EventTypes.deviceUpdated) {
    const data = readEventData(DeviceUpdatedData, event.data);
    if (data) session.applyDeviceUpdate(data.device);
  }
});

/** Push alerts of this device: the switch in Settings and the re-subscribe on open. */
export const pushAlerts = new PushAlerts({
  browser: browserPushApi(),
  session,
  api: { fetchPushKey, pushSubscribe, pushUnsubscribe, pushTest },
  layout: () => (isPhonePath(window.location.pathname) ? "phone" : "desktop"),
});
// When this device wants alerts but the core holds no subscription, subscribe again on open.
session.subscribe(() => {
  void pushAlerts.reconcile();
});

export function useSession(): SessionState {
  return useSyncExternalStore(session.subscribe, session.getState);
}

export function useRoster(): RosterState {
  return useSyncExternalStore(roster.subscribe, roster.getState);
}

/** The alerts switch's state; re-renders when the session or a note changes. */
export function useAlertsNote(): string | null {
  return useSyncExternalStore(pushAlerts.subscribe, pushAlerts.getNote);
}
