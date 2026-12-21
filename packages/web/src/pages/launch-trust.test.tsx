/**
 * FB-95: the launch form's sign-in warning and folder-trust question, and the account words of
 * the sessions list and the chat.
 */
import type { ProjectLaunch, Session } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AccountAlertBanner, accountAlertWords } from "../components/AccountAlert.tsx";
import { SessionRow } from "../components/SessionRow.tsx";
import { t } from "../i18n/uk.ts";
import { effectiveProviders, LEGACY_PROVIDER, providerText } from "../providers/capabilities.ts";
import { BARE_INFO, FULL_INFO } from "../testing/provider-fixtures.ts";
import {
  deriveChoices,
  FolderTrustQuestion,
  type LaunchChoice,
  LaunchForm,
  launchRequest,
} from "./LaunchPage.tsx";
import {
  acceptTrust,
  coreDemandedTrust,
  declineTrust,
  pressLaunch,
  TRUST_START,
} from "./launch-trust.ts";

const T = "2026-12-01T10:00:00.000Z";
const [alpha] = effectiveProviders([FULL_INFO, BARE_INFO]) as [typeof LEGACY_PROVIDER];

function row(alert: string | null): Session {
  return {
    sessionId: "s1",
    projectId: "prj_1",
    title: "Work",
    cwd: "/x",
    relativeCwd: "",
    origin: "cli",
    holder: "none",
    state: "idle",
    stateSince: T,
    waitingFor: null,
    activity: { kind: "idle", since: T, tool: null },
    live: true,
    pid: 1,
    backgroundId: null,
    backgroundState: null,
    startedAt: T,
    lastActivityAt: T,
    endReason: null,
    steer: { message: true, interrupt: false, continue: false, stop: true, reason: null },
    warning: null,
    attentionCount: 0,
    artifactCount: 0,
    subagentCounts: { running: 0, silent: 0, flagged: 0 },
    alert,
    alertAt: alert ? T : null,
  };
}

