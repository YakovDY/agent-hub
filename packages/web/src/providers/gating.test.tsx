/**
 * FB-49 P7: capability-driven hiding and the plugin text catalogue, seen through the web's
 * components with fixture providers (AD-100, AD-114): a bare provider shows none of the gated
 * elements, a full one shows them, and a text with no catalogue entry falls back to the generic one.
 */
import type { Project, Session } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client.ts";
import { steerReasonText } from "../command-text.ts";
import { AttentionCard, type AttentionCardProps } from "../components/AttentionCard.tsx";
import { ConversationNav } from "../components/ConversationNav.tsx";
import { healthToasts, noticeToast } from "../components/HealthBanner.tsx";
import { RenameForm } from "../components/RenameForm.tsx";
import { SessionModelChip } from "../components/SessionModelChip.tsx";
import { SessionRow } from "../components/SessionRow.tsx";
import { SessionWarning } from "../components/SessionWarning.tsx";
import { hiddenSuggestions } from "../components/suggestion.ts";
import { TakeOverForm } from "../components/TakeOverControl.tsx";
import { t } from "../i18n/uk.ts";
import { bubbleText } from "../meadow/Bubbles.tsx";
import { SteerControls } from "../pages/ConversationPage.tsx";
import { takeOverFailureText } from "../pages/continueFailure.ts";
import { historyFailureText } from "../pages/HistoryPage.tsx";
import { projectMenuItems } from "../pages/HomePage.tsx";
import { projectAgentNames } from "../pages/ProjectsSettings.tsx";
import { PhoneSessionList } from "../phone/PhoneSessions.tsx";
import { BARE_INFO, FULL_INFO } from "../testing/provider-fixtures.ts";
import { BARE_PROVIDER, effectiveProviders, providerText } from "./capabilities.ts";

const T = "2026-12-01T10:00:00.000Z";
const NOW = Date.parse(T);
const bare = { ...BARE_INFO, legacy: false };
const full = { ...FULL_INFO, legacy: false };

function session(extra: Partial<Session> = {}): Session {
  return {
    sessionId: "s1",
    projectId: "prj_1",
    title: "Work",
    cwd: "/x",
    relativeCwd: "",
    origin: "hub",
    holder: "host",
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
    steer: { message: true, interrupt: true, continue: false, stop: true, reason: null },
    warning: null,
    attentionCount: 0,
    artifactCount: 0,
    subagentCounts: { running: 0, silent: 2, flagged: 1 },
    alert: null,
    alertAt: null,
    ...extra,
  };
}

const project: Project = {
  projectId: "prj_1",
  name: "Shop",
  rootPath: "/w/shop",
  color: "#E5484D",
  active: true,
  shape: "dome",
  ignoredFolders: [],
  sleepSweepMs: 86_400_000,
  groupAsleep: true,
  createdAt: T,
  updatedAt: T,
} as Project;

const noop = async () => {};
const steer = { message: true, interrupt: false, stop: true, continue: false, reason: null };

function composer(provider: typeof bare | typeof full, extra = {}) {
  return renderToStaticMarkup(
    <SteerControls
      session={{ steer }}
      sessionId="s1"
      provider={provider}
      commands={{ sessionId: "s1", load: () => Promise.reject(new Error("x")) }}
      chipSession={
        {
          sessionId: "s1",
          projectId: "prj_1",
          steer: { ...steer, model: true, effort: true },
          model: { value: "m", displayName: "M" },
          effort: "high",
          effortSource: "default",
        } as never
      }
      onSend={noop}
      onInterrupt={noop}
      onStop={noop}
      {...extra}
    />,
  );
}

