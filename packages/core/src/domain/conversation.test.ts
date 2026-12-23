/**
 * FB-49 P5: the core's conversation service over a fake gateway: locate, the wrapped cursor and
 * the window of the hub's setting records on each page, error mapping, and the FB-15 refusal
 * for a provider without the conversation capability.
 */
import { type ConversationItem, ErrorCodes } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { ApiError } from "../api/errors.ts";
import {
  BadConversationCursor,
  ConversationService,
  type ConversationServiceOptions,
  type GatewayTarget,
  SessionNotFound,
  SubagentNotFound,
  TranscriptUnavailable,
} from "./conversation.ts";
import { HistoryUnavailable } from "./history.ts";

const AT0 = Date.parse("2026-12-16T10:00:00.000Z");
const at = (n: number) => new Date(AT0 + n * 1000).toISOString();
const item = (itemId: string, n: number): ConversationItem => ({
  itemId,
  kind: "assistant_text",
  at: at(n),
  agentId: null,
  parentToolUseId: null,
  cut: false,
  text: itemId,
});
const record = (provider = "claude", extra: Record<string, unknown> = {}) => ({
  provider,
  projectId: "prj",
  cwd: "/p",
  live: true,
  hubTitle: null,
  title: null,
  ...extra,
});

/** A plugin whose transcript is `all`, paged in the plugin's own cursors (the item index). */
function plugin(all: ConversationItem[], held?: string) {
  const calls: Array<{ target: GatewayTarget; op: string; args: Record<string, unknown> }> = [];
  let failure: ApiError | null = null;
  return {
    calls,
    failWith: (error: ApiError | null) => {
      failure = error;
    },
    gateway: {
      call: (async (target: GatewayTarget, op: string, args: Record<string, unknown>) => {
        calls.push({ target, op, args });
        if (failure) throw failure;
        if (op === "conversation.outline") return { sessionId: "own", entries: [], more: false };
        const end = typeof args.before === "string" ? Number(args.before) : all.length;
        const start = Math.max(0, end - (args.limit as number));
        return {
          sessionId: "own",
          agentId: (args.agentId as string | undefined) ?? null,
          items: all.slice(start, end),
          olderCursor: start > 0 ? String(start) : null,
          headItemId: args.before === undefined ? (all.at(-1)?.itemId ?? null) : null,
          live: true,
          truncated: false,
          ...(held === undefined ? {} : { heldTitle: held }),
        };
      }) as never,
    },
  };
}

function service(
  gateway: { call: never },
  options: { session?: (id: string) => unknown; settings?: ConversationItem[] } = {},
) {
  return new ConversationService({
    defaultProvider: () => "claude",
    gateway: gateway as never,
    session: (options.session ?? (() => record())) as never,
    project: () => ({ projectId: "prj", rootPath: "/p" }),
    projects: () => [{ projectId: "prj", rootPath: "/p" }],
    history: { locate: async () => null } as never,
    settingItems: () => options.settings ?? [],
  });
}

const effort = (id: string, n: number): ConversationItem => ({
  ...item(id, n),
  kind: "setting_change",
  text: undefined,
  setting: { axis: "effort", from: "low", to: "high", source: "hub", deviceId: null },
});

