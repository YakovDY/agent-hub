/** FB-131, FB-128, FB-129: what the rail, the read marks and the state icon draw. */
import type { ConversationItem } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { t } from "../i18n/uk.ts";
import { ConversationItems, SteerControls } from "../pages/ConversationPage.tsx";
import { NOTICE_HOLD_MS, NoticeStore } from "../state/notices.ts";
import { focusAfterClose, NoticeRail, newResults, railNotices } from "./NoticeRail.tsx";
import { stateNote } from "./SessionStateIcon.tsx";

function store() {
  let now = 0;
  const held = new NoticeStore(() => now);
  held.setConditions("s", [
    { id: "machine", tone: "info", text: "Комп’ютер не в мережі." },
    { id: "warning:second_writer", tone: "warn", text: "Два записувачі." },
  ]);
  now = NOTICE_HOLD_MS;
  held.tick("s");
  return held;
}

const rail = (held: NoticeStore, initialOpen = false) =>
  renderToStaticMarkup(
    <NoticeRail scope="s" conditions={[]} store={held} initialOpen={initialOpen} />,
  );

describe("the notice rail", () => {
  it("is nothing without notices", () => {
    expect(rail(new NoticeStore())).toBe("");
  });

  it("draws the most serious one with +N, and all of them unfolded", () => {
    const html = rail(store());
    expect(html.match(/class="notice notice-/g)).toHaveLength(1);
    expect(html).toContain("notice-warn");
    expect(html).toContain("+1");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain(`aria-label="${t("notices.close")}"`);
    // Conditions are a status, not an alarm.
    expect(html).toContain('role="status"');
    expect(html).not.toContain('role="alert"');
    expect(rail(store(), true).match(/class="notice notice-/g)).toHaveLength(2);
  });

  it("alerts a failed action, first of all, with its counter", () => {
    const held = store();
    held.report("s", "error", "error", "Не вийшло.");
    held.report("s", "error", "error", "Не вийшло.");
    const html = rail(held);
    expect(html).toContain("notice-error");
    expect(html).toContain("×2");
    expect(html).toContain('role="alert"');
  });
});

describe("announcements and focus", () => {
  it("does not announce a result from before the rail was on screen", () => {
    let now = 1_000;
    const held = new NoticeStore(() => now);
    held.report("s", "error", "error", "Не вийшло.");
    const { rows } = railNotices(held.list("s"));
    expect(newResults(rows, now + 1)).toEqual([]);
    now += 5;
    // The rail mounts now: the line is drawn, not said again.
    const html = rail(held);
    expect(html).toContain("notice-error");
    expect(html).not.toContain('role="alert"');
    expect(newResults(rows, 1_000)).toHaveLength(1);
  });

  it("moves the focus after × only for the keyboard or a focused mouse click", () => {
    const by = (keyboard: boolean, focused: boolean, touch: boolean) => ({
      keyboard,
      focused,
      touch,
    });
    expect(focusAfterClose(by(true, true, false), true)).toBe("next");
    expect(focusAfterClose(by(true, true, false), false)).toBe("composer");
    expect(focusAfterClose(by(false, true, false), false)).toBe("composer");
    expect(focusAfterClose(by(false, true, true), false)).toBeNull();
    expect(focusAfterClose(by(false, false, false), true)).toBeNull();
  });
});

function item(itemId: string, origin: "hub" | "elsewhere", text = itemId): ConversationItem {
  return {
    itemId,
    kind: "user_text",
    at: "2026-12-01T10:00:00.000Z",
    agentId: null,
    parentToolUseId: null,
    cut: false,
    text,
    origin,
  };
}

describe("read marks", () => {
  const draw = (marks: boolean) =>
    renderToStaticMarkup(
      <ConversationItems
        items={[item("a:0", "hub"), item("b:0", "hub"), item("c:0", "elsewhere")]}
        sessionId="s"
        hasEarlier={false}
        loadingEarlier={false}
        onLoadEarlier={() => {}}
        marks={marks}
        turnedRead={new Set(["b"])}
      />,
    );

  it("ticks messages of the hub only; the newest is bright, the one Tab stop, and pops", () => {
    const found = [...draw(true).matchAll(/<button[^>]*read-mark-read[^>]*>/g)].map((m) => m[0]);
    expect(found).toHaveLength(2);
    expect(found[0]).toContain("read-mark-old");
    expect(found[0]).toContain('tabindex="-1"');
    expect(found[0]).not.toContain("read-mark-pop");
    expect(found[1]).not.toContain("read-mark-old");
    expect(found[1]).toContain('tabindex="0"');
    expect(found[1]).toContain("read-mark-pop");
    expect(found[1]).toContain(`aria-label="${t("conversation.read")}"`);
  });

  it("draws none in a subagent trace", () => {
    expect(draw(false)).not.toContain("read-mark");
  });
});

describe("the state icon", () => {
  const noop = async () => {};

  it("stands in for dead Interrupt and Stop and says a message continues", () => {
    const steer = {
      message: false,
      interrupt: false,
      stop: false,
      continue: true,
      reason: "not_live",
    };
    const html = renderToStaticMarkup(
      <SteerControls
        session={{ steer }}
        state="asleep"
        onSend={noop}
        onInterrupt={noop}
        onStop={noop}
        onContinue={noop}
      />,
    );
    expect(html).toContain("session-state-asleep");
    expect(html).toContain(`aria-label="${t("composer.state.asleep")}"`);
    expect(html).not.toContain(`aria-label="${t("composer.stop")}"`);
    expect(html).not.toContain("steer-reason");
  });

  it("has a kind for each case and a neutral one for the rest", () => {
    const of = (state: "ended" | "idle", reasonCode: string, continues = false) =>
      stateNote({ state, reasonCode, reason: "Причина", continues });
    expect(of("ended", "not_live", true)).toEqual({
      kind: "ended",
      text: t("composer.state.ended"),
    });
    expect(of("idle", "machine_offline").kind).toBe("away");
    expect(of("idle", "terminal_session")).toEqual({ kind: "other", text: "Причина." });
  });
});
