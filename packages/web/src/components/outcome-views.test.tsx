/** FB-83 R5: the composer, the launch form, take-over and history of another computer. */
import type { ProviderInfo, ProviderMachine, Session } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError } from "../api/client.ts";
import { steerFailureText, steerReasonText } from "../command-text.ts";
import { t } from "../i18n/uk.ts";
import { bubbleText } from "../meadow/Bubbles.tsx";
import type { BubbleView } from "../meadow/model/prompt.ts";
import {
  AWAY_STEER,
  composerFor,
  conversationErrorText,
  explainedInPlace,
  SteerControls,
} from "../pages/ConversationPage.tsx";
import { continueFailureText } from "../pages/continueFailure.ts";
import { HistoryList, historyKey, rowAgent } from "../pages/HistoryPage.tsx";
import {
  chosenAgent,
  type LaunchChoice,
  LaunchForm,
  launchView,
  type TrackedLaunch,
  visibleOptions,
} from "../pages/LaunchPage.tsx";
import { effectiveProviders, type WebProvider } from "../providers/capabilities.ts";
import { machineById, machineSessionText, machineSteerReason } from "../providers/machines.ts";
import { holdDraft, releaseDraft, saveDraft } from "../state/drafts.ts";
import { memoryStorage } from "../state/drafts-test-storage.ts";
import { BARE_INFO, FULL_INFO } from "../testing/provider-fixtures.ts";
import { OUTCOME_DROP_AFTER_MS } from "./OutcomeNotice.tsx";
import { TakeOverControl } from "./TakeOverControl.tsx";

beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));
afterEach(() => vi.unstubAllGlobals());

const NOW = Date.now();
const status = (link: ProviderMachine["link"]): ProviderMachine => ({
  label: "Windows",
  link,
  since: new Date(NOW - 120_000).toISOString(),
  lastSeenAt: null,
  version: "0.4.0",
  os: "windows",
});
const info = (link: ProviderMachine["link"]): ProviderInfo => ({
  ...BARE_INFO,
  id: "pc",
  name: "Remote",
  capabilities: { sessions: true, history: true, continue: true, launch: true },
  machine: status(link),
});
const pc = (link: ProviderMachine["link"] = "online") =>
  effectiveProviders([FULL_INFO, info(link)])[1] as WebProvider;
const machine = (link: ProviderMachine["link"]) => machineById([pc(link)], "pc");

const steer = (over: Partial<Session["steer"]> = {}): Session["steer"] => ({
  message: true,
  interrupt: false,
  continue: false,
  stop: false,
  reason: null,
  ...over,
});

const composer = (sessionId: string, s: Session["steer"], provider = pc()) =>
  renderToStaticMarkup(
    <SteerControls
      session={{ steer: s }}
      sessionId={sessionId}
      provider={provider}
      onSend={async () => {}}
      onContinue={async () => {}}
      onInterrupt={async () => {}}
      onStop={async () => {}}
    />,
  );
const sendButton = (html: string) => /<button[^>]*composer-send[^>]*>/.exec(html)?.[0] ?? "";

describe("state line and controls per link state", () => {
  it("online: no line, the composer as for this computer", () => {
    expect(machineSessionText(machine("online"), NOW)).toBeNull();
    const session = { steer: steer() };
    expect(composerFor(session, machine("online"), NOW)).toBe(session);
    expect(composerFor(session, null, NOW)).toBe(session);
    // A writable composer keeps a warning on the rail; no composer at all is explained in place.
    expect(explainedInPlace(session)).toBe(false);
    expect(explainedInPlace(null)).toBe(true);
    expect(composer("a", steer())).toContain("composer-send");
  });

  it.each([
    ["offline", /Не в мережі з \d\d:\d\d\./],
    ["outdated", /Оновіть хаб на «Windows»\./],
    ["unpaired", /Доступ відкликано\./],
  ] as const)("%s: the line, and no control at all", (link, line) => {
    expect(machineSessionText(machine(link), NOW)).toMatch(line);
    const shown = composerFor({ steer: steer({ stop: true }) }, machine(link), NOW);
    expect(shown?.steer).toBe(AWAY_STEER);
    const html = composer("b", AWAY_STEER, pc(link));
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("icon-btn");
    // The sentence is plain text in the composer's place, and so not also on the rail.
    expect(html).toMatch(line);
    expect(html).toContain("steer-reason");
    expect(explainedInPlace(shown)).toBe(true);
  });

  it("an older hub that only reports says to update it, once", () => {
    const reason = "machine_outdated";
    const line = machineSessionText(machine("online"), NOW, reason);
    expect(line).toContain("Оновіть хаб на «Windows».");
    expect(composer("c", steer({ message: false, reason }))).toContain("Оновіть хаб на «Windows».");
    expect(steerReasonText(reason, pc())).toBe("Оновіть хаб на «Windows».");
  });
});

