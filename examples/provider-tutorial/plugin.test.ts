/** The tests of chapter 11: the guide's plugins without a hub. */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { connect } from "./harness.ts";
import minimal from "./minimal.ts";
import tiny from "./plugin.ts";

const ROOT = "/work/demo";

describe("minimal plugin", () => {
  it("shows one idle session in the first active project", async () => {
    const hub = connect(minimal);
    hub.welcome(ROOT);
    await hub.until("a session", () => hub.events("session.upsert").length === 1);
    expect(hub.events("session.upsert")[0]).toMatchObject({ cwd: ROOT, state: "idle" });
    expect(await hub.call("start", {})).toEqual({});
  });
});

describe("tiny plugin", () => {
  // One plugin module has one state, as in a real worker, so the steps share one connection.
  const hub = connect(tiny);
  let sessionId = "";
  const last = () =>
    hub
      .events("session.upsert")
      .filter((event) => event.sessionId === sessionId && event.state !== undefined)
      .at(-1);
  const idle = () => hub.until("idle", () => last()?.state === "idle");

  it("refuses a wrong option at start", async () => {
    hub.welcome(ROOT, { replyMs: "soon" });
    await expect(hub.call("start", {})).rejects.toThrow("bad_request");
    hub.welcome(ROOT, { replyMs: 5 });
    expect(await hub.call("start", {})).toEqual({});
  });

  it("launches a session and answers", async () => {
    const prompt = "Say hello";
    ({ sessionId } = await hub.call("session.launch", {
      projectRoot: ROOT,
      prompt,
      attachments: [],
      options: { greeting: "polite" },
    }));
    await idle();
    expect(last()).toMatchObject({ origin: "hub", title: "Dear Say hello", live: true });
    expect(hub.events("turn.started").at(-1)?.promptHash).toBe(
      createHash("sha256").update(prompt).digest("hex"),
    );
    expect(hub.events("turn.ended")).toHaveLength(1);
  });

  it("pages the conversation in both directions", async () => {
    const all = await hub.call("conversation.page", { sessionId, limit: 50 });
    expect(all.items.map((item) => item.kind)).toEqual(["user_text", "assistant_text"]);
    expect(all.olderCursor).toBeNull();
    const newest = await hub.call("conversation.page", { sessionId, limit: 1 });
    expect(newest).toMatchObject({ olderCursor: "2", headItemId: "2" });
    const older = await hub.call("conversation.page", { sessionId, limit: 1, before: "2" });
    expect(older.items[0]?.itemId).toBe("1");
    const after = await hub.call("conversation.page", { sessionId, limit: 5, after: "1" });
    expect(after.items.map((item) => item.itemId)).toEqual(["2"]);
    expect(after.reset).toBeUndefined();
    const lost = await hub.call("conversation.page", { sessionId, limit: 5, after: "99" });
    expect(lost.reset).toBe(true);
  });

  it("nudges only while the conversation is watched", async () => {
    expect(hub.events("conversation.changed")).toHaveLength(0);
    hub.note("conversation.watch", { sessionId, on: true });
    await hub.call("session.message", {
      sessionId,
      text: "Again",
      attachments: [],
      origin: "user",
      hubMessageId: "msg_1",
    });
    await idle();
    expect(hub.events("conversation.changed").length).toBeGreaterThan(0);
  });

  it("asks for permission and takes the answer once", async () => {
    const message = { sessionId, attachments: [], origin: "user" as const, hubMessageId: "msg_2" };
    await hub.call("session.message", { ...message, text: "Needs permission" });
    const request = hub.events("attention.open").at(-1);
    expect(request).toMatchObject({ kind: "permission", toolName: "shell", answerable: true });
    expect(last()?.state).toBe("waiting");
    await expect(hub.call("session.message", { ...message, text: "More" })).rejects.toThrow("busy");
    const key = request?.key ?? "";
    expect(await hub.call("attention.answer", { key, behavior: "allow" })).toEqual({});
    const again = await hub.call("attention.answer", { key, behavior: "allow" });
    expect(again.gone?.code).toBe("not_holding");
    await idle();
  });

  it("passes the answer of a question on", async () => {
    await hub.call("session.message", {
      sessionId,
      text: "Ask me a question",
      attachments: [],
      origin: "user",
      hubMessageId: "msg_3",
    });
    const request = hub.events("attention.open").at(-1);
    expect(request?.detail?.questions[0]?.options.map((o) => o.label)).toEqual(["Green", "Blue"]);
    await hub.call("attention.answer", {
      key: request?.key ?? "",
      behavior: "allow",
      answers: { "Which colour do you want?": "Blue" },
    });
    await idle();
    const page = await hub.call("conversation.page", { sessionId, limit: 1 });
    expect(page.items[0]?.text).toBe("Done (Blue).");
  });

  it("reports a subagent from start to finish", async () => {
    await hub.call("session.message", {
      sessionId,
      text: "Use a helper",
      attachments: [],
      origin: "user",
      hubMessageId: "msg_4",
    });
    await idle();
    expect(hub.events("subagent.upsert").map((event) => event.state)).toEqual([
      "running",
      "finished",
    ]);
  });

  it("switches the model, stops, lists the history and continues", async () => {
    const applied = await hub.call("session.setModel", { sessionId, model: "large" });
    expect(applied.model?.displayName).toBe("Tiny Large");
    await expect(hub.call("session.interrupt", { sessionId })).rejects.toThrow("not_working");
    await hub.call("session.stop", { sessionId, interrupt: false });
    expect(last()).toMatchObject({ state: "asleep", live: false, steer: { continue: true } });
    const history = await hub.call("history.list", { projectRoot: ROOT, limit: 10 });
    expect(history.items.map((item) => item.sessionId)).toEqual([sessionId]);
    await hub.call("session.continue", { sessionId, text: "Go on", attachments: [], options: {} });
    await idle();
  });

  it("gives models, launch options and usage in the hub's shapes", async () => {
    expect((await hub.call("models.list", { projectRoot: ROOT })).models).toHaveLength(2);
    expect((await hub.call("launch.describe", { projectRoot: ROOT })).available).toBe(true);
    expect((await hub.call("usage.refresh", {}))?.indicator?.label).toBe("day");
  });

  it("uses only declared text codes", async () => {
    const { options } = await hub.call("launch.describe", { projectRoot: ROOT });
    const codes = options.flatMap((o) => [o.labelCode, ...o.choices.map((c) => c.labelCode)]);
    for (const code of codes) expect(hub.manifest.texts).toHaveProperty([code]);
  });
});
