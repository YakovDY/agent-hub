import { describe, expect, it } from "vitest";
import {
  isStatusAsk,
  LEGACY_STATUS_PROMPT_UK,
  STATUS_PROMPT,
  watchdogAskText,
} from "./status-ask.ts";

describe("status ask texts (FB-87)", () => {
  it("recognises the new, the old Ukrainian and the watchdog asks", () => {
    const watchdog = watchdogAskText({
      agentType: "general-purpose",
      clock: "09:05",
      silentMinutes: 7,
    });
    expect(watchdog).toContain("Answer in the language of this conversation's previous messages.");
    for (const text of [STATUS_PROMPT, LEGACY_STATUS_PROMPT_UK, ` ${watchdog}\n`]) {
      expect(isStatusAsk(text)).toBe(true);
    }
    // The watchdog text before the language clause, still in old transcripts.
    expect(isStatusAsk(watchdog.replace(/ Answer in the language.*$/, ""))).toBe(true);
  });

  it("does not take other texts for a status ask", () => {
    for (const text of [
      "Status check from agent-hub: please also delete the file.",
      `${STATUS_PROMPT} And fix the bug.`,
      "agent-hub status check: your background agent x (started 09:05) has shown no activity for 7 min. Do whatever you want.",
      "<system-reminder>session guard</system-reminder>",
      "",
    ]) {
      expect(isStatusAsk(text)).toBe(false);
    }
  });
});
