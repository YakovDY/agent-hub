// The guard's main loop. Everything it touches is injected, so tests drive it with a fake clock,
// a fake hub and a fake usage source. Time is read from `clock.now()` on every step (wall clock),
// so a Mac that slept simply finds the time later and acts on it.

import { wakeText, wrapUpText } from "./messages.mjs";
import {
  evaluateStops,
  maxWakesReached,
  UNKNOWN_USAGE_MAX_MS,
  usageAllowsWake,
  verdictOf,
} from "./policy.mjs";
import { normalizeSample, rawOf } from "./usage.mjs";
import { formatLocal, MINUTE } from "./util.mjs";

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
  /** A session waiting for the user this long is reported once per wait. */
  waitingNotifyMs: 15 * MINUTE,
  /** Background work with no change at all for this long no longer excuses a stalled session. */
  backgroundMaxMs: 60 * MINUTE,
  /** Without a deadline, every open session given up for this long ends the run. */
  allGaveUpMs: 6 * 60 * MINUTE,
  /** A pending reset wake that met a busy session is retried after this. */
  busyRetryMs: 60_000,
  iterationNotifyAfter: 3,
};

/** Codes that mean the session is busy or already working: the wake is not needed, not failed. */
const BUSY_CODES = new Set(["channel_busy", "session_not_working"]);

const isActive = (row) => row && (row.state === "working" || row.state === "waiting");
/**
 * Background work of an idle session: a task or monitor, or a background subagent (which shows
 * only in `subagentCounts`; `flagged` ones are stuck and do not count). Excuses a stall for at
 * most `backgroundMaxMs` unless a subagent is healthy (running, not silent, not flagged).
 */
const subagentsOf = (row) => {
  const c = row?.subagentCounts;
  const running = Math.max(0, (c?.running ?? 0) - (c?.flagged ?? 0));
  return { running, healthy: Math.max(0, running - (c?.silent ?? 0)) };
};
const hasBackgroundWork = (row) =>
  row?.activity?.kind === "waiting_background" ||
  (row?.backgroundTasks?.length ?? 0) > 0 ||
  subagentsOf(row).running > 0;
/** What changes while background work makes progress; the core moves none of it for a quiet subagent. */
const backgroundSignature = (row) =>
  JSON.stringify([
    row?.lastActivityAt,
    (row?.backgroundTasks ?? []).map((t) => t.id),
    row?.subagentCounts,
  ]);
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
    waitingSince: null,
    waitNotified: false,
    bgSig: null,
    bgChangedAt: null,
  };
}

