// A scenario rig: fake clock, fake hub, fake usage source, a temp state dir, and `run()`.
import { chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HubClient, pairDevice } from "../../lib/hub.mjs";
import { runGuard } from "../../lib/loop.mjs";
import { GuardHome } from "../../lib/state.mjs";
import { startFakeHub } from "./fake-hub.mjs";

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const START = new Date(2026, 11, 18, 22, 0, 0).getTime();

export const five = (utilization, resetsAtMs, status = "allowed") => ({
  utilization,
  resets_at: resetsAtMs / 1000,
  status,
});
export const week = (utilization, resetsAtMs = START + 100 * HOUR, status = "allowed") => ({
  utilization,
  resets_at: resetsAtMs / 1000,
  status,
});

export async function makeRig({ cfg = {}, sessions = [], usage, timing = {}, probeCost = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "guard-test-"));
  const clock = {
    t: START,
    events: [],
    now: () => clock.t,
    async sleep(ms) {
      clock.t += ms;
      if (clock.t > START + 72 * HOUR) throw new Error("runaway fake clock");
      const due = clock.events.filter((e) => e.at <= clock.t).sort((a, b) => a.at - b.at);
      clock.events = clock.events.filter((e) => e.at > clock.t);
      for (const e of due) await e.fn();
    },
  };
  const at = (ms, fn) => clock.events.push({ at: ms, fn });
  const home = new GuardHome(dir, { now: clock.now });
  const server = await startFakeHub({ now: clock.now });
  const device = await pairDevice({
    baseUrl: server.baseUrl,
    code: server.code,
    name: "guard-test",
  });
  const hub = new HubClient({ baseUrl: server.baseUrl, device, now: clock.now });
  for (const { id, ...fields } of sessions) {
    server.setSession(id, {
      ...fields,
      state: fields.state ?? "idle",
      live: fields.live ?? fields.state !== "asleep",
    });
  }
  const rig = {
    dir,
    clock,
    at,
    home,
    server,
    hub,
    usage: usage ?? { five_hour: five(0.1, START + 4 * HOUR), seven_day: week(0.1) },
    probes: [],
    probeFails: false,
    notes: [],
    stopWhenHit: null,
    stopWhenCalls: 0,
    setUsage(next) {
      rig.usage = { ...rig.usage, ...next };
    },
    cfg: {
      sessions: sessions.map((s) => s.id),
      until: START + 24 * HOUR,
      weeklyCap: null,
      sessionFloor: null,
      maxWakes: null,
      stopWhen: [],
      stallMinutes: 15,
      permissionMode: null,
      cwd: dir,
      ...cfg,
    },
    run() {
      return runGuard({
        cfg: rig.cfg,
        home,
        hub,
        clock,
        timing,
        guardPath: "/guard.mjs",
        extraPrompt: "",
        usageProbe: async () => {
          rig.probes.push(clock.now());
          rig.onProbe?.();
          clock.t += probeCost;
          if (rig.probeFails) throw new Error("probe failed");
          return structuredClone(rig.usage);
        },
        runStopWhen: async () => {
          rig.stopWhenCalls += 1;
          return typeof rig.stopWhenHit === "function" ? rig.stopWhenHit() : rig.stopWhenHit;
        },
        notify: (text) => rig.notes.push(text),
      });
    },
    log: () => {
      try {
        return readFileSync(home.path("guard.log"), "utf8");
      } catch {
        return "";
      }
    },
    async dispose() {
      await server.close();
      chmodSync(dir, 0o700);
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return rig;
}
