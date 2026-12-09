import { useEffect, useState } from "react";
import { Toggle } from "../components/Toggle.tsx";
import { t } from "../i18n/uk.ts";
import { navigate, usePath } from "../router.ts";
import { type Layout, switchTarget, writeLayout } from "./layout.ts";

/**
 * The toggle between the layouts (FB-28, FB-29): "Десктоп: " is on in the desktop layout. It
 * remembers the choice and keeps the context.
 */
export function LayoutSwitch({ from }: { from: Layout }) {
  const path = usePath();
  const toPhone = from === "desktop";
  return (
    <Toggle
      className="layout-switch"
      labelFirst
      label={t("layout.desktopToggle")}
      checked={from === "desktop"}
      onChange={() => {
        writeLayout(toPhone ? "phone" : "desktop");
        navigate(switchTarget(path, from));
      }}
    />
  );
}

const NARROW = "(max-width: 720px)";

/** True while the window is as narrow as the desktop layout's own one-column breakpoint. */
export function useNarrowScreen(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia?.(NARROW).matches ?? false);
  useEffect(() => {
    const query = window.matchMedia?.(NARROW);
    if (!query) return;
    const update = () => setNarrow(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return narrow;
}
