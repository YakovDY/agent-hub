import { describe, expect, it } from "vitest";
import { injectedTag } from "./conversation-text.ts";

describe("injectedTag", () => {
  it("names the tag an injected text opens with", () => {
    expect(injectedTag('<agent-message from="a1">hi</agent-message>')).toBe("agent-message");
    expect(injectedTag("  \n<command-name>/clear</command-name>")).toBe("command-name");
    expect(injectedTag("<system-reminder>x")).toBe("system-reminder");
    expect(injectedTag("<bash-input/>")).toBe("bash-input");
  });

  it("is null for text a person wrote", () => {
    expect(injectedTag("hello <system-reminder>")).toBeNull();
    expect(injectedTag("<command-names>x")).toBeNull();
    expect(injectedTag("<div>x</div>")).toBeNull();
  });
});