describe("the composer with an unsettled message", () => {
  it("after a reload: the text is shown and locked, Send is off, also while away", () => {
    holdDraft("d", "важливий текст", "cmd_1");
    for (const [link, s] of [
      ["online", steer()],
      ["offline", AWAY_STEER],
    ] as const) {
      const html = composer("d", s, pc(link));
      expect(html).toContain("важливий текст");
      expect(html).toMatch(/<textarea[^>]*readOnly/);
      expect(sendButton(html)).toContain("disabled");
      expect(html).toContain(t("outcome.unsettled", { name: "Windows" }));
    }
  });

  it("after a long wait the line's menu lets the user stop waiting, never before", () => {
    holdDraft("fresh", "text", "cmd_1");
    holdDraft("old", "text", "cmd_2", NOW - OUTCOME_DROP_AFTER_MS);
    const menu = t("outcome.actions");
    expect(composer("fresh", steer())).not.toContain(menu);
    expect(composer("old", AWAY_STEER, pc("offline"))).toContain(menu);
  });

  it("an unknown end of an away computer keeps the text in sight, Send off", () => {
    holdDraft("gone", "мій текст", "cmd_1");
    releaseDraft("gone", "unknown");
    const html = composer("gone", AWAY_STEER, pc("offline"));
    expect(html).toContain("мій текст");
    expect(html).toContain(t("outcome.unknown"));
    expect(sendButton(html)).toContain("disabled");
  });

  it.each(["never", "unknown"] as const)("%s: says so, and Send is on again", (notice) => {
    holdDraft(notice, "text", "cmd_1");
    releaseDraft(notice, notice);
    const html = composer(notice, steer());
    expect(html).toContain(t(`outcome.${notice}`));
    expect(sendButton(html)).not.toContain("disabled");
    expect(html).not.toMatch(/readOnly/);
  });

  it("this computer's composer is unchanged by a plain draft", () => {
    saveDraft("e", { text: "draft", uploads: [] });
    const local = effectiveProviders([FULL_INFO])[0] as WebProvider;
    const html = composer("e", steer(), local);
    expect(html).not.toContain("outcome-notice");
    expect(html).not.toMatch(/readOnly/);
    expect(sendButton(html)).not.toContain("disabled");
  });
});

const choice = (): LaunchChoice => ({ provider: pc(), options: [], markersMatch: false });
const launch = (over: Partial<TrackedLaunch>) =>
  renderToStaticMarkup(
    <LaunchForm
      projectName="Shop"
      busy={false}
      error={null}
      onSubmit={() => {}}
      choices={[choice()]}
      tracked={{
        draftKey: "launch:p",
        projectId: "p",
        machine: status("online"),
        held: false,
        delivered: null,
        state: null,
        onDrop: () => {},
        onDismiss: () => {},
        stateLine: null,
        ...over,
      }}
    />,
  );

describe("the launch form of another computer's project", () => {
  it("an unsettled launch: the prompt restored and locked, the button off", () => {
    holdDraft("launch:p", "зроби звіт", "cmd_1");
    const html = launch({
      held: true,
      state: { phase: "unsettled", commandId: "cmd_1", text: "зроби звіт", since: NOW },
    });
    expect(html).toContain("зроби звіт");
    expect(html).toMatch(/<textarea[^>]*readOnly/);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    expect(html).toContain(t("outcome.unsettled", { name: "Windows" }));
  });

  it("unknown points to the session list", () => {
    expect(launch({ state: { phase: "unknown" } })).toContain(t("outcome.unknownLaunch"));
  });

  it("while it cannot launch the state line takes the button's place", () => {
    const html = launch({ stateLine: <p>Не в мережі з 14:05.</p> });
    expect(html).toContain("Не в мережі з 14:05.");
    expect(html).not.toContain('type="submit"');
  });

  it("draws no form for an away computer unless text waits there", () => {
    const at = { away: true, held: false, provider: pc("offline") };
    const m = machine("offline");
    expect(launchView(m, null, [], at)).toBe("none");
    expect(launchView(m, [], [], at)).toBe("none");
    expect(launchView(m, [], [choice()], at)).toHaveLength(1);
    expect(launchView(m, [], [], { ...at, held: true })).toHaveLength(1);
    // This computer: as before.
    expect(launchView(null, null, [], at)).toBe("loading");
    expect(launchView(null, [], [], at)).toBe("none");
  });

  it("with several agents there, only the chosen one's options are shown", () => {
    const d = (id: string, def: string | null = null) => ({
      id,
      kind: "choice" as const,
      labelCode: id,
      choices: [{ value: "codex", labelCode: "c" }],
      default: def,
    });
    const all = [d("agent", "claude"), d("claude.permissions"), d("codex.sandbox"), d("shared")];
    const ids = (values: Record<string, string>) => visibleOptions(all, values).map((o) => o.id);
    expect(ids({})).toEqual(["agent", "claude.permissions", "shared"]);
    expect(ids({ agent: "codex" })).toEqual(["agent", "codex.sandbox", "shared"]);
    expect(visibleOptions([d("a.b")], {})).toHaveLength(1);
    // Whose model and command lists the form reads.
    expect(chosenAgent(all, {})).toBe("claude");
    expect(chosenAgent(all, { agent: "codex" })).toBe("codex");
    expect(chosenAgent([d("a.b")], {})).toBeUndefined();
  });
});

