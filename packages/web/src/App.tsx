import { type ReactNode, useEffect } from "react";
import { roster, useRoster, useSession } from "./app-state.ts";
import { session } from "./auth/session.ts";
import { Banner } from "./components/Banner.tsx";
import { HistoryPage, parseHistoryPath } from "./pages/HistoryPage.tsx";
import { HomePage } from "./pages/HomePage.tsx";
import { MetricsPage } from "./pages/MetricsPage.tsx";
import { PairPage } from "./pages/PairPage.tsx";
import { SettingsPage } from "./pages/SettingsPage.tsx";
import { navigate, usePath } from "./router.ts";

/** App shell: routes and session; renders what the core reports, holds no hub logic (INV-1). */
export function App() {
  const state = useSession();
  const { banner } = useRoster();
  const path = usePath();
  const historyProjectId = parseHistoryPath(path);

  // Unpaired → the pairing screen; paired → off it. The socket runs only while signed in.
  useEffect(() => {
    if (state.status === "unpaired" && path !== "/pair") navigate("/pair", { replace: true });
    if (state.status === "ready" && path === "/pair") navigate("/", { replace: true });
  }, [state.status, path]);

  // The roster loads the snapshot, then opens the socket; it runs only while signed in.
  useEffect(() => {
    if (state.status === "ready") roster.start();
    if (state.status === "unpaired") roster.stop();
  }, [state.status]);

  let content: ReactNode;
  if (state.status === "loading") {
    content = <p className="muted">Loading…</p>;
  } else if (state.status === "unpaired") {
    content = path === "/pair" ? <PairPage /> : null;
  } else if (state.status === "signing-in") {
    content = <p className="muted">Signing in as {state.deviceName}…</p>;
  } else if (state.status === "failed") {
    content = (
      <>
        <p className="error" role="alert">
          {state.deviceName
            ? `Signing in as ${state.deviceName} failed`
            : "Loading this device failed"}{" "}
          ({state.code}).
        </p>
        <button type="button" onClick={() => session.start()}>
          Retry
        </button>
      </>
    );
  } else if (state.status === "offline") {
    content = (
      <>
        <p className="error">The core is not reachable.</p>
        <button type="button" onClick={() => session.start()}>
          Retry
        </button>
      </>
    );
  } else if (path === "/settings") {
    content = <SettingsPage />;
  } else if (path === "/metrics") {
    content = <MetricsPage />;
  } else if (historyProjectId !== null) {
    content = <HistoryPage key={historyProjectId} projectId={historyProjectId} />;
  } else {
    content = <HomePage device={state.device} />;
  }

  return (
    <main className="shell">
      <h1>agent-hub</h1>
      {state.status === "ready" && <Banner banner={banner} />}
      {content}
    </main>
  );
}
