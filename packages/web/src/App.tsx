import { lazy, type ReactNode, Suspense, useEffect } from "react";
import { roster, useRoster, useSession } from "./app-state.ts";
import { session } from "./auth/session.ts";
import {
  connectionToast,
  connectionTrouble,
  restoredToast,
  useRestored,
} from "./components/Banner.tsx";
import { ComputersMenu } from "./components/ComputersMenu.tsx";
import { healthToasts } from "./components/HealthBanner.tsx";
import { useNow } from "./components/SessionRow.tsx";
import { type Toast, ToastStack } from "./components/ToastStack.tsx";
import { reloadToast, useStaleClient } from "./components/update-reload.tsx";
import { desktopRoute, type SidebarKind } from "./desktop-route.ts";
import { HubLayout } from "./HubLayout.tsx";
import { t } from "./i18n/uk.ts";
import { meadowOnOf, sidebarSideOf } from "./meadow-settings/sidebar.ts";
import { meadowSettings, useMeadowSettings } from "./meadow-settings/store.ts";
import { browserBadgeDeps, syncBadge } from "./notify/desktop.ts";
import { AttentionPage } from "./pages/AttentionPage.tsx";
import { HistoryPage, parseHistoryPath } from "./pages/HistoryPage.tsx";
import { HomePage } from "./pages/HomePage.tsx";
import { LaunchPage } from "./pages/LaunchPage.tsx";
import { MetricsPage } from "./pages/MetricsPage.tsx";
import { nextFromHash, PairPage } from "./pages/PairPage.tsx";
import { SettingsPage } from "./pages/SettingsPage.tsx";
import { deviceSignals, isPhoneDevice, phonePairRedirect } from "./phone/device.ts";
import { LayoutSwitch, useNarrowScreen } from "./phone/LayoutSwitch.tsx";
import { effectiveProviders } from "./providers/capabilities.ts";
import { countedAttention } from "./providers/machines.ts";
import {
  navigate,
  parseAttentionPath,
  parseConversationPath,
  parseLaunchPath,
  parseViewerPath,
  usePath,
  useSearch,
} from "./router.ts";
import { splitByProject } from "./state/inactive.ts";
import { updateInstalling, useUpdates } from "./state/updates.ts";
import { reloadUpdates, startUpdates, stopUpdates } from "./updates-wiring.ts";
import { useWideWindow } from "./wide.ts";

// The artifact viewer (Markdown renderer included) loads on first use, like the conversation.
const ArtifactPage = lazy(() =>
  import("./pages/ArtifactPage.tsx").then((module) => ({ default: module.ArtifactPage })),
);

// The conversation panel (and its Markdown renderer) loads on first use: a separate chunk.
const ConversationPanel = lazy(() =>
  import("./pages/ConversationPage.tsx").then((module) => ({ default: module.ConversationPanel })),
);

// The meadow and PixiJS load on first use, in their own chunks; only the desktop hub mounts them.
// A chunk that fails to load (core restarted on a new build, offline) leaves the meadow empty
// instead of throwing into the whole hub: the meadow mounts on every desktop route.
const Meadow = lazy(
  (): Promise<{ default: () => ReactNode }> =>
    import("./meadow/Meadow.tsx").catch((error: unknown) => {
      console.error("meadow: module failed to load", error);
      return { default: () => null };
    }),
);

