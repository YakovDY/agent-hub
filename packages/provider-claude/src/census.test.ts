import { AdminCensus } from "@agent-hub/contract";
import { createLogger } from "@agent-hub/core/internal/log";
import { describe, expect, it } from "vitest";
import { buildCensus, type CensusDeps, censusBackends } from "./census.ts";

function deps(overrides: Partial<CensusDeps> = {}): { deps: CensusDeps; logLines: string[] } {
  const logLines: string[] = [];
  return {
    logLines,
    deps: {
      hookFields: () => ({ SessionStart: ["cwd", "hook_event_name", "session_id"] }),
      lastRowKeys: () => ({ at: Date.parse("2026-12-01T10:00:00.000Z"), keySets: [["cwd"]] }),
      unknownStatuses: () => ["blocked"],
      swttchHealth: () => "ok",
      swttchCapabilities: () =>
        JSON.stringify({
          backends: [
            {
              ownerPid: 4702,
              actions: ["interrupt", "send_message"],
              version: null,
              checkedAt: "2026-12-01T10:00:00.000Z",
            },
          ],
        }),
      firstRoot: () => "/Users/someone/Projects/private-root",
      sessionKeys: async () => ["lastModified", "sessionId", "summary"],
      log: createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => logLines.push(l) }),
      ...overrides,
    },
  };
}

describe("buildCensus", () => {
  it("names only: hook fields, poll key sets, statuses, backends without owner PID, SDK keys", async () => {
    const { deps: d } = deps();
    const census = AdminCensus.parse(await buildCensus(d));
    expect(census).toEqual({
      hookFields: { SessionStart: ["cwd", "hook_event_name", "session_id"] },
      poll: { at: "2026-12-01T10:00:00.000Z", rowKeySets: [["cwd"]], unknownStatuses: ["blocked"] },
      swttch: {
        health: "ok",
        backends: [{ actions: ["interrupt", "send_message"], version: null }],
      },
      subagentMetaKeys: [],
      history: { status: "ok", keys: ["lastModified", "sessionId", "summary"] },
    });
    const text = JSON.stringify(census);
    expect(text).not.toContain("4702");
    expect(text).not.toContain("private-root");
  });

  it("projectNames: present only when wired, capped to valid names", async () => {
    const { deps: d } = deps({ projectNames: () => ["alpha", "", "x".repeat(65), "beta"] });
    expect(AdminCensus.parse(await buildCensus(d)).projectNames).toEqual(["alpha", "beta"]);
    const { deps: plain } = deps();
    expect(await buildCensus(plain)).not.toHaveProperty("projectNames");
  });

  it("no poll yet: at null, no key sets", async () => {
    const { deps: d } = deps({ lastRowKeys: () => null });
    expect((await buildCensus(d)).poll).toEqual({
      at: null,
      rowKeySets: [],
      unknownStatuses: ["blocked"],
    });
  });

  it("history: no_project, empty, failing on a throw (logged by code only) and on a timeout", async () => {
    expect((await buildCensus(deps({ firstRoot: () => null }).deps)).history).toEqual({
      status: "no_project",
      keys: [],
    });
    expect((await buildCensus(deps({ sessionKeys: async () => null }).deps)).history).toEqual({
      status: "empty",
      keys: [],
    });
    const failing = deps({
      sessionKeys: async () => {
        throw Object.assign(new Error("secret /Users/someone/Projects/private-root"), {
          code: "EIO",
        });
      },
    });
    expect((await buildCensus(failing.deps)).history).toEqual({ status: "failing", keys: [] });
    expect(failing.logLines.join("\n")).toContain("census_history_failed");
    expect(failing.logLines.join("\n")).toContain("EIO");
    expect(failing.logLines.join("\n")).not.toContain("private-root");

    const slow = deps({
      timeoutMs: 20,
      sessionKeys: () => new Promise(() => {}),
    });
    const started = Date.now();
    expect((await buildCensus(slow.deps)).history).toEqual({ status: "failing", keys: [] });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(slow.logLines.join("\n")).toContain("timeout");
  });

  it("censusBackends: absent, unreadable or odd meta values give names only", () => {
    expect(censusBackends(null)).toEqual([]);
    expect(censusBackends("{")).toEqual([]);
    expect(censusBackends(JSON.stringify({ backends: "x" }))).toEqual([]);
    expect(
      censusBackends(
        JSON.stringify({
          backends: [
            null,
            { actions: ["a", 3, "b".repeat(65)], version: "0.40.0", token: "tok" },
            { actions: "x", version: "\u0001" },
          ],
        }),
      ),
    ).toEqual([
      { actions: ["a"], version: "0.40.0" },
      { actions: [], version: null },
    ]);
  });
});
