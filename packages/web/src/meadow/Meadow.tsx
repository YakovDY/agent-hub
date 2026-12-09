import { useEffect, useRef, useState } from "react";
import { roster } from "../app-state.ts";
import { t } from "../i18n/uk.ts";
import { navigate, parseConversationPath, sessionPath, subagentPath, usePath } from "../router.ts";
import { MeadowEngine } from "./engine.ts";
import { createSettingsStore } from "./model/settings.ts";
import type { MeadowRenderer } from "./render/renderer.ts";

const settings = createSettingsStore();
const HOVER_CLASS = "meadow-canvas-hover";
const LIFT_CLASS = "meadow-canvas-lifting";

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
      onClick: (target) =>
        navigate(
          target.agentId === null
            ? sessionPath(target.sessionId)
            : subagentPath(target.sessionId, target.agentId),
        ),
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

    const point = (e: PointerEvent) => {
      const rect = canvasEl.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };
    const classes = () => {
      canvasEl.classList.toggle(LIFT_CLASS, engine.lifting);
    };
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const p = point(e);
      // The pointer is captured on a slime, so a lift follows the cursor out of the canvas.
      if (engine.pointerDown(p.x, p.y, e.timeStamp)) canvasEl.setPointerCapture?.(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      const p = point(e);
      engine.pointerMove(p.x, p.y, e.timeStamp);
      classes();
      canvasEl.classList.toggle(HOVER_CLASS, !engine.lifting && engine.hit(p.x, p.y) !== null);
    };
    const onUp = (e: PointerEvent) => {
      const p = point(e);
      engine.pointerUp(p.x, p.y, e.timeStamp);
      canvasEl.releasePointerCapture?.(e.pointerId);
      classes();
    };
    const onCancel = (e: PointerEvent) => {
      engine.cancelGesture();
      canvasEl.releasePointerCapture?.(e.pointerId);
      classes();
    };
    const onLeave = () => canvasEl.classList.remove(HOVER_CLASS);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      engine.cancelGesture();
      classes();
    };
    const onHide = () => {
      if (document.visibilityState !== "hidden") return;
      engine.cancelGesture();
      classes();
    };
    canvasEl.addEventListener("pointerdown", onDown);
    canvasEl.addEventListener("pointermove", onMove);
    canvasEl.addEventListener("pointerup", onUp);
    canvasEl.addEventListener("pointercancel", onCancel);
    canvasEl.addEventListener("pointerleave", onLeave);
    document.addEventListener("keydown", onKey);
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("blur", onHide);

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
      canvasEl.removeEventListener("pointercancel", onCancel);
      canvasEl.removeEventListener("pointerleave", onLeave);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("blur", onHide);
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
