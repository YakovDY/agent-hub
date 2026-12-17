/**
 * The store and Claude's rules as one object, the shape the roster tests were written for:
 * `apply` and Claude's own methods go to `ClaudeSessions`, everything else to the `Roster`.
 *
 * P4b-2a: every roster built here also runs the parity harness (`claude-shadow.ts`): Claude's
 * shadow batches feed a second plain `Roster`, and after each Claude call that emitted, both must
 * agree. Core-owned calls the proxy forwards (removal, seen marks, sweeps, counters) are mirrored
 * onto the shadow, since the core, not the plugin, owns them.
 */

import { ClaudeSessions, type ClaudeSessionsOptions } from "@agent-hub/provider-claude/sessions";
import type { Signal } from "@agent-hub/provider-claude/signals";
import { Roster, type RosterOptions } from "../../src/domain/roster.ts";
import { claudeShadow } from "./claude-shadow.ts";

/** `store` is the plain `Roster`: its `entry` sees every provider, the proxy's only Claude's. */
export type ClaudeRoster = Roster & ClaudeSessions & { readonly store: Roster };

/** `Roster` methods that change what the core owns about a Claude session: the shadow mirrors them. */
const MIRRORED = new Set([
  "remove",
  "removeAsleep",
  "markSeen",
  "setHubTitle",
  "restoreHubTitle",
  "restoreSeen",
  "restoreRemovedAt",
  "sweep",
  "sweepAsleep",
  "settingsChanged",
  "forgetProject",
  "setAttentionCounter",
  "setArtifactCounter",
  "setSubagentCounter",
]);

/** Record fields the core, not the plugin, owns: a direct write is mirrored onto the shadow. */
const CORE_OWNED = new Set(["removedAt", "hubTitle", "seenTurnEndAt"]);

export function claudeRoster(
  options: RosterOptions & Omit<ClaudeSessionsOptions, "roster" | "onShadowBatch">,
): ClaudeRoster {
  const roster = new Roster(options);
  const shadow = claudeShadow(roster, options);
  const claude = new ClaudeSessions({ ...options, roster, onShadowBatch: shadow.onBatch });
  const call = <T>(fn: () => T): T => {
    const result = fn();
    shadow.verify(roster);
    return result;
  };
  const apply = (signal: Signal | { kind: "sweep"; at: { wall: number; mono: number } }) => {
    if (signal.kind === "sweep") {
      shadow.roster.sweep(signal.at);
      return roster.sweep(signal.at);
    }
    return call(() => claude.apply(signal as Signal));
  };
  return new Proxy(roster, {
    get(_target, key) {
      if (key === "apply") return apply;
      if (key === "store") return roster;
      if (key === "load") {
        return (records: Parameters<ClaudeSessions["load"]>[0], ...rest: unknown[]) => {
          shadow.load(records, rest[0] as number);
          return call(() => (claude.load as (...args: unknown[]) => void)(records, ...rest));
        };
      }
      if (key === "entry") {
        // A test that writes a core-owned field straight onto the record stands for the user's
        // removal, title or seen mark (mirrored calls on the real path): mirror the write.
        return (sessionId: string) => {
          const entry = claude.entry(sessionId);
          if (!entry) return entry;
          return new Proxy(entry, {
            get(target, field) {
              if (field !== "record") return Reflect.get(target, field);
              return new Proxy(target.record, {
                set(record, name, value) {
                  if (typeof name === "string" && CORE_OWNED.has(name)) {
                    shadow.mirrorField(sessionId, name, value);
                  }
                  return Reflect.set(record, name, value);
                },
              });
            },
          });
        };
      }
      if (key === "setSettingsWire") {
        return (wire: Parameters<ClaudeSessions["setSettingsWire"]>[0]) => {
          shadow.setSettings((id, model, effort) => wire(id, model, effort));
          claude.setSettingsWire(wire);
        };
      }
      const inClaude = key in claude;
      const owner = inClaude ? claude : roster;
      const value = (owner as unknown as Record<string | symbol, unknown>)[key];
      if (typeof value !== "function") return value;
      if (inClaude) {
        return (...args: unknown[]) =>
          call(() => (value as (...a: unknown[]) => unknown).apply(owner, args));
      }
      if (typeof key === "string" && MIRRORED.has(key)) {
        return (...args: unknown[]) => {
          const mirror = (shadow.roster as unknown as Record<string, (...a: unknown[]) => unknown>)[
            key
          ];
          mirror?.apply(shadow.roster, args);
          return (value as (...a: unknown[]) => unknown).apply(owner, args);
        };
      }
      return value.bind(owner);
    },
  }) as unknown as ClaudeRoster;
}