describe("composer gating", () => {
  it("shows paperclip, autocomplete and the model chip only for the capabilities declared", () => {
    const withAll = composer(full);
    expect(withAll).toContain('aria-label="Прикріпити файли"');
    expect(withAll).toContain('role="combobox"');
    expect(withAll).toContain("chipbtn");
    const none = composer(bare);
    expect(none).not.toContain("Прикріпити файли");
    expect(none).not.toContain('role="combobox"');
    expect(none).not.toContain("chipbtn");
    expect(none).toContain("<textarea");
  });

  it("offers the suggestion only with the capability, to a running session", () => {
    const suggestion = { text: "run the tests", at: T };
    const able = { ...full, capabilities: { ...full.capabilities, suggestions: true } };
    expect(composer(able, { suggestion })).toContain('placeholder="run the tests"');
    for (const html of [
      composer(full, { suggestion }),
      composer(bare, { suggestion }),
      composer(able),
      composer(able, {
        suggestion,
        session: { steer: { ...steer, message: false, continue: true } },
        onContinue: noop,
      }),
    ]) {
      expect(html).not.toContain("run the tests");
      expect(html).not.toContain("suggestion-take");
    }
  });

  it("does not offer a dismissed suggestion again, but a newer one", () => {
    const able = { ...full, capabilities: { ...full.capabilities, suggestions: true } };
    hiddenSuggestions.set("s1", T);
    try {
      const old = composer(able, { suggestion: { text: "run the tests", at: T } });
      expect(old).not.toContain("run the tests");
      const newer = { text: "commit it", at: "2026-12-01T10:05:00.000Z" };
      expect(composer(able, { suggestion: newer })).toContain('placeholder="commit it"');
    } finally {
      hiddenSuggestions.delete("s1");
    }
  });

  it("narrows the file picker to images when the provider takes only images", () => {
    const images = {
      ...bare,
      capabilities: { sessions: true as const, uploads: { images: true } },
    };
    const html = composer(images);
    expect(html).toContain('accept="image/*"');
    expect(composer(full)).not.toContain("accept=");
  });
});

describe("row and menus", () => {
  it("drops the subagent marks of a provider without subagents", () => {
    const render = (provider: typeof bare) =>
      renderToStaticMarkup(
        <SessionRow session={session()} color="#fff" now={NOW} provider={provider} />,
      );
    expect(render(full)).toContain("subagent-flag");
    expect(render(bare)).not.toContain("subagent-flag");
    expect(render(bare)).not.toContain("subagent-quiet-dot");
  });

  it("leaves history out of the project menu when no provider has it", () => {
    const act = () => {};
    expect(projectMenuItems(project, [], false, act, true).map((i) => i.label)).toContain(
      t("home.history"),
    );
    expect(projectMenuItems(project, [], false, act, false)).toEqual([]);
  });

  it("hides the phone project's launch button and history entry for a bare provider", () => {
    const render = (providers: ReturnType<typeof effectiveProviders>) =>
      renderToStaticMarkup(
        <PhoneSessionList
          sessions={[session()]}
          projects={[project]}
          now={NOW}
          providers={providers}
        />,
      );
    const withAll = render(effectiveProviders([FULL_INFO]));
    expect(withAll).toContain("＋");
    expect(withAll).toContain("dropbutton-accent");
    const none = render(effectiveProviders([BARE_INFO]));
    expect(none).not.toContain("＋");
    expect(none).not.toContain("dropbutton-accent");
  });
});

describe("conversation nav", () => {
  const nav = (outline: boolean) =>
    renderToStaticMarkup(
      <ConversationNav
        loadOutline={() => Promise.reject(new Error("x"))}
        onJump={async () => "held"}
        getPositions={() => null}
        headItemId={null}
        outline={outline}
      />,
    );
  it("has the step buttons and search only with an outline", () => {
    expect(nav(true)).toContain(t("nav.stepGroup"));
    expect(nav(true)).toContain(t("nav.searchLabel"));
    expect(nav(false)).not.toContain(t("nav.stepGroup"));
    expect(nav(false)).not.toContain(t("nav.searchLabel"));
    expect(nav(false)).toContain(t("nav.toolsTitle"));
  });
});

