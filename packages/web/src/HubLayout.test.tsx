import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HubLayout } from "./HubLayout.tsx";

const render = (props: {
  wide: boolean;
  fixedHeight?: boolean;
  sidebarWidth?: number;
  side?: "left" | "right";
  handle?: boolean;
  meadowOn?: boolean;
}) =>
  renderToStaticMarkup(
    <HubLayout
      sidebarWidth={props.sidebarWidth ?? 440}
      side={props.side ?? "left"}
      {...(props.handle === false ? {} : { onSidebarWidth: () => {} })}
      wide={props.wide}
      meadowOn={props.meadowOn ?? true}
      fixedHeight={props.fixedHeight ?? false}
      title={<h1>hub</h1>}
      sidebar={<p>route content</p>}
      meadow={<canvas />}
    />,
  );

describe("HubLayout (R1, AD-96)", () => {
  it("renders the route in the sidebar of the configured width with the meadow beside it", () => {
    const html = render({ wide: true, sidebarWidth: 500 });
    expect(html).toContain("--sidebar-width:500px");
    expect(html.indexOf("hub-sidebar")).toBeLessThan(html.indexOf("hub-meadow"));
    expect(html).toContain("<h1>hub</h1><p>route content</p>");
    expect(html).toContain("<canvas>");
  });

  it("mounts no meadow in a narrow window and lets the conversation scroll on its own", () => {
    expect(render({ wide: false })).not.toContain("hub-meadow");
    expect(render({ wide: false })).not.toContain("<canvas");
    expect(render({ wide: true, fixedHeight: true })).toContain("hub-sidebar hub-sidebar-fixed");
  });

  it("FB-46: with the meadow off on a wide window nothing mounts and the sidebar takes the width", () => {
    const html = render({ wide: true, meadowOn: false });
    expect(html).not.toContain("hub-meadow");
    expect(html).not.toContain("<canvas");
    expect(html).not.toContain("separator");
    expect(html).toContain('class="hub hub-solo"');
    expect(render({ wide: true })).not.toContain("hub-solo");
  });

  it("puts the drag handle on the inner edge: a focusable vertical separator with its value", () => {
    const html = render({ wide: true, sidebarWidth: 480 });
    expect(html).toContain('role="separator"');
    expect(html).toContain('aria-orientation="vertical"');
    expect(html).toContain('aria-valuenow="480"');
    expect(html).toContain('aria-valuemin="320"');
    expect(html).toContain('aria-valuemax="720"');
    expect(html).toContain('aria-label="Ширина бічної панелі"');
    expect(html).toContain('tabindex="0"');
  });

  it("has no handle on a narrow window or without a width callback", () => {
    expect(render({ wide: false })).not.toContain("separator");
    expect(render({ wide: true, handle: false })).not.toContain("separator");
  });

  it("mirrors the layout with the sidebar on the right (class only; the phone is unaffected)", () => {
    expect(render({ wide: true, side: "right" })).toContain('class="hub hub-right"');
    expect(render({ wide: true, side: "left" })).toContain('class="hub"');
    expect(render({ wide: false, side: "right" })).not.toContain("hub-meadow");
  });
});
