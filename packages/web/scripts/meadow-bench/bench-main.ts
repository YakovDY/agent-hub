// The violation recorder must run before anything else.
import "./violations.ts";
import type { BenchResult, BenchWindow } from "./violations.ts";
// The client's own first import: zod must not probe `Function` (AD-80).
import "../../src/zod-jitless.ts";
import { MeadowEngine } from "../../src/meadow/engine.ts";
import { createSettingsStore } from "../../src/meadow/model/settings.ts";
import { syntheticRoster } from "./synthetic-roster.ts";

const w = window as unknown as BenchWindow;
const params = new URLSearchParams(location.search);
const count = Number(params.get("n") ?? 500);
const WARMUP_FRAMES = 30;
const MEASURE_MS = 4000;

/**
 * The scripted hand (story 3): once a second it presses on `session-1`'s slime, carries and shakes
 * it for 700 ms (a sine with side-to-side reversals), then throws it down. Returns the lifts and
 * slams that really happened, read from the engine.
 */
async function hand(engine: MeadowEngine, ms: number): Promise<{ lifts: number; slams: number }> {
  let lifts = 0;
  let slams = 0;
  let gesture = 0;
  const started = performance.now();
  while (performance.now() - started < ms) {
    const cycle = performance.now();
    // Each gesture takes another session, so the three lift variants (a seeded draw per slime) show up.
    const id = `s:session-${1 + (gesture++ % 6)}`;
    const ground = engine.groundPoint(id);
    if (ground !== null) {
      const x0 = ground.x;
      const y0 = ground.y - 6;
      if (engine.pointerDown(x0, y0, cycle)) {
        let t = performance.now() - cycle;
        engine.pointerMove(x0 + 8, y0, cycle + 1);
        while (t < 700) {
          await new Promise((r) => setTimeout(r, 16));
          t = performance.now() - cycle;
          const wave = Math.sin((t / 700) * Math.PI * 2 * 3);
          engine.pointerMove(
            x0 + 8 + 50 * wave,
            y0 - 20 * Math.sin((t / 700) * Math.PI),
            cycle + t,
          );
        }
        if (engine.lifting) lifts++;
        const now = performance.now();
        engine.pointerMove(x0 + 8, y0 - 20, now - 80);
        engine.pointerUp(x0 + 8, y0 + 100, now);
        slams++;
      }
    }
    await new Promise((r) => setTimeout(r, Math.max(0, 1000 - (performance.now() - cycle))));
  }
  return { lifts, slams };
}

const percentile = (values: number[], p: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] as number;
};

function finish(partial: Partial<BenchResult>): void {
  w.__meadowBench = {
    done: true,
    error: null,
    count,
    drawn: 0,
    live: 0,
    frames: 0,
    fps: 0,
    frameP95: 0,
    jsP95: 0,
    bakeMax: 0,
    bakeCount: 0,
    bakeTop: [],
    baseCount: 0,
    extraCount: 0,
    atlasMB: 0,
    appears: 0,
    flinches: 0,
    idleTurns: 0,
    violations: w.__violations,
    lifts: 0,
    slams: 0,
    ...partial,
  };
}

async function main(): Promise<void> {
  const host = document.getElementById("host") as HTMLElement;
  const canvas = document.getElementById("meadow") as HTMLCanvasElement;
  const roster = syntheticRoster(count);
  const gaps: number[] = [];
  const js: number[] = [];
  let seen = 0;
  const engine = new MeadowEngine({
    roster,
    settings: createSettingsStore(),
    createRenderer: async () =>
      (await import("../../src/meadow/render/pixi/index.ts")).createPixiRenderer(),
    perf: () => performance.now(),
    // Idle turns every 2 to 4 s instead of 2 to 4 min, so the benchmark exercises them (story 5).
    idleTurnMs: [2000, 4000],
    onFrame: (jsMs, gapMs) => {
      if (++seen <= WARMUP_FRAMES || gapMs === 0) return;
      gaps.push(gapMs);
      js.push(jsMs);
    },
  });
  // One session is selected, so its glow atlas bakes too (AD-90).
  engine.select({ sessionId: "session-0", agentId: null });
  await engine.start(canvas, { w: host.clientWidth, h: host.clientHeight, dpr: 1 });
  // Let every atlas bake (12 main, 12 subagent, 1 selected, each with its extra part), then measure.
  while (engine.bakeParts.base + engine.bakeParts.extra < 50) {
    await new Promise((r) => setTimeout(r, 50));
  }
  // What the scene played during the measurement: arrivals, flinches and idle turns.
  const appeared = new Set<string>();
  const flinched = new Set<string>();
  const sampler = setInterval(() => {
    for (const slime of engine.scene.slimes.values()) {
      if (slime.anim === "appear") appeared.add(slime.id);
      if (slime.anim === "oops") flinched.add(`${slime.id}@${slime.since}`);
    }
  }, 50);
  gaps.length = 0;
  js.length = 0;
  seen = 0;
  // One project changes shape a third of the way in: its atlases re-bake under load (story 4).
  const reshape = setTimeout(() => roster.reshape(0, "eared"), MEASURE_MS / 3);
  const hands = await hand(engine, MEASURE_MS);
  clearTimeout(reshape);
  clearInterval(sampler);
  roster.stop();
  let idleTurns = 0;
  for (const slime of engine.scene.slimes.values()) idleTurns += slime.idleTurns;
  let shot: string | undefined;
  if (params.get("shot") === "1") {
    // Dots blink in sync; the capture shows them steady, as under reduced motion.
    engine.setReducedMotion(true);
    engine.renderNow();
    shot = canvas.toDataURL("image/png");
  }
  const total = gaps.reduce((a, b) => a + b, 0);
  finish({
    shot,
    lifts: hands.lifts,
    slams: hands.slams,
    drawn: engine.drawn,
    live: engine.scene.slimes.size,
    frames: gaps.length,
    fps: total > 0 ? (gaps.length * 1000) / total : 0,
    frameP95: percentile(gaps, 0.95),
    jsP95: percentile(js, 0.95),
    bakeMax: Math.max(0, ...engine.bakeMs),
    bakeCount: engine.bakeMs.length,
    bakeTop: [...engine.bakeMs].sort((a, b) => b - a).slice(0, 5),
    baseCount: engine.bakeParts.base,
    extraCount: engine.bakeParts.extra,
    atlasMB: engine.atlasMB,
    appears: appeared.size,
    flinches: flinched.size,
    idleTurns,
  });
  // Keep the last frame on screen briefly so run.ts can capture a screenshot.
  await new Promise((r) => setTimeout(r, 1500));
  engine.destroy();
}

main().catch((error: unknown) => finish({ error: String(error) }));
