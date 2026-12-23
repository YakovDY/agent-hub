/** FB-24: sources, cache, timeout, one run per cwd, fallback and privacy of the command lists. */

import { OP_TIMEOUT_MS } from "@agent-hub/contract/provider/v2";
import { createLogger } from "@agent-hub/core/internal/log";
import type { CommandsFrame } from "@agent-hub/session-host/protocol";
import { describe, expect, it } from "vitest";
import { ListingSessions } from "./listing.ts";
import {
  COMMANDS_ABORT_SETTLE_MS,
  COMMANDS_CACHE_TTL_MS,
  COMMANDS_FAILURE_BACKOFF_MS,
  COMMANDS_LISTING_RETRY_TIMEOUT_MS,
  COMMANDS_LISTING_TIMEOUT_MS,
  SessionCommandsService,
} from "./service.ts";

const SYNTH = [
  {
    name: "synthetic-skill",
    description: "Does a synthetic thing (project)",
    descriptionEnding: " (project)",
  },
  { name: "synthetic-builtin", description: "A built-in", builtin: true },
];

function frame(commands = SYNTH, terminalOnly: string[] | null = null): CommandsFrame {
  return {
    t: "commands",
    commands: commands.map((c) => ({ description: "", ...c })),
    terminalOnly,
    at: "2026-12-09T10:00:00.000Z",
  };
}

function setup(
  options: {
    list?: (cwd: string, id: string, signal: AbortSignal, full?: boolean) => Promise<unknown[]>;
    alive?: Set<string>;
    timeoutMs?: number;
    retryTimeoutMs?: number;
    abortSettleMs?: number;
    projectIdOf?: (cwd: string) => string | null;
  } = {},
) {
  const clock = { now: 1_000_000 };
  const lines: string[] = [];
  const calls: Array<{ cwd: string; id: string; signal: AbortSignal; full?: boolean }> = [];
  const changed: Array<{ sessionId: string; fetchedAt: number }> = [];
  const listing = new ListingSessions(() => clock.now);
  const cwds = new Map<string, string>([
    ["s1", "/w/a"],
    ["s2", "/w/a"],
    ["s3", "/w/b"],
  ]);
  const alive = options.alive ?? new Set<string>();
  const service = new SessionCommandsService({
    cwdOf: (id) => cwds.get(id) ?? null,
    hostAlive: (id) => alive.has(id),
    list: (cwd, id, signal, full) => {
      calls.push({ cwd, id, signal, ...(full === undefined ? {} : { full }) });
      return options.list ? options.list(cwd, id, signal, full) : Promise.resolve(SYNTH);
    },
    listing,
    log: createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => lines.push(l) }),
    onChanged: (sessionId, fetchedAt) => changed.push({ sessionId, fetchedAt }),
    now: () => clock.now,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    abortSettleMs: options.abortSettleMs ?? 5,
    ...(options.retryTimeoutMs === undefined ? {} : { retryTimeoutMs: options.retryTimeoutMs }),
    ...(options.projectIdOf === undefined ? {} : { projectIdOf: options.projectIdOf }),
  });
  return { service, clock, lines, calls, changed, listing, alive };
}

