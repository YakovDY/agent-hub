/**
 * "Continue in hub" in the web client (FB-7 part 2): offered only with `steer.takeOver`, the
 * confirm step with a required first message, the progress state, the error texts with the
 * core's code, the session row action, and the request the client sends.
 */
import type { Session } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client.ts";
import { continueSession, TAKE_OVER_TIMEOUT_MS } from "../api/sessions.ts";
import { t } from "../i18n/uk.ts";
import { takeOverFailureText } from "../pages/continueFailure.ts";
import { LEGACY_PROVIDER, providerText } from "../providers/capabilities.ts";
import { rowMenuItems, SessionRow } from "./SessionRow.tsx";
import {
  canTakeOver,
  TakeOverControl,
  TakeOverForm,
  takeOverHref,
  takeOverRequested,
  useTakeOverRequest,
} from "./TakeOverControl.tsx";

const T = "2026-12-01T10:00:00.000Z";
const ID = "11111111-1111-4111-8111-111111111111";

function session(takeOver: boolean | undefined, extra: Partial<Session> = {}): Session {
  return {
    sessionId: ID,
    projectId: "prj_1",
    title: "In PhpStorm",
    cwd: "/x",
    relativeCwd: "",
    origin: "plugin",
    holder: "plugin",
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
    steer: {
      message: true,
      interrupt: false,
      continue: false,
      stop: false,
      ...(takeOver === undefined ? {} : { takeOver }),
      reason: null,
    },
    warning: null,
    attentionCount: 0,
    artifactCount: 0,
    subagentCounts: { running: 0, silent: 0, flagged: 0 },
    alert: null,
    alertAt: null,
    ...extra,
  };
}

