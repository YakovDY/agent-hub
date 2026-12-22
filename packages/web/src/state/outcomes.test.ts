import type { CommandOutcomeResult } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError } from "../api/client.ts";
import { sendMessage } from "../api/sessions.ts";
import { NotPairedError } from "../auth/session.ts";
import { loadDraft, saveDraft } from "./drafts.ts";
import { memoryStorage } from "./drafts-test-storage.ts";
import { isHeld, isUnsettled, OutcomeStore, sessionIdOf } from "./outcomes.ts";
import { followOutcome, OUTCOME_CHECK_MS } from "./use-outcome.ts";

beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const lost = () => Promise.reject(new NetworkError("gone"));
const refusal = (code: string, status = 409) => new ApiError(status, code, "no");

/** A store whose query answers what the test queued; `ids` counts the commands minted. */
function setup(...answers: (CommandOutcomeResult | Error)[]) {
  let minted = 0;
  const query = vi.fn(async (_id: string) => {
    const next = answers.shift() ?? { state: "running" as const };
    if (next instanceof Error) throw next;
    return next;
  });
  const make = () => new OutcomeStore({ query, newId: () => `cmd_${++minted}` });
  return { store: make(), reloaded: make, query, minted: () => minted };
}

describe("which failures leave the end unknown", () => {
  it("a lost answer, a 500, a proxy's page and unknown_outcome do; refusals do not", () => {
    expect(isUnsettled(new NetworkError("x"))).toBe(true);
    expect(isUnsettled(new SyntaxError("half an answer"))).toBe(true);
    for (const code of ["unknown_outcome", "internal", "unknown"]) {
      expect(isUnsettled(refusal(code, 502))).toBe(true);
    }
    // A server's failure in words this client does not know proves nothing; a refusal does.
    expect(isUnsettled(refusal("brand_new", 503))).toBe(true);
    expect(isUnsettled(refusal("brand_new", 409))).toBe(false);
    for (const code of ["channel_busy", "session_not_live", "launch_failed", "command_closed"]) {
      expect(isUnsettled(refusal(code))).toBe(false);
    }
    expect(isUnsettled(new NotPairedError())).toBe(false);
  });
});

