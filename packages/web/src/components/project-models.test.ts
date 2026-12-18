/** FB-84: the shared model list cache drops a `none` answer; the automatic retry is bounded. */
import type { ProjectModels } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const answers: Array<ProjectModels | Error> = [];
let calls = 0;

vi.mock("../api/session-commands.ts", () => ({
  getProjectModels: async () => {
    calls += 1;
    const next = answers.shift();
    if (next === undefined || next instanceof Error) throw next ?? new Error("none queued");
    return next;
  },
}));
vi.mock("../auth/session.ts", () => ({
  session: { authed: (run: (token: string) => Promise<unknown>) => run("t") },
}));

const { AUTO_RETRY_MAX, AUTO_RETRY_MS, armAutoRetry, forgetProjectModels, loadProjectModels } =
  await import("./project-models.ts");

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

describe("armAutoRetry", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("retries once after the back-off while the page is visible", () => {
    const retry = vi.fn();
    armAutoRetry(0, retry, () => true);
    vi.advanceTimersByTime(AUTO_RETRY_MS - 1);
    expect(retry).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("retries nothing while the page is hidden", () => {
    const retry = vi.fn();
    armAutoRetry(0, retry, () => false);
    vi.advanceTimersByTime(AUTO_RETRY_MS * 5);
    expect(retry).not.toHaveBeenCalled();
  });

  it("stops after the limit and can be cancelled", () => {
    const retry = vi.fn();
    expect(armAutoRetry(AUTO_RETRY_MAX, retry, () => true)).toBeNull();
    const cancel = armAutoRetry(AUTO_RETRY_MAX - 1, retry, () => true);
    cancel?.();
    vi.advanceTimersByTime(AUTO_RETRY_MS * 2);
    expect(retry).not.toHaveBeenCalled();
  });
});
