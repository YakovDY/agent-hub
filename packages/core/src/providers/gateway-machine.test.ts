/** FB-83 R5: what a control op of another computer's session answers when it fails. */
import type { OpName } from "@agent-hub/contract/provider/v2";
import { describe, expect, it } from "vitest";
import { ProviderGateway } from "./gateway.ts";
import { ProviderCallError } from "./runtime/runtime.ts";

const failing = (error: ProviderCallError, machine: boolean) =>
  new ProviderGateway({
    runtime: {
      ownSessionId: (_p: string, id: string) => id,
      capabilities: () => ({
        sessions: true,
        message: true,
        interrupt: true,
        stop: true,
        launch: true,
        continue: true,
        models: { switchRunning: true },
        history: true,
      }),
      isMachine: () => machine,
      call: async () => {
        throw error;
      },
    } as never,
    roster: { entry: () => ({ record: { provider: "pc" } }) },
  });

const CONTROL: OpName[] = [
  "session.message",
  "session.interrupt",
  "session.stop",
  "session.launch",
  "session.continue",
  "session.setModel",
];

describe("ProviderGateway: a machine's control op", () => {
  const answer = async (op: OpName, error: ProviderCallError, machine = true) =>
    failing(error, machine)
      .call({ provider: "pc" }, op, {} as never)
      .then(
        () => null,
        (thrown: { statusCode: number; code: string }) => [thrown.statusCode, thrown.code],
      );

  it.each(["timeout", "gone", "internal", "invalid_result", "too_large"])(
    "is unknown_outcome after %s: it may have run",
    async (code) => {
      for (const op of CONTROL) {
        expect(await answer(op, new ProviderCallError(code))).toEqual([502, "unknown_outcome"]);
      }
    },
  );

  it("is machine_unreachable only when the plugin was sent nothing", async () => {
    const unsent = new ProviderCallError("gone", undefined, { details: { sent: false } });
    expect(await answer("session.message", unsent)).toEqual([502, "machine_unreachable"]);
  });

  it("passes that computer's 403 on as the refusal it is, a sign-in code never (FB-104)", async () => {
    const refusal = (code: string) =>
      new ProviderCallError("refused", undefined, { details: { status: 403, code } });
    for (const op of CONTROL) {
      expect(await answer(op, refusal("role_forbidden"))).toEqual([403, "role_forbidden"]);
    }
    expect(await answer("session.message", refusal("device_unknown"))).toEqual([
      502,
      "channel_failed",
    ]);
  });

  it("leaves reads, this computer's providers and a plugin's own refusals as they were", async () => {
    const timeout = new ProviderCallError("timeout");
    expect(await answer("history.list", timeout)).toEqual([502, "channel_failed"]);
    expect(await answer("session.message", timeout, false)).toEqual([502, "channel_failed"]);
    expect(await answer("session.message", new ProviderCallError("unsupported"))).toEqual([
      422,
      "unsupported",
    ]);
  });
});
