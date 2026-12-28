import { useCallback, useEffect, useRef, useState } from "react";
import { roster } from "../app-state.ts";
import { session } from "../auth/session.ts";
import { carriedSettings } from "../components/permission-mode-model.ts";
import { hoverLink } from "../hover-link/store.ts";
import { t } from "../i18n/uk.ts";
import { platformName } from "../keyboard.ts";
import { meadowSettings as settings } from "../meadow-settings/store.ts";
import { effectiveProviders, providerOf, type WebProvider } from "../providers/capabilities.ts";
import { resizeFreeze } from "../resize-freeze/store.ts";
import {
  attentionPath,
  navigate,
  parseConversationPath,
  sessionPath,
  subagentPath,
  usePath,
} from "../router.ts";
import { Bubbles, type PlacedBubble } from "./Bubbles.tsx";
import { createCommands } from "./commands.ts";
import { MeadowEngine } from "./engine.ts";
import { useHiddenFreed } from "./hidden-free.ts";
import { MeadowMenu, type OpenMenu } from "./MeadowMenu.tsx";
import { isMenuPress, opensMenu } from "./menu-press.ts";
import { type PromptCommands, PromptQueue, type PromptTarget, targetKey } from "./model/prompt.ts";
import { Settle } from "./model/settle.ts";
import type { MeadowRenderer } from "./render/renderer.ts";

/** The provider of a roster session, read when a bubble draws (FB-49: its texts word a refusal). */
function providerForSession(sessionId: string): WebProvider {
  const state = roster.getState();
  return providerOf(
    effectiveProviders(state.providers),
    state.sessions.find((s) => s.sessionId === sessionId),
  );
}

const HOVER_CLASS = "meadow-canvas-hover";
const LIFT_CLASS = "meadow-canvas-lifting";

/**
 * The meadow canvas beside the sidebar (R1). Lazy: this module and PixiJS load on first use.
 * It reads the route as the selection; a click navigates to the same URLs the sidebar uses
 * (AD-82, AD-90). Only a shake or a slam of a lifted slime can send, and only through the three
 * existing client commands behind a 3 s "Cancel" bubble (AD-91, AD-92).
 */
/**
 * One prompt queue per page, so its 60 s cooldowns and in-flight sends survive a remount of the
 * meadow (a layout switch or a narrow window); a fresh queue per mount would allow a second status
 * prompt within the cooldown. The latest mount's commands are used.
 */
const queueCommands: { current: PromptCommands | null } = { current: null };
let pageQueue: PromptQueue | null = null;
function commandsNow(): PromptCommands {
  if (queueCommands.current === null) throw new Error("meadow commands not set");
  return queueCommands.current;
}
function sharedQueue(commands: PromptCommands): PromptQueue {
  queueCommands.current = commands;
  pageQueue ??= new PromptQueue({
    commands: {
      message: (sessionId, text) => commandsNow().message(sessionId, text),
      continue: (sessionId, text) => commandsNow().continue(sessionId, text),
      ask: (sessionId, agentId) => commandsNow().ask(sessionId, agentId),
    },
    clock: () => performance.now(),
  });
  return pageQueue;
}

