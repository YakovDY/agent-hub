import { PushPayload } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { buildPayload, PAYLOAD_BYTES } from "./payload.ts";

describe("buildPayload", () => {
  it("is exactly 128 bytes and parses to {v, t, id}", () => {
    const text = buildPayload("attention", "att_01J9Z3K5V7X8Y9Z0A1B2C3D4E5");
    expect(Buffer.byteLength(text)).toBe(PAYLOAD_BYTES);
    expect(PushPayload.parse(JSON.parse(text))).toEqual({
      v: 1,
      t: "attention",
      id: "att_01J9Z3K5V7X8Y9Z0A1B2C3D4E5",
    });
    expect(text.trimEnd()).toBe('{"v":1,"t":"attention","id":"att_01J9Z3K5V7X8Y9Z0A1B2C3D4E5"}');
  });

  it("gives an attention and a test push the same length", () => {
    expect(buildPayload("test", `tst_${"a".repeat(24)}`).length).toBe(
      buildPayload("attention", "att_01J9Z3K5V7X8Y9Z0A1B2C3D4E5").length,
    );
  });

  it("refuses an id that does not fit", () => {
    expect(() => buildPayload("attention", "x".repeat(200))).toThrow();
  });
});