const noop = async () => ({ sessionId: ID });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("TakeOverControl", () => {
  it("renders nothing unless steer.takeOver is true", () => {
    for (const flag of [false, undefined]) {
      expect(
        renderToStaticMarkup(<TakeOverControl session={session(flag)} onTakeOver={noop} />),
      ).toBe("");
      expect(canTakeOver(session(flag))).toBe(false);
    }
    expect(canTakeOver(session(true))).toBe(true);
  });

  it("offers the button, then the confirm step with a required first message", () => {
    const closed = renderToStaticMarkup(
      <TakeOverControl session={session(true)} onTakeOver={noop} />,
    );
    expect(closed).toContain(t("takeOver.action"));
    expect(closed).not.toContain("<textarea");
    const open = renderToStaticMarkup(
      <TakeOverControl session={session(true)} onTakeOver={noop} initialOpen />,
    );
    expect(open).toContain("<textarea");
    expect(open).toContain(providerText(LEGACY_PROVIDER, "take_over.explain"));
    // Empty text: the confirm button is disabled.
    expect(open).toMatch(
      new RegExp(`<button type="submit" disabled=""[^>]*>${t("takeOver.confirm")}`),
    );
  });

  it("while it runs the button is disabled and shows the progress text", () => {
    const html = renderToStaticMarkup(
      <TakeOverForm
        text="go on"
        busy
        error={null}
        onText={() => {}}
        onSubmit={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(html).toContain("Передаю сесію з PhpStorm…");
    expect(html).toMatch(/<button type="submit" disabled=""/);
    expect(html).toMatch(/<button type="button" disabled=""/);
    expect(html).toContain("<textarea");
    expect(html).toMatch(/<textarea[^>]*disabled=""/);
  });

  it("a ready form enables confirm; an error shows as an alert", () => {
    const html = renderToStaticMarkup(
      <TakeOverForm
        text="go on"
        busy={false}
        error="boom (channel_failed)"
        onText={() => {}}
        onSubmit={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(html).not.toMatch(/<button type="submit" disabled/);
    expect(html).toContain('role="alert"');
    expect(html).toContain("boom (channel_failed)");
  });

  it("the confirm step starts open only for the row action's query", () => {
    vi.stubGlobal("window", { location: { search: "?takeover=1" } });
    expect(takeOverRequested()).toBe(true);
    vi.stubGlobal("window", { location: { search: "" } });
    expect(takeOverRequested()).toBe(false);
    expect(takeOverHref("/sessions/x")).toBe("/sessions/x?takeover=1");
  });
});

function Probe() {
  return <i>{String(useTakeOverRequest("/sessions/x"))}</i>;
}

describe("?takeover=1", () => {
  it("opens the confirm step once, then is removed from the URL (replace)", async () => {
    const replaceState = vi.fn();
    vi.stubGlobal("window", {
      location: {
        search: "?takeover=1",
        pathname: "/sessions/x",
        hash: "",
        origin: "http://h",
      },
      history: { replaceState, pushState: vi.fn() },
      addEventListener: () => {},
    });
    expect(renderToStaticMarkup(<Probe />)).toContain("true");
    await Promise.resolve();
    expect(replaceState).toHaveBeenCalledWith(null, "", "/sessions/x");
  });

  it("without the query it neither opens nor navigates", async () => {
    const replaceState = vi.fn();
    vi.stubGlobal("window", {
      location: { search: "", pathname: "/sessions/x", hash: "", origin: "http://h" },
      history: { replaceState, pushState: vi.fn() },
    });
    expect(renderToStaticMarkup(<Probe />)).toContain("false");
    await Promise.resolve();
    expect(replaceState).not.toHaveBeenCalled();
  });
});

describe("take-over error texts", () => {
  const err = (code: string, details: Record<string, unknown>) =>
    new ApiError(409, code, "x", undefined, details);

  it.each([
    [
      err("channel_busy", { reason: "turn_running" }),
      "take_over.error.turn_running",
      "channel_busy: turn_running",
    ],
    [
      err("channel_busy", { reason: "take_over_in_progress" }),
      "errors.takeOver.take_over_in_progress",
      "channel_busy: take_over_in_progress",
    ],
    [
      err("unsupported", { reason: "release_not_offered" }),
      "take_over.error.release_not_offered",
      "unsupported: release_not_offered",
    ],
    [
      err("channel_failed", { stage: "release", status: 500 }),
      "take_over.error.release",
      "channel_failed: release",
    ],
    [
      err("channel_failed", { stage: "release", reason: "timeout" }),
      "take_over.error.release",
      "channel_failed: timeout",
    ],
    [err("channel_failed", { stage: "exit" }), "take_over.error.exit", "channel_failed: exit"],
  ] as const)("%#", (error, key, code) => {
    const text = takeOverFailureText(error);
    expect(text).toContain(
      key.startsWith("errors.")
        ? t(key as "errors.takeOver.take_over_in_progress")
        : (providerText(LEGACY_PROVIDER, key) as string),
    );
    expect(text).toContain(code);
  });

  it("other failures read as a failed continue", () => {
    expect(takeOverFailureText(err("session_live", { holder: "host" }))).toContain("session_live");
    expect(takeOverFailureText(new Error("x"))).toBe(t("errors.generic"));
  });
});

describe("session row action", () => {
  const row = (s: Session) =>
    renderToStaticMarkup(<SessionRow session={s} color="#fff" now={Date.parse(T)} />);

  it("shows 'Продовжити в хабі' as a link to the open confirm step only with steer.takeOver", () => {
    // FB-70: the take-over entry is an item of the row's "⋯" menu (closed in static markup).
    const items = (s: Session) =>
      rowMenuItems({
        session: s,
        name: "n",
        renameable: false,
        removable: false,
        busy: false,
        onRename: () => {},
        onRemove: () => {},
      });
    const on = items(session(true));
    expect(on.map((i) => i.label)).toEqual([t("takeOver.action")]);
    expect(on[0]?.href).toBe(`/sessions/${ID}?takeover=1`);
    expect(items(session(false))).toEqual([]);
    expect(items(session(undefined))).toEqual([]);
    expect(row(session(true))).toContain('class="dropbutton dropbutton-menuonly row-menu"');
    expect(row(session(true))).not.toContain(t("takeOver.action"));
  });
});

describe("continueSession with takeOver", () => {
  it("posts takeOver:true with the exact text and waits longer than a plain continue", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(
          JSON.stringify({
            error: { code: "channel_busy", message: "x", details: { reason: "turn_running" } },
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        );
      }),
    );
    await expect(
      continueSession("tok", { sessionId: ID, text: "  keep going \n", takeOver: true }),
    ).rejects.toMatchObject({ code: "channel_busy" });
    const body = JSON.parse(String(calls[0]?.init.body));
    expect(body).toMatchObject({ sessionId: ID, text: "  keep going \n", takeOver: true });
    expect(TAKE_OVER_TIMEOUT_MS).toBeGreaterThan(60_000);
  });
});
