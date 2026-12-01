import type { Session } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HealthBanner } from "./HealthBanner.tsx";
import { orderSessions, relativeSince, SessionRow, sessionLabel } from "./SessionRow.tsx";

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
    ...extra,
  };
}

describe("SessionRow", () => {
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
    expect(html).toContain("waiting · permission prompt");
    expect(html).toContain("calling user · Bash · ");
    expect(html).toContain(">1m</time>");
    expect(html).toContain('aria-label="background"');
  });

  it("formats since relative to now", () => {
    expect(relativeSince(T, NOW + 15_000)).toBe("15s");
    expect(relativeSince(T, NOW + 5 * 60_000)).toBe("5m");
    expect(relativeSince(T, NOW + 3 * 3_600_000)).toBe("3h");
    expect(relativeSince(T, NOW + 2 * 86_400_000)).toBe("2d");
    expect(relativeSince(T, NOW - 5000)).toBe("0s");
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

describe("HealthBanner", () => {
  const health = {
    agentsPoll: "ok" as const,
    swttch: "absent" as const,
    history: "ok" as const,
    lastPollAt: null,
    lastHookAt: null,
  };

  it("shows only while agentsPoll is failing", () => {
    expect(renderToStaticMarkup(<HealthBanner health={health} />)).toBe("");
    expect(
      renderToStaticMarkup(<HealthBanner health={{ ...health, agentsPoll: "failing" }} />),
    ).toContain('data-banner="agents-poll-failing"');
  });
});
