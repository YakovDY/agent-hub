// The client's own first import: zod must not probe `Function` (AD-80).
import "../../src/zod-jitless.ts";
import type { Project } from "@agent-hub/contract";
import { type AtlasKind, bakeAtlas, rowId, rowsOf } from "../../src/meadow/art/bake.ts";
import { MeadowEngine, type RosterSource } from "../../src/meadow/engine.ts";
import { createSettingsStore } from "../../src/meadow/model/settings.ts";

/**
 * Manual acceptance aid for E05 story 5 (`npm run meadow:showcase`): a gallery of every atlas row
 * of a chosen shape and colour, each played at its own fps and labelled `<anim>.<variant>`, and
 * the real meadow engine over a scripted roster. Runs in the browser against nothing but the
 * page's own server; it is a dev page outside the app (no strings in `uk.ts`).
 */

const COLORS = [
  "#E5484D",
  "#F76B15",
  "#FFC53D",
  "#46A758",
  "#12A594",
  "#00A2C7",
  "#0090FF",
  "#3E63DD",
  "#8E4EC6",
  "#D6409F",
  "#AD7F58",
  "#8B8D98",
];
const SHAPES = ["dome", "drop", "cube", "eared"] as const;
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

// ---- Gallery -------------------------------------------------------------------------------

interface Player {
  canvas: HTMLCanvasElement;
  label: string;
  fps: number;
  cells: ReadonlyArray<readonly [number, number]>;
  atlas: ImageData;
  cell: { w: number; h: number };
  once: boolean;
}

let players: Player[] = [];

function fillSelect(el: HTMLSelectElement, values: readonly string[]): void {
  for (const [i, v] of values.entries()) el.add(new Option(v, String(i)));
}

/** Builds one canvas per row of the atlas kind (all rows, both parts), and registers its player. */
function buildGallery(
  target: HTMLElement,
  size: AtlasKind,
  shape: number,
  color: string,
  sel: boolean,
  scale: number,
): void {
  target.replaceChildren();
  const spec = { shape, color, translucency: 10, size, sel };
  const atlas = bakeAtlas(spec);
  const data = new ImageData(new Uint8ClampedArray(atlas.rgba), atlas.width, atlas.height);
  for (const row of rowsOf(spec)) {
    const id = rowId(row.id, row.v);
    const anim = atlas.anims[id];
    if (anim === undefined) continue;
    const cell = document.createElement("div");
    cell.className = "cell";
    const canvas = document.createElement("canvas");
    canvas.width = atlas.cell.w;
    canvas.height = atlas.cell.h;
    canvas.style.width = `${atlas.cell.w * scale}px`;
    canvas.style.height = `${atlas.cell.h * scale}px`;
    const label = document.createElement("span");
    label.textContent = `${id} (${anim.count} f, ${anim.fps.toFixed(1)} fps)`;
    cell.append(canvas, label);
    target.append(cell);
    players.push({
      canvas,
      label: id,
      fps: anim.fps,
      cells: anim.cells,
      atlas: data,
      cell: atlas.cell,
      // The held rows play once and rest on their last frame in the meadow; here everything loops.
      once: false,
    });
  }
}

function rebuildGallery(): void {
  players = [];
  const shape = Number($<HTMLSelectElement>("shape").value);
  const color = COLORS[Number($<HTMLSelectElement>("color").value)] as string;
  const sel = $<HTMLSelectElement>("look").value === "sel";
  const scale = Number($<HTMLSelectElement>("scale").value);
  buildGallery($("gallery-main"), "main", shape, color, sel, scale);
  buildGallery($("gallery-sub"), "sub", shape, color, sel, scale);
}