/** App shell: routes and session; renders what the core reports, holds no hub logic (INV-1). */
export function App() {
  const state = useSession();
  const {
    banner,
    attention: openRequests,
    projects,
    sessions,
    health,
    coreStartedAt,
    coreVersion,
    epoch,
    providers,
    coreOs,
  } = useRoster();
  const updates = useUpdates();
  const staleClient = useStaleClient(coreVersion);
  const settings = useMeadowSettings();
  const { sidebarWidth } = settings;
  const now = useNow(15_000);
  const narrow = useNarrowScreen();
  const wide = useWideWindow();
  const restored = useRestored(banner !== null, connectionTrouble(banner));
  const path = usePath();
  const search = useSearch();
  const viewer = parseViewerPath(path, search);
  const historyProjectId = parseHistoryPath(path);
  const conversation = parseConversationPath(path);
  const launchProjectId = parseLaunchPath(path);
  const attention = parseAttentionPath(path);

  // Unpaired → the pairing screen (a phone's is `/m/pair`, FB-19); paired → off it.
  useEffect(() => {
    if (state.status === "unpaired" && path !== "/pair") {
      const phonePair = phonePairRedirect({ pathname: "/pair", hash: "" }, deviceSignals());
      // A full load, so the entry applies the phone app's manifest and title.
      if (phonePair) window.location.replace(phonePair);
      else navigate("/pair", { replace: true });
    }
    // Already paired here: the page asked for (FB-116), and the link's code stays unused.
    if (state.status === "ready" && path === "/pair") {
      navigate(nextFromHash() ?? "/", { replace: true });
    }
  }, [state.status, path]);

  // The roster loads the snapshot, then opens the socket; it runs only while signed in.
  useEffect(() => {
    if (state.status === "ready") roster.start();
    if (state.status === "unpaired") roster.stop();
  }, [state.status]);

  // FB-64 D4: the update state follows the session; a new core epoch reads it again.
  useEffect(() => {
    if (state.status === "ready") startUpdates();
    if (state.status === "unpaired") stopUpdates();
  }, [state.status]);
  useEffect(() => {
    if (state.status === "ready" && epoch !== null) reloadUpdates();
  }, [epoch, state.status]);

  // The Dock badge and the document title follow the open request count (E03 AD-57).
  const openCount =
    state.status === "ready"
      ? splitByProject(
          countedAttention(openRequests, projects, effectiveProviders(providers)),
          projects,
        ).active.length
      : 0;
  useEffect(() => {
    syncBadge(openCount, browserBadgeDeps());
  }, [openCount]);

  const route = desktopRoute(path, search);
  let hub: SidebarKind | null = null;
  let content: ReactNode;
  if (state.status === "loading") {
    content = <p className="muted">{t("common.loading")}</p>;
  } else if (state.status === "unpaired") {
    content = path === "/pair" ? <PairPage /> : null;
  } else if (state.status === "signing-in") {
    content = <p className="muted">{t("signin.progress", { name: state.deviceName })}</p>;
  } else if (state.status === "failed") {
    content = (
      <>
        <p className="error" role="alert">
          {t("signin.failedWithCode", {
            text: state.deviceName
              ? t("signin.failed", { name: state.deviceName })
              : t("signin.loadFailed"),
            code: state.code,
          })}
        </p>
        <button type="button" onClick={() => session.start()}>
          {t("common.retry")}
        </button>
      </>
    );
  } else if (state.status === "offline") {
    content = (
      <>
        <p className="error">{t("errors.networkDown")}</p>
        <button type="button" onClick={() => session.start()}>
          {t("common.retry")}
        </button>
      </>
    );
  } else if (route.layout === "full") {
    content =
      viewer === null ? (
        <PairPage />
      ) : (
        // `/artifacts/:artifactId` and `/sessions/:sessionId/file?path=` (E02 story 6).
        <Suspense fallback={<p className="muted">{t("common.loading")}</p>}>
          <ArtifactPage key={`${path}${search}`} route={viewer} />
        </Suspense>
      );
  } else {
    hub = route.sidebar;
    switch (route.sidebar) {
      case "settings":
        content = <SettingsPage />;
        break;
      case "metrics":
        content = <MetricsPage />;
        break;
      case "attention":
        content = (
          <AttentionPage
            key={attention?.attentionId ?? ""}
            attentionId={attention?.attentionId ?? null}
          />
        );
        break;
      case "launch":
        content = <LaunchPage key={launchProjectId} projectId={launchProjectId as string} />;
        break;
      case "history":
        content = <HistoryPage key={historyProjectId} projectId={historyProjectId as string} />;
        break;
      case "conversation":
        // The conversation panel in the sidebar, over the project list (R1).
        content = conversation && (
          <Suspense fallback={<p className="muted">{t("common.loading")}</p>}>
            <ConversationPanel
              key={`${conversation.sessionId}/${conversation.agentId ?? ""}`}
              sessionId={conversation.sessionId}
              agentId={conversation.agentId}
            />
          </Suspense>
        );
        break;
      default:
        content = <HomePage device={state.device} />;
    }
  }

  // Page-level notices float above the page and never move it (FB-25).
  const toasts: Toast[] = [];
  if (state.status === "ready") {
    const connection = connectionToast(banner, updateInstalling(updates));
    if (connection !== null) toasts.push(connection);
    else if (restored) toasts.push(restoredToast());
    toasts.push(...healthToasts({ health, sessions, coreStartedAt, now, providers, os: coreOs }));
    // FB-64: the hub was updated under this open page; it reloads only when the user says so.
    if (staleClient) toasts.push(reloadToast(() => window.location.reload()));
  }

  const ready = state.status === "ready";
  // The way back to the phone layout shows on a phone-sized screen or a device paired as a phone.
  const showSwitch =
    state.status === "ready" &&
    (narrow || state.device.formFactor === "phone" || isPhoneDevice(deviceSignals()));
  if (hub !== null) {
    return (
      <HubLayout
        sidebarWidth={sidebarWidth}
        side={sidebarSideOf(settings)}
        onSidebarWidth={(px) => meadowSettings.set({ sidebarWidth: px })}
        wide={wide}
        meadowOn={meadowOnOf(settings)}
        fixedHeight={hub === "conversation"}
        title={
          <>
            <h1 className="visually-hidden">{t("app.name")}</h1>
            {/* FB-116: the home list has the menu in its own header. */}
            {(showSwitch || (ready && hub !== "home")) && (
              <div className="title-row">
                {ready && hub !== "home" && <ComputersMenu />}
                {showSwitch && <LayoutSwitch from="desktop" />}
              </div>
            )}
            <ToastStack toasts={toasts} />
          </>
        }
        sidebar={content}
        meadow={
          <Suspense fallback={null}>
            <Meadow />
          </Suspense>
        }
      />
    );
  }

  return (
    <main className="shell">
      <h1 className="visually-hidden">{t("app.name")}</h1>
      {showSwitch && (
        <div className="title-row">
          <LayoutSwitch from="desktop" />
        </div>
      )}
      <ToastStack toasts={toasts} />
      {content}
    </main>
  );
}