describe("model chip", () => {
  it("is hidden without the models capability", () => {
    const chip = (provider: typeof bare) =>
      renderToStaticMarkup(
        <SessionModelChip
          session={
            {
              sessionId: "s1",
              projectId: "prj",
              steer: { message: true, continue: false, model: true, effort: true },
              model: { value: "m", displayName: "M" },
              effort: "high",
              effortSource: "default",
            } as never
          }
          provider={provider}
          canContinue={false}
          onContinueChoice={() => {}}
          onApplied={() => {}}
          onError={() => {}}
        />,
      );
    expect(chip(full)).toContain("chipbtn");
    expect(chip(bare)).toBe("");
  });
});

describe("text catalogue lookup", () => {
  it("words reasons from the provider, else the generic table, else the code", () => {
    expect(steerReasonText("terminal_session", full)).toContain(
      providerText(full, "steer_reason.terminal_session") as string,
    );
    expect(steerReasonText("terminal_session", bare)).toBe(
      t("errors.withCode", { text: t("errors.steer.cannot"), code: "terminal_session" }),
    );
    expect(steerReasonText("not_live", bare)).toContain(t("errors.steerReason.not_live"));
    expect(steerReasonText(null, bare)).toBeNull();
  });

  it("words the meadow refusal, the warning, the hand-over and the rename from the provider", () => {
    const view = {
      key: "k",
      target: { sessionId: "s", agentId: null },
      kind: "refused",
      command: "message",
      title: null,
      until: 0,
      secondsLeft: 0,
      error: null,
      reason: { kind: "phpstorm", code: null },
    } as never;
    expect(bubbleText(view, full)).toBe(providerText(full, "refuse.asleep_elsewhere"));
    expect(bubbleText(view, bare)).toBe(t("meadow.bubble.elsewhere"));

    expect(
      renderToStaticMarkup(<SessionWarning warning="continued_in_hub" provider={full} />),
    ).toContain(providerText(full, "warning.continued_in_hub") as string);
    expect(
      renderToStaticMarkup(<SessionWarning warning="continued_in_hub" provider={bare} />),
    ).toContain(t("warning.unknown", { code: "continued_in_hub" }));
    expect(
      renderToStaticMarkup(<SessionWarning warning="second_writer" provider={bare} />),
    ).toContain(t("warning.secondWriter"));

    const form = (provider: typeof bare) =>
      renderToStaticMarkup(
        <TakeOverForm
          provider={provider}
          text=""
          busy={true}
          error={null}
          onText={() => {}}
          onSubmit={() => {}}
          onCancel={() => {}}
        />,
      );
    expect(form(full)).toContain(providerText(full, "take_over.explain") as string);
    expect(form(bare)).toContain(t("takeOver.explain"));
    expect(form(bare)).toContain(t("takeOver.progress"));

    const err = new ApiError(409, "channel_busy", "x", undefined, { reason: "turn_running" });
    expect(takeOverFailureText(err, full)).toContain(
      providerText(full, "take_over.error.turn_running") as string,
    );
    expect(takeOverFailureText(err, bare)).toContain(t("errors.coreRefused"));

    const rename = (provider: typeof bare) =>
      renderToStaticMarkup(
        <RenameForm
          initial="A"
          hasHubTitle={true}
          provider={provider}
          onSave={noop}
          onClose={() => {}}
        />,
      );
    expect(rename(full)).toContain(providerText(full, "rename.restore") as string);
    expect(rename(bare)).toContain(t("rename.restore"));
  });

  it("words a history failure and the remove confirmation without naming an unknown agent", () => {
    const failure = new ApiError(503, "history_unavailable", "m");
    expect(historyFailureText(failure, full)).toContain(
      providerText(full, "error.history_unavailable") as string,
    );
    expect(historyFailureText(failure, BARE_PROVIDER)).toContain(
      t("errors.history.history_unavailable"),
    );
    const list = effectiveProviders([FULL_INFO, BARE_INFO]);
    const own = [session({ provider: "alpha" }), session({ sessionId: "s2", provider: "bare" })];
    expect(projectAgentNames(project, own, list)).toBe("Alpha, Bare");
    expect(projectAgentNames(project, [], list)).toBe("Alpha, Bare");
    expect(projectAgentNames(project, [], [])).toBe(t("projects.removeAgentsGeneric"));
    expect(projectAgentNames(project, [session({ provider: "gone" })], list)).toBe(
      t("projects.removeAgentsGeneric"),
    );
  });

  it("says where a request is answered from the provider, else generic, else the code", () => {
    const base = {
      summary: {
        id: "att_1",
        sessionId: "s1",
        projectId: "prj_1",
        agentId: null,
        kind: "question",
        state: "open",
        toolName: "Ask",
        openedAt: T,
        channel: "none",
        answerable: false,
        answerAt: "phpstorm",
      },
      detail: {
        title: null,
        description: null,
        inputText: "",
        cut: false,
        questions: [],
        suggestions: [],
      },
      project: undefined,
      session: undefined,
      resolved: null,
      now: NOW,
      busy: false,
      error: null,
      onAllow: () => {},
      onDeny: () => {},
      onAnswer: () => {},
    } as unknown as AttentionCardProps;
    const html = (provider: typeof bare, answerAt: string) =>
      renderToStaticMarkup(
        <AttentionCard
          {...base}
          provider={provider}
          summary={{ ...base.summary, answerAt: answerAt as never }}
        />,
      );
    expect(html(full, "phpstorm")).toContain(providerText(full, "answer_at.phpstorm") as string);
    expect(html(bare, "phpstorm")).toContain(
      t("attention.question.cannotAnswer", { where: "phpstorm" }),
    );
    expect(html(bare, "terminal")).toContain(t("attention.answerAt.terminal"));
  });
});

