import { lazy, type ReactNode, Suspense, useEffect } from "react";
import { events, roster, useRoster, useSession } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { restoredToast, useRestored } from "../components/Banner.tsx";
import { type Toast, ToastStack } from "../components/ToastStack.tsx";
import { type PlainKey, t } from "../i18n/uk.ts";
import { PairPage } from "../pages/PairPage.tsx";
import { linkTo, navigate, usePath } from "../router.ts";
import { splitByProject } from "../state/inactive.ts";
import { LayoutSwitch } from "./LayoutSwitch.tsx";
import { useLink, watchLink } from "./link-health.ts";
import { PhoneAttention, PhoneRequestPage } from "./PhoneAttention.tsx";
import { PhoneSessions } from "./PhoneSessions.tsx";
import { PhoneSettings } from "./PhoneSettings.tsx";
import {
  PHONE_METRICS_PATH,
  type PhoneRoute,
  parsePhonePath,
  phoneLaunchPath,
  phoneSessionPath,
} from "./routes.ts";
import "./phone.css";

const PhoneConversation = lazy(() =>
  import("./PhoneConversation.tsx").then((module) => ({ default: module.PhoneConversation })),
);

// FB-81: the desktop launch, History and metrics pages, in the phone shell; loaded on demand.
const LaunchPage = lazy(() =>
  import("../pages/LaunchPage.tsx").then((module) => ({ default: module.LaunchPage })),
);
const HistoryPage = lazy(() =>
  import("../pages/HistoryPage.tsx").then((module) => ({ default: module.HistoryPage })),
);
const MetricsPage = lazy(() =>
  import("../pages/MetricsPage.tsx").then((module) => ({ default: module.MetricsPage })),
);

const TABS = [
  { kind: "attention", path: "/m/", label: "phone.tab.attention" },
  { kind: "sessions", path: "/m/sessions", label: "phone.tab.sessions" },
  { kind: "settings", path: "/m/settings", label: "phone.tab.settings" },
] as const satisfies ReadonlyArray<{ kind: string; path: string; label: PlainKey }>;

/** Bottom tab bar: Attention (n) / Sessions / Settings. */
export function PhoneTabs({
  current,
  attentionCount,
}: {
  current: string;
  attentionCount: number;
}) {
  return (
    <nav className="phone-tabs" aria-label={t("phone.navLabel")}>
      {TABS.map((tab) => (
        <a
          key={tab.kind}
          href={tab.path}
          onClick={linkTo(tab.path)}
          aria-current={current === tab.kind ? "page" : undefined}
        >
          {tab.kind === "attention" ? `${t(tab.label)} (${attentionCount})` : t(tab.label)}
        </a>
      ))}
    </nav>
  );
}

/** The tab a phone route belongs to (FB-81: launch, History and metrics sit under Сесії). */
export function phoneTab(kind: PhoneRoute["kind"]): string {
  if (kind === "request") return "attention";
  if (kind === "session" || kind === "launch" || kind === "history" || kind === "metrics") {
    return "sessions";
  }
  return kind;
}

/** The phone's link notice as a toast: an unreachable hub is an error, connecting is not. */
export function linkToast(text: string, unreachable: boolean): Toast {
  return {
    key: "link",
    tone: unreachable ? "error" : "info",
    title: text,
    sticky: true,
    attrs: { "data-link": "down" },
  };
}

/** The phone shell (`/m/…`): same session states as the desktop `App`, one column. */
export function PhoneApp() {
  const state = useSession();
  const { attention, projects } = useRoster();
  const link = useLink();
  const path = usePath();
  const route = parsePhonePath(path);

  useEffect(() => {
    if (state.status === "unpaired" && route.kind !== "pair") {
      navigate("/m/pair", { replace: true });
    }
    if (state.status === "ready" && route.kind === "pair") navigate("/m/", { replace: true });
  }, [state.status, route.kind]);

  useEffect(() => {
    if (state.status === "ready") roster.start();
    if (state.status === "unpaired") roster.stop();
  }, [state.status]);

  useEffect(() => watchLink({ socket: events }), []);

  const open = splitByProject(
    attention.filter((a) => a.state === "open"),
    projects,
  ).active.length;
  let content: ReactNode;
  if (state.status === "loading") {
    content = <p className="muted">{t("common.loading")}</p>;
  } else if (state.status === "unpaired") {
    content =
      route.kind === "pair" ? (
        <PairPage formFactor="phone" home="/m/" defaultName={t("phone.defaultName")} />
      ) : null;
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
  } else if (route.kind === "sessions") {
    content = <PhoneSessions />;
  } else if (route.kind === "settings") {
    content = <PhoneSettings />;
  } else if (route.kind === "request") {
    content = <PhoneRequestPage attentionId={route.attentionId} />;
  } else if (route.kind === "session") {
    content = (
      <Suspense fallback={<p className="muted">{t("common.loading")}</p>}>
        <PhoneConversation key={route.sessionId} sessionId={route.sessionId} />
      </Suspense>
    );
  } else if (route.kind === "launch") {
    content = (
      <Suspense fallback={<p className="muted">{t("common.loading")}</p>}>
        <LaunchPage
          key={route.projectId}
          projectId={route.projectId}
          home="/m/sessions"
          sessionHref={phoneSessionPath}
          phone={true}
        />
      </Suspense>
    );
  } else if (route.kind === "history") {
    content = (
      <Suspense fallback={<p className="muted">{t("common.loading")}</p>}>
        <HistoryPage
          key={route.projectId}
          projectId={route.projectId}
          home="/m/sessions"
          sessionHref={phoneSessionPath}
          launchHref={phoneLaunchPath}
        />
      </Suspense>
    );
  } else if (route.kind === "metrics") {
    content = (
      <Suspense fallback={<p className="muted">{t("common.loading")}</p>}>
        <MetricsPage path={PHONE_METRICS_PATH} home="/m/sessions" phone />
      </Suspense>
    );
  } else {
    content = <PhoneAttention />;
  }

  const ready = state.status === "ready";
  const troubled =
    link.banner !== null &&
    link.banner !== t("link.connecting") &&
    link.banner !== t("link.catchingUp");
  const restored = useRestored(link.banner !== null, troubled);
  const toasts: Toast[] = [];
  if (ready && link.banner !== null) toasts.push(linkToast(link.banner, troubled));
  else if (ready && restored) toasts.push(restoredToast());
  const tab = phoneTab(route.kind);
  return (
    <div className={route.kind === "session" ? "phone phone-fill" : "phone"}>
      <ToastStack toasts={toasts} />
      {ready && (
        <header className="phone-head">
          <h1 className="visually-hidden">{t("app.name")}</h1>
          <LayoutSwitch from="phone" />
        </header>
      )}
      <main className="phone-main">{content}</main>
      {ready && <PhoneTabs current={tab} attentionCount={open} />}
    </div>
  );
}
