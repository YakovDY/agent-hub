import { useEffect, useRef, useState } from "react";
import { roster } from "../app-state.ts";
import { t } from "../i18n/uk.ts";
import { MeadowEngine } from "./engine.ts";
import { createSettingsStore } from "./model/settings.ts";
import type { MeadowRenderer } from "./render/renderer.ts";

const settings = createSettingsStore();

/** The meadow canvas beside the sidebar (R1). Lazy: this module and PixiJS load on first use. */
export default function Meadow() {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [label, setLabel] = useState(t("meadow.label"));

  useEffect(() => {
    const hostEl = host.current;
    const canvasEl = canvas.current;
    if (hostEl === null || canvasEl === null) return;
    const size = () => ({
      w: Math.max(1, Math.floor(hostEl.clientWidth)),
      h: Math.max(1, Math.floor(hostEl.clientHeight)),
      dpr: window.devicePixelRatio || 1,
    });
    const engine = new MeadowEngine({
      roster,
      settings,
      onSummary: (counts) => setLabel(t("meadow.summary", counts)),
      createRenderer: async (): Promise<MeadowRenderer> => {
        const module = await import("./render/pixi/index.ts");
        return module.createPixiRenderer();
      },
    });
    let alive = true;
    engine
      .start(canvasEl, size())
      .then(() => {
        if (alive) setReady(true);
      })
      .catch((error: unknown) => {
        console.error("meadow: renderer failed to start", error);
        engine.destroy();
        if (alive) setFailed(true);
      });
    const observer = new ResizeObserver(() => engine.resize(size()));
    observer.observe(hostEl);
    return () => {
      alive = false;
      observer.disconnect();
      engine.destroy();
    };
  }, []);

  return (
    <div className="meadow" ref={host}>
      {failed ? (
        <p className="muted meadow-note">{t("meadow.unavailable")}</p>
      ) : (
        <>
          <canvas ref={canvas} role="img" aria-label={label} />
          {ready ? null : <p className="muted meadow-note">{t("meadow.loading")}</p>}
        </>
      )}
    </div>
  );
}
