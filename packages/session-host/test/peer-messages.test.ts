/** FB-119: spec `peerMessages` becomes the SDK's inline `settings`, and nothing without it. */
import type { Options, query } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { SessionHost } from "../src/host.ts";
import type { HostSpec } from "../src/protocol/v1.ts";
import { startHost } from "./support.ts";

/** The options the host hands the SDK: the fake `queryFn` takes them and stops there. */
function sdkOptionsFor(peerMessages?: boolean): Options {
  const spec: HostSpec = {
    v: 1,
    sessionId: "11111111-1111-4111-8111-111111111111",
    mode: "launch",
    projectRoot: "/w/proj",
    cwd: "/w/proj",
    claudeBin: "/bin/claude",
    hostsDir: "/h/hosts",
    tokenPath: "/h/host.token",
    idleStopMin: 0,
    logDir: "/h/logs",
    coreDev: false,
    ...(peerMessages === undefined ? {} : { peerMessages }),
  };
  let options: Options | undefined;
  const queryFn = ((args: { options: Options }) => {
    options = args.options;
    throw new Error("taken");
  }) as unknown as typeof query;
  const quiet = { info: () => {}, warn: () => {}, error: () => {} };
  const host = new SessionHost({ spec, queryFn, log: quiet as never, send: () => {} } as never);
  expect(() => host.start()).toThrow("taken");
  return options as Options;
}

describe("session host peer messages (FB-119)", () => {
  it("passes exactly the inbound setting, on the command line", () => {
    const options = sdkOptionsFor(true);
    expect(options.settings).toEqual({ crossSessionInbound: "accept" });
    expect(options.settingsDelivery).toBe("argv");
  });

  it("reaches the CLI as one --settings flag", { timeout: 60_000 }, async () => {
    const host = await startHost({ spec: { peerMessages: true } });
    try {
      const client = await host.connect();
      await client.command({ t: "message", text: "hi", msgId: "msg_1" });
      await client.waitFor((f) => f.t === "turn" && f.phase === "ended", 25_000);
      const { argv } = host.record();
      expect(argv.filter((arg) => arg === "--settings")).toHaveLength(1);
      expect(JSON.parse(argv[argv.indexOf("--settings") + 1] as string)).toEqual({
        crossSessionInbound: "accept",
      });
      await client.close();
    } finally {
      await host.dispose();
    }
  });

  it("passes no settings unless asked", () => {
    for (const option of [undefined, false]) {
      const options = sdkOptionsFor(option);
      expect("settings" in options).toBe(false);
      expect("settingsDelivery" in options).toBe(false);
    }
  });
});
