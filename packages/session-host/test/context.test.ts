/**
 * FB-49 P11: the host sends the context fill (ids and numbers only) after a turn, after a model
 * switch, at most every 10 s mid-turn, never before the first turn, and replays it to a new
 * connection after `commands`.
 */
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type HostClient, reconnect, startHost, type TestHost } from "./support.ts";

const hosts: TestHost[] = [];
const clients: HostClient[] = [];
const logFiles: string[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const target of hosts.splice(0)) await target.dispose();
  for (const file of logFiles.splice(0)) rmSync(file, { force: true });
});

const SLOW_MS = 25_000;

async function open(
  env: Record<string, string> = {},
): Promise<{ h: TestHost; client: HostClient; callsFile: string }> {
  const callsFile = join("/tmp", `ctx-${process.pid}-${Math.random().toString(36).slice(2)}`);
  logFiles.push(callsFile);
  const h = await startHost({ env: { FAKE_CLAUDE_LOG: callsFile, ...env } });
  hosts.push(h);
  const client = await h.connect();
  clients.push(client);
  await client.waitFor((f) => f.t === "ready");
  return { h, client, callsFile };
}

function contextCalls(file: string): Array<Record<string, unknown>> {
  try {
    return readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.includes("get_context_usage"))
      .map((line) => (JSON.parse(line) as { control: Record<string, unknown> }).control);
  } catch {
    return [];
  }
}

describe("session host context fill (FB-49 P11)", { timeout: 60_000 }, () => {
  it("sends one frame after a turn, with ids and numbers only", async () => {
    const { h, client, callsFile } = await open();
    await client.command({ t: "message", text: "hi", msgId: "msg_1" });
    const frame = await client.waitFor((f) => f.t === "context", SLOW_MS);
    expect(frame).toMatchObject({
      t: "context",
      usedTokens: 19210,
      limitTokens: 400000,
      categories: [
        { id: "system_prompt", tokens: 5000, kind: "used" },
        { id: "messages", tokens: 14210, kind: "used" },
        { id: "free_space", tokens: 380790, kind: "free" },
        { id: "autocompact_buffer", tokens: 20000, kind: "buffer" },
        { id: "other", tokens: 10, kind: "used" },
      ],
    });
    expect(typeof frame.model).toBe("string");
    expect(contextCalls(callsFile)[0]).toMatchObject({ detail: "summary" });
    expect(JSON.stringify(client.frames)).not.toContain("SECRET");
    const dir = join(h.dir, "logs");
    const log = readdirSync(dir)
      .map((name) => readFileSync(join(dir, name), "utf8"))
      .join("\n");
    expect(log).not.toContain("SECRET");
    expect(log).not.toContain("/Users/");
  });

  it("asks nothing before the first turn, not even after set_model", async () => {
    const { client, callsFile } = await open();
    await client.waitFor((f) => f.t === "settings" || f.t === "commands");
    const ack = await client.command({ t: "set_model", id: "m1", model: "haiku" });
    expect(ack.ok).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(contextCalls(callsFile)).toHaveLength(0);
    expect(client.frames.some((f) => f.t === "context")).toBe(false);
  });

  it("sends a new frame after an accepted model switch, none after a refused one", async () => {
    const { client } = await open();
    await client.command({ t: "message", text: "hi", msgId: "msg_1" });
    await client.waitFor((f) => f.t === "context", SLOW_MS);
    const before = client.frames.filter((f) => f.t === "context").length;
    const refused = await client.command({ t: "set_model", id: "m1", model: "bad-model" });
    expect(refused.ok).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(client.frames.filter((f) => f.t === "context")).toHaveLength(before);
    const mark = client.frames.length;
    const ok = await client.command({ t: "set_model", id: "m2", model: "haiku" });
    expect(ok.ok).toBe(true);
    await client.waitFor((f) => f.t === "context", SLOW_MS, mark);
  });

  it("reads at most every 10 s during a long turn", async () => {
    const { client, callsFile } = await open();
    await client.command({ t: "message", text: "go [[long-turn]]", msgId: "msg_1" });
    await client.waitFor((f) => f.t === "turn" && f.phase === "ended", 30_000);
    await client.waitFor((f) => f.t === "context", SLOW_MS);
    await new Promise((resolve) => setTimeout(resolve, 300));
    // Five assistant messages over 11 s: one mid-turn read (after 10 s) plus the one after the result.
    expect(contextCalls(callsFile)).toHaveLength(2);
  });

  it("replays the last frame after `ready` to a new connection", async () => {
    const { h, client } = await open();
    await client.command({ t: "message", text: "hi", msgId: "msg_1" });
    await client.waitFor((f) => f.t === "context", SLOW_MS);
    await client.close();
    const second = await reconnect(h, clients);
    await second.waitFor((f) => f.t === "context", SLOW_MS);
    const order = second.frames.map((f) => f.t);
    expect(order.indexOf("ready")).toBeLessThan(order.indexOf("context"));
  });

  it("a malformed, failing or hanging answer sends no frame and the session lives on", async () => {
    for (const mode of ["bad", "error", "hang"]) {
      const { client } = await open({ FAKE_CLAUDE_CONTEXT: mode });
      const ack = await client.command({ t: "message", text: "hi", msgId: "msg_1" });
      expect(ack.ok).toBe(true);
      await client.waitFor((f) => f.t === "turn" && f.phase === "ended", SLOW_MS);
      await new Promise((resolve) => setTimeout(resolve, mode === "hang" ? 5600 : 500));
      expect(client.frames.some((f) => f.t === "context")).toBe(false);
      const again = await client.command({ t: "message", text: "again", msgId: "msg_2" });
      expect(again.ok).toBe(true);
      await client.waitFor(
        (f) => f.t === "turn" && f.phase === "ended",
        SLOW_MS,
        client.frames.findIndex((f) => f.t === "turn" && f.phase === "ended") + 1,
      );
    }
  });
});