describe("ConversationService on the gateway", () => {
  it("pages through wrapped cursors and puts each setting record on exactly one page", async () => {
    const all = [item("i0", 0), item("i1", 10), item("i2", 20), item("i3", 30), item("i4", 40)];
    const fake = plugin(all);
    // r1 sits between i1 and i2 (a page boundary): it ends on the older page's tail.
    const svc = service(fake.gateway as never, {
      settings: [effort("r0", 5), effort("r1", 15), effort("r2", 35), effort("r3", 45)],
    });
    const newest = await svc.page("s1", { before: null, limit: 2 });
    expect(newest.items.map((i) => i.itemId)).toEqual(["i3", "r2", "i4", "r3"]);
    expect(newest.headItemId).toBe("i4");
    expect(newest.sessionId).toBe("s1");
    const middle = await svc.page("s1", { before: newest.olderCursor, limit: 2 });
    expect(middle.items.map((i) => i.itemId)).toEqual(["i1", "r1", "i2"]);
    const oldest = await svc.page("s1", { before: middle.olderCursor, limit: 2 });
    expect(oldest.items.map((i) => i.itemId)).toEqual(["i0", "r0"]);
    expect(oldest.olderCursor).toBeNull();
    // The plugin never sees the core's wrapper.
    expect(fake.calls.map((c) => c.args.before)).toEqual([undefined, "3", "1"]);
  });

  it("calls the session's own provider, or Claude for a session only the history knows", async () => {
    const fake = plugin([item("i0", 0)]);
    await service(fake.gateway as never).page("s1", { before: null, limit: 5 });
    expect(fake.calls[0]?.target).toEqual({ sessionId: "s1" });
    const unknown = plugin([item("i0", 0)]);
    const svc = new ConversationService({
      defaultProvider: () => "claude",
      gateway: unknown.gateway as never,
      session: () => undefined,
      project: () => ({ projectId: "prj", rootPath: "/p" }),
      projects: () => [{ projectId: "prj", rootPath: "/p" }],
      history: { locate: async () => ({ projectId: "prj", dir: "/p" }) } as never,
    });
    await svc.page("old-session", { before: null, limit: 5 });
    expect(unknown.calls[0]?.target).toEqual({ provider: "claude" });
    await expect(svc.page("../etc", { before: null, limit: 5 })).rejects.toBeInstanceOf(
      SessionNotFound,
    );
  });

  it("reads a session only another provider's history lists from that provider (P14)", async () => {
    const fake = plugin([item("i0", 0)]);
    const svc = new ConversationService({
      defaultProvider: () => "claude",
      gateway: fake.gateway as never,
      session: () => undefined,
      project: () => ({ projectId: "prj", rootPath: "/p" }),
      projects: () => [{ projectId: "prj", rootPath: "/p" }],
      history: {
        locate: async () => ({ projectId: "prj", dir: "/p/sub" }),
        providerOfId: (id: string) => (id.startsWith("ref:") ? "ref" : null),
      } as never,
      hasConversation: (provider) => provider === "ref",
    });
    await expect(svc.locate("ref:h1")).resolves.toMatchObject({ dir: "/p/sub", live: false });
    await svc.page("ref:h1", { before: null, limit: 5 });
    expect(fake.calls[0]?.target).toEqual({ provider: "ref", sessionId: "ref:h1" });
    const without = new ConversationService({
      defaultProvider: () => "claude",
      gateway: fake.gateway as never,
      session: () => undefined,
      project: () => ({ projectId: "prj", rootPath: "/p" }),
      projects: () => [],
      history: {
        locate: async () => ({ projectId: "prj", dir: "/p" }),
        providerOfId: () => "ref",
      } as never,
      hasConversation: () => false,
    });
    await expect(without.locate("ref:h1")).rejects.toBeInstanceOf(TranscriptUnavailable);
  });

  it("locateListed asks the history only, without the conversation capability (P14)", async () => {
    const fake = plugin([item("i0", 0)]);
    const make = (locate: () => Promise<unknown>) =>
      new ConversationService({
        defaultProvider: () => "claude",
        gateway: fake.gateway as never,
        session: () => undefined,
        project: () => ({ projectId: "prj", rootPath: "/p" }),
        projects: () => [{ projectId: "prj", rootPath: "/p" }],
        history: { locate } as never,
        hasConversation: () => false,
      });
    await expect(
      make(async () => ({ projectId: "prj", dir: "/p" })).locateListed("ref:h1"),
    ).resolves.toMatchObject({ projectId: "prj", live: false });
    await expect(make(async () => null).locateListed("ref:h1")).rejects.toBeInstanceOf(
      SessionNotFound,
    );
    await expect(
      make(async () => {
        throw new HistoryUnavailable();
      }).locateListed("ref:h1"),
    ).rejects.toBeInstanceOf(TranscriptUnavailable);
  });

  it("FB-94: reads once more when the hub sent or answered something while the provider read", async () => {
    type Records = NonNullable<ReturnType<NonNullable<ConversationServiceOptions["hubRecords"]>>>;
    const records = (hashes: string[], answers: Records["answers"] = {}): Records => ({
      messages: { hashes, ids: [] },
      answers,
      uploads: {},
    });
    const run = async (states: Records[]) => {
      const fake = plugin([item("i0", 0)]);
      let n = 0;
      const svc = new ConversationService({
        defaultProvider: () => "claude",
        gateway: fake.gateway as never,
        session: (() => record()) as never,
        project: () => ({ projectId: "prj", rootPath: "/p" }),
        projects: () => [],
        history: { locate: async () => null } as never,
        hubRecords: () => states[Math.min(n++, states.length - 1)] as Records,
      });
      await svc.pageAfter("s1", "i0", 5);
      return fake.calls.map((call) => call.args.hub);
    };
    const [one, two] = [records(["a"]), records(["a", "b"])];
    expect(await run([one, two])).toEqual([one, two]);
    const answered = records(["a"], { toolu: "hub" });
    expect(await run([one, answered])).toEqual([one, answered]);
    // Nothing new, or a send that failed meanwhile: one read.
    expect(await run([one, one])).toEqual([one]);
    expect(await run([two, one])).toEqual([two]);
  });

  it("maps plugin failures to the domain's errors", async () => {
    const fake = plugin([item("i0", 0)]);
    const svc = service(fake.gateway as never);
    fake.failWith(new ApiError(404, ErrorCodes.subagentNotFound, "x"));
    await expect(svc.subagentPage("s1", "a1", { before: null, limit: 5 })).rejects.toBeInstanceOf(
      SubagentNotFound,
    );
    fake.failWith(new ApiError(400, ErrorCodes.badRequest, "x"));
    await expect(svc.page("s1", { before: null, limit: 5 })).rejects.toBeInstanceOf(
      BadConversationCursor,
    );
    fake.failWith(new ApiError(404, ErrorCodes.sessionNotFound, "x"));
    await expect(svc.outline("s1", null)).rejects.toBeInstanceOf(SessionNotFound);
    // A plugin that crashed, timed out or lacks the capability reads as an unavailable transcript.
    fake.failWith(new ApiError(502, ErrorCodes.channelFailed, "x"));
    await expect(svc.page("s1", { before: null, limit: 5 })).rejects.toBeInstanceOf(
      TranscriptUnavailable,
    );
    fake.failWith(new ApiError(422, ErrorCodes.unsupported, "x"));
    await expect(svc.page("s1", { before: null, limit: 5 })).rejects.toBeInstanceOf(
      TranscriptUnavailable,
    );
  });

  it("refuses a cursor the service did not make, and an unregistered provider session", async () => {
    const fake = plugin([item("i0", 0)]);
    const svc = service(fake.gateway as never);
    await expect(svc.page("s1", { before: "!!", limit: 5 })).rejects.toBeInstanceOf(
      BadConversationCursor,
    );
    await expect(svc.page("s1", { before: "x".repeat(5000), limit: 5 })).rejects.toBeInstanceOf(
      BadConversationCursor,
    );
    const other = new ConversationService({
      defaultProvider: () => "claude",
      gateway: fake.gateway as never,
      session: () => record("demo") as never,
      project: () => null,
      projects: () => [],
      history: {} as never,
      hasConversation: () => false,
    });
    await expect(other.page("demo:s", { before: null, limit: 5 })).rejects.toBeInstanceOf(
      TranscriptUnavailable,
    );
  });

  it("answers the outline with the core's session id and a subagent page without hub records", async () => {
    const fake = plugin([item("i0", 0), item("i1", 1)]);
    const svc = service(fake.gateway as never, { settings: [effort("r0", 0.5)] });
    expect((await svc.outline("s1", "hello")).sessionId).toBe("s1");
    expect(fake.calls[0]?.args).toMatchObject({ sessionId: "s1", q: "hello" });
    const trace = await svc.subagentPage("s1", "a1", { before: null, limit: 1 });
    expect(trace.agentId).toBe("a1");
    expect(trace.items.map((i) => i.itemId)).toEqual(["i1"]);
    expect(trace.olderCursor).not.toBeNull();
  });
});

