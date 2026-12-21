/** FB-24: kind, description and terminal-only derivation (synthetic lists only). */
import { describe, expect, it } from "vitest";
import { deriveCommandKind, deriveCommands, stripDescriptionEnding } from "./derive.ts";

describe("deriveCommandKind", () => {
  it("reads the builtin flag, the label the SDK appended and the name shape", () => {
    expect(deriveCommandKind({ name: "x-one", description: "", builtin: true })).toBe("builtin");
    expect(
      deriveCommandKind({ name: "x-two", description: "", descriptionEnding: " (user)" }),
    ).toBe("user");
    expect(
      deriveCommandKind({ name: "x-three", description: "", descriptionEnding: " (project)" }),
    ).toBe("project");
    expect(
      deriveCommandKind({ name: "x-four", description: "", descriptionEnding: " (MCP)" }),
    ).toBe("mcp");
    expect(deriveCommandKind({ name: "mcp__srv__prompt", description: "" })).toBe("mcp");
    expect(deriveCommandKind({ name: "vendor:thing", description: "" })).toBe("plugin");
    expect(
      deriveCommandKind({
        name: "x-five",
        description: "",
        descriptionEnding: " (claude.ai sync)",
      }),
    ).toBe("other");
    expect(deriveCommandKind({ name: "x-six", description: "" })).toBe("other");
  });

  it("gives the builtin flag priority over a label", () => {
    expect(
      deriveCommandKind({
        name: "x",
        description: "",
        builtin: true,
        descriptionEnding: " (user)",
      }),
    ).toBe("builtin");
  });
});

describe("stripDescriptionEnding", () => {
  it("removes the appended label only when the description still ends with it", () => {
    expect(stripDescriptionEnding("Does a thing (project)", " (project)")).toBe("Does a thing");
    expect(stripDescriptionEnding("Does a thing", " (project)")).toBe("Does a thing");
    expect(stripDescriptionEnding(" plain ", undefined)).toBe("plain");
  });
});

describe("deriveCommands", () => {
  const items = [
    {
      name: "zeta",
      description: "Z skill (user)",
      descriptionEnding: " (user)",
      argumentHint: "<a>",
    },
    { name: "alpha", description: "Own command", builtin: true, argumentHint: undefined },
    { name: "/slashed", description: "", argumentHint: undefined },
    { name: "alpha", description: "duplicate", argumentHint: undefined },
  ];

  it("sorts by name, drops duplicates and a leading slash, keeps hints only when set", () => {
    expect(deriveCommands(items, null)).toEqual([
      { name: "alpha", description: "Own command", kind: "builtin" },
      { name: "slashed", description: "", kind: "other" },
      { name: "zeta", description: "Z skill", kind: "user", argumentHint: "<a>" },
    ]);
  });

  it("marks terminal-only commands when init told, and leaves the field out when not known", () => {
    const known = deriveCommands(items, ["alpha"]);
    expect(known.find((c) => c.name === "alpha")?.terminalOnly).toBe(true);
    expect(known.find((c) => c.name === "zeta")?.terminalOnly).toBe(false);
    expect(deriveCommands(items, [])[0]).toHaveProperty("terminalOnly", false);
    expect("terminalOnly" in (deriveCommands(items, null)[0] ?? {})).toBe(false);
  });
});

describe("startOnly (FB-100)", () => {
  const out = deriveCommands(
    [
      { name: "compact", description: "", builtin: true },
      { name: "simplify", description: "", builtin: true },
      { name: "init", description: "", builtin: true },
      { name: "security-review", description: "", builtin: true },
      { name: "brand-new-builtin", description: "", builtin: true },
      { name: "compact-like", description: "", descriptionEnding: " (user)" },
    ],
    null,
  );
  const by = (n: string) => out.find((c) => c.name === n);

  it("marks the CLI's own builtin commands only", () => {
    expect(by("compact")?.startOnly).toBe(true);
    expect(by("simplify")?.startOnly).toBeUndefined();
    expect(by("init")?.startOnly).toBeUndefined();
    expect(by("security-review")?.startOnly).toBeUndefined();
    expect(by("brand-new-builtin")?.startOnly).toBeUndefined();
  });

  it("never marks a non-builtin that shares a name", () => {
    expect(
      deriveCommands([{ name: "model", description: "", descriptionEnding: " (user)" }], null)[0]
        ?.startOnly,
    ).toBeUndefined();
  });
});
