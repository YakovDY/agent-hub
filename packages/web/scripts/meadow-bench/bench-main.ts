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
    violations: w.__violations,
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
    onFrame: (jsMs, gapMs) => {
      if (++seen <= WARMUP_FRAMES || gapMs === 0) return;
      gaps.push(gapMs);
      js.push(jsMs);
    },
  });
  // One session is selected, so its glow atlas bakes too (AD-90).
  engine.select({ sessionId: "session-0", agentId: null });
  await engine.start(canvas, { w: host.clientWidth, h: host.clientHeight, dpr: 1 });
  // Let every atlas bake (12 main, 12 subagent, 1 selected), then measure.
  while (engine.bakeMs.length < 25) await new Promise((r) => setTimeout(r, 50));
  gaps.length = 0;
  js.length = 0;
  seen = 0;
  await new Promise((r) => setTimeout(r, MEASURE_MS));
  roster.stop();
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
    drawn: engine.drawn,
    live: engine.scene.slimes.size,
    frames: gaps.length,
    fps: total > 0 ? (gaps.length * 1000) / total : 0,
    frameP95: percentile(gaps, 0.95),
    jsP95: percentile(js, 0.95),
    bakeMax: Math.max(0, ...engine.bakeMs),
    bakeCount: engine.bakeMs.length,
  });
  // Keep the last frame on screen briefly so run.ts can capture a screenshot.
  await new Promise((r) => setTimeout(r, 1500));
  engine.destroy();
}

main().catch((error: unknown) => finish({ error: String(error) }));
