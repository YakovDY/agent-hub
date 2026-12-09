/** FB-24: the listbox markup (ARIA roles, active option), the plain textarea and the event filter. */

import type { SessionCommand } from "@agent-hub/contract";
import { EventTypes } from "@agent-hub/contract";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CommandMenu, CommandTextarea, isCommandsChanged } from "./CommandTextarea.tsx";

const T = "2026-12-09T10:00:00.000Z";
const matches: SessionCommand[] = [
  {
    name: "synthetic-one",
    description: "First synthetic one",
    kind: "project",
    argumentHint: "<x>",
  },
  { name: "synthetic-two", description: "", kind: "user" },
];

describe("CommandMenu", () => {
  const html = renderToStaticMarkup(
    <CommandMenu id="m" matches={matches} index={1} optionId={(n) => `m-${n}`} onPick={() => {}} />,
  );

  it("is a labelled listbox of options with the active one selected", () => {
    expect(html).toContain('role="listbox"');
    expect(html).toContain('aria-label="Команди та скіли"');
    expect(html.match(/role="option"/g)).toHaveLength(2);
    expect(html).toContain('id="m-0" role="option" tabindex="-1" aria-selected="false"');
    expect(html).toContain('id="m-1" role="option" tabindex="-1" aria-selected="true"');
  });

  it("shows the name with a slash, the argument hint and the description when there is one", () => {
    expect(html).toContain("/synthetic-one");
    expect(html).toContain("&lt;x&gt;");
    expect(html).toContain("First synthetic one");
    expect(html.match(/command-desc/g)).toHaveLength(1);
    // No inline style (CSP rules).
    expect(html).not.toContain("style=");
  });
});

describe("CommandTextarea", () => {
  it("is a plain textarea without a source", () => {
    const html = renderToStaticMarkup(
      <CommandTextarea value="/x" onChange={() => {}} placeholder="p" />,
    );
    expect(html).toContain("<textarea");
    expect(html).not.toContain('role="combobox"');
  });

  it("is a collapsed combobox with a source and no list loaded yet", () => {
    const html = renderToStaticMarkup(
      <CommandTextarea
        value="/sy"
        onChange={() => {}}
        placeholder="p"
        source={{ sessionId: "s", load: () => Promise.reject(new Error("x")) }}
      />,
    );
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-autocomplete="list"');
    expect(html).not.toContain('role="listbox"');
  });
});

describe("isCommandsChanged", () => {
  const event = (type: string, data: Record<string, unknown>) => ({
    epoch: "e",
    seq: 1,
    type,
    at: T,
    data,
  });
  it("matches only this session's change event", () => {
    const type = EventTypes.sessionCommandsChanged;
    expect(isCommandsChanged(event(type, { sessionId: "s", fetchedAt: T }), "s")).toBe(true);
    expect(isCommandsChanged(event(type, { sessionId: "other", fetchedAt: T }), "s")).toBe(false);
    expect(isCommandsChanged(event(type, { sessionId: "s" }), "s")).toBe(false);
    expect(isCommandsChanged(event("session.updated", { sessionId: "s", fetchedAt: T }), "s")).toBe(
      false,
    );
  });
});
