// The guard's main loop. Everything it touches is injected, so tests drive it with a fake clock,
// a fake hub and a fake usage source. Time is read from `clock.now()` on every step (wall clock),
// so a Mac that slept simply finds the time later and acts on it.

import { wakeText, wrapUpText } from "./messages.mjs";
import { evaluateStops, usageAllowsWake, verdictOf } from "./policy.mjs";
import { normalizeSample, rawOf } from "./usage.mjs";
import { MINUTE } from "./util.mjs";

export const DEFAULT_TIMING = {
  tickMs: 30_000,
  /** Wait after the reset before probing again to confirm it. */
  graceMs: 60_000,
  probeIntervalMs: 10 * MINUTE,
  probeRetryMs: 2 * MINUTE,
  /** While the limit is exhausted nothing needs polling often. */
  exhaustedSleepMs: 5 * MINUTE,
  stopWhenIntervalMs: 60_000,
  /** A session is given up after this many wakes that were followed by no activity. */
  maxFruitless: 3,
  /** Activity this long after a wake counts as a reaction to it (a delivery bump comes sooner). */
  reactionMs: 60_000,
  failureNotifyAfter: 3,
  hubNotifyAfter: 3,
};

const isActive = (row) => row && (row.state === "working" || row.state === "waiting");
const isLive = (row) => row?.live && row.state !== "asleep" && row.state !== "ended";

function newSession(id) {
  return {
    id,
    done: false,
    gaveUp: false,
    pendingWake: null,
    nextAttemptAt: 0,
    failures: 0,
    failureNotified: false,
    inactiveSince: null,
    lastWakeAt: null,
    wakes: 0,
    streak: 0,
    progressed: false,
    lastCode: null,
  };
}

/** Consecutive wakes with no activity after them, counting the last one if it is still unanswered. */
function noActivityWakes(s) {
  return s.streak + (s.lastWakeAt !== null && !s.progressed ? 1 : 0);
}