describe("the account alert in the list and the chat", () => {
  it("a row with signed_out or account_problem shows the dot and its own line", () => {
    for (const alert of ["signed_out", "account_problem"]) {
      const words = accountAlertWords(alert, LEGACY_PROVIDER);
      expect(words?.title).toBeTruthy();
      const html = renderToStaticMarkup(
        <SessionRow session={row(alert)} color="#E5484D" now={Date.parse(T)} />,
      );
      expect(html).toContain('class="alert-dot"');
      expect(html).toContain(`title="${words?.title}"`);
      expect(html).toContain("account-alert-line");
      expect(html).toContain(words?.hint.replace(/'/g, "&#x27;"));
      expect(html).not.toContain("<button");
    }
  });

  it("an unknown alert keeps the plain dot and no account line", () => {
    const html = renderToStaticMarkup(
      <SessionRow session={row("some_future_alert")} color="#E5484D" now={Date.parse(T)} />,
    );
    expect(html).toContain('class="alert-dot"');
    expect(html).toContain(`title="${t("session.turnError")}"`);
    expect(html).not.toContain("account-alert-line");
  });

  it("words come from the provider's texts, else the generic ones", () => {
    const withTexts = {
      ...alpha,
      texts: {
        "alert.signed_out": { en: "Alpha signed out", uk: "Альфа без входу" },
        "alert.signed_out.hint": { en: "Sign in", uk: "Ввійдіть" },
      },
    };
    expect(accountAlertWords("signed_out", withTexts)).toEqual({
      title: "Альфа без входу",
      hint: "Ввійдіть",
    });
    expect(accountAlertWords("signed_out", { ...alpha, texts: {} })?.title).toBe(
      t("alert.signedOut"),
    );
    expect(accountAlertWords("turn_error", alpha)).toBeNull();
  });

  it("the chat banner is an alert with the words, and nothing for other alerts", () => {
    const html = renderToStaticMarkup(
      <AccountAlertBanner alert="account_problem" provider={LEGACY_PROVIDER} />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain(providerText(LEGACY_PROVIDER, "alert.account_problem") as string);
    expect(renderToStaticMarkup(<AccountAlertBanner alert="turn_error" />)).toBe("");
    expect(renderToStaticMarkup(<AccountAlertBanner alert={null} />)).toBe("");
  });
});

const choice = (extra: Partial<LaunchChoice> = {}): LaunchChoice => ({
  provider: LEGACY_PROVIDER,
  options: [],
  markersMatch: false,
  ...extra,
});

const form = (choices: LaunchChoice[]) =>
  renderToStaticMarkup(
    <LaunchForm
      projectName="Shop"
      projectRoot="/Users/me/Projects/shop"
      busy={false}
      error={null}
      onSubmit={() => {}}
      choices={choices}
    />,
  );

describe("the launch warning", () => {
  it("shows the plugin's words and leaves the launch button enabled for a prompt", () => {
    const html = form([choice({ warningCode: "signed_out" })]);
    expect(html).toContain("launch-warning");
    expect(html).toContain(
      (providerText(LEGACY_PROVIDER, "launch.warning.signed_out") as string).replace(
        /'/g,
        "&#x27;",
      ),
    );
    // The submit button is only disabled by missing input, never by the warning.
    expect(html).toMatch(/<button type="submit" class="btn-primary" disabled="" title="/);
    expect(form([choice()])).not.toContain("launch-warning");
  });

  it("follows the chosen agent", () => {
    const two = [
      { ...choice({ warningCode: "signed_out" }) },
      { ...choice(), provider: { ...alpha, id: "alpha", name: "Alpha" } },
    ];
    expect(
      renderToStaticMarkup(
        <LaunchForm
          projectName="Shop"
          busy={false}
          error={null}
          onSubmit={() => {}}
          choices={two}
          initialProviderId="alpha"
        />,
      ),
    ).not.toContain("launch-warning");
  });

  it("derives warning and trust from the route's candidate", () => {
    const providers = effectiveProviders([FULL_INFO]);
    const answer: ProjectLaunch = {
      providers: [
        {
          provider: "alpha",
          available: true,
          markersMatch: false,
          options: [],
          warningCode: "signed_out",
          trustRequired: true,
        },
      ],
    };
    expect(deriveChoices(providers, answer)[0]).toMatchObject({
      warningCode: "signed_out",
      trustRequired: true,
    });
  });
});

describe("the folder-trust question", () => {
  it("the first press asks and sends nothing; a trusted or unasked folder sends at once", () => {
    const first = pressLaunch(TRUST_START, true);
    expect(first.send).toBe(false);
    expect(first.state.asking).toBe(true);
    expect(pressLaunch(first.state, true).send).toBe(false);
    expect(pressLaunch(TRUST_START, false).send).toEqual({ trustFolder: false });
  });

  it("accepting sends trustFolder, and a later failure does not ask again", () => {
    const step = acceptTrust();
    expect(step.send).toEqual({ trustFolder: true });
    expect(step.state).toEqual({ asking: false, trusted: true });
    expect(pressLaunch(step.state, true).send).toEqual({ trustFolder: true });
    expect(coreDemandedTrust(step.state)).toBe(step.state);
  });

  it('"Не зараз" sends nothing and remembers nothing', () => {
    const asked = pressLaunch(TRUST_START, true).state;
    const step = declineTrust(asked);
    expect(step.send).toBe(false);
    expect(step.state).toEqual({ asking: false, trusted: false });
    expect(pressLaunch(step.state, true).state.asking).toBe(true);
  });

  it("the core's folder_trust_required shows the question", () => {
    expect(coreDemandedTrust(TRUST_START)).toEqual({ asking: true, trusted: false });
  });

  it("is a labelled group with the full path, the explanation and both answers", () => {
    const html = renderToStaticMarkup(
      <FolderTrustQuestion
        projectRoot="/Users/me/Projects/shop"
        provider={LEGACY_PROVIDER}
        onAccept={() => {}}
        onDecline={() => {}}
      />,
    );
    expect(html).toContain('role="group"');
    expect(html).toContain("aria-labelledby");
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain("/Users/me/Projects/shop");
    expect(html).toContain(providerText(LEGACY_PROVIDER, "launch.trust.explain") as string);
    expect(html).toContain("Довіряю, запустити");
    expect(html).toContain("Не зараз");
  });

  it("the request carries trustFolder only when set", () => {
    const values = { prompt: "go", title: "", options: {}, model: "", effort: "" as const };
    expect(launchRequest("prj", values)).not.toHaveProperty("trustFolder");
  });
});
