/** The shared toggle switch (FB-29): role, state, name and disabled markup. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Toggle } from "./Toggle.tsx";

describe("Toggle", () => {
  it("is a native switch button that reports its state", () => {
    const on = renderToStaticMarkup(<Toggle checked onChange={() => {}} ariaLabel="Active" />);
    expect(on).toMatch(/^<button[^>]*type="button"/);
    expect(on).toContain('role="switch"');
    expect(on).toContain('aria-checked="true"');
    const off = renderToStaticMarkup(
      <Toggle checked={false} onChange={() => {}} ariaLabel="Active" />,
    );
    expect(off).toContain('aria-checked="false"');
  });

  it("is named by aria-label when it has no text", () => {
    const html = renderToStaticMarkup(<Toggle checked onChange={() => {}} ariaLabel="Active: P" />);
    expect(html).toContain('aria-label="Active: P"');
  });

  it("is named by its visible label, before or after the switch", () => {
    const after = renderToStaticMarkup(<Toggle checked onChange={() => {}} label="Alerts" />);
    expect(after).toMatch(/aria-labelledby="([^"]+)"/);
    expect(after.indexOf("<button")).toBeLessThan(after.indexOf("Alerts"));
    const before = renderToStaticMarkup(
      <Toggle checked onChange={() => {}} label="Desktop: " labelFirst />,
    );
    expect(before.indexOf("Desktop: ")).toBeLessThan(before.indexOf("<button"));
    const id = /aria-labelledby="([^"]+)"/.exec(before)?.[1];
    expect(before).toContain(`id="${id}"`);
  });

  it("can be disabled", () => {
    const html = renderToStaticMarkup(
      <Toggle checked={false} onChange={() => {}} ariaLabel="x" disabled />,
    );
    expect(html).toMatch(/<button[^>]*disabled/);
  });
});
