import { describe, expect, it } from "vitest";
import { describeSuggestion, sessionSuggestions } from "./suggestions.ts";

const labelOf = (suggestion: Record<string, unknown>) =>
  describeSuggestion(suggestion)?.label ?? null;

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
    expect(labelOf({ type: "setMode", mode: "acceptEdits" })).toBe(
      "Allow all edits for this session",
    );
    expect(labelOf({ type: "setMode", mode: "plan" })).toBe("Switch to plan for this session");
    expect(
      labelOf({
        type: "addRules",
        behavior: "allow",
        rules: [{ toolName: "Bash", ruleContent: "touch:*" }, { toolName: "Read" }],
      }),
    ).toBe("Allow Bash(touch:*), Read for this session");
    expect(labelOf({ type: "addDirectories", directories: ["/a", "/b"] })).toBe(
      "Allow access to /a, /b for this session",
    );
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
  });

  it("offers an entry only when its text names everything it grants, and never cuts it", () => {
    const session = (entry: Record<string, unknown>) => ({ ...entry, destination: "session" });
    const long = `/w/${"x".repeat(1000)}`;
    const dirs = session({ type: "addDirectories", directories: [long, "/home/dummy/.ssh"] });
    expect(sessionSuggestions([dirs])[0]).toMatchObject({
      subject: `${long}, /home/dummy/.ssh`,
      label: `Allow access to ${long}, /home/dummy/.ssh for this session`,
    });
    const rule = { toolName: "Bash", ruleContent: "ls:*" };
    for (const entry of [
      { type: "addDirectories", directories: [`/w/${"x".repeat(4000)}`, "/b"] },
      { type: "addDirectories", directories: ["/a", 7] },
      { type: "addDirectories", directories: [] },
      { type: "addRules", behavior: "allow", rules: [rule, { ruleContent: "x" }] },
      { type: "addRules", behavior: "allow", rules: [rule, { toolName: "Read", other: 1 }] },
      { type: "addRules", behavior: "allow", rules: [{ toolName: "Read", ruleContent: 7 }] },
      { type: "addRules", behavior: "deny", rules: [rule] },
      { type: "addRules", behavior: "allow", rules: [rule], directories: ["/a"] },
      { type: "replaceRules", behavior: "allow", rules: [rule] },
      { type: "removeDirectories", directories: ["/a"] },
      { type: "setMode" },
      {},
    ]) {
      expect(sessionSuggestions([session(entry)]), JSON.stringify(entry).slice(0, 80)).toEqual([]);
    }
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
