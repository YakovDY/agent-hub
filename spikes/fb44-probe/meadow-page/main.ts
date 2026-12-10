// FB-44 probe: the real meadow engine over the bench's synthetic roster, left running (the bench
// page destroys the engine after 4 s; this one keeps it alive so a host's steady memory can be read).
// `?n=<sessions>` (default 30). Throwaway spike code, not part of the client.
import "../../../packages/web/src/zod-jitless.ts";
import { MeadowEngine } from "../../../packages/web/src/meadow/engine.ts";
import { createSettingsStore } from "../../../packages/web/src/meadow/model/settings.ts";
import { syntheticRoster } from "../../../packages/web/scripts/meadow-bench/synthetic-roster.ts";

const n = Number(new URLSearchParams(location.search).get("n") ?? 30);
const host = document.getElementById("host") as HTMLElement;
const canvas = document.getElementById("meadow") as HTMLCanvasElement;
const engine = new MeadowEngine({
  roster: syntheticRoster(n),
  settings: createSettingsStore(),
  createRenderer: async () =>
    (await import("../../../packages/web/src/meadow/render/pixi/index.ts")).createPixiRenderer(),
  perf: () => performance.now(),
});
await engine.start(canvas, {
  w: host.clientWidth,
  h: host.clientHeight,
  dpr: window.devicePixelRatio || 1,
});
document.title = `fb44 meadow probe n=${n}`;
