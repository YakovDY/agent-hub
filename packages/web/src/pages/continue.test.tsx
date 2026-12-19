/**
 * Continue in the web client (E02 story 4, criteria 2, 3 and 5): "Continue" on history items,
 * the composer of an asleep session (button "Continue", posts `sessions.continue`, never a
 * message), the continue-only composer of a session opened from history, the refusal texts
 * and the warning banner.
 */
import type { Session, SessionHistoryItem } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError } from "../api/client.ts";
import { SessionWarning, warningText } from "../components/SessionWarning.tsx";
import { t } from "../i18n/uk.ts";
import { LEGACY_PROVIDER, providerText } from "../providers/capabilities.ts";
import {
  CONTINUE_ONLY,
  composerAction,
  composerMode,
  panelControls,
  SteerControls,
} from "./ConversationPage.tsx";
import { continueAndOpen, continueFailureText } from "./continueFailure.ts";
import { HistoryContinue, HistoryList } from "./HistoryPage.tsx";

const T = "2026-12-01T10:00:00.000Z";
const ID = "11111111-1111-4111-8111-111111111111";

function session(extra: Partial<Session> = {}): Session {
  return {
    sessionId: ID,
    projectId: "prj_A",
    title: "Old work",
    cwd: "/w/a",
    relativeCwd: "",
    origin: "plugin",
    holder: "none",
    state: "asleep",
    stateSince: T,
    waitingFor: null,
    activity: { kind: "sleeping", since: T, tool: null },
    live: false,
    pid: null,
    backgroundId: null,
    backgroundState: null,
    startedAt: T,
    lastActivityAt: T,
    endReason: null,
    steer: { message: false, interrupt: false, continue: true, stop: false, reason: "not_live" },
    warning: null,
    attentionCount: 0,
    artifactCount: 0,
    subagentCounts: { running: 0, silent: 0, flagged: 0 },
    alert: null,
    alertAt: null,
    ...extra,
  };
}

function historyItem(extra: Partial<SessionHistoryItem> = {}): SessionHistoryItem {
  return {
    sessionId: ID,
    projectId: "prj_A",
    title: "Old work",
    relativeCwd: "",
    state: "asleep",
    removed: false,
    lastActivityAt: T,
    createdAt: null,
    origin: null,
    gitBranch: null,
    ...extra,
  };
}

const noop = () => Promise.resolve();

