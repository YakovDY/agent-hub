import type { CSSProperties, ReactNode } from "react";

/**
 * The desktop hub (R1; AD-82, AD-96): the sidebar shows the route's content, the meadow fills
 * the rest. The meadow sits outside the sidebar's route switch, so navigating never recreates
 * the canvas. Below 720 px the meadow is not mounted and the sidebar takes the width.
 */
export function HubLayout({
  sidebarWidth,
  title,
  fixedHeight,
  sidebar,
  meadow,
  wide,
}: {
  /** CSS px (the `sidebarWidth` setting). */
  sidebarWidth: number;
  title: ReactNode;
  /** The sidebar content scrolls on its own (the conversation, FB-17). */
  fixedHeight: boolean;
  sidebar: ReactNode;
  meadow: ReactNode;
  wide: boolean;
}) {
  return (
    <div className="hub" style={{ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties}>
      <aside className={fixedHeight ? "hub-sidebar hub-sidebar-fixed" : "hub-sidebar"}>
        {title}
        {sidebar}
      </aside>
      {wide ? <div className="hub-meadow">{meadow}</div> : null}
    </div>
  );
}
