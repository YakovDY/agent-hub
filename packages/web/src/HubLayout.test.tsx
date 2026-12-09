import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HubLayout } from "./HubLayout.tsx";

const render = (props: { wide: boolean; fixedHeight?: boolean; sidebarWidth?: number }) =>
  renderToStaticMarkup(
    <HubLayout
      sidebarWidth={props.sidebarWidth ?? 440}
      wide={props.wide}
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
});