export default function Meadow() {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<MeadowEngine | null>(null);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [label, setLabel] = useState(t("meadow.label"));
  const [bubbles, setBubbles] = useState<PlacedBubble[]>([]);
  const cancelRef = useRef<(key: string) => void>(() => {});
  // FB-121: the context menu; the ref lets the engine's frame see whether its slime is still there.
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const menuRef = useRef(menu);
  menuRef.current = menu;
  const askRef = useRef<(target: PromptTarget) => void>(() => {});
  const closeMenu = useCallback(() => setMenu(null), []);
  const path = usePath();
  // FB-46: hidden past the grace period, the engine and its GPU textures are destroyed; visible
  // again, a fresh engine and canvas rebuild the scene from the roster (the first-load path).
  const freed = useHiddenFreed();

  useEffect(() => {
    if (freed) return;
    const hostEl = host.current;
    const canvasEl = canvas.current;
    if (hostEl === null || canvasEl === null) return;
    const size = () => ({
      w: Math.max(1, Math.floor(hostEl.clientWidth)),
      h: Math.max(1, Math.floor(hostEl.clientHeight)),
      dpr: window.devicePixelRatio || 1,
    });
    void settings.load();
    const queue = sharedQueue(
      createCommands(
        (call) => session.authed(call),
        (sessionId) => {
          const { sessions, providers } = roster.getState();
          return carriedSettings(
            sessions.find((one) => one.sessionId === sessionId),
            effectiveProviders(providers),
          );
        },
      ),
    );
    cancelRef.current = (key) => queue.cancel(key);
    // The bubbles follow the queue; a slime stands still while its bubble is open.
    const places = new Map<string, { x: number; y: number }>();
    const syncBubbles = () => {
      const views = queue.view();
      engineRef.current?.setHeld(new Set(views.map((v) => v.key)));
      const placed: PlacedBubble[] = [];
      for (const view of views) {
        const at = engineRef.current?.screenPoint(view.key) ?? places.get(view.key);
        if (at === undefined) continue;
        places.set(view.key, at);
        placed.push({ view, x: at.x, y: at.y });
      }
      for (const key of [...places.keys()])
        if (!views.some((v) => v.key === key)) places.delete(key);
      setBubbles(placed);
    };
    const offQueue = queue.subscribe(syncBubbles);
    // A gesture and the menu's "ask for status" go the same way (AD-92).
    const nudge = (target: PromptTarget) => {
      const result = queue.nudge(target, roster.getState(), performance.now());
      if (result.kind === "open") {
        navigate(
          result.attentionId === null
            ? sessionPath(target.sessionId)
            : attentionPath(result.attentionId),
        );
      }
    };
    askRef.current = nudge;
    const engine = new MeadowEngine({
      roster,
      settings,
      onTick: (now) => {
        queue.tick(now, roster.getState());
        const open = menuRef.current?.target;
        if (open && engine.screenPoint(targetKey(open)) === null) setMenu(null);
      },
      onNudge: (target) => nudge(target),
      onSummary: (counts) => setLabel(t("meadow.summary", counts)),
      onClick: (target) =>
        navigate(
          target.agentId === null
            ? sessionPath(target.sessionId)
            : subagentPath(target.sessionId, target.agentId),
        ),
      onGroundClick: () => navigate("/"),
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
    const mac = platformName().startsWith("mac");
    let pointerType = "mouse";
    const onContextMenu = (e: MouseEvent) => {
      // The browser's own menu is prevented over the canvas only.
      e.preventDefault();
      if (!opensMenu(pointerType) || engine.lifting) return;
      const rect = canvasEl.getBoundingClientRect();
      const target = engine.pick(e.clientX - rect.left, e.clientY - rect.top);
      onLeave();
      setMenu({ x: e.clientX, y: e.clientY, target, from: document.activeElement });
    };
    const onDown = (e: PointerEvent) => {
      pointerType = e.pointerType;
      // FB-121: a press for the menu starts no click, drag or lift.
      if (isMenuPress(e, mac)) return;
      // One hand: only the primary pointer's left button lifts (a second finger is ignored).
      if (e.button !== 0 || !e.isPrimary) return;
      const p = point(e);
      // The pointer is captured on a slime, so a lift follows the cursor out of the canvas.
      if (engine.pointerDown(p.x, p.y, e.timeStamp)) canvasEl.setPointerCapture?.(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (!e.isPrimary) return;
      const p = point(e);
      engine.pointerMove(p.x, p.y, e.timeStamp);
      classes();
      const over = engine.lifting ? null : engine.pick(p.x, p.y);
      canvasEl.classList.toggle(HOVER_CLASS, over !== null);
      hoverLink.set(over?.sessionId ?? null);
    };
    const onUp = (e: PointerEvent) => {
      if (!e.isPrimary) return;
      const p = point(e);
      engine.pointerUp(p.x, p.y, e.timeStamp);
      canvasEl.releasePointerCapture?.(e.pointerId);
      classes();
    };
    const onCancel = (e: PointerEvent) => {
      if (!e.isPrimary) return;
      engine.cancelGesture();
      canvasEl.releasePointerCapture?.(e.pointerId);
      classes();
    };
    const onLeave = () => {
      canvasEl.classList.remove(HOVER_CLASS);
      hoverLink.set(null);
    };
    // Esc puts a lifted slime down and cancels every pending send.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      engine.cancelGesture();
      queue.cancelAll();
      classes();
    };
    // Window blur puts a lifted slime down (its pointerup may never come); pending sends stay.
    const onBlur = () => {
      engine.cancelGesture();
      classes();
    };
    const onHide = () => {
      if (document.visibilityState !== "hidden") return;
      engine.cancelGesture();
      queue.cancelAll();
      classes();
    };
    canvasEl.addEventListener("contextmenu", onContextMenu);
    canvasEl.addEventListener("pointerdown", onDown);
    canvasEl.addEventListener("pointermove", onMove);
    canvasEl.addEventListener("pointerup", onUp);
    canvasEl.addEventListener("pointercancel", onCancel);
    canvasEl.addEventListener("pointerleave", onLeave);
    document.addEventListener("keydown", onKey);
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("blur", onBlur);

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
    // A window drag fires per frame: the size is applied once it has been still (FB-47). While the
    // sidebar handle is used the engine is frozen and the final size is applied on thaw.
    const settle = new Settle<void>(() => {
      engine.resize(size());
      syncBubbles();
    });
    const observer = new ResizeObserver(() => {
      if (!resizeFreeze.get()) settle.push();
    });
    observer.observe(hostEl);
    const syncFreeze = () => {
      if (resizeFreeze.get()) {
        settle.cancel();
        engine.setFrozen(true);
        classes();
        return;
      }
      engine.resize(size());
      engine.setFrozen(false);
      syncBubbles();
    };
    const offFreeze = resizeFreeze.subscribe(syncFreeze);
    if (resizeFreeze.get()) syncFreeze();
    return () => {
      alive = false;
      offFreeze();
      settle.cancel();
      hoverLink.set(null);
      offQueue();
      queue.cancelAll();
      observer.disconnect();
      reduced.removeEventListener("change", onReduced);
      canvasEl.removeEventListener("contextmenu", onContextMenu);
      canvasEl.removeEventListener("pointerdown", onDown);
      setMenu(null);
      canvasEl.removeEventListener("pointermove", onMove);
      canvasEl.removeEventListener("pointerup", onUp);
      canvasEl.removeEventListener("pointercancel", onCancel);
      canvasEl.removeEventListener("pointerleave", onLeave);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("blur", onBlur);
      engineRef.current = null;
      engine.destroy();
      // Reset here, so the next mount always starts from the loading note on a fresh canvas.
      setBubbles([]);
      setReady(false);
      setFailed(false);
    };
  }, [freed]);

  // The route is the selection (AD-90): opening a conversation anywhere glows its slime.
  useEffect(() => {
    engineRef.current?.select(parseConversationPath(path));
  }, [path]);

  return (
    <div className="meadow" ref={host}>
      {freed ? null : failed ? (
        <p className="muted meadow-note">{t("meadow.unavailable")}</p>
      ) : (
        <>
          <canvas ref={canvas} role="img" aria-label={label} />
          {ready ? null : <p className="muted meadow-note">{t("meadow.loading")}</p>}
          <Bubbles
            bubbles={bubbles}
            onCancel={(key) => cancelRef.current(key)}
            providerFor={providerForSession}
          />
          <MeadowMenu menu={menu} onClose={closeMenu} onAsk={(target) => askRef.current(target)} />
        </>
      )}
    </div>
  );
}