/** Consecutive wakes with no activity after them, counting the last one if it is still unanswered. */
function noActivityWakes(s, now, reactionMs) {
  // The last wake counts as unanswered only after the reaction window has passed.
  const unanswered = s.lastWakeAt !== null && !s.progressed && now - s.lastWakeAt >= reactionMs;
  return s.streak + (unanswered ? 1 : 0);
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
    /** When the exhausted window resets (first seen, or the last good sample's new future reset). */
    resetDueAt: 0,
    /** The last sample that could decide the wake gate (five-hour, and weekly when a cap is set). */
    decisiveAt: null,
    capLogged: false,
    allGaveUpSince: null,
    iterFailures: 0,
    iterNotified: false,
    manual: false,
    unknownNotified: false,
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
    const { five, week } = sample;
    if (five && (cfg.weeklyCap == null || week)) st.decisiveAt = at;
    const blocked = [five, week].filter((w) => w?.exhausted);
    if (blocked.length > 0) {
      const wasExhausted = st.exhausted;
      st.exhausted = true;
      const known = blocked.every((w) => w.resetsAtMs !== null && w.resetsAtMs > at);
      // The due time moves only for a good sample with a new future reset: a failing probe or a
      // sample without a usable reset must not push the 30-minute notice away.
      if (known) st.resetDueAt = Math.max(...blocked.map((w) => w.resetsAtMs));
      else if (!wasExhausted) st.resetDueAt = at + timing.probeRetryMs;
      st.resetProbeAt = known
        ? Math.max(...blocked.map((w) => w.resetsAtMs)) + timing.graceMs
        : at + timing.probeRetryMs;
      log("limit_exhausted", {
        five: Boolean(five?.exhausted),
        week: Boolean(week?.exhausted),
        probe_at: st.resetProbeAt,
      });
    } else if (st.exhausted && five) {
      st.exhausted = false;
      log("limit_reset_confirmed");
      // Every reset re-arms every session, one that was given up on included.
      for (const s of st.sessions.values()) {
        if (s.done) continue;
        s.gaveUp = false;
        s.streak = 0;
        s.progressed = true;
        s.pendingWake = "limit_reset";
      }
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

  /** Notify once when usage has been unknown for 30 minutes, and once when it is readable again. */
  function watchUnknownUsage() {
    const now = clock.now();
    const since = st.exhausted ? st.resetDueAt : (st.decisiveAt ?? st.startedAt);
    const unknown = now - since > UNKNOWN_USAGE_MAX_MS;
    if (unknown && !st.unknownNotified) {
      st.unknownNotified = true;
      log("usage_unknown_30m");
      notify(
        "The guard cannot read usage (probe failing for 30 minutes); it will not wake sessions until it can.",
      );
    } else if (!unknown && st.unknownNotified) {
      st.unknownNotified = false;
      log("usage_known_again");
      notify("The guard can read usage again.");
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
    // A session waiting for the user: report it once per wait.
    if (row?.state === "waiting") {
      s.waitingSince ??= now;
      if (!s.waitNotified && now - s.waitingSince >= timing.waitingNotifyMs) {
        s.waitNotified = true;
        log("session_waiting_long", { session: s.id });
        notify(`Session ${s.id.slice(0, 12)} has been waiting for you for over 15 minutes.`);
      }
    } else {
      s.waitingSince = null;
      s.waitNotified = false;
    }
    const reacted = () => {
      if (s.lastWakeAt === null) return;
      s.progressed = true;
    };
    if (isActive(row)) {
      s.inactiveSince = null;
      s.pendingWake = null;
      reacted();
      return;
    }
    // Idle only because of its own background work: working, as far as stalls go. A reset wake
    // stays pending (the background work may be stuck on the limit too).
    if (hasBackgroundWork(row)) {
      const sig = backgroundSignature(row);
      if (sig !== s.bgSig) {
        s.bgSig = sig;
        s.bgChangedAt = now;
      }
      // Unchanged for an hour and no healthy subagent: stuck (a dev server, a `tail -f`).
      const stuck = subagentsOf(row).healthy === 0 && now - s.bgChangedAt >= timing.backgroundMaxMs;
      if (!stuck) {
        s.inactiveSince = null;
        if (s.pendingWake === "stalled") s.pendingWake = null;
        reacted();
        return;
      }
    } else {
      s.bgSig = null;
      s.bgChangedAt = null;
    }
    s.inactiveSince ??= now;
    // Any later turn end or activity past the reaction window is a reaction to the wake.
    if (s.lastWakeAt !== null) {
      const later = (t) => t && Date.parse(t) > s.lastWakeAt + timing.reactionMs;
      if (later(row?.lastActivityAt) || later(row?.unseenTurnEndAt)) s.progressed = true;
    }
    const unanswered = noActivityWakes(s, now, timing.reactionMs);
    if (!s.gaveUp && unanswered >= timing.maxFruitless) {
      // Give-up only silences stall wakes; the next limit reset arms the session again.
      s.gaveUp = true;
      if (s.pendingWake === "stalled") s.pendingWake = null;
      log("session_given_up", { session: s.id, wakes: s.wakes });
      notify(
        `Session ${s.id.slice(0, 12)}: ${s.wakes} wakes without activity; no more stall wakes until the next limit reset.`,
      );
    }
    if (!s.pendingWake && !s.gaveUp && now - s.inactiveSince >= stallMs * 2 ** unanswered) {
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
    if (BUSY_CODES.has(res.code)) {
      // Busy or already working: the session needs no wake right now.
      log("wake_not_needed", { session: s.id, code: res.code });
      // A limit-reset wake stays pending (the session may only look busy); `observe` clears it
      // once the session is really active.
      if (s.pendingWake === "limit_reset") s.nextAttemptAt = now + timing.busyRetryMs;
      else {
        s.pendingWake = null;
        s.inactiveSince = now; // the next stall check starts from here
      }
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

  /** No open session is active, has background work, or is inside its reaction window. */
  function quiet(open, rows) {
    const now = clock.now();
    return open.every((s) => {
      const row = rows.get(s.id);
      const inWindow = s.lastWakeAt !== null && now - s.lastWakeAt < timing.reactionMs;
      return !isActive(row) && !hasBackgroundWork(row) && !inWindow;
    });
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
      try {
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
      } catch (error) {
        log("wrap_up_error", { error: String(error?.message ?? error).slice(0, 120) });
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
    // Not a stop of the run: no STOP file and no wrap-up, the state dir may have a new owner.
    if (deps.ownsLock?.() === false) {
      notify("The guard lost its lock and is stopping, so that two guards never run at once.");
      return { code: "lock_lost", reason: "the lock file is gone or belongs to another guard" };
    }
    try {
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
      // A manual stop skips the `--stop-when` commands: it is already decided.
      if (st.manual) return finish({ code: "manual", reason: "stop requested by the user" });
      const open = [...st.sessions.values()].filter((s) => !s.done);
      if (open.length === 0) {
        return finish({ code: "all_done", reason: "every session is done" }, { wrapUp: false });
      }

      await refreshUsage();
      watchUnknownUsage();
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
          let capBlocked = false;
          for (const s of open) {
            if (s.gaveUp || !s.pendingWake || clock.now() < s.nextAttemptAt) continue;
            if (maxWakesReached(cfg, st.wakes)) {
              // The cap blocks wake N+1; sessions still busy are left to finish first.
              capBlocked = true;
              if (!st.capLogged) {
                st.capLogged = true;
                log("max_wakes_reached", { wakes: st.wakes });
              }
              continue;
            }
            stop = await wake(s, rows.get(s.id));
            if (stop) return finish(stop);
          }
          if (capBlocked && quiet(open, rows)) {
            return finish({
              code: "max_wakes",
              reason: `${st.wakes} wakes done (limit ${cfg.maxWakes}) and another is due`,
            });
          }
        }
      }

      // Every open session given up for hours. With a deadline the run goes on to it: the next
      // limit reset arms the sessions again.
      if (cfg.until == null && open.every((s) => s.gaveUp)) {
        st.allGaveUpSince ??= clock.now();
        if (clock.now() - st.allGaveUpSince >= timing.allGaveUpMs) {
          notify("Every guarded session was given up for 6 hours; the guard is stopping.");
          return finish({
            code: "all_given_up",
            reason: "every open session has been given up for 6 hours",
          });
        }
      } else {
        st.allGaveUpSince = null;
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
      if (st.allGaveUpSince !== null) wakeUps.push(st.allGaveUpSince + timing.allGaveUpMs);
      const next = Math.min(...wakeUps.filter((w) => w > t));
      st.iterFailures = 0;
      st.iterNotified = false;
      await clock.sleep(Math.max(1000, next - t));
    } catch (error) {
      // One bad iteration (a cut-off answer, a full disk) must not end the guard, and a fault
      // that repeats must not hide the deadline.
      st.iterFailures += 1;
      log("iteration_failed", {
        n: st.iterFailures,
        error: String(error?.stack ?? error).slice(0, 300),
      });
      if (st.iterFailures >= timing.iterationNotifyAfter && !st.iterNotified) {
        st.iterNotified = true;
        notify(
          "The guard keeps failing inside its loop; see its log. It still enforces the deadline.",
        );
      }
      if (cfg.until != null && clock.now() >= cfg.until) {
        try {
          return await finish({
            code: "deadline",
            reason: `deadline ${formatLocal(cfg.until)} reached`,
          });
        } catch {
          return { code: "deadline", reason: "deadline reached" };
        }
      }
      // A real timer that control markers do not cut short, so a bad marker cannot make it spin.
      await clock.sleep(timing.tickMs, { fixed: true });
    }
  }
}