describe("the page's session field (FB-101)", () => {
  const make = (
    fake: ReturnType<typeof plugin>,
    options: { record?: unknown; located?: unknown } = {},
  ) =>
    new ConversationService({
      defaultProvider: () => "claude",
      gateway: fake.gateway as never,
      session: () => options.record as never,
      project: () => ({ projectId: "prj", rootPath: "/p" }),
      projects: () => [{ projectId: "prj", rootPath: "/p" }],
      history: { locate: async () => options.located ?? null } as never,
    });

  it("names the project and the stored session's title, the hub's own name first", async () => {
    const fake = plugin([item("i0", 0)]);
    const stored = make(fake, { record: record("claude", { title: "Hook", hubTitle: "Mine" }) });
    expect((await stored.page("s1", { before: null, limit: 5 })).session).toEqual({
      projectId: "prj",
      title: "Mine",
    });
    // A title only the provider holds fills in for a session without one.
    const held = plugin([item("i0", 0)], "Held");
    const titled = make(held, { record: record("claude", { title: "Hook" }) });
    expect((await titled.page("s1", { before: null, limit: 5 })).session?.title).toBe("Hook");
    const bare = make(held, { record: record("claude", { title: null }) });
    const page = await bare.page("s1", { before: null, limit: 5 });
    expect(page.session?.title).toBe("Held");
    expect(page).not.toHaveProperty("heldTitle");
  });

  it("takes the project and title the history derives for a session only in transcripts", async () => {
    const fake = plugin([item("i0", 0)]);
    const svc = make(fake, { located: { projectId: "prj", dir: "/p", title: "From history" } });
    expect((await svc.page("old-session", { before: null, limit: 5 })).session).toEqual({
      projectId: "prj",
      title: "From history",
    });
    const untitled = make(fake, { located: { projectId: "prj", dir: "/p", title: null } });
    expect((await untitled.page("old-session", { before: null, limit: 5 })).session).toEqual({
      projectId: "prj",
      title: null,
    });
  });

  it("a subagent trace carries it too", async () => {
    const fake = plugin([item("i0", 0)]);
    const svc = make(fake, { located: { projectId: "prj", dir: "/p", title: "From history" } });
    const trace = await svc.subagentPage("old-session", "agent1", { before: null, limit: 5 });
    expect(trace.agentId).toBe("agent1");
    expect(trace.session).toEqual({ projectId: "prj", title: "From history" });
  });
});
