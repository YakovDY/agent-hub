/**
 * FB-64 D4: every reason code the update code can write has words in `uk.ts`, one list for all:
 * the platform's `UPDATE_REASONS` (download, store and run steps) and the core service's own
 * `CORE_UPDATE_REASONS`. An unknown code is still named, never dropped.
 */
import { UPDATE_REASONS } from "@agent-hub/platform/update-file";
import { describe, expect, it } from "vitest";
import { CORE_UPDATE_REASONS } from "../../../core/src/domain/updates/service.ts";
import { reasonText } from "../components/update-model.ts";
import { messages } from "./uk.ts";

describe("update reason codes", () => {
  const codes = [...new Set([...UPDATE_REASONS, ...CORE_UPDATE_REASONS])];

  it("has words for every code", () => {
    const missing = codes.filter(
      (code) => typeof (messages as Record<string, unknown>)[`updates.reason.${code}`] !== "string",
    );
    expect(missing).toEqual([]);
  });

  it("says an unknown code is unknown and names it", () => {
    expect(reasonText("brand_new_code")).toBe("невідома причина (brand_new_code)");
    expect(reasonText("hash")).not.toContain("невідома");
  });
});
