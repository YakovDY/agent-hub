/** FB-24: the listing runner over an injected fake SDK, and the registry of listing ids. */
import { describe, expect, it } from "vitest";
import {
  createSdkListing,
  LISTING_ID_RETAIN_MS,
  type ListingSdk,
  ListingSessions,
  withoutListingRows,
} from "./listing.ts";

describe("ListingSessions", () => {
  it("knows an id while its run lasts and for the retention period after it", () => {
    let now = 1_000;
    const sessions = new ListingSessions(() => now);
    const id = sessions.register();
    expect(sessions.has(id)).toBe(true);
    expect(sessions.has("other")).toBe(false);
    expect(sessions.has(null)).toBe(false);
    sessions.finish(id);
    now += LISTING_ID_RETAIN_MS - 1;
    expect(sessions.has(id)).toBe(true);
    now += 2;
    expect(sessions.has(id)).toBe(false);
    expect(sessions.size).toBe(0);
  });
});

interface Seen {
  prompt: AsyncIterable<never>;
  options: Record<string, unknown>;
  closed: number;
  promptPending: boolean | null;
}

function fakeSdk(commands: unknown, fail = false): { sdk: ListingSdk; seen: Seen[] } {
  const seen: Seen[] = [];
  const sdk: ListingSdk = {
    query(params) {
      const entry: Seen = { ...params, closed: 0, promptPending: null };
      seen.push(entry);
      return {
        initializationResult: async () => {
          const next = await Promise.race([
            params.prompt[Symbol.asyncIterator]().next(),
            new Promise((resolve) => setTimeout(() => resolve("pending"), 20)),
          ]);
          entry.promptPending = next === "pending";
          if (fail) throw new Error("boom");
          return { commands };
        },
        close: () => {
          entry.closed += 1;
        },
      };
    },
  };
  return { sdk, seen };
}

describe("createSdkListing", () => {
  it("runs a no-prompt query at the cwd with the registered id, the clean env and no persistence", async () => {
    const { sdk, seen } = fakeSdk([{ name: "synthetic" }]);
    const list = createSdkListing({
      claudeBin: "/usr/local/bin/claude",
      env: { PATH: "/bin", CLAUDE_CODE_SESSION_ID: "x", AGENT_HUB_TOKEN: "y", KEEP: "1" },
      loadSdk: () => Promise.resolve(sdk),
    });
    const result = await list("/work/project", "id-1", new AbortController().signal, true);
    expect(result).toEqual([{ name: "synthetic" }]);
    const run = seen[0];
    expect(run?.options).toMatchObject({
      cwd: "/work/project",
      sessionId: "id-1",
      persistSession: false,
      settingSources: ["user", "project", "local"],
      pathToClaudeCodeExecutable: "/usr/local/bin/claude",
      env: { PATH: "/bin", KEEP: "1", PWD: "/work/project" },
    });
    expect(Object.keys(run?.options.env as object)).not.toContain("CLAUDE_CODE_SESSION_ID");
    expect(Object.keys(run?.options.env as object)).not.toContain("AGENT_HUB_TOKEN");
    // While the query was open its input had yielded nothing: no turn could start.
    expect(run?.promptPending).toBe(true);
    expect(run?.closed).toBe(1);
  });

  it("FB-95: without the full mode only the user's settings load (no project hook, no .mcp.json server)", async () => {
    const { sdk, seen } = fakeSdk([]);
    const list = createSdkListing({ claudeBin: "claude", loadSdk: () => Promise.resolve(sdk) });
    await list("/w", "id-1", new AbortController().signal);
    await list("/w", "id-2", new AbortController().signal, false);
    await list("/w", "id-3", new AbortController().signal, true);
    expect(seen.map((run) => run.options.settingSources)).toEqual([
      ["user"],
      ["user"],
      ["user", "project", "local"],
    ]);
  });

  it("closes the query when initialization fails, and when aborted", async () => {
    const failing = fakeSdk(undefined, true);
    const list = createSdkListing({
      claudeBin: "claude",
      loadSdk: () => Promise.resolve(failing.sdk),
    });
    await expect(list("/w", "id", new AbortController().signal)).rejects.toThrow("boom");
    expect(failing.seen[0]?.closed).toBe(1);

    const controller = new AbortController();
    controller.abort();
    await expect(list("/w", "id", controller.signal)).rejects.toThrow("aborted");
  });

  it("FB-84: aborting a run that hangs closes its query (no child process is left)", async () => {
    const { sdk, seen } = fakeSdk([]);
    sdk.query = (params) => {
      const entry: Seen = { ...params, closed: 0, promptPending: null };
      seen.push(entry);
      return {
        initializationResult: () => new Promise(() => {}),
        close: () => {
          entry.closed += 1;
        },
      };
    };
    const list = createSdkListing({ claudeBin: "claude", loadSdk: () => Promise.resolve(sdk) });
    const controller = new AbortController();
    void list("/w", "id", controller.signal).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(seen[0]?.closed).toBe(0);
    controller.abort();
    expect(seen[0]?.closed).toBe(1);
  });

  it("FB-84: an aborted run reports no models (a partial list must not replace a good one)", async () => {
    const controller = new AbortController();
    const { sdk } = fakeSdk([]);
    sdk.query = () => ({
      initializationResult: async () => {
        controller.abort();
        return { commands: [], models: [{ value: "alpha" }] };
      },
      close: () => {},
    });
    const reported: unknown[] = [];
    const list = createSdkListing({
      claudeBin: "claude",
      loadSdk: () => Promise.resolve(sdk),
      onProject: (cwd, raw) => reported.push([cwd, raw]),
    });
    await expect(list("/w", "id", controller.signal)).rejects.toThrow("aborted");
    expect(reported).toEqual([]);
  });

  it("returns an empty list when the SDK reports no list", async () => {
    const { sdk } = fakeSdk(undefined);
    const list = createSdkListing({ claudeBin: "claude", loadSdk: () => Promise.resolve(sdk) });
    expect(await list("/w", "id", new AbortController().signal)).toEqual([]);
  });
});

