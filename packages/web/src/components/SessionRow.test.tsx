import type { Session } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApiError, NetworkError } from "../api/client.ts";
import { hoverLink } from "../hover-link/store.ts";
import { t } from "../i18n/uk.ts";
import { type HealthBannerProps, healthToasts, hooksSilent, remoteToast } from "./HealthBanner.tsx";
import {
  canRemove,
  fallbackLabel,
  orderSessions,
  relativeSince,
  removeFailureText,
  rowMenuItems,
  SessionRow,
  sessionLabel,
  TURN_ERROR_TEXT,
} from "./SessionRow.tsx";
import { dismissToast, pruneDismissed, type Toast, visibleToasts } from "./ToastStack.tsx";

const T = "2026-12-01T10:00:00.000Z";
const NOW = Date.parse(T);

function session(sessionId: string, extra: Partial<Session> = {}): Session {
  return {
    sessionId,
    projectId: "prj_1",
    title: null,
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
    steer: {
      message: false,
      interrupt: false,
      continue: false,
      stop: false,
      reason: "terminal_session",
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

describe("SessionRow rename (FB-57)", () => {
  const row = (extra: Partial<Parameters<typeof SessionRow>[0]> = {}) =>
    renderToStaticMarkup(
      <SessionRow
        session={session("s1", { title: "Mine", hubTitle: "Mine" })}
        color="#000"
        now={NOW}
        onRename={async () => {}}
        {...extra}
      />,
    );

  it("has no Перейменувати button beside the title (FB-69: only the action menu)", () => {
    const html = row();
    expect(html).not.toContain("rename-trigger");
    expect(html).toContain(">Mine</a>");
  });
});

describe("SessionRow", () => {
  it("shows the weaker error mark for any alert, after the state chip (AD-58, FB-70)", () => {
    const marked = renderToStaticMarkup(
      <SessionRow
        session={session("s1", { alert: "turn_error", alertAt: T })}
        color="#E5484D"
        now={NOW}
      />,
    );
    expect(marked).toContain('class="alert-dot"');
    expect(marked).toContain(`title="${TURN_ERROR_TEXT}"`);
    expect(marked.indexOf("state-chip")).toBeLessThan(marked.indexOf("alert-dot"));
    expect(marked).not.toContain("attention-mark");
    const quiet = renderToStaticMarkup(
      <SessionRow session={session("s1", { alert: null })} color="#E5484D" now={NOW} />,
    );
    expect(quiet).not.toContain("alert-dot");
    // FB-95: a value this client does not know shows as the plain turn error.
    const unknown = renderToStaticMarkup(
      <SessionRow
        session={session("s1", { alert: "some_future_alert" })}
        color="#E5484D"
        now={NOW}
      />,
    );
    expect(unknown).toContain('class="alert-dot"');
    expect(unknown).toContain(`title="${TURN_ERROR_TEXT}"`);
  });

  it("orders sessions the same with or without an alert (E01 order unchanged)", () => {
    const rows = [
      session("a", { state: "idle", lastActivityAt: "2026-12-01T09:00:00.000Z" }),
      session("b", { state: "idle", alert: "turn_error", alertAt: T }),
      session("c", { state: "working" }),
    ];
    const plain = rows.map((s) => ({ ...s, alert: null, alertAt: null }));
    expect(orderSessions(rows).map((s) => s.sessionId)).toEqual(
      orderSessions(plain).map((s) => s.sessionId),
    );
    expect(orderSessions(rows).map((s) => s.sessionId)).toEqual(["c", "b", "a"]);
  });

  it("renders an HTML-looking title as literal text", () => {
    const html = renderToStaticMarkup(
      <SessionRow
        session={session("abcdef0123456789", { title: '<img src=x onerror="alert(1)">' })}
        color="#E5484D"
        now={NOW}
      />,
    );
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  });

  it("falls back to the first 8 characters of the session id", () => {
    expect(sessionLabel(session("abcdef0123456789"))).toBe("abcdef01");
    expect(sessionLabel(session("abcdef0123456789", { title: "Fix" }))).toBe("Fix");
    // FB-5: no title → "<project> · <first 8 of the id>"; a title wins over the project name.
    expect(sessionLabel(session("abcdef0123456789"), "shop")).toBe("shop · abcdef01");
    expect(sessionLabel(session("abcdef0123456789", { title: "Fix" }), "shop")).toBe("Fix");
  });

  it("shows the project colour, state chip, activity with tool and since, and origin glyph", () => {
    const html = renderToStaticMarkup(
      <SessionRow
        session={session("s1", {
          state: "waiting",
          waitingFor: "permission_prompt",
          origin: "background",
          activity: { kind: "calling_user", since: "2026-12-01T09:58:30.000Z", tool: "Bash" },
        })}
        color="#123456"
        now={NOW}
      />,
    );
    expect(html).toContain("--project-color:#123456");
    expect(html).toContain('data-state="waiting"');
    expect(html).toContain(`${t("state.waiting")} · ${t("waitingFor.permission_prompt")}`);
    expect(html).toContain(`${t("activity.calling_user")} · Bash · `);
    expect(html).toContain(">1 хв</time>");
    expect(html).toContain(`aria-label="${t("session.origin.background")}"`);
  });

  it("FB-54: an idle row waiting on background work says so, with the count, and lists the tasks", () => {
    const task = (id: string, kind: string, description: string) => ({
      id,
      kind,
      description,
      since: "2026-12-01T09:58:30.000Z",
      wakeAt: null,
    });
    const one = renderToStaticMarkup(
      <SessionRow
        session={session("s1", {
          activity: { kind: "waiting_background", since: T, tool: null },
          backgroundTasks: [task("b1", "shell", "Feed generation")],
        })}
        color="#123456"
        now={NOW}
      />,
    );
    expect(one).toContain(t("activity.waiting_background"));
    // FB-67: the chip carries the wait instead of the idle state.
    expect(one).toContain("state-chip state-background");
    expect(one).not.toContain(`>${t("state.idle")}<`);
    expect(one).toContain(t("background.heading", { n: 1 }));
    expect(one).toContain("Feed generation");
    expect(one).toContain(t("background.kind.shell"));
    expect(one).toContain("працює 1 хв 30 с");
    const two = renderToStaticMarkup(
      <SessionRow
        session={session("s1", {
          activity: { kind: "waiting_background", since: T, tool: null },
          backgroundTasks: [
            task("b1", "shell", ""),
            { ...task("w1", "wakeup", "check CI"), wakeAt: "2026-12-01T10:30:00.000Z" },
          ],
        })}
        color="#123456"
        now={NOW}
      />,
    );
    expect(two).toContain(t("activity.waitingBackgroundMany", { n: 2 }));
    expect(two).toContain(t("background.kind.wakeup"));
    expect(two).toContain("о ");
    const none = renderToStaticMarkup(
      <SessionRow session={session("s1")} color="#123456" now={NOW} />,
    );
    expect(none).not.toContain("background-tasks");
  });

  it("FB-26: shows the unseen-update dot before the state chip, only while unseen", () => {
    const render = (extra: Partial<Session>) =>
      renderToStaticMarkup(<SessionRow session={session("s1", extra)} color="#123456" now={NOW} />);
    const unseen = render({ unseenTurnEndAt: T });
    expect(unseen).toContain('class="unseen-dot"');
    expect(unseen).toContain(`aria-label="${t("session.unseenUpdate")}"`);
    expect(unseen).toContain(`title="${t("session.unseenUpdateTitle")}"`);
    expect(unseen.indexOf("unseen-dot")).toBeLessThan(unseen.indexOf("state-chip"));
    // The dot takes the row's project colour; it has no inline style of its own.
    expect(unseen).toContain("--project-color:#123456");
    expect(unseen).not.toMatch(/unseen-dot"[^>]*style=/);
    expect(render({ unseenTurnEndAt: null })).not.toContain("unseen-dot");
    expect(render({})).not.toContain("unseen-dot");
  });

  it("formats since relative to now", () => {
    expect(relativeSince(T, NOW + 15_000)).toBe("15 с");
    expect(relativeSince(T, NOW + 5 * 60_000)).toBe("5 хв");
    expect(relativeSince(T, NOW + 3 * 3_600_000)).toBe("3 год");
    expect(relativeSince(T, NOW + 2 * 86_400_000)).toBe("2 д");
    expect(relativeSince(T, NOW - 5000)).toBe("0 с");
  });

  it("orders waiting, working, idle, asleep, ended, then newest activity first", () => {
    const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
    const ordered = orderSessions([
      session("ended", { state: "ended", lastActivityAt: at(9) }),
      session("idle-old", { state: "idle", lastActivityAt: at(1) }),
      session("asleep", { state: "asleep", lastActivityAt: at(8) }),
      session("idle-new", { state: "idle", lastActivityAt: at(5) }),
      session("working", { state: "working", lastActivityAt: at(0) }),
      session("waiting", { state: "waiting", lastActivityAt: at(0) }),
    ]);
    expect(ordered.map((s) => s.sessionId)).toEqual([
      "waiting",
      "working",
      "idle-new",
      "idle-old",
      "asleep",
      "ended",
    ]);
  });
});

describe("SessionRow remove action", () => {
  const onRemove = async () => {};
  const render = (state: Session["state"], withHandler = true) =>
    renderToStaticMarkup(
      <SessionRow
        session={session("abcdef0123456789", { state, title: "<b>x</b>" })}
        color="#E5484D"
        now={NOW}
        {...(withHandler ? { onRemove } : {})}
      />,
    );

  it("is offered on idle, asleep and ended rows only (as a menu item, FB-70)", () => {
    for (const state of ["idle", "asleep", "ended"] as const) {
      expect(render(state), state).toContain("row-menu");
      expect(canRemove(state)).toBe(true);
    }
    for (const state of ["working", "waiting"] as const) {
      expect(render(state), state).not.toContain("<button");
      expect(canRemove(state)).toBe(false);
    }
  });

  it("is absent without a handler; the menu's name escapes the title", () => {
    expect(render("idle", false)).not.toContain("<button");
    const html = render("idle");
    expect(html).toContain(
      `aria-label="${t("session.moreActions", { name: "&lt;b&gt;x&lt;/b&gt;" })}"`,
    );
    expect(html).not.toContain("<b>x</b>");
  });

  it("explains refusals by code", () => {
    expect(removeFailureText(new ApiError(409, "session_active", "m"))).toContain(
      "(session_active)",
    );
    expect(removeFailureText(new ApiError(404, "session_not_found", "m"))).toContain(
      t("errors.remove.session_not_found"),
    );
    expect(removeFailureText(new ApiError(400, "weird", "m"))).toBe(
      "Ядро відхилило запит (weird).",
    );
    expect(removeFailureText(new NetworkError("x"))).toBe(t("errors.networkDown"));
  });
});

describe("healthToasts", () => {
  const health = {
    agentsPoll: "ok" as const,
    swttch: "absent" as const,
    history: "ok" as const,
    lastPollAt: null,
    lastHookAt: null,
  };
  const MIN = 60_000;
  const at = (ms: number) => new Date(NOW + ms).toISOString();
  const render = (props: Partial<HealthBannerProps> = {}): string =>
    healthToasts({ health, sessions: [], coreStartedAt: T, now: NOW, ...props })
      .map((toast) => `${toast.attrs?.["data-banner"]}:${toast.tone}:${toast.sticky}`)
      .join(",");

  it("shows the poll notice while agentsPoll is failing, as a sticky error toast", () => {
    expect(render()).toBe("");
    expect(render({ health: { ...health, agentsPoll: "failing" } })).toBe(
      "agents-poll-failing:error:true",
    );
  });

  it("FB-65: shows the remote toast only while the tunnel is down, with the fix command", () => {
    const remote = (state: "ok" | "down" | "notConfigured", fix: string | null = null) => ({
      state,
      reason: state === "down" ? ("notRunning" as const) : null,
      fix,
      checkedAt: at(0),
    });
    expect(render({ health: { ...health, remote: remote("ok") } })).toBe("");
    expect(render({ health: { ...health, remote: remote("notConfigured") } })).toBe("");
    expect(render({ health: { ...health, remote: remote("down", "tailscale up") } })).toBe(
      "remote-down:warn:true",
    );
    const toast = remoteToast(remote("down", "tailscale up"));
    expect(toast?.title).toBe("Віддалений доступ вимкнено");
    expect(toast?.key).toBe("remote-down");
  });

  it("FB-65: a closed remote toast stays closed until the check passes and fails again", () => {
    const down = remoteToast({
      state: "down",
      reason: "notRunning",
      fix: "tailscale up",
      checkedAt: at(0),
    }) as Toast;
    let dismissed = dismissToast({}, down);
    // Still failing on the next interval: hidden.
    expect(visibleToasts([down], dismissed)).toEqual([]);
    // Passed: no toast in the list, the closed mark is forgotten.
    dismissed = pruneDismissed(dismissed, []);
    // Failed again: shown again.
    expect(visibleToasts([down], dismissed)).toEqual([down]);
  });

  it("FB-112: the remote toast names a Mac only for a core on macOS; WSL gets its hint", () => {
    const words = (
      reason: "cliMissing" | "notRunning",
      os: HealthBannerProps["os"],
      fix = os === "wsl" && reason === "notRunning" ? "tailscale.exe up" : null,
    ) =>
      renderToStaticMarkup(
        remoteToast({ state: "down", reason, fix, checkedAt: at(0) }, os ?? null)?.body,
      );
    // The distro's own Tailscale: the command has no `.exe`, and Windows is not to blame.
    expect(words("notRunning", "wsl", "tailscale up")).not.toContain("wsl --shutdown");
    for (const reason of ["cliMissing", "notRunning"] as const) {
      expect(words(reason, "macos")).toContain("Mac");
      for (const os of ["windows", "linux", null] as const) {
        expect(words(reason, os)).toContain("комп’ютер");
        expect(words(reason, os)).not.toContain("Mac");
        expect(words(reason, os)).not.toContain("WSL");
      }
      expect(words(reason, "wsl")).toContain("Windows");
      expect(words(reason, "wsl")).toContain("wsl --shutdown");
      expect(words(reason, "wsl")).not.toContain("Mac");
    }
  });

  it("shows the no-hook banner when sessions are live and no hook came for 10 minutes", () => {
    const live = [session("a")];
    // Counted from the core's start while no hook has arrived yet.
    expect(render({ sessions: live, now: NOW + 10 * MIN })).toBe("");
    expect(render({ sessions: live, now: NOW + 10 * MIN + 1 })).toBe("no-hooks:warn:true");
    // From the last hook when it is later than the start.
    const hooked = { ...health, lastHookAt: at(5 * MIN) };
    expect(render({ sessions: live, health: hooked, now: NOW + 14 * MIN })).toBe("");
    expect(render({ sessions: live, health: hooked, now: NOW + 16 * MIN })).toBe(
      "no-hooks:warn:true",
    );
    // No live session: no banner however long the silence.
    expect(render({ sessions: [session("b", { live: false })], now: NOW + 60 * MIN })).toBe("");
    expect(render({ sessions: [], now: NOW + 60 * MIN })).toBe("");
  });

  it("hooksSilent compares only the times the core sent", () => {
    const live = [session("a")];
    expect(hooksSilent(health, live, null, NOW + 60 * MIN)).toBe(false);
    expect(hooksSilent(health, live, T, NOW + 11 * MIN)).toBe(true);
    expect(hooksSilent({ ...health, lastHookAt: at(-30 * MIN) }, live, T, NOW + 9 * MIN)).toBe(
      false,
    );
  });
});

describe("fallbackLabel", () => {
  it("shows the agent's own id, without a plugin's provider prefix", () => {
    expect(fallbackLabel("reference:a1b2c3d4-e5f6")).toBe("a1b2c3d4");
    expect(fallbackLabel("a1b2c3d4-e5f6", "Shop")).toBe("Shop · a1b2c3d4");
  });
});

describe("session row menu (FB-70 S1)", () => {
  const takeOver = {
    message: false,
    interrupt: false,
    continue: false,
    stop: false,
    reason: null,
    takeOver: true,
  } as Session["steer"];
  const labels = (extra: Partial<Session>, renameable = true) =>
    rowMenuItems({
      session: session("s1", extra),
      name: "n",
      renameable,
      removable: canRemove(extra.state ?? "idle"),
      busy: false,
      onRename: () => {},
      onRemove: () => {},
    });
  const html = (extra: Partial<Session>) =>
    renderToStaticMarkup(
      <SessionRow
        session={session("s1", extra)}
        color="#E5484D"
        now={NOW}
        onRemove={async () => {}}
        onRename={async () => {}}
      />,
    );

  it("lists exactly the allowed actions per state", () => {
    const idleHeld = labels({ state: "idle", steer: takeOver });
    expect(idleHeld.map((i) => i.label)).toEqual([
      t("takeOver.action"),
      t("rename.action"),
      t("session.remove"),
    ]);
    expect(idleHeld[2]?.separatorBefore).toBe(true);
    expect(labels({ state: "working", live: true }).map((i) => i.label)).toEqual([
      t("rename.action"),
    ]);
    expect(labels({ state: "ended", live: false }).map((i) => i.label)).toEqual([
      t("rename.action"),
      t("session.remove"),
    ]);
    expect(labels({ state: "working" }, false)).toEqual([]);
  });

  it("renders one icon menu button named after the session and no visible action text", () => {
    const out = html({ state: "idle", title: "Mine", steer: takeOver });
    expect(out).toContain('class="dropbutton dropbutton-menuonly row-menu"');
    expect(out).toContain(`aria-label="${t("session.moreActions", { name: "Mine" })}"`);
    expect(out).toContain('aria-haspopup="menu"');
    expect(out).not.toContain(t("rename.action"));
    expect(out).not.toContain(t("takeOver.action"));
    expect(out).not.toContain(`>${t("session.remove")}<`);
    expect(out).not.toContain("row-action");
  });
});

describe("SessionRow layout (FB-70 S2)", () => {
  const long = "Довга назва сесії ".repeat(7).trim(); // 125 characters
  const render = (extra: Partial<Session> = {}, selected = false) =>
    renderToStaticMarkup(
      <SessionRow
        session={session("s1", { title: long, ...extra })}
        color="#123456"
        now={NOW}
        selected={selected}
      />,
    );

  it("gives the link the full name as its tooltip, with the folder on a second line", () => {
    expect(render()).toContain(`title="${long}"`);
    expect(render({ relativeCwd: "packages/web" })).toContain(`title="${long}\npackages/web"`);
    expect(render()).toContain(`>${long}</a>`);
  });

  it("puts the unseen dot in its own gutter before the title, only while unseen", () => {
    const unseen = render({ unseenTurnEndAt: T });
    expect(unseen).toMatch(/class="session-gutter"><span class="unseen-dot"/);
    expect(unseen.indexOf("session-gutter")).toBeLessThan(unseen.indexOf("session-title"));
    expect(render()).toMatch(/class="session-gutter"><\/span>/);
  });

  it("merges the attention mark into one warn chip link and drops the files count", () => {
    const out = render({
      state: "waiting",
      waitingFor: "permission_prompt",
      attentionCount: 1,
      artifactCount: 4,
    });
    expect(out.match(/has-attention/g)).toHaveLength(1);
    expect(out).toMatch(/<a class="state-chip state-waiting has-attention" href="\/attention"/);
    expect(out).not.toContain("attention-mark");
    expect(out).not.toContain("artifact-count");
  });

  it("orders the meta line: chip, activity, marks, origin last", () => {
    const out = render({ alert: "turn_error", alertAt: T });
    const at = (needle: string) => out.indexOf(needle);
    expect(at("state-chip")).toBeLessThan(at('class="activity"'));
    expect(at('class="activity"')).toBeLessThan(at("alert-dot"));
    expect(at("alert-dot")).toBeLessThan(at('class="origin"'));
  });

  it("marks the open row selected (CSS lifts the line clamp there)", () => {
    expect(render({}, true)).toContain('class="session selected"');
  });
});

describe("SessionRow hover link (FB-33)", () => {
  const html = (id: string) =>
    renderToStaticMarkup(<SessionRow session={session(id)} color="#E5484D" now={NOW} />);

  it("adds the highlight class only to the row whose slime is hovered", () => {
    expect(html("s1")).toContain('class="session"');
    hoverLink.set("s1");
    try {
      expect(html("s1")).toContain('class="session hover-linked"');
      expect(html("s2")).not.toContain("hover-linked");
    } finally {
      hoverLink.set(null);
    }
    expect(html("s1")).not.toContain("hover-linked");
  });
});
