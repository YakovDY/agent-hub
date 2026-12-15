/** Shared helpers of the provider runtime tests: a log that records lines and a `until` poll. */
import type { ParsedReport } from "@agent-hub/contract/provider";
import type { Stamp } from "../../domain/clock.ts";
import type { Change, Roster } from "../../domain/roster.ts";
import type { Logger } from "../../log.ts";
import { adaptV1Report } from "./v1-adapter.ts";

/** A v1 report applied to a real roster the way the runtime does: through the adapter. */
export function applyV1Report(
  roster: Roster,
  provider: string,
  report: ParsedReport,
  at: Stamp,
): Change[] {
  const sessionId = `${provider}:${report.sessionId}`;
  const adapted = adaptV1Report(report);
  return adapted.ev === "session.upsert"
    ? roster.upsert(provider, sessionId, adapted.data as never, at)
    : roster.ended(provider, sessionId, adapted.data, at);
}

export interface Line {
  level: string;
  event: string;
  fields: Record<string, unknown>;
}

export function recordingLog(lines: Line[]): Logger {
  return {
    debug() {},
    info() {},
    warn: (event, fields) => lines.push({ level: "warn", event, fields: fields ?? {} }),
    error: (event, fields) => lines.push({ level: "error", event, fields: fields ?? {} }),
    stderrOnly() {},
  };
}

export async function until(what: string, ok: () => boolean, ms = 8000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Source of a raw v2 plugin module for worker and inline tests: `define()` is what
 * `defineProvider()` does (hello on connect, op and note dispatch, `ctx.emit`) without importing
 * the contract, so a temp-dir module needs no resolution. `manifest()` builds a valid manifest.
 */
export const V2_PRELUDE = `
const manifest = (id, extra = {}) => ({
  id, name: "Demo " + id, version: "0.1.0", api: 2, agent: { name: "demo" },
  capabilities: { sessions: true, models: {} }, texts: {}, ...extra,
});
class Err extends Error {
  constructor(code, details) { super(code); this.code = code; this.details = details; }
}
function define(def) {
  return {
    api: 2,
    connect(channel) {
      const ctx = { emit: (ev, data) => channel.send({ t: "event", ev, data }) };
      channel.onMessage((m) => {
        if (m.t === "note") {
          const h = (def.notes || {})[m.op];
          if (h) Promise.resolve().then(() => h(m.args, ctx)).catch(() => {});
          return;
        }
        const h = (def.ops || {})[m.op];
        if (!h) return channel.send({ t: "result", id: m.id, ok: false, code: "unknown_op" });
        Promise.resolve().then(() => h(m.args, ctx)).then(
          (value) => channel.send({ t: "result", id: m.id, ok: true, value }),
          (e) => channel.send({ t: "result", id: m.id, ok: false, code: e.code ?? "internal", ...(e.details ? { details: e.details } : {}) }),
        );
      });
      channel.send({ t: "hello", manifest: def.manifest });
    },
  };
}
`;
