import type { CSSProperties, KeyboardEvent, PointerEvent, ReactNode } from "react";
import { t } from "./i18n/uk.ts";
import { DEFAULT_SIDEBAR_WIDTH, SETTING_FIELDS } from "./meadow-settings/schema.ts";
import { type SidebarSide, widthFromKey, widthFromPointer } from "./meadow-settings/sidebar.ts";
import { resizeFreeze } from "./resize-freeze/store.ts";

/**
 * The drag handle on the sidebar's inner edge (FB-39): a focusable vertical separator. Dragging
 * (pointer capture) resizes live, ←/→ move it by 16 px, a double click restores the default.
 */
function SidebarHandle({
  width,
  side,
  onWidth,
}: {
  width: number;
  side: SidebarSide;
  onWidth: (px: number) => void;
}) {
  const { min, max } = SETTING_FIELDS.sidebarWidth;
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const hub = event.currentTarget.parentElement?.getBoundingClientRect();
    if (hub !== undefined) onWidth(widthFromPointer(event.clientX, hub, side));
  };
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = widthFromKey(event.key, width, side);
    if (next === null) return;
    event.preventDefault();
    resizeFreeze.pulse();
    onWidth(next);
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable, draggable window splitter is not an <hr>
    <div
      className="hub-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label={t("hub.sidebarHandle")}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        resizeFreeze.begin();
      }}
      onPointerMove={move}
      onPointerUp={(event) => {
        event.currentTarget.releasePointerCapture(event.pointerId);
        resizeFreeze.end();
      }}
      onPointerCancel={() => resizeFreeze.end()}
      onLostPointerCapture={() => resizeFreeze.end()}
      onKeyDown={key}
      onDoubleClick={() => {
        resizeFreeze.pulse();
        onWidth(DEFAULT_SIDEBAR_WIDTH);
      }}
    />
  );
}

/**
 * The desktop hub (R1; AD-82, AD-96): the sidebar shows the route's content, the meadow fills
 * the rest. The meadow sits outside the sidebar's route switch, so navigating never recreates
 * the canvas. Below 720 px the meadow is not mounted and the sidebar takes the width. The
 * sidebar sits on the left or the right (FB-39); the phone layout is unaffected.
 */
export function HubLayout({
  sidebarWidth,
  side = "left",
  onSidebarWidth,
  title,
  fixedHeight,
  sidebar,
  meadow,
  wide,
  meadowOn = true,
}: {
  /** CSS px (the `sidebarWidth` setting). */
  sidebarWidth: number;
  side?: SidebarSide;
  /** Called while the handle is dragged or keyed; absent = no handle. */
  onSidebarWidth?: (px: number) => void;
  title: ReactNode;
  /** The sidebar content scrolls on its own (the conversation, FB-17). */
  fixedHeight: boolean;
  sidebar: ReactNode;
  meadow: ReactNode;
  wide: boolean;
  /** FB-46: false = the meadow is off on this device; the sidebar takes the whole width. */
  meadowOn?: boolean;
}) {
  const showMeadow = wide && meadowOn;
  return (
    <div
      className={`hub${side === "right" ? " hub-right" : ""}${showMeadow ? "" : " hub-solo"}`}
      style={{ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties}
    >
      <aside className={fixedHeight ? "hub-sidebar hub-sidebar-fixed" : "hub-sidebar"}>
        {title}
        {sidebar}
      </aside>
      {showMeadow ? <div className="hub-meadow">{meadow}</div> : null}
      {showMeadow && onSidebarWidth !== undefined ? (
        <SidebarHandle width={sidebarWidth} side={side} onWidth={onSidebarWidth} />
      ) : null}
    </div>
  );
}
