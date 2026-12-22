/**
 * The check that every API test runs (`support/contract.ts`): it must see a difference between
 * what the core sends and what the contract describes.
 */
import { CommandNames, EventTypes } from "@agent-hub/contract";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ApiAnswer } from "../../src/api/server.ts";
import { checkAnswer, checkEvent, takeViolations, undeclared } from "../support/contract.ts";

const answer = (over: Partial<ApiAnswer> & { sent?: unknown }): ApiAnswer => ({
  method: "GET",
  route: "/api/v1/push/key",
  status: 200,
  payload: JSON.stringify(over.sent ?? { vapidPublicKey: "B" }),
  query: {},
  body: undefined,
  ...over,
});

const error = (code: string) => ({ error: { code, message: "no" } });

function found(over: Parameters<typeof answer>[0]): string {
  checkAnswer(answer(over));
  return takeViolations().join("\n");
}

describe("the contract check of the API tests", () => {
  // The answers here are made up: they must not count as seen in `contract:routes`.
  beforeAll(() => {
    vi.stubEnv("CONTRACT_LEDGER", "");
  });

  it("accepts a described answer and a described error", () => {
    expect(found({})).toBe("");
    expect(found({ status: 409, sent: error("push_disabled") })).toBe("");
  });

  it("sees an extra route, field, status and error code", () => {
    expect(found({ route: "/api/v1/something" })).toContain("not described");
    expect(found({ sent: { vapidPublicKey: "B", more: 1 } })).toContain("$.more: undeclared field");
    expect(found({ sent: {} })).toContain("invalid_type");
    expect(found({ status: 201 })).toContain("status 201 is not described");
    expect(found({ status: 409, sent: error("session_active") })).toContain(
      "409 session_active is not described",
    );
    expect(found({ status: 404, sent: error("push_disabled") })).toContain("is not described");
  });

  it("checks commands by their own answers", () => {
    const command = {
      method: "POST",
      route: `/api/v1/commands/${CommandNames.pushTest}`,
      body: { commandId: "cmd_01J9Z3K5V7X8Y9Z0A1B2C3D4E5" },
    };
    const sent = { commandId: "cmd_x", status: "accepted", result: { delivered: true } };
    expect(found({ ...command, sent })).toBe("");
    expect(found({ ...command, sent: { ...sent, result: { delivered: true, at: 1 } } })).toContain(
      "$.result.at: undeclared field",
    );
  });

  it("checks events, and names a value a schema would silently replace", () => {
    checkEvent({
      epoch: "ep_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
      seq: 1,
      type: EventTypes.deviceRevoked,
      at: "2026-12-22T10:00:00.000Z",
      data: { deviceId: "dev_x", why: "?" },
    });
    expect(takeViolations().join()).toContain("$.why: undeclared field");
    expect(undeclared({ shape: "star" }, { shape: "dome" })).toEqual(["$.shape: replaced"]);
    expect(undeclared([{ a: 1 }], [{ a: 1, b: 2 }])).toEqual([]);
  });
});
