import { describe, expect, it } from "vitest";
import { injectedTag, typedCommand } from "./conversation-text.ts";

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

  it("names a report that starts a turn (FB-3 follow-up), only in its exact form", () => {
    const intro = "Another Claude session sent a message:";
    expect(injectedTag(`${intro}\n<agent-message from="x">hi</agent-message>`)).toBe(
      "agent-message",
    );
    expect(injectedTag(`  ${intro}\r\n<agent-message from="x">hi`)).toBe("agent-message");
    // Typed by a person: the sentence elsewhere, a quoted tag, or other words on the first line.
    expect(injectedTag(`I got this: ${intro}\n<agent-message from="x">`)).toBeNull();
    expect(injectedTag(`${intro} and more\n<agent-message from="x">`)).toBeNull();
    expect(injectedTag(`${intro}\nwhat is <agent-message from="x">?`)).toBeNull();
    expect(injectedTag(`${intro}`)).toBeNull();
    expect(injectedTag('why does <agent-message from="x"> show up?')).toBeNull();
  });
});

describe("typedCommand (FB-132)", () => {
  const recorded = (args: string) =>
    `<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>${args}</command-args>`;

  it("gives the command and all that was typed after it", () => {
    expect(typedCommand(recorded("the form\n\nand <b>tests</b>"))).toEqual({
      name: "/review",
      args: "the form\n\nand <b>tests</b>",
    });
    expect(typedCommand(recorded("a </command-args> b"))?.args).toBe("a </command-args> b");
    expect(typedCommand("<command-name>/clear</command-name>")).toEqual({
      name: "/clear",
      args: "",
    });
  });
  it("gives what is there of a text cut in its middle", () => {
    expect(typedCommand(recorded("long text").slice(0, -20))?.args).toBe("long");
  });
  it("is null for anything else", () => {
    expect(typedCommand("please run <command-name>/clear</command-name>")).toBeNull();
    expect(typedCommand("<local-command-stdout>x</local-command-stdout>")).toBeNull();
    expect(typedCommand("<command-message>x</command-message>")).toBeNull();
  });
});