describe("notices", () => {
  const health = {
    agentsPoll: "failing" as const,
    swttch: "absent" as const,
    history: "ok" as const,
    lastPollAt: null,
    lastHookAt: null,
  };
  it("shows each provider's active notices as sticky toasts with code spans", () => {
    const provider = { ...FULL_INFO, notices: [{ code: "no-hooks", tone: "warn" as const }] };
    const toast = noticeToast(provider, provider.notices[0] as never);
    expect(toast).toMatchObject({
      key: "notice:alpha:no-hooks",
      tone: "warn",
      title: "No hooks",
      sticky: true,
      attrs: { "data-banner": "no-hooks" },
    });
    const html = renderToStaticMarkup(<span>{toast.body}</span>);
    expect(html).toBe("<span>Запустіть <code>alpha setup</code>.</span>");
    const toasts = healthToasts({
      health,
      sessions: [],
      coreStartedAt: T,
      now: NOW,
      providers: [provider],
    });
    expect(toasts.map((x) => x.attrs?.["data-banner"])).toEqual(["no-hooks"]);
  });

  it("derives the legacy notices from health only when the snapshot had no providers", () => {
    const legacy = healthToasts({
      health,
      sessions: [],
      coreStartedAt: T,
      now: NOW,
      providers: null,
    });
    expect(legacy.map((x) => x.attrs?.["data-banner"])).toEqual(["agents-poll-failing"]);
    expect(legacy[0]?.tone).toBe("error");
    const real = healthToasts({
      health,
      sessions: [],
      coreStartedAt: T,
      now: NOW,
      providers: [BARE_INFO],
    });
    expect(real).toEqual([]);
  });

  it("shows the code as the title when the catalogue has no text", () => {
    const toast = noticeToast(BARE_INFO, { code: "odd-code", tone: "info" });
    expect(toast.title).toBe("odd-code");
    expect(toast.body).toBeUndefined();
  });
});
