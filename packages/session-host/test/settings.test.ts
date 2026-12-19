/**
 * FB-72: the host's `set_model` / `set_effort` commands and `settings` frames, against the fake
 * CLI (no `claude`): applied values come back in the ack and as a `settings` frame, a refused
 * model leaves the host as it was, and a continue's spec effort reaches the CLI.
 */
import { afterEach, describe, expect, it } from "vitest";
import { type HostClient, startHost, type TestHost } from "./support.ts";

const hosts: TestHost[] = [];
const clients: HostClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const target of hosts.splice(0)) await target.dispose();
});

/**
 * The host reports settings once the SDK initialised. A client that connects after that gets no
 * `settings` frame (its `ready` already carries model and effort, and the command list is
 * replayed), so "initialised" is a `settings` or a `commands` frame, whichever comes first.
 */
async function initialised(client: HostClient) {
  const first = await client.waitFor((f) => f.t === "settings" || f.t === "commands");
  if (first.t === "settings") return first;
  await new Promise((resolve) => setTimeout(resolve, 300));
  return client.frames.find((f) => f.t === "settings") ?? first;
}

async function open(spec: Record<string, unknown> = {}) {
  const h = await startHost({ spec });
  hosts.push(h);
  const client = await h.connect();
  clients.push(client);
  await client.waitFor((f) => f.t === "ready");
  return { h, client };
}

describe("session host model and effort (FB-72)", { timeout: 60_000 }, () => {
  it("reports the launch model and effort in `settings` after the SDK initialised", async () => {
    const { client } = await open({ model: "sonnet", effort: "high" });
    const frame = await initialised(client);
    if (frame.t === "settings") {
      expect(frame.model).toBe("sonnet");
      expect(frame.effort).toBe("high");
    }
    const ready = client.frames.find((f) => f.t === "ready");
    expect(ready?.model).toBe("sonnet");
    expect(ready?.effort).toBe("high");
  });

  it("set_model applies, acks the applied values and sends a settings frame", async () => {
    const { client } = await open({ model: "sonnet" });
    await initialised(client);
    const before = client.frames.length;
    const ack = await client.command({ t: "set_model", id: "m1", model: "haiku" });
    expect(ack.ok).toBe(true);
    expect((ack.detail as { model: string }).model).toBe("haiku");
    const frame = await client.waitFor(
      (f) => f.t === "settings" && f.model === "haiku",
      5_000,
      before,
    );
    expect(frame.model).toBe("haiku");
  });

  it("set_model of an unknown model acks bad_frame and keeps the model", async () => {
    const { client } = await open({ model: "sonnet" });
    await initialised(client);
    const ack = await client.command({ t: "set_model", id: "m1", model: "bad-model" });
    expect(ack.ok).toBe(false);
    expect(ack.code).toBe("bad_frame");
    const next = await client.command({ t: "set_effort", id: "e1", level: "low" });
    expect(next.ok).toBe(true);
    expect((next.detail as { model: string }).model).toBe("sonnet");
  });

  it("set_effort applies the level and reports it", async () => {
    const { client } = await open({ model: "sonnet", effort: "high" });
    await initialised(client);
    const ack = await client.command({ t: "set_effort", id: "e1", level: "low" });
    expect(ack.ok).toBe(true);
    expect((ack.detail as { effort: string }).effort).toBe("low");
  });

  it("works mid-turn without interrupting it", async () => {
    const { client } = await open({ model: "sonnet" });
    await initialised(client);
    await client.command({ t: "message", id: "m0", text: "work [[slow]]", msgId: "msg_1" });
    await client.waitFor((f) => f.t === "turn" && f.phase === "started");
    const ack = await client.command({ t: "set_model", id: "m1", model: "haiku" });
    expect(ack.ok).toBe(true);
    expect(client.frames.some((f) => f.t === "turn" && f.phase === "ended")).toBe(false);
  });

  it("a continued host starts with the effort the spec carries", async () => {
    const { h } = await open({ mode: "continue", effort: "xhigh" });
    await h.waitForSocket();
    const argv = await (async () => {
      for (let i = 0; i < 100; i += 1) {
        try {
          return h.record().argv;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }
      throw new Error("no record");
    })();
    const at = argv.findIndex((arg) => arg === "--effort" || arg.startsWith("--effort="));
    expect(at).toBeGreaterThan(-1);
    expect(argv[at]?.startsWith("--effort=") ? argv[at]?.slice(9) : argv[at + 1]).toBe("xhigh");
  });
});