export async function runGuard(deps) {
  const { cfg, home, hub, clock, notify, runStopWhen, guardPath } = deps;
  const timing = { ...DEFAULT_TIMING, ...deps.timing };
  const extra = deps.extraPrompt ?? "";
  const stallMs = cfg.stallMinutes * MINUTE;
  const log = (event, fields) => home.log(event, fields);

  const st = {
    startedAt: clock.now(),
    wakes: 0,
    sessions: new Map(cfg.sessions.map((id) => [id, newSession(id)])),
    lastGood: null,
    nextProbeAt: 0,
    exhausted: false,
    resetProbeAt: 0,
    manual: false,
    lastStopWhenAt: -Infinity,
    hubFailures: 0,
    hubNotified: false,
    lastGateWhy: null,
    verdict: null,
  };

  // ---- usage ------------------------------------------------------------------------------
  function applySample(raw, at) {
    const sample = normalizeSample(raw, at);
    st.lastGood = sample;
    home.writeJson("usage.json", rawOf(sample));
    const five = sample.five;
    if (five?.exhausted) {
      st.exhausted = true;
      const known = five.resetsAtMs !== null && five.resetsAtMs > at;
      st.resetProbeAt = known ? five.resetsAtMs + timing.graceMs : at + timing.probeRetryMs;
      log("limit_exhausted", { resets_at: five.resetsAtMs, probe_at: st.resetProbeAt });
    } else if (st.exhausted && five) {
      st.exhausted = false;
      log("limit_reset_confirmed");
      for (const s of st.sessions.values()) if (!s.done && !s.gaveUp) s.pendingWake = "limit_reset";
    }
    return sample;
  }

  async function refreshUsage() {
    const now = clock.now();
    if (st.lastGood === null && st.nextProbeAt === 0) {
      const cached = home.readJson("usage.json");
      if (
        cached &&
        typeof cached.sampled_at === "number" &&
        now - cached.sampled_at < timing.probeIntervalMs
      ) {
        applySample(cached, cached.sampled_at);
        st.nextProbeAt = cached.sampled_at + timing.probeIntervalMs;
        return;
      }
    }
    // Never probe while the limit is known to be exhausted and not yet reset.
    const due = st.exhausted ? now >= st.resetProbeAt : now >= st.nextProbeAt;
    if (!due) return;
    try {
      const raw = await deps.usageProbe();
      applySample(raw, clock.now());
      st.nextProbeAt = clock.now() + timing.probeIntervalMs;
    } catch (error) {
      log("usage_probe_failed", { error: String(error?.message ?? error).slice(0, 120) });
      st.nextProbeAt = clock.now() + timing.probeRetryMs;
      if (st.exhausted) st.resetProbeAt = clock.now() + timing.probeRetryMs;
    }
  }

  // ---- stop conditions ----------------------------------------------------------------------
  async function checkStops(force) {
    const now = clock.now();
    let stopWhenHit = null;
    if (
      (cfg.stopWhen?.length ?? 0) > 0 &&
      (force || now - st.lastStopWhenAt >= timing.stopWhenIntervalMs)
    ) {
      st.lastStopWhenAt = now;
      stopWhenHit = await runStopWhen();
    }
    return evaluateStops({
      nowMs: clock.now(),
      cfg,
      sample: st.lastGood,
      wakes: st.wakes,
      manual: st.manual,
      stopWhenHit,
    });
  }

  // ---- sessions -----------------------------------------------------------------------------
  function observe(s, row, now) {
    if (isActive(row)) {
      s.inactiveSince = null;
      s.pendingWake = null;
      if (s.lastWakeAt !== null) s.progressed = true;
      return;
    }
    s.inactiveSince ??= now;
    if (
      s.lastWakeAt !== null &&
      row?.lastActivityAt &&
      Date.parse(row.lastActivityAt) > s.lastWakeAt + timing.reactionMs
    ) {
      s.progressed = true;
    }
    if (!s.gaveUp && noActivityWakes(s) >= timing.maxFruitless) {
      s.gaveUp = true;
      s.pendingWake = null;
      log("session_given_up", { session: s.id, wakes: s.wakes });
      notify(
        `Session ${s.id.slice(0, 12)}: ${s.wakes} wakes without activity; the guard stopped waking it.`,
      );
      return;
    }
    if (!s.pendingWake && !s.gaveUp && now - s.inactiveSince >= stallMs * 2 ** noActivityWakes(s)) {
      s.pendingWake = "stalled";
    }
  }

  async function send(kind, s) {
    const text = wakeText({ reason: s.pendingWake, cfg, sessionId: s.id, guardPath, extra });
    if (kind === "continue") {
      return hub.command("sessions.continue", {
        sessionId: s.id,
        text,
        ...(cfg.permissionMode ? { permissionMode: cfg.permissionMode } : {}),
      });
    }
    return hub.command("sessions.sendMessage", { sessionId: s.id, text });
  }

  /** Returns a stop decision when a condition turned true just before the wake. */
  async function wake(s, row) {
    const stop = await checkStops(true);
    if (stop) return stop;
    let kind = isLive(row) ? "message" : "continue";
    let res = await send(kind, s);
    if (!res.ok && kind === "message" && res.code === "session_not_live") {
      kind = "continue";
      res = await send(kind, s);
    } else if (!res.ok && kind === "continue" && res.code === "session_live") {
      kind = "message";
      res = await send(kind, s);
    }
    const now = clock.now();
    if (res.ok) {
      if (s.lastWakeAt !== null) s.streak = s.progressed ? 0 : s.streak + 1;
      s.progressed = false;
      s.lastWakeAt = now;
      s.inactiveSince = now;
      s.wakes += 1;
      st.wakes += 1;
      s.failures = 0;
      s.failureNotified = false;
      s.lastCode = null;
      log("wake", { session: s.id, kind, reason: s.pendingWake, n: st.wakes });
      s.pendingWake = null;
      return null;
    }
    s.failures += 1;
    s.lastCode = res.code ?? `http_${res.status}`;
    s.nextAttemptAt = now + Math.min(30_000 * 2 ** (s.failures - 1), 10 * MINUTE);
    log("wake_failed", {
      session: s.id,
      kind,
      code: s.lastCode,
      status: res.status,
      tries: s.failures,
    });
    if (s.failures >= timing.failureNotifyAfter && !s.failureNotified) {
      s.failureNotified = true;
      notify(`The guard could not wake session ${s.id.slice(0, 12)} (${s.lastCode}).`);
    }
    return null;
  }

  // ---- finishing ----------------------------------------------------------------------------
  function persist(extraState = {}) {
    const sessions = {};
    for (const s of st.sessions.values()) sessions[s.id] = { ...s };
    home.writeJson("state.json", {
      pid: process.pid,
      startedAt: st.startedAt,
      updatedAt: clock.now(),
      wakes: st.wakes,
      exhausted: st.exhausted,
      resetProbeAt: st.exhausted ? st.resetProbeAt : null,
      verdict: st.verdict,
      sessions,
      ...extraState,
    });
  }

  async function finish(stop, { wrapUp = true } = {}) {
    log("stop", { code: stop.code, reason: stop.reason });
    home.writeJson("STOP", { at: clock.now(), code: stop.code, reason: stop.reason });
    st.verdict = { verdict: "STOP", ...stop };
    if (wrapUp) {
      const snap = await hub.snapshot();
      const rows = new Map((snap.ok ? snap.body.sessions : []).map((r) => [r.sessionId, r]));
      if (!snap.ok) log("wrap_up_skipped", { code: snap.code });
      for (const s of st.sessions.values()) {
        if (s.done || !isLive(rows.get(s.id))) continue;
        const res = await hub.command("sessions.sendMessage", {
          sessionId: s.id,
          text: wrapUpText({ reason: stop.reason }),
        });
        log(res.ok ? "wrap_up" : "wrap_up_failed", {
          session: s.id,
          code: res.ok ? undefined : res.code,
        });
      }
    }
    notify(`Guard stopped: ${stop.reason}`);
    deps.caffeinate?.release();
    persist({ stopped: stop });
    return stop;
  }

  // ---- the loop -----------------------------------------------------------------------------
  log("started", { sessions: cfg.sessions.length });
  for (;;) {
    for (const m of home.takeMarkers()) {
      if (m.kind === "stop") st.manual = true;
      else if (m.kind === "done" && st.sessions.has(m.sessionId)) {
        st.sessions.get(m.sessionId).done = true;
        log("session_done", { session: m.sessionId });
      } else if (m.kind === "add" && m.sessionId && !st.sessions.has(m.sessionId)) {
        st.sessions.set(m.sessionId, newSession(m.sessionId));
        log("session_added", { session: m.sessionId });
      }
    }
    if (st.manual) return finish(await checkStops(true));
    const open = [...st.sessions.values()].filter((s) => !s.done && !s.gaveUp);
    if (open.length === 0) {
      return finish(
        { code: "all_done", reason: "every session is done or given up" },
        { wrapUp: false },
      );
    }

    await refreshUsage();
    let stop = await checkStops(false);
    if (stop) return finish(stop);

    const snap = await hub.snapshot();
    if (!snap.ok) {
      if (snap.code === "device_unknown") {
        return finish(
          {
            code: "device_revoked",
            reason: "the guard's device was revoked in the hub; pair again",
          },
          { wrapUp: false },
        );
      }
      st.hubFailures += 1;
      log("hub_unavailable", { code: snap.code, n: st.hubFailures });
      if (st.hubFailures >= timing.hubNotifyAfter && !st.hubNotified) {
        st.hubNotified = true;
        notify("The guard cannot reach the hub; it keeps retrying.");
      }
    } else {
      if (st.hubFailures > 0) log("hub_back", { after: st.hubFailures });
      st.hubFailures = 0;
      st.hubNotified = false;
      const rows = new Map(snap.body.sessions.map((r) => [r.sessionId, r]));
      for (const s of open) observe(s, rows.get(s.id), clock.now());
      // An exhausted limit stays exhausted until a probe after the reset says otherwise.
      const gate = st.exhausted
        ? { ok: false, why: "limit_exhausted" }
        : usageAllowsWake({ sample: st.lastGood, nowMs: clock.now(), cfg });
      if (!gate.ok && gate.why !== st.lastGateWhy) log("wake_gated", { why: gate.why });
      st.lastGateWhy = gate.ok ? null : gate.why;
      if (gate.ok) {
        for (const s of open) {
          if (s.gaveUp || !s.pendingWake || clock.now() < s.nextAttemptAt) continue;
          stop = await wake(s, rows.get(s.id));
          if (stop) return finish(stop);
        }
      }
    }

    st.verdict = verdictOf({
      nowMs: clock.now(),
      cfg,
      sample: st.lastGood,
      wakes: st.wakes,
      manual: false,
      stopWhenHit: null,
    });
    persist();

    // Sleep until the next thing that needs attention.
    const t = clock.now();
    const wakeUps = [
      t + (st.exhausted && st.hubFailures === 0 ? timing.exhaustedSleepMs : timing.tickMs),
    ];
    if (st.hubFailures > 0)
      wakeUps.push(t + Math.min(timing.tickMs, 15_000 * 2 ** Math.min(st.hubFailures, 4)));
    if (cfg.until != null) wakeUps.push(cfg.until);
    wakeUps.push(st.exhausted ? st.resetProbeAt : st.nextProbeAt);
    for (const s of open) if (s.pendingWake) wakeUps.push(s.nextAttemptAt);
    const next = Math.min(...wakeUps.filter((w) => w > t));
    await clock.sleep(Math.max(1000, next - t));
  }
}
