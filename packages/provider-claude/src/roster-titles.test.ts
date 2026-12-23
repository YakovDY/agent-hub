/** FB-5: the title precedence and the title signal (memory-only sources). */
import { Session } from "@agent-hub/contract";
import { Membership } from "@agent-hub/core/internal/domain/membership";
import { describe, expect, it } from "vitest";
import { claudeRoster } from "../../core/test/support/claude-roster.ts";
import type { HookMeta } from "./hook-ingress/meta.ts";
import { resolveTitle } from "./sessions.ts";

const T0 = Date.parse("2026-12-06T10:00:00.000Z");
const S1 = "0b5f6c2e-1111-4111-8111-111111111111";

function setup() {
  const roster = claudeRoster({
    roots: () => [{ projectId: "prj_A", rootPath: "/w/a" }],
    isAlive: () => true,
    hookGraceMs: 1000,
    rosterWindowMs: 48 * 3_600_000,
    membership: new Membership({ realpath: (path) => path }),
  });
  let n = 0;
  const at = () => {
    n += 10;
    return { wall: T0 + n, mono: 10_000 + n };
  };
  const hook = (event: "SessionStart" | "UserPromptSubmit", title?: string) =>
    roster.apply({
      kind: "hook",
      event,
      meta: {
        session_id: S1,
        cwd: "/w/a",
        ...(title !== undefined && { session_title: title }),
      } as HookMeta,
      fields: [],
      pid: 900,
      at: at(),
    });
  const title = (customTitle: string | null, sessionId = S1) =>
    roster.apply({ kind: "title", sessionId, customTitle, at: at() });
  const wire = () => {
    const s = roster.wireSession(S1);
    if (!s) throw new Error("no session");
    return Session.parse(s);
  };
  return { roster, hook, title, wire };
}

describe("resolveTitle", () => {
  const none = { hook: null, custom: null };
  it("customTitle, launch title, hook title", () => {
    expect(resolveTitle({ title: "L" }, { hook: "H", custom: "C" })).toBe("C");
    expect(resolveTitle({ title: "L" }, { hook: "H", custom: null })).toBe("L");
    expect(resolveTitle({ title: null }, { hook: "H", custom: null })).toBe("H");
    expect(resolveTitle({ title: null }, none)).toBeNull();
  });
});

describe("title signal", () => {
  it("fills a plugin session from the SDK customTitle, memory only", () => {
    const h = setup();
    h.hook("SessionStart");
    expect(h.wire().title).toBeNull();
    const changes = h.title("Answer ok");
    expect(changes.filter((c) => c.kind === "session")).toHaveLength(1);
    expect(h.wire().title).toBe("Answer ok");
    expect(h.roster.entry(S1)?.record.title).toBeNull();
  });

  it("customTitle beats the hook title", () => {
    const h = setup();
    h.hook("UserPromptSubmit", "Gen");
    expect(h.wire().title).toBe("Gen");
    h.title("Mine");
    expect(h.wire().title).toBe("Mine");
  });

  it("the same sources again emit nothing; an unknown session is a no-op", () => {
    const h = setup();
    h.hook("SessionStart");
    h.title("A");
    expect(h.title("A")).toEqual([]);
    expect(h.title("B", "unknown-id")).toEqual([]);
  });

  it("heldTitle is the hook title of a session with no stored title, never an SDK source", () => {
    const h = setup();
    h.hook("UserPromptSubmit", "Gen");
    h.title("Mine");
    expect(h.roster.heldTitle(S1)).toBe("Gen");
    expect(h.roster.heldTitle("nope")).toBeNull();
    expect(h.roster.foldersOf("nope")).toEqual([]);
  });
});

describe("the conversation's first start (FB-113)", () => {
  it("is unknown until read, then stays through a resume", () => {
    const { roster, hook, wire } = setup();
    hook("SessionStart");
    expect(wire()?.createdAt).toBeUndefined();
    const read = (createdAt: number, wall: number) =>
      roster.apply({
        kind: "title",
        sessionId: S1,
        customTitle: null,
        createdAt,
        at: { wall, mono: wall },
      });
    read(T0 - 86_400_000, T0 + 1000);
    const first = new Date(T0 - 86_400_000).toISOString();
    expect(wire()?.createdAt).toBe(first);
    hook("SessionStart");
    read(T0, T0 + 2000);
    expect(wire()?.createdAt).toBe(first);
  });
});
