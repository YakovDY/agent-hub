/** FB-25: which toasts show, when a closed one comes back, the cap, markup and ARIA. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { t } from "../i18n/uk.ts";
import { connectionToast, connectionTrouble, restoredStep, restoredToast } from "./Banner.tsx";
import {
  dismissToast,
  isHidden,
  MAX_TOASTS,
  pruneDismissed,
  type Toast,
  ToastStack,
  visibleToasts,
} from "./ToastStack.tsx";

function toast(key: string, extra: Partial<Toast> = {}): Toast {
  return { key, tone: "info", title: key, sticky: true, ...extra };
}

describe("closing toasts", () => {
  it("keeps a closed sticky toast hidden at the same level and shows it when it gets worse by 3", () => {
    const reconnecting = (attempt: number) => toast("connection", { tone: "warn", level: attempt });
    const closed = dismissToast({}, reconnecting(2));
    expect(isHidden(reconnecting(2), closed)).toBe(true);
    expect(isHidden(reconnecting(4), closed)).toBe(true);
    expect(isHidden(reconnecting(5), closed)).toBe(false);
  });

  it("brings the roster going stale back after a closed reconnect notice", () => {
    const reconnecting = connectionToast({ kind: "reconnecting", attempt: 3 }) as Toast;
    const closed = dismissToast({}, reconnecting);
    expect(isHidden(reconnecting, closed)).toBe(true);
    expect(isHidden(connectionToast({ kind: "stale" }) as Toast, closed)).toBe(false);
  });

  it("forgets a closed toast once its condition ended, so it shows again when it returns", () => {
    const a = toast("a");
    const closed = dismissToast({}, a);
    expect(visibleToasts([a], closed)).toEqual([]);
    const afterEnd = pruneDismissed(closed, []);
    expect(afterEnd).toEqual({});
    expect(visibleToasts([a], afterEnd)).toEqual([a]);
    // While the condition lasts nothing is forgotten.
    expect(pruneDismissed(closed, [a])).toBe(closed);
  });

  it("keeps a closed one-off hidden whatever its level", () => {
    const one = toast("restored", { sticky: false });
    expect(isHidden(one, dismissToast({}, one))).toBe(true);
  });
});

describe("the stack", () => {
  it("shows at most four, dropping the older one-offs first", () => {
    const list = [
      toast("s1"),
      toast("o1", { sticky: false }),
      toast("o2", { sticky: false }),
      toast("s2"),
      toast("s3"),
      toast("s4"),
    ];
    expect(visibleToasts(list, {}).map((x) => x.key)).toEqual(["s1", "s2", "s3", "s4"]);
    expect(visibleToasts(list.slice(0, 5), {}).map((x) => x.key)).toEqual(["s1", "o2", "s2", "s3"]);
    expect(MAX_TOASTS).toBe(4);
  });

  it("renders a toast with its title, body, close button and data attributes", () => {
    const html = renderToStaticMarkup(
      <ToastStack
        toasts={[
          toast("connection", {
            tone: "warn",
            title: "перепідключення (3)",
            body: "Зв’язок обірвався",
            attrs: { "data-banner": "reconnecting" },
          }),
        ]}
      />,
    );
    expect(html).toContain('class="toast-stack"');
    expect(html).toContain('role="status"');
    expect(html).toContain('data-banner="reconnecting"');
    expect(html).toContain("перепідключення (3)");
    expect(html).toContain("Зв’язок обірвався");
    expect(html).toContain(`aria-label="${t("toast.close")}"`);
    expect(html).not.toContain("toast-fading");
  });

  it("gives errors role alert and renders nothing without toasts", () => {
    expect(renderToStaticMarkup(<ToastStack toasts={[toast("e", { tone: "error" })]} />)).toContain(
      'role="alert"',
    );
    expect(renderToStaticMarkup(<ToastStack toasts={[]} />)).toBe("");
  });
});

describe("connection notices", () => {
  it("maps each banner kind to a tone and a level, none while live", () => {
    expect(connectionToast(null)).toBeNull();
    const kinds = [
      connectionToast({ kind: "connecting" }),
      connectionToast({ kind: "resyncing" }),
      connectionToast({ kind: "reconnecting", attempt: 3 }),
      connectionToast({ kind: "stale" }),
    ];
    expect(kinds.map((k) => k?.tone)).toEqual(["info", "info", "warn", "warn"]);
    expect(kinds[2]?.level).toBe(3);
    expect(kinds[3]?.level ?? 0).toBeGreaterThan(100);
    expect(kinds.every((k) => k?.sticky === true && k.key === "connection")).toBe(true);
    expect(kinds[2]?.attrs).toEqual({ "data-banner": "reconnecting" });
  });

  it("announces the end of an outage only when it was a reconnect or stale, as a one-off", () => {
    const start = { trouble: false, restored: false };
    // First connect: connecting, then live: nothing to announce.
    const connecting = restoredStep(start, {
      down: true,
      trouble: connectionTrouble({ kind: "connecting" }),
    });
    expect(restoredStep(connecting, { down: false, trouble: false }).restored).toBe(false);
    // A reconnect that succeeds.
    const down = restoredStep(start, {
      down: true,
      trouble: connectionTrouble({ kind: "reconnecting", attempt: 1 }),
    });
    const back = restoredStep(down, { down: false, trouble: false });
    expect(back.restored).toBe(true);
    // It leaves again with the next outage.
    expect(restoredStep(back, { down: true, trouble: false }).restored).toBe(false);
    const notice = restoredToast();
    expect(notice).toMatchObject({ key: "restored", tone: "info", sticky: false });
    expect(notice.title).toBe(t("toast.reconnected"));
  });
});
