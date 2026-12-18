/** FB-49 P8: the host turns an SDK `rate_limit_event` into a `rate_limit` frame (percent, ISO). */
import { afterEach, describe, expect, it } from "vitest";
import { type HostClient, startHost, type TestHost } from "./support.ts";

const hosts: TestHost[] = [];
const clients: HostClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const h of hosts.splice(0)) await h.dispose();
});

describe("session host rate limits (FB-49 P8)", { timeout: 60_000 }, () => {
  it("sends the windows in percent and ISO time", async () => {
    const h = await startHost({});
    hosts.push(h);
    const client = await h.connect();
    clients.push(client);
    await client.waitFor((f) => f.t === "ready");
    await client.command({ t: "message", text: "go [[ratelimit]]", msgId: "msg_1" });
    const frame = await client.waitFor((f) => f.t === "rate_limit", 25_000);
    expect(frame.windows).toEqual([
      {
        type: "five_hour",
        utilization: 42,
        resetsAt: "2026-12-18T00:20:00.000Z",
        status: "allowed",
      },
      {
        type: "seven_day",
        utilization: 18,
        resetsAt: new Date(1798002000 * 1000).toISOString(),
        status: "allowed",
      },
    ]);
  });
});
