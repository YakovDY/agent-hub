import { useEffect, useRef, useState } from "react";
import { roster } from "../app-state.ts";
import { t } from "../i18n/uk.ts";
import { navigate, parseConversationPath, sessionPath, subagentPath, usePath } from "../router.ts";
import { MeadowEngine } from "./engine.ts";
import { Gesture } from "./model/gesture.ts";
import { createSettingsStore } from "./model/settings.ts";
import type { MeadowRenderer } from "./render/renderer.ts";

const settings = createSettingsStore();
const HOVER_CLASS = "meadow-canvas-hover";

/**
 * The meadow canvas beside the sidebar (R1). Lazy: this module and PixiJS load on first use.
 * It reads the route as the selection and sends nothing: a click only navigates to the same
 * URLs the sidebar uses (AD-82, AD-90).
 */
export default function Meadow() {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<MeadowEngine | null>(null);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [label, setLabel] = useState(t("meadow.label"));
  const path = usePath();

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
    engineRef.current = engine;
    engine.select(parseConversationPath(window.location.pathname));
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onReduced = () => engine.setReducedMotion(reduced.matches);
    onReduced();
    reduced.addEventListener("change", onReduced);

    const gesture = new Gesture();
    const point = (e: PointerEvent) => {
      const rect = canvasEl.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const p = point(e);
      gesture.down(p.x, p.y, e.timeStamp);
    };
    const onMove = (e: PointerEvent) => {
      const p = point(e);
      gesture.move(p.x, p.y);
      canvasEl.classList.toggle(HOVER_CLASS, engine.hit(p.x, p.y) !== null);
    };
    const onUp = (e: PointerEvent) => {
      const p = point(e);
      const click = gesture.up(p.x, p.y, e.timeStamp);
      if (click === null) return;
      const target = engine.pick(click.x, click.y);
      if (target === null) return;
      navigate(
        target.agentId === null
          ? sessionPath(target.sessionId)
          : subagentPath(target.sessionId, target.agentId),
      );
    };
    const onLeave = () => {
      gesture.cancel();
      canvasEl.classList.remove(HOVER_CLASS);
    };
    canvasEl.addEventListener("pointerdown", onDown);
    canvasEl.addEventListener("pointermove", onMove);
    canvasEl.addEventListener("pointerup", onUp);
    canvasEl.addEventListener("pointercancel", onLeave);
    canvasEl.addEventListener("pointerleave", onLeave);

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
      reduced.removeEventListener("change", onReduced);
      canvasEl.removeEventListener("pointerdown", onDown);
      canvasEl.removeEventListener("pointermove", onMove);
      canvasEl.removeEventListener("pointerup", onUp);
      canvasEl.removeEventListener("pointercancel", onLeave);
      canvasEl.removeEventListener("pointerleave", onLeave);
      engineRef.current = null;
      engine.destroy();
    };
  }, []);

  // The route is the selection (AD-90): opening a conversation anywhere glows its slime.
  useEffect(() => {
    engineRef.current?.select(parseConversationPath(path));
  }, [path]);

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
