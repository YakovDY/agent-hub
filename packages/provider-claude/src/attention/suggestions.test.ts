import { describe, expect, it } from "vitest";
import { describeSuggestion, sessionSuggestions, suggestionLabel } from "./suggestions.ts";

describe("session-scope suggestions (AD-54)", () => {
  it("drops every destination but session and keeps the original index as the id", () => {
    const session = { type: "setMode", mode: "acceptEdits", destination: "session" };
    const all = [
      {
        type: "addRules",
        rules: [{ toolName: "Bash", ruleContent: "touch:*" }],
        behavior: "allow",
        destination: "localSettings",
      },
      { type: "addRules", rules: [], behavior: "allow", destination: "projectSettings" },
      { type: "addRules", rules: [], behavior: "allow", destination: "userSettings" },
      { type: "addDirectories", directories: ["/tmp"], destination: "cliArg" },
      session,
      { type: "setMode", mode: "plan", destination: "somewhereNew" },
      "not an object",
      null,
    ];
    const offered = sessionSuggestions(all);
    expect(offered).toEqual([
      {
        suggestionId: "sug_4",
        label: "Allow all edits for this session",
        scope: "edits",
        subject: null,
        suggestion: session,
      },
    ]);
    // The chosen object goes back exactly as received.
    expect(offered[0]?.suggestion).toBe(session);
  });

  it("offers nothing when no entry has destination session, or there are none", () => {
    expect(
      sessionSuggestions([{ type: "setMode", mode: "acceptEdits", destination: "localSettings" }]),
    ).toEqual([]);
    expect(sessionSuggestions(null)).toEqual([]);
    expect(sessionSuggestions([])).toEqual([]);
  });

  it("builds a label per suggestion type", () => {
    expect(suggestionLabel({ type: "setMode", mode: "acceptEdits" })).toBe(
      "Allow all edits for this session",
    );
    expect(suggestionLabel({ type: "setMode", mode: "plan" })).toBe(
      "Switch to plan for this session",
    );
    expect(
      suggestionLabel({
        type: "addRules",
        behavior: "allow",
        rules: [{ toolName: "Bash", ruleContent: "touch:*" }, { toolName: "Read" }],
      }),
    ).toBe("Allow Bash(touch:*), Read for this session");
    expect(suggestionLabel({ type: "addDirectories", directories: ["/a", "/b"] })).toBe(
      "Allow access to /a, /b for this session",
    );
    expect(suggestionLabel({ type: "addRules", behavior: "deny", rules: [] })).toBe(
      "Apply for this session: addRules",
    );
    expect(suggestionLabel({ type: "removeDirectories" })).toBe(
      "Apply for this session: removeDirectories",
    );
    expect(suggestionLabel({})).toBe("Apply for this session: unknown");
  });

  it("gives each suggestion a scope and a subject for the web to word itself", () => {
    expect(describeSuggestion({ type: "setMode", mode: "acceptEdits" })).toMatchObject({
      scope: "edits",
      subject: null,
    });
    expect(describeSuggestion({ type: "setMode", mode: "plan" })).toMatchObject({
      scope: "mode",
      subject: "plan",
    });
    expect(
      describeSuggestion({
        type: "addRules",
        behavior: "allow",
        rules: [{ toolName: "Bash", ruleContent: "touch:*" }, { toolName: "Read" }],
      }),
    ).toMatchObject({ scope: "rules", subject: "Bash(touch:*), Read" });
    expect(describeSuggestion({ type: "addDirectories", directories: ["/a", "/b"] })).toMatchObject(
      { scope: "dirs", subject: "/a, /b" },
    );
    expect(describeSuggestion({ type: "removeDirectories" })).toMatchObject({
      scope: "other",
      subject: "removeDirectories",
    });
  });

  it("cuts a long label", () => {
    const label = suggestionLabel({
      type: "addRules",
      behavior: "allow",
      rules: [{ toolName: "Bash", ruleContent: "x".repeat(1000) }],
    });
    expect(label.length).toBe(300);
    expect(label.endsWith("…")).toBe(true);
  });
});

describe("FB-62: the Read rule for the uploads folder", () => {
  it("is offered as a session-scope rule and labelled, never as addDirectories", () => {
    const rule = {
      type: "addRules",
      rules: [{ toolName: "Read", ruleContent: "//Users/me/.agent-hub/uploads/s1/**" }],
      behavior: "allow",
      destination: "session",
    };
    const offered = sessionSuggestions([rule]);
    expect(offered).toHaveLength(1);
    expect(offered[0]).toMatchObject({
      suggestionId: "sug_0",
      scope: "rules",
      subject: "Read(//Users/me/.agent-hub/uploads/s1/**)",
      suggestion: rule,
    });
  });
});
