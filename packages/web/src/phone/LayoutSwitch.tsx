import { useEffect, useState } from "react";
import { t } from "../i18n/uk.ts";
import { navigate, usePath } from "../router.ts";
import { type Layout, switchTarget, writeLayout } from "./layout.ts";

/** The compact toggle between the layouts (FB-28): remembers the choice, keeps the context. */
export function LayoutSwitch({ from }: { from: Layout }) {
  const path = usePath();
  const toPhone = from === "desktop";
  return (
    <button
      type="button"
      className="layout-switch"
      aria-label={t(toPhone ? "layout.toPhoneLabel" : "layout.toDesktopLabel")}
      onClick={() => {
        writeLayout(toPhone ? "phone" : "desktop");
        navigate(switchTarget(path, from));
      }}
    >
      {t(toPhone ? "layout.toPhone" : "layout.toDesktop")}
    </button>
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