describe("createSdkListing models (FB-68)", () => {
  it("reports the models and the applied settings of the same run, without a second process", async () => {
    const { sdk, seen } = fakeSdk([{ name: "synthetic" }]);
    const original = sdk.query.bind(sdk);
    sdk.query = (params) => ({
      ...original(params),
      initializationResult: async () => ({ commands: [], models: [{ value: "alpha" }] }),
      getSettings: async () => ({ applied: { model: "m-alpha", effort: "high" } }),
    });
    const reported: Array<[string, unknown]> = [];
    const list = createSdkListing({
      claudeBin: "claude",
      loadSdk: () => Promise.resolve(sdk),
      onProject: (cwd, raw) => reported.push([cwd, raw]),
    });
    await list("/w", "id", new AbortController().signal);
    expect(reported).toEqual([
      [
        "/w",
        {
          models: [{ value: "alpha" }],
          applied: { model: "m-alpha", effort: "high" },
          full: false,
        },
      ],
    ]);
    expect(seen).toHaveLength(1); // one query() serves commands and models
  });

  it("still reports models when the settings cannot be read", async () => {
    const { sdk } = fakeSdk([]);
    sdk.query = () => ({
      initializationResult: async () => ({ commands: [], models: [{ value: "alpha" }] }),
      getSettings: async () => {
        throw new Error("no settings");
      },
      close: () => {},
    });
    const reported: unknown[] = [];
    const list = createSdkListing({
      claudeBin: "claude",
      loadSdk: () => Promise.resolve(sdk),
      onProject: (_cwd, raw) => reported.push(raw),
    });
    await list("/w", "id", new AbortController().signal);
    expect(reported).toEqual([{ models: [{ value: "alpha" }], applied: undefined, full: false }]);
  });
});

describe("withoutListingRows", () => {
  it("drops the rows of listing runs from a poll and leaves other signals alone", () => {
    const sessions = new ListingSessions();
    const id = sessions.register();
    const poll = { kind: "poll", rows: [{ sessionId: id }, { sessionId: "real" }, {}] };
    expect(withoutListingRows(poll, sessions).rows).toEqual([{ sessionId: "real" }, {}]);
    const hook = { kind: "hook" };
    expect(withoutListingRows(hook, sessions)).toBe(hook);
  });
});