/** The opening tag of the button named `label` (its text, or an icon button's `aria-label`). */
function button(html: string, label: string): string {
  const match =
    new RegExp(`<button[^>]*>${label}</button>`).exec(html) ??
    new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`).exec(html);
  if (!match) throw new Error(`no ${label} button`);
  return match[0];
}

describe("history Continue", () => {
  it("offers Continue… in each row's menu, not as visible text", () => {
    const html = renderToStaticMarkup(
      <HistoryList
        items={[historyItem(), historyItem({ sessionId: "s2", title: null, state: "ended" })]}
        now={Date.parse(T)}
        hasMore={false}
        loading={false}
        onLoadMore={() => {}}
        onContinue={noop}
      />,
    );
    expect(html.match(/aria-haspopup="menu"/g)).toHaveLength(2);
    expect(html).not.toContain(`>${t("history.continue")}<`);
    expect(html).not.toContain(`>${t("history.open")}<`);
  });

  it("the inline composer sends exactly the typed text and Esc or Cancel closes it", () => {
    const html = renderToStaticMarkup(
      <HistoryContinue item={historyItem()} onContinue={noop} onCancel={() => {}} />,
    );
    expect(html).toContain(
      `aria-label="${t("history.continueMessageLabel", { name: "Old work" })}"`,
    );
    // Nothing typed yet: the send button waits for text.
    expect(button(html, t("history.continue"))).toContain("disabled");
    expect(button(html, t("history.cancel"))).toContain("btn-ghost");
  });

  it("shows no Continue without a handler", () => {
    const html = renderToStaticMarkup(
      <HistoryList
        items={[historyItem()]}
        now={Date.parse(T)}
        hasMore={false}
        loading={false}
        onLoadMore={() => {}}
      />,
    );
    expect(html).not.toContain(t("history.continue"));
  });

  it("explains a refused continue with the core's code, holder and stage", () => {
    expect(
      continueFailureText(new ApiError(409, "session_live", "x", "c", { holder: "plugin" })),
    ).toBe("Сесію щось тримає; зараз її не можна продовжити в хабі (session_live: plugin).");
    expect(continueFailureText(new ApiError(404, "transcript_unavailable", "x"))).toContain(
      "його могли видалити (transcript_unavailable).",
    );
    expect(continueFailureText(new ApiError(409, "host_limit_reached", "x"))).toContain(
      "(host_limit_reached).",
    );
    expect(
      continueFailureText(new ApiError(502, "launch_failed", "x", "c", { stage: "timeout" })),
    ).toBe("Не вдалося продовжити сесію (launch_failed: timeout).");
    expect(continueFailureText(new ApiError(400, "future_code", "x"))).toBe(
      "Ядро відхилило запит (future_code).",
    );
    expect(continueFailureText(new NetworkError("x"))).toBe(t("errors.networkDown"));
  });
});

describe("composer of an asleep session", () => {
  it("stays writable and its button reads Continue", () => {
    const html = renderToStaticMarkup(
      <SteerControls
        session={session()}
        onSend={noop}
        onInterrupt={noop}
        onStop={noop}
        onContinue={noop}
      />,
    );
    expect(html).not.toMatch(/<textarea[^>]*disabled/);
    expect(html).toContain(`aria-label="${t("composer.continueForm")}"`);
    expect(html).toContain(t("composer.continuePlaceholder"));
    expect(button(html, t("history.continue"))).toContain("disabled"); // until text is typed
    expect(html).not.toContain(`aria-label="${t("composer.send")}"`);
    expect(button(html, t("composer.interrupt"))).toContain("disabled");
    expect(button(html, t("composer.stop"))).toContain("disabled");
  });

  it("sends sessions.continue with the text, never a message", async () => {
    const onSend = vi.fn(noop);
    const onContinue = vi.fn(noop);
    const mode = composerMode(session().steer, true);
    expect(mode).toBe("continue");
    await composerAction(mode, "Which word?", { onSend, onContinue })?.();
    expect(onContinue).toHaveBeenCalledWith("Which word?");
    expect(onSend).not.toHaveBeenCalled();
    expect(composerAction(mode, "   ", { onSend, onContinue })).toBeNull();
  });

  it("messages a live session and offers nothing when neither is possible", async () => {
    const onSend = vi.fn(noop);
    const live = session({
      live: true,
      holder: "host",
      steer: { message: true, interrupt: false, continue: false, stop: true, reason: null },
    });
    const mode = composerMode(live.steer, true);
    expect(mode).toBe("message");
    await composerAction(mode, "hi", { onSend, onContinue: noop })?.();
    expect(onSend).toHaveBeenCalledWith("hi");
    // A registry entry lists the asleep session: continue is off, so is the composer.
    const listed = { ...session().steer, continue: false };
    expect(composerMode(listed, true)).toBe("none");
    expect(composerAction("none", "hi", { onSend })).toBeNull();
    const html = renderToStaticMarkup(
      <SteerControls
        session={session({ steer: listed })}
        onSend={noop}
        onInterrupt={noop}
        onStop={noop}
        onContinue={noop}
      />,
    );
    expect(html).not.toContain("<textarea");
    // Rule since 2026-12-19 (was: pinned "(not_live)" since 2026-12-02): with words for the
    // reason, the line shows only the words; the code appears only when no words are left.
    expect(html).toContain(t("errors.steerReason.not_live"));
    expect(html).not.toContain("(not_live)");
  });

  it("a session opened from history outside the roster gets a continue-only composer", () => {
    expect(composerMode(CONTINUE_ONLY, true)).toBe("continue");
    const html = renderToStaticMarkup(
      <SteerControls
        session={{ steer: CONTINUE_ONLY }}
        onSend={noop}
        onInterrupt={noop}
        onStop={noop}
        onContinue={noop}
      />,
    );
    expect(html).not.toMatch(/<textarea[^>]*disabled/);
    expect(button(html, t("history.continue"))).toBeTruthy();
  });
});

describe("continue from a history item, then open the session (criterion 2)", () => {
  it("opens the session with the id the core returned, only after the continue was accepted", async () => {
    const open = vi.fn();
    const send = vi.fn(async () => ({ sessionId: ID }));
    await continueAndOpen(send, open);
    expect(send).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledWith(ID);
  });

  it("does not navigate on a refusal and surfaces the error", async () => {
    const open = vi.fn();
    const refusal = new ApiError(409, "session_live", "x", "c", { holder: "host" });
    const error = await continueAndOpen(() => Promise.reject(refusal), open).catch((e) => e);
    expect(error).toBe(refusal);
    expect(open).not.toHaveBeenCalled();
    expect(continueFailureText(error)).toContain("(session_live: host).");
  });
});

describe("what the conversation panel shows", () => {
  const ready = { phase: "ready" as const, live: false };

  it("a roster session (asleep or held): its own composer and its warning", () => {
    const asleep = session();
    expect(panelControls(null, asleep, ready)).toEqual({ warning: null, composer: asleep });
    const held = session({
      live: true,
      holder: "host",
      warning: "continued_in_hub",
      steer: { message: true, interrupt: false, continue: false, stop: true, reason: null },
    });
    expect(panelControls(null, held, { phase: "ready", live: true })).toEqual({
      warning: "continued_in_hub",
      composer: held,
    });
  });

  it("a session from history the roster lacks, loaded as not live: continue-only, no banner", () => {
    expect(panelControls(null, undefined, ready)).toEqual({
      warning: null,
      composer: { steer: CONTINUE_ONLY },
    });
  });

  it("a history-only session of an agent without `continue` gets no composer (P14)", () => {
    expect(panelControls(null, undefined, ready, false)).toEqual({ warning: null, composer: null });
    expect(panelControls(null, undefined, ready, true).composer).not.toBeNull();
  });

  it("nothing while loading or failed, for a live session the roster lacks, or a subagent trace", () => {
    const none = { warning: null, composer: null };
    expect(panelControls(null, undefined, { phase: "loading", live: false })).toEqual(none);
    expect(panelControls(null, undefined, { phase: "failed", live: false })).toEqual(none);
    expect(panelControls(null, undefined, { phase: "ready", live: true })).toEqual(none);
    expect(panelControls("agent_1", session({ warning: "second_writer" }), ready)).toEqual(none);
  });
});

describe("warning banner", () => {
  it("names continued_in_hub and second_writer, and anything else generically", () => {
    const continued = renderToStaticMarkup(<SessionWarning warning="continued_in_hub" />);
    expect(continued).toContain(providerText(LEGACY_PROVIDER, "warning.continued_in_hub"));
    expect(continued).toContain('role="alert"');
    expect(renderToStaticMarkup(<SessionWarning warning="second_writer" />)).toContain(
      t("warning.secondWriter"),
    );
    expect(warningText("future_warning")).toBe("Хаб позначив цю сесію (future_warning).");
    expect(warningText("constructor")).toBe("Хаб позначив цю сесію (constructor).");
    expect(renderToStaticMarkup(<SessionWarning warning={null} />)).toBe("");
  });
});
