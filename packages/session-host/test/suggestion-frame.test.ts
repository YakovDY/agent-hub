/**
 * FB-115: with spec `promptSuggestions` the host sends the SDK's proposed next message while it is
 * idle with nothing waiting, replays it to a new connection until a message or a turn drops it,
 * and never logs its text.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PromptSuggestionFrame } from "../src/protocol/v1.ts";
import { type HostClient, reconnect, startHost, type TestHost } from "./support.ts";

const hosts: TestHost[] = [];
const clients: HostClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const target of hosts.splice(0)) await target.dispose();
});

const SLOW_MS = 25_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function open(promptSuggestions?: boolean) {
  const h = await startHost(promptSuggestions === undefined ? {} : { spec: { promptSuggestions } });
  hosts.push(h);
  const client = await h.connect();
  clients.push(client);
  await client.waitFor((f) => f.t === "ready");
  return { h, client };
}

const say = (client: HostClient, text: string) =>
  client.command({ t: "message", text, msgId: "msg_1" });
const ends = (client: HostClient) =>
  client.frames.filter((f) => f.t === "turn" && f.phase === "ended").length;
const suggestions = (client: HostClient) =>
  client.frames.filter((f) => f.t === "prompt_suggestion");

async function turns(client: HostClient, count: number): Promise<void> {
  await client.waitFor(() => ends(client) >= count, SLOW_MS);
}

describe("session host prompt suggestions (FB-115)", { timeout: 60_000 }, () => {
  it("takes a frame of 1 to 1000 characters only", () => {
    const at = "2026-12-28T10:00:00.000Z";
    const frame = (text: string) => ({ t: "prompt_suggestion", text, at });
    expect(PromptSuggestionFrame.safeParse(frame("x".repeat(1000))).success).toBe(true);
    expect(PromptSuggestionFrame.safeParse(frame("x".repeat(1001))).success).toBe(false);
    expect(PromptSuggestionFrame.safeParse(frame("  ")).success).toBe(false);
  });

  it("sends it after the result, replays it, and logs no text", async () => {
    const { h, client } = await open(true);
    await say(client, "hi [[suggest]]");
    const frame = await client.waitFor((f) => f.t === "prompt_suggestion", SLOW_MS);
    expect(frame.text).toBe("SECRET-NEXT add a test");
    expect(client.frames.findIndex((f) => f.t === "turn" && f.phase === "ended")).toBeLessThan(
      client.frames.indexOf(frame),
    );
    await client.close();
    const second = await reconnect(h, clients);
    const replayed = await second.waitFor((f) => f.t === "prompt_suggestion", SLOW_MS);
    expect(replayed).toEqual(frame);
    const dir = join(h.dir, "logs");
    const log = readdirSync(dir)
      .map((name) => readFileSync(join(dir, name), "utf8"))
      .join("\n");
    expect(log).toContain("prompt_suggestion");
    expect(log).not.toContain("SECRET-NEXT");
  });

  it("asks for none without the option", async () => {
    for (const option of [undefined, false]) {
      const { client } = await open(option);
      await say(client, "hi [[suggest]]");
      await turns(client, 1);
      await sleep(500);
      expect(suggestions(client)).toHaveLength(0);
    }
  });

  it("drops an over-long one instead of cutting it", async () => {
    const { client } = await open(true);
    await say(client, "hi [[suggest-long]]");
    await turns(client, 1);
    await sleep(500);
    expect(suggestions(client)).toHaveLength(0);
  });

  it("drops one that arrives after a pushed message or during a turn", async () => {
    for (const next of ["next [[late-start:2000]]", "next [[wait:2000]]"]) {
      const { client } = await open(true);
      await say(client, "hi [[suggest:700]]");
      await turns(client, 1);
      await say(client, next);
      await turns(client, 2);
      await sleep(200);
      expect(suggestions(client)).toHaveLength(0);
    }
  });

  it("forgets it with the next turn", async () => {
    const { h, client } = await open(true);
    await say(client, "hi [[suggest]]");
    await client.waitFor((f) => f.t === "prompt_suggestion", SLOW_MS);
    await say(client, "again");
    await turns(client, 2);
    await client.close();
    const second = await reconnect(h, clients);
    await sleep(500);
    expect(suggestions(second)).toHaveLength(0);
  });
});
