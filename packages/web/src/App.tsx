import { lazy, type ReactNode, Suspense, useEffect } from "react";
import { roster, useRoster, useSession } from "./app-state.ts";
import { session } from "./auth/session.ts";
import {
  connectionToast,
  connectionTrouble,
  restoredToast,
  useRestored,
} from "./components/Banner.tsx";
import { healthToasts } from "./components/HealthBanner.tsx";
import { useNow } from "./components/SessionRow.tsx";
import { type Toast, ToastStack } from "./components/ToastStack.tsx";
import { t } from "./i18n/uk.ts";
import { browserBadgeDeps, syncBadge } from "./notify/desktop.ts";
import { AttentionPage } from "./pages/AttentionPage.tsx";
import { HistoryPage, parseHistoryPath } from "./pages/HistoryPage.tsx";
import { HomePage } from "./pages/HomePage.tsx";
import { LaunchPage } from "./pages/LaunchPage.tsx";
import { MetricsPage } from "./pages/MetricsPage.tsx";
import { PairPage } from "./pages/PairPage.tsx";
import { SettingsPage } from "./pages/SettingsPage.tsx";
import { deviceSignals, isPhoneDevice, phonePairRedirect } from "./phone/device.ts";
import { LayoutSwitch, useNarrowScreen } from "./phone/LayoutSwitch.tsx";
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

// The artifact viewer (Markdown renderer included) loads on first use, like the conversation.
const ArtifactPage = lazy(() =>
  import("./pages/ArtifactPage.tsx").then((module) => ({ default: module.ArtifactPage })),
);

// The conversation panel (and its Markdown renderer) loads on first use: a separate chunk.
const ConversationPanel = lazy(() =>
  import("./pages/ConversationPage.tsx").then((module) => ({ default: module.ConversationPanel })),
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
  } = useRoster();
  const now = useNow(15_000);
  const narrow = useNarrowScreen();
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
    if (state.status === "ready" && path === "/pair") navigate("/", { replace: true });
  }, [state.status, path]);

  // The roster loads the snapshot, then opens the socket; it runs only while signed in.
  useEffect(() => {
    if (state.status === "ready") roster.start();
    if (state.status === "unpaired") roster.stop();
  }, [state.status]);

  // The Dock badge and the document title follow the open request count (E03 AD-57).
  const openCount =
    state.status === "ready" ? splitByProject(openRequests, projects).active.length : 0;
  useEffect(() => {
    syncBadge(openCount, browserBadgeDeps());
  }, [openCount]);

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
  } else if (path === "/settings") {
    content = <SettingsPage />;
  } else if (path === "/metrics") {
    content = <MetricsPage />;
  } else if (viewer !== null) {
    // `/artifacts/:artifactId` and `/sessions/:sessionId/file?path=` (E02 story 6).
    content = (
      <Suspense fallback={<p className="muted">{t("common.loading")}</p>}>
        <ArtifactPage key={`${path}${search}`} route={viewer} />
      </Suspense>
    );
  } else if (attention !== null) {
    content = (
      <AttentionPage key={attention.attentionId ?? ""} attentionId={attention.attentionId} />
    );
  } else if (launchProjectId !== null) {
    content = <LaunchPage key={launchProjectId} projectId={launchProjectId} />;
  } else if (historyProjectId !== null) {
    content = <HistoryPage key={historyProjectId} projectId={historyProjectId} />;
  } else if (conversation !== null) {
    // The conversation panel beside the sidebar (arch-epic Web client additions).
    content = (
      <div className="split">
        <div className="split-sidebar">
          <HomePage device={state.device} selectedSessionId={conversation.sessionId} />
        </div>
        <Suspense fallback={<p className="muted">{t("common.loading")}</p>}>
          <ConversationPanel
            key={`${conversation.sessionId}/${conversation.agentId ?? ""}`}
            sessionId={conversation.sessionId}
            agentId={conversation.agentId}
          />
        </Suspense>
      </div>
    );
  } else {
    content = <HomePage device={state.device} />;
  }

  // Page-level notices float above the page and never move it (FB-25).
  const toasts: Toast[] = [];
  if (state.status === "ready") {
    const connection = connectionToast(banner);
    if (connection !== null) toasts.push(connection);
    else if (restored) toasts.push(restoredToast());
    toasts.push(...healthToasts({ health, sessions, coreStartedAt, now }));
  }

  // The way back to the phone layout shows on a phone-sized screen or a device paired as a phone.
  const showSwitch =
    state.status === "ready" &&
    (narrow || state.device.formFactor === "phone" || isPhoneDevice(deviceSignals()));

  return (
    <main className={conversation !== null ? "shell shell-wide" : "shell"}>
      <h1>{t("app.name")}</h1>
      {showSwitch && <LayoutSwitch from="desktop" />}
      <ToastStack toasts={toasts} />
      {content}
    </main>
  );
}