describe("SessionCommandsService", () => {
  it("answers null for a session the roster does not know", async () => {
    expect(await setup().service.get("nope")).toBeNull();
  });

  it("serves a hosted session from its host list and announces a replacement", async () => {
    const t = setup();
    t.alive.add("s1");
    t.service.hostReported("s1", frame(SYNTH, ["synthetic-builtin"]));
    const answer = await t.service.get("s1");
    expect(answer?.source).toBe("host");
    expect(answer?.fetchedAt).toBe(new Date(1_000_000).toISOString());
    expect(answer?.commands).toEqual([
      { name: "synthetic-builtin", description: "A built-in", kind: "builtin", terminalOnly: true },
      {
        name: "synthetic-skill",
        description: "Does a synthetic thing",
        kind: "project",
        terminalOnly: false,
      },
    ]);
    expect(t.calls).toEqual([]);
    t.clock.now += 5_000;
    t.service.hostReported("s1", frame([{ name: "only-one", description: "x" }]));
    expect((await t.service.get("s1"))?.commands.map((c) => c.name)).toEqual(["only-one"]);
    expect(t.changed).toEqual([
      { sessionId: "s1", fetchedAt: 1_000_000 },
      { sessionId: "s1", fetchedAt: 1_005_000 },
    ]);
  });

  it("lists a non-hosted session once per cwd and then serves the cache until the TTL ends", async () => {
    const t = setup();
    const first = await t.service.get("s1");
    expect(first?.source).toBe("listing");
    expect(first?.commands.map((c) => c.name)).toEqual(["synthetic-builtin", "synthetic-skill"]);
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]?.cwd).toBe("/w/a");
    expect(t.listing.has(t.calls[0]?.id)).toBe(true);

    // Another session at the same cwd shares the cached list.
    const second = await t.service.get("s2");
    expect(second?.source).toBe("cache");
    expect(t.calls).toHaveLength(1);
    // Another cwd is its own run.
    expect((await t.service.get("s3"))?.source).toBe("listing");
    expect(t.calls).toHaveLength(2);

    t.clock.now += COMMANDS_CACHE_TTL_MS + 1;
    expect((await t.service.get("s1"))?.source).toBe("listing");
    expect(t.calls).toHaveLength(3);
  });

  it("FB-95: a folder is listed without its own settings until trusted; the two lists are cached apart", async () => {
    const t = setup();
    expect((await t.service.getByCwd("/w/new"))?.source).toBe("listing");
    expect(t.calls.at(-1)).toMatchObject({ cwd: "/w/new", full: false });
    expect((await t.service.getByCwd("/w/new"))?.source).toBe("cache");
    expect(t.calls).toHaveLength(1);
    // After the user's yes the full list is read, once, and cached under its own key.
    expect((await t.service.getByCwd("/w/new", { full: true }))?.source).toBe("listing");
    expect(t.calls.at(-1)).toMatchObject({ cwd: "/w/new", full: true });
    expect((await t.service.getByCwd("/w/new", { full: true }))?.source).toBe("cache");
    expect(t.calls).toHaveLength(2);
    // A session's own folder is always listed in full.
    await t.service.get("s3");
    expect(t.calls.at(-1)).toMatchObject({ cwd: "/w/b", full: true });
  });

  it("runs one listing per cwd at a time: concurrent requests share it", async () => {
    let release: (value: unknown[]) => void = () => {};
    const t = setup({ list: () => new Promise<unknown[]>((resolve) => (release = resolve)) });
    const a = t.service.get("s1");
    const b = t.service.get("s2");
    expect(t.calls).toHaveLength(1);
    release(SYNTH);
    const [first, second] = await Promise.all([a, b]);
    expect(first?.commands).toHaveLength(2);
    expect(second?.commands).toHaveLength(2);
    expect(t.calls).toHaveLength(1);
  });

  it("times out after the limit, aborts the run and answers none; no retry within the back-off", async () => {
    const t = setup({
      list: () => new Promise<unknown[]>(() => {}),
      timeoutMs: 20,
      retryTimeoutMs: 20,
      projectIdOf: () => "proj-1",
    });
    const answer = await t.service.get("s1");
    expect(answer).toEqual({ source: "none", fetchedAt: null, commands: [] });
    // FB-84: two attempts, each aborted, each with its own id; the log has the project id, not the path.
    expect(t.calls).toHaveLength(2);
    expect(t.calls.every((c) => c.signal.aborted)).toBe(true);
    expect(t.calls[0]?.id).not.toBe(t.calls[1]?.id);
    const log = t.lines.join("");
    expect(log).toContain("commands_listing_failed");
    expect(log).toContain('"attempt":1');
    expect(log).toContain('"attempt":2');
    expect(log).toContain("proj-1");
    expect(log).not.toContain("/w/a");
    // The id stays registered a while after the run, so late hooks are still dropped.
    expect(t.listing.has(t.calls[0]?.id)).toBe(true);
    expect(t.listing.has(t.calls[1]?.id)).toBe(true);

    expect((await t.service.get("s1"))?.source).toBe("none");
    expect(t.calls).toHaveLength(2);
    t.clock.now += COMMANDS_FAILURE_BACKOFF_MS + 1;
    await t.service.get("s1");
    expect(t.calls).toHaveLength(4);
  });

  it("FB-84: a timed-out first attempt is retried once with the longer limit and succeeds", async () => {
    let n = 0;
    const t = setup({
      list: () => (++n === 1 ? new Promise<unknown[]>(() => {}) : Promise.resolve(SYNTH)),
      timeoutMs: 20,
      retryTimeoutMs: 1000,
    });
    const answer = await t.service.get("s1");
    expect(answer?.source).toBe("listing");
    expect(answer?.commands).toHaveLength(2);
    expect(t.calls).toHaveLength(2);
    expect(t.calls[0]?.signal.aborted).toBe(true);
    expect(t.calls[1]?.signal.aborted).toBe(false);
    // No back-off after a retry that worked: the cache serves, and a later expiry lists again.
    expect((await t.service.get("s1"))?.source).toBe("cache");
  });

  it("FB-84: an error on the first attempt is retried too", async () => {
    let n = 0;
    const t = setup({
      list: () => (++n === 1 ? Promise.reject(new Error("boom")) : Promise.resolve(SYNTH)),
    });
    expect((await t.service.get("s1"))?.source).toBe("listing");
    expect(t.calls).toHaveLength(2);
  });

  it("FB-84: callers that join a run with a retry share its result", async () => {
    let n = 0;
    const t = setup({
      list: () => (++n === 1 ? new Promise<unknown[]>(() => {}) : Promise.resolve(SYNTH)),
      timeoutMs: 20,
      retryTimeoutMs: 1000,
    });
    const [a, b] = await Promise.all([t.service.get("s1"), t.service.get("s2")]);
    expect(a?.commands).toHaveLength(2);
    expect(b?.commands).toHaveLength(2);
    expect(t.calls).toHaveLength(2);
  });

  it("FB-84: a stale listing is answered instead of none when the refresh fails", async () => {
    let fail = false;
    const t = setup({
      list: () => (fail ? Promise.reject(new Error("boom")) : Promise.resolve(SYNTH)),
      timeoutMs: 20,
      retryTimeoutMs: 20,
    });
    expect((await t.service.get("s1"))?.source).toBe("listing");
    fail = true;
    t.clock.now += COMMANDS_CACHE_TTL_MS + 1;
    const answer = await t.service.get("s1");
    expect(answer?.source).toBe("cache");
    expect(answer?.commands).toHaveLength(2);
    // During the back-off the stale list is still what answers.
    expect((await t.service.get("s1"))?.source).toBe("cache");
  });

  it("falls back to the last list a hosted session with the same cwd reported", async () => {
    const t = setup({ list: () => Promise.reject(new Error("no claude")) });
    t.alive.add("s2");
    t.service.hostReported("s2", frame());
    // s2's host ends; s1 (same cwd) is not hosted and listing fails.
    t.alive.delete("s2");
    t.service.forget("s2");
    const answer = await t.service.get("s1");
    expect(answer?.source).toBe("cache");
    expect(answer?.commands).toHaveLength(2);
    // A cwd with nothing seen answers none.
    expect((await t.service.get("s3"))?.source).toBe("none");
  });

  it("logs only counts and sources, never a name or a description", async () => {
    const t = setup();
    t.alive.add("s2");
    t.service.hostReported("s2", frame());
    await t.service.get("s1");
    const log = t.lines.join("");
    expect(log).toContain("commands_listed");
    expect(log).toContain("session_commands");
    expect(log).not.toContain("synthetic");
    expect(log).not.toContain("built-in");
  });

  it("FB-84: the worst case of a run (attempts plus the settle wait) fits the gateway's op limit", () => {
    const worst =
      COMMANDS_LISTING_TIMEOUT_MS + COMMANDS_ABORT_SETTLE_MS + COMMANDS_LISTING_RETRY_TIMEOUT_MS;
    expect(worst).toBeLessThan(OP_TIMEOUT_MS["commands.list"]);
    expect(worst).toBeLessThan(OP_TIMEOUT_MS["models.list"]);
  });

  it("FB-84: stop() ends a hung listing at once, skips the retry and refuses new runs", async () => {
    const t = setup({ list: () => new Promise<unknown[]>(() => {}) });
    const started = Date.now();
    const pending = t.service.get("s1");
    await Promise.resolve();
    t.service.stop();
    const answer = await pending;
    expect(Date.now() - started).toBeLessThan(500);
    expect(answer?.source).toBe("none");
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]?.signal.aborted).toBe(true);
    expect((await t.service.get("s3"))?.source).toBe("none");
    expect(t.calls).toHaveLength(1);
  });

  it("FB-84: a user's retry (refresh) lists again during the back-off, and still joins a run", async () => {
    let n = 0;
    const t = setup({
      list: () => (++n <= 2 ? Promise.reject(new Error("boom")) : Promise.resolve(SYNTH)),
      abortSettleMs: 1,
    });
    expect((await t.service.get("s1"))?.source).toBe("none");
    expect(t.calls).toHaveLength(2);
    expect((await t.service.get("s1"))?.source).toBe("none");
    expect(t.calls).toHaveLength(2);
    expect((await t.service.get("s1", { refresh: true }))?.source).toBe("listing");
    expect(t.calls).toHaveLength(3);

    let release: (v: unknown[]) => void = () => {};
    const joined = setup({ list: () => new Promise<unknown[]>((r) => (release = r)) });
    const a = joined.service.getByCwd("/w/a", { refresh: true });
    const b = joined.service.getByCwd("/w/a", { refresh: true });
    release(SYNTH);
    await Promise.all([a, b]);
    expect(joined.calls).toHaveLength(1);
  });

  it("FB-84: the retry waits for the aborted first attempt to end (at most the settle limit)", async () => {
    const order: string[] = [];
    let n = 0;
    const t = setup({
      timeoutMs: 10,
      abortSettleMs: 1000,
      list: (_cwd, _id, signal) => {
        const mine = ++n;
        if (mine === 2) {
          order.push("second-start");
          return Promise.resolve(SYNTH);
        }
        return new Promise<unknown[]>((_, reject) => {
          signal.addEventListener("abort", () =>
            setTimeout(() => {
              order.push("first-ended");
              reject(new Error("aborted"));
            }, 50),
          );
        });
      },
    });
    await t.service.get("s1");
    expect(order).toEqual(["first-ended", "second-start"]);

    // A child that never ends is waited for no longer than the limit.
    const hung = setup({
      timeoutMs: 10,
      abortSettleMs: 30,
      retryTimeoutMs: 10,
      list: () => new Promise<unknown[]>(() => {}),
    });
    const began = Date.now();
    await hung.service.get("s1");
    expect(Date.now() - began).toBeLessThan(500);
    expect(hung.calls).toHaveLength(2);
  });
});