function startGallery(): void {
  fillSelect($<HTMLSelectElement>("shape"), SHAPES);
  fillSelect($<HTMLSelectElement>("color"), COLORS);
  for (const id of ["shape", "color", "look", "scale"]) {
    $(id).addEventListener("change", rebuildGallery);
  }
  rebuildGallery();
  const tick = (now: number): void => {
    for (const p of players) {
      const frame = Math.floor((now / 1000) * p.fps) % p.cells.length;
      const [x, y] = p.cells[frame] as readonly [number, number];
      const ctx = p.canvas.getContext("2d");
      if (ctx === null) continue;
      ctx.clearRect(0, 0, p.cell.w, p.cell.h);
      ctx.putImageData(p.atlas, -x, -y, x, y, p.cell.w, p.cell.h);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ---- Scripted meadow -----------------------------------------------------------------------

type Row = {
  sessionId: string;
  projectId: string;
  state: string;
  activity?: { kind: string };
  toolErrorAt?: string;
  unseenTurnEndAt: string | null;
};
type SubRow = {
  sessionId: string;
  agentId: string;
  projectId: string;
  state: string;
  endReason: string | null;
};

/** The statuses every session walks through, three seconds each. */
const CYCLE: Array<[string, string | undefined]> = [
  ["idle", undefined],
  ["working", "thinking"],
  ["working", "writing"],
  ["working", "searching"],
  ["working", "running"],
  ["idle", undefined],
  ["waiting", undefined],
  ["working", "thinking"],
  ["asleep", undefined],
  ["idle", undefined],
];
const SUB_CYCLE = ["running", "silent", "status_asked", "flagged_stuck", "running"] as const;
const TICK_MS = 500;

/** Four projects (one per shape), 12 sessions, arrivals, endings, flinches and subagents. */
function scriptedRoster(): RosterSource {
  const projects = Array.from({ length: 4 }, (_, i) => ({
    projectId: `p${i}`,
    name: `${SHAPES[i]}`,
    color: COLORS[[0, 3, 6, 8][i] as number] as string,
    active: true,
    shape: SHAPES[i],
  })) as unknown as Project[];
  const base: Row[] = Array.from({ length: 12 }, (_, i) => ({
    sessionId: `s${i}`,
    projectId: `p${i % 4}`,
    state: "idle",
    unseenTurnEndAt: null,
  }));
  let dynamic: Row[] = [];
  const ended = new Map<string, number>();
  let subs: SubRow[] = [];
  const subBorn = new Map<string, number>();
  const subDone = new Map<string, number>();
  let nextSession = 0;
  let nextAgent = 0;
  let errAt = new Map<string, string>();
  let tick = 0;
  let phase: "loading" | "live" = "loading";
  const listeners = new Set<() => void>();
  const snapshot = () =>
    ({
      projects,
      sessions: [...base, ...dynamic],
      subagents: subs,
      phase,
    }) as unknown as ReturnType<RosterSource["getState"]>;
  let state = snapshot();
  const statusOf = (i: number): [string, string | undefined] =>
    CYCLE[(Math.floor(tick / 6) + i * 3) % CYCLE.length] as [string, string | undefined];
  const step = (): void => {
    tick++;
    phase = "live";
    const all = [...base, ...dynamic];
    all.forEach((row, i) => {
      if (ended.has(row.sessionId)) return;
      const [st, kind] = statusOf(i);
      row.state = st;
      row.activity = kind ? { kind } : undefined;
    });
    // A tool error every 4 s on the next working session.
    if (tick % 8 === 0) {
      const working = all.filter((r) => r.state === "working" && !ended.has(r.sessionId));
      const pick = working[(tick / 8) % Math.max(1, working.length)];
      if (pick) errAt.set(pick.sessionId, new Date().toISOString());
    }
    for (const row of all) row.toolErrorAt = errAt.get(row.sessionId);
    // An arrival every 8 s; the oldest arrival leaves 4 s later (its end animation plays).
    if (tick % 16 === 0) {
      dynamic.push({
        sessionId: `n${nextSession++}`,
        projectId: `p${nextSession % 4}`,
        state: "idle",
        unseenTurnEndAt: null,
      });
    }
    if (tick % 16 === 8) {
      const victim = dynamic.find((r) => !ended.has(r.sessionId));
      if (victim) {
        victim.state = "ended";
        ended.set(victim.sessionId, tick);
      }
    }
    dynamic = dynamic.filter(
      (r) => !(ended.has(r.sessionId) && tick - (ended.get(r.sessionId) as number) > 12),
    );
    errAt = new Map([...errAt].filter(([id]) => all.some((r) => r.sessionId === id)));
    // Subagents on four sessions, cycling through every state and finishing both ways.
    for (const sub of subs) {
      if (sub.state === "finished") continue;
      const age = tick - (subBorn.get(sub.agentId) as number);
      const k = Math.floor(age / 8);
      if (k >= SUB_CYCLE.length) {
        sub.state = "finished";
        sub.endReason = nextAgent % 2 === 0 ? "stopped" : "interrupted";
        subDone.set(sub.agentId, tick);
      } else sub.state = SUB_CYCLE[k] as string;
    }
    subs = subs.filter(
      (s) => !(subDone.has(s.agentId) && tick - (subDone.get(s.agentId) as number) > 12),
    );
    if (tick % 12 === 0 && subs.filter((s) => s.state !== "finished").length < 8) {
      const parent = base[(nextAgent * 3) % 12] as Row;
      const agentId = `g${nextAgent++}`;
      subBorn.set(agentId, tick);
      subs.push({
        sessionId: parent.sessionId,
        agentId,
        projectId: parent.projectId,
        state: "running",
        endReason: null,
      });
    }
    state = snapshot();
    for (const l of [...listeners]) l();
  };
  setInterval(step, TICK_MS);
  return {
    getState: () => state,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

async function startMeadow(): Promise<void> {
  const host = $("host");
  const canvas = $<HTMLCanvasElement>("meadow");
  const settings = createSettingsStore();
  const engine = new MeadowEngine({
    roster: scriptedRoster(),
    settings,
    createRenderer: async () =>
      (await import("../../src/meadow/render/pixi/index.ts")).createPixiRenderer(),
    // Idle turns every 10 to 20 s instead of 2 to 4 minutes, so a short look sees them.
    idleTurnMs: [10_000, 20_000],
    onClick: (target) => engine.select({ sessionId: target.sessionId, agentId: target.agentId }),
  });
  await engine.start(canvas, {
    w: host.clientWidth,
    h: host.clientHeight,
    dpr: window.devicePixelRatio,
  });
  const pt = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  canvas.addEventListener("pointerdown", (e) => {
    const p = pt(e);
    if (engine.pointerDown(p.x, p.y, performance.now())) canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    const p = pt(e);
    engine.pointerMove(p.x, p.y, performance.now());
  });
  canvas.addEventListener("pointerup", (e) => {
    const p = pt(e);
    engine.pointerUp(p.x, p.y, performance.now());
  });
  canvas.addEventListener("pointercancel", () => engine.cancelGesture());
  new ResizeObserver(() =>
    engine.resize({ w: host.clientWidth, h: host.clientHeight, dpr: window.devicePixelRatio }),
  ).observe(host);
}

startGallery();
startMeadow().catch((error: unknown) => {
  const p = document.createElement("p");
  p.textContent = `The meadow failed to start: ${String(error)}`;
  $("host").replaceWith(p);
});
