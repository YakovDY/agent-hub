/** FB-84: the shared model list cache drops a `none` answer; the automatic retry is bounded. */
import type { ProjectModels } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RetryEnv } from "./project-models.ts";

const answers: Array<ProjectModels | Error> = [];
let calls = 0;
let lastRefresh = false;

vi.mock("../api/session-commands.ts", () => ({
  getProjectModels: async (
    _t: string,
    _p: string,
    _s: unknown,
    _prov: unknown,
    refresh: boolean,
  ) => {
    calls += 1;
    lastRefresh = refresh;
    const next = answers.shift();
    if (next === undefined || next instanceof Error) throw next ?? new Error("none queued");
    return next;
  },
}));
vi.mock("../auth/session.ts", () => ({
  session: { authed: (run: (token: string) => Promise<unknown>) => run("t") },
}));

const {
  AUTO_RETRY_MAX,
  AUTO_RETRY_MS,
  armAutoRetry,
  forgetProjectModels,
  loadProjectModels,
  retryOnOpen,
  subscribeProjectModels,
  watchFailedList,
} = await import("./project-models.ts");

const NONE: ProjectModels = { source: "none", fetchedAt: null, models: [], defaultEffort: null };
const READY: ProjectModels = {
  source: "listing",
  fetchedAt: "2026-12-18T10:00:00.000Z",
  models: [{ value: "a", displayName: "Alpha", isDefault: true, effortLevels: [] }],
  defaultEffort: null,
};

beforeEach(() => {
  answers.length = 0;
  calls = 0;
  forgetProjectModels("p");
});

describe("loadProjectModels", () => {
  it("keeps a good answer, so a second read does not ask again", async () => {
    answers.push(READY);
    expect(await loadProjectModels("p")).toBe(READY);
    expect(await loadProjectModels("p")).toBe(READY);
    expect(calls).toBe(1);
  });

  it("does not keep a none answer: the next read asks again and recovers", async () => {
    answers.push(NONE, READY);
    expect((await loadProjectModels("p")).source).toBe("none");
    await Promise.resolve();
    expect((await loadProjectModels("p")).source).toBe("listing");
    expect(calls).toBe(2);
  });

  it("does not keep a rejected read", async () => {
    answers.push(new Error("net"), READY);
    await expect(loadProjectModels("p")).rejects.toThrow("net");
    expect((await loadProjectModels("p")).source).toBe("listing");
  });
});

function fakeEnv(visible: boolean) {
  const state = { visible, listeners: new Set<() => void>() };
  const env: RetryEnv = {
    isVisible: () => state.visible,
    onceVisible: (fn) => {
      const run = () => {
        state.listeners.delete(run);
        fn();
      };
      state.listeners.add(run);
      return () => state.listeners.delete(run);
    },
  };
  const show = () => {
    state.visible = true;
    for (const run of [...state.listeners]) run();
  };
  return { env, state, show };
}

describe("armAutoRetry", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("retries once after the back-off while the page is visible", () => {
    const retry = vi.fn();
    armAutoRetry(0, retry, fakeEnv(true).env);
    vi.advanceTimersByTime(AUTO_RETRY_MS - 1);
    expect(retry).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("a timer that fires while the page is hidden waits for it to show, then retries once", () => {
    const retry = vi.fn();
    const page = fakeEnv(false);
    armAutoRetry(0, retry, page.env);
    vi.advanceTimersByTime(AUTO_RETRY_MS * 5);
    expect(retry).not.toHaveBeenCalled();
    page.show();
    page.show();
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("cancel clears the timer and the visibility listener", () => {
    const retry = vi.fn();
    const page = fakeEnv(false);
    const cancel = armAutoRetry(0, retry, page.env);
    vi.advanceTimersByTime(AUTO_RETRY_MS);
    expect(page.state.listeners.size).toBe(1);
    cancel?.();
    expect(page.state.listeners.size).toBe(0);
    page.show();
    expect(retry).not.toHaveBeenCalled();
    const early = armAutoRetry(0, retry, fakeEnv(true).env);
    early?.();
    vi.advanceTimersByTime(AUTO_RETRY_MS * 2);
    expect(retry).not.toHaveBeenCalled();
  });

  it("stops after the limit", () => {
    expect(armAutoRetry(AUTO_RETRY_MAX, vi.fn(), fakeEnv(true).env)).toBeNull();
  });
});

describe("the chip's retry wiring", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const base = (extra: object = {}) => ({
    enabled: true,
    failed: true,
    tries: 0,
    projectId: "p",
    provider: undefined,
    countTry: vi.fn(),
    reload: vi.fn(),
    env: fakeEnv(true).env,
    ...extra,
  });

  it("counts a try, drops the kept answer and reloads when the timer fires", async () => {
    answers.push(READY);
    await loadProjectModels("p");
    const options = base();
    watchFailedList(options);
    vi.advanceTimersByTime(AUTO_RETRY_MS);
    expect(options.countTry).toHaveBeenCalledTimes(1);
    expect(options.reload).toHaveBeenCalledTimes(1);
    // The kept answer is gone: the next read asks again.
    answers.push(READY);
    await loadProjectModels("p");
    expect(calls).toBe(2);
  });

  it("arms nothing for a list that is not failed or a chip that is not enabled", () => {
    for (const extra of [{ failed: false }, { enabled: false }]) {
      const options = base(extra);
      expect(watchFailedList(options)).toBeUndefined();
      vi.advanceTimersByTime(AUTO_RETRY_MS * 2);
      expect(options.reload).not.toHaveBeenCalled();
    }
  });

  it("its cleanup (unmount, another project or provider) cancels the pending retry", () => {
    const options = base();
    const cleanup = watchFailedList(options);
    cleanup?.();
    vi.advanceTimersByTime(AUTO_RETRY_MS * 2);
    expect(options.reload).not.toHaveBeenCalled();
  });

  it("retryOnOpen reloads only a failed list and counts no try", () => {
    const reload = vi.fn();
    retryOnOpen({ failed: false, projectId: "p", provider: undefined, reload });
    expect(reload).not.toHaveBeenCalled();
    retryOnOpen({ failed: true, projectId: "p", provider: undefined, reload });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("a user's retry and subscribers", () => {
  it("refresh bypasses the kept answer and reaches the request", async () => {
    answers.push(READY, READY);
    await loadProjectModels("p");
    await loadProjectModels("p", undefined, true);
    expect(calls).toBe(2);
    expect(lastRefresh).toBe(true);
  });

  it("subscribers hear a good answer, not a none, and stop after unsubscribing", async () => {
    const heard: string[] = [];
    const off = subscribeProjectModels("p", undefined, (list) => heard.push(list.source));
    answers.push(NONE, READY);
    await loadProjectModels("p");
    await Promise.resolve();
    await loadProjectModels("p");
    await Promise.resolve();
    expect(heard).toEqual(["listing"]);
    off();
    forgetProjectModels("p");
    answers.push(READY);
    await loadProjectModels("p");
    await Promise.resolve();
    expect(heard).toEqual(["listing"]);
  });
});