describe("a tracked send", () => {
  it("keeps the id with the draft before anything goes out, and clears both on success", async () => {
    const { store } = setup();
    const sent = await store.send("s1", "hello", async (id) => {
      expect(loadDraft("s1")).toMatchObject({ text: "hello", pending: { commandId: id } });
      expect(isHeld(store.get("s1"))).toBe(true);
      return "ok";
    });
    expect(sent).toEqual({ delivered: true, value: "ok" });
    expect(loadDraft("s1")).toBeNull();
    expect(store.get("s1")).toMatchObject({ phase: "delivered" });
    store.consume("s1");
    expect(store.get("s1")).toBeNull();
  });

  it("a refusal is thrown and the text stays, with nothing pending", async () => {
    const { store } = setup();
    await expect(
      store.send("s1", "hello", () => Promise.reject(refusal("channel_busy"))),
    ).rejects.toThrow(ApiError);
    expect(loadDraft("s1")).toMatchObject({ text: "hello" });
    expect(loadDraft("s1")?.pending).toBeUndefined();
    expect(isHeld(store.get("s1"))).toBe(false);
  });

  it("a lost answer holds the text; nothing more is sent, whatever is tried", async () => {
    const { store, minted } = setup();
    const run = vi.fn(lost);
    expect(await store.send("s1", "hello", run)).toEqual({ delivered: false });
    expect(store.get("s1")).toMatchObject({ phase: "unsettled", commandId: "cmd_1" });
    expect(await store.send("s1", "again", run)).toEqual({ delivered: false });
    // The composer's own saver does not replace the sent text.
    saveDraft("s1", { text: "", uploads: [] });
    expect(loadDraft("s1")).toMatchObject({ text: "hello", pending: { commandId: "cmd_1" } });
    expect(run).toHaveBeenCalledTimes(1);
    expect(minted()).toBe(1);
  });

  it("after a reload the pending id is asked about, never sent", async () => {
    const { store, reloaded, query, minted } = setup({ state: "never" });
    await store.send("s1", "hello", lost);
    const after = reloaded();
    expect(after.get("s1")).toMatchObject({ phase: "unsettled", commandId: "cmd_1" });
    await after.check("s1");
    expect(query).toHaveBeenCalledWith("cmd_1");
    expect(after.get("s1")).toEqual({ phase: "never" });
    expect(minted()).toBe(1);
    // The notice survives another reload; the text too.
    expect(reloaded().get("s1")).toEqual({ phase: "never" });
    expect(loadDraft("s1")).toMatchObject({ text: "hello", notice: "never" });
  });

  it("says which text was delivered: another tab's box may hold something else", async () => {
    const { store, reloaded } = setup({ state: "done", httpStatus: 200, response: {} });
    await store.send("s1", "sent in tab one", lost);
    const other = reloaded();
    expect(other.get("s1")).toMatchObject({ phase: "unsettled", text: "sent in tab one" });
    await other.check("s1");
    expect(other.get("s1")).toMatchObject({ phase: "delivered", text: "sent in tab one" });
  });

  it("an emptied box ends the word about its text, never the waiting for an answer", async () => {
    const { store, reloaded } = setup({ state: "never" });
    await store.send("s1", "hello", lost);
    store.dismiss("s1");
    expect(store.get("s1")).toMatchObject({ phase: "unsettled" });
    await store.check("s1");
    store.dismiss("s1");
    expect(store.get("s1")).toBeNull();
    expect(reloaded().get("s1")).toBeNull();
    expect(loadDraft("s1")).toMatchObject({ text: "hello" });
  });

  it("done clears the text and hands the answer over", async () => {
    const response = {
      commandId: "cmd_1",
      status: "accepted",
      result: { session: { sessionId: "pc:9" } },
    };
    expect(sessionIdOf({ result: {} })).toBeNull();
    const { store } = setup({ state: "done", httpStatus: 202, response });
    await store.send("s1", "hello", lost);
    await store.check("s1");
    const state = store.get("s1");
    expect(state?.phase).toBe("delivered");
    expect(sessionIdOf(state?.phase === "delivered" ? state.response : null)).toBe("pc:9");
    expect(loadDraft("s1")).toBeNull();
  });

  it("done with a refusal is that refusal, with the text kept", async () => {
    const { store } = setup({
      state: "done",
      httpStatus: 409,
      response: {
        commandId: "cmd_1",
        status: "rejected",
        error: { code: "session_not_live", message: "The other computer refused the command." },
      },
    });
    await store.send("s1", "hello", lost);
    await store.check("s1");
    expect(store.get("s1")).toMatchObject({ phase: "rejected" });
    expect(loadDraft("s1")).toMatchObject({ text: "hello" });
    expect(loadDraft("s1")?.pending).toBeUndefined();
  });

  it("unknown, a stored unknown_outcome and a 404 end as unknown; a new press may send", async () => {
    const stored: CommandOutcomeResult = {
      state: "done",
      httpStatus: 502,
      response: { error: { code: "unknown_outcome", message: "" } },
    };
    for (const answer of [{ state: "unknown" as const }, stored, refusal("not_found", 404)]) {
      const { store, minted } = setup(answer);
      await store.send("s2", "hello", lost);
      await store.check("s2");
      expect(store.get("s2")).toEqual({ phase: "unknown" });
      await store.send("s2", "hello", async () => "ok");
      expect(minted()).toBe(2);
    }
  });

  it("running and a query that cannot be answered keep it unsettled", async () => {
    const { store } = setup(
      { state: "running" },
      refusal("machine_unreachable", 502),
      new NetworkError("x"),
    );
    await store.send("s1", "hello", lost);
    for (let i = 0; i < 3; i += 1) {
      await store.check("s1");
      expect(store.get("s1")?.phase).toBe("unsettled");
    }
  });

  it("machine_unreachable means nothing was sent: the text stays and a new press sends", async () => {
    const { store, minted, query } = setup();
    await expect(
      store.send("s1", "hello", () => Promise.reject(refusal("machine_unreachable", 502))),
    ).rejects.toThrow(ApiError);
    expect(loadDraft("s1")).toMatchObject({ text: "hello" });
    expect(isHeld(store.get("s1"))).toBe(false);
    await store.send("s1", "hello", async () => "ok");
    expect(minted()).toBe(2);
    expect(query).not.toHaveBeenCalled();
  });

  it("the user can stop waiting: the text stays, a late answer changes nothing", async () => {
    let answer: (value: CommandOutcomeResult) => void = () => {};
    const query = () =>
      new Promise<CommandOutcomeResult>((resolve) => {
        answer = resolve;
      });
    const store = new OutcomeStore({ query, newId: () => "cmd_1" });
    await store.send("s1", "hello", lost);
    const asked = store.check("s1");
    store.drop("s1");
    answer({ state: "never" });
    await asked;
    expect(store.get("s1")).toEqual({ phase: "unknown" });
    expect(loadDraft("s1")).toMatchObject({ text: "hello", notice: "unknown" });
  });

  it("command_closed on the send itself says it did not arrive", async () => {
    const { store } = setup();
    await store.send("s1", "hello", () => Promise.reject(refusal("command_closed")));
    expect(store.get("s1")).toEqual({ phase: "never" });
  });

  it("the client's own repeat carries the same commandId; afterwards only the query", async () => {
    const bodies: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      bodies.push(`${url} ${(JSON.parse(String(init.body)) as { commandId: string }).commandId}`);
      throw new TypeError("offline");
    });
    const { store, query } = setup({ state: "running" });
    await store.send("s1", "hello", (id) => sendMessage("tok", "s1", "hello", undefined, id));
    await store.check("s1");
    expect(bodies).toEqual(Array(3).fill("/api/v1/commands/sessions.sendMessage cmd_1"));
    expect(query).toHaveBeenCalledTimes(1);
  });
});

describe("asking by the computer's link", () => {
  const spy = () => ({ check: vi.fn(async () => {}), giveUp: vi.fn() });

  it("asks at once and every few seconds while the computer can be asked", () => {
    vi.useFakeTimers();
    for (const link of ["online", undefined] as const) {
      const store = spy();
      const stop = followOutcome(store, "s", link);
      expect(store.check).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(OUTCOME_CHECK_MS * 2);
      expect(store.check).toHaveBeenCalledTimes(3);
      stop?.();
      vi.advanceTimersByTime(OUTCOME_CHECK_MS);
      expect(store.check).toHaveBeenCalledTimes(3);
    }
  });

  it("waits while it is away, and gives up once access is revoked", () => {
    for (const link of ["connecting", "offline", "outdated", "main_outdated"] as const) {
      const store = spy();
      expect(followOutcome(store, "s", link)).toBeUndefined();
      expect(store.check).not.toHaveBeenCalled();
      expect(store.giveUp).not.toHaveBeenCalled();
    }
    const store = spy();
    followOutcome(store, "s", "unpaired");
    expect(store.giveUp).toHaveBeenCalledWith("s");
  });
});