describe("take-over and history", () => {
  it("a pending take-over stays open with its text, though the session offers none now", () => {
    holdDraft("takeover:pc:1", "далі", "cmd_1");
    const html = renderToStaticMarkup(
      <TakeOverControl
        session={{ sessionId: "pc:1", steer: AWAY_STEER }}
        provider={pc()}
        onTakeOver={async () => ({ sessionId: "pc:1" })}
      />,
    );
    expect(html).toContain("далі");
    expect(html).toMatch(/<textarea[^>]*readOnly/);
    expect(html).toContain(t("outcome.unsettled", { name: "Windows" }));
  });

  it("a history row with a pending continue shows it without being opened", () => {
    holdDraft(historyKey("pc:7"), "продовжуй", "cmd_1");
    const item = {
      sessionId: "pc:7",
      provider: "pc",
      title: "T",
      origin: null,
      state: "asleep",
      relativeCwd: "",
      gitBranch: null,
      lastActivityAt: new Date(NOW).toISOString(),
    };
    const html = renderToStaticMarkup(
      <HistoryList
        items={[item as never]}
        now={NOW}
        hasMore={false}
        loading={false}
        onLoadMore={() => {}}
        onContinue={async () => {}}
        providers={[pc()]}
      />,
    );
    expect(html).toContain('value="продовжуй"');
    expect(html).toMatch(/<input[^>]*readOnly/);
  });
});

describe("a hub too old to be controlled", () => {
  it("offers no continue from history", () => {
    const old = { ...pc(), capabilities: { sessions: true as const, history: true } };
    const item = {
      sessionId: "pc:8",
      provider: "pc",
      title: "T",
      origin: null,
      state: "asleep",
      relativeCwd: "",
      gitBranch: null,
      lastActivityAt: new Date(NOW).toISOString(),
    };
    expect(rowAgent([old], item as never).canContinue).toBe(false);
  });
});

describe("what the page says of a computer that cannot be read or controlled", () => {
  it("a page that failed while the computer is away never says the log may be deleted", () => {
    const text = t("errors.conversation.transcript_unavailable");
    expect(conversationErrorText(text, pc("offline"))).toBe(
      t("machines.conversationAway", { name: "Windows" }),
    );
    expect(conversationErrorText(text, pc())).toBe(text);
    expect(conversationErrorText(text, effectiveProviders([FULL_INFO])[0] as WebProvider)).toBe(
      text,
    );
    expect(conversationErrorText(null, pc("offline"))).toBeNull();
  });

  it("a session only history knows, on a hub too old to be controlled, says to update it", () => {
    const old = { ...pc(), capabilities: { sessions: true as const, history: true } };
    expect(machineSteerReason(old, undefined)).toBe("machine_outdated");
    expect(machineSteerReason(pc(), undefined)).toBeNull();
    expect(machineSteerReason(old, { reason: "x" })).toBe("x");
  });
});

describe("words", () => {
  it("names the new codes", () => {
    const error = (code: string, details?: Record<string, unknown>) =>
      new ApiError(502, code, "", undefined, details);
    for (const code of [
      "unknown_outcome",
      "command_closed",
      "right_missing",
      "machine_unreachable",
    ] as const) {
      expect(steerFailureText(error(code))).toContain(t(`outcome.error.${code}`));
      expect(continueFailureText(error(code))).toContain(t(`outcome.error.${code}`));
    }
    expect(steerFailureText(error("channel_busy", { reason: "machine_offline" }))).toContain(
      t("outcome.error.machine_offline"),
    );
    expect(steerFailureText(error("unsupported", { reason: "machine_outdated" }))).toContain(
      t("outcome.error.machine_outdated"),
    );
  });

  it("the meadow's bubble says a lost answer is unknown, only for another computer", () => {
    const view = { kind: "failed", command: "message", error: new NetworkError("x") };
    expect(bubbleText(view as BubbleView, pc())).toBe(t("outcome.bubble"));
    expect(bubbleText(view as BubbleView)).toBe(t("errors.networkDown"));
  });
});
