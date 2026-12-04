/**
 * The store and Claude's rules as one object, the shape the roster tests were written for:
 * `apply` and Claude's own methods go to `ClaudeSessions`, everything else to the `Roster`.
 */

import { Roster, type RosterOptions } from "../../src/domain/roster.ts";
import { ClaudeSessions, type ClaudeSessionsOptions } from "../../src/providers/claude/sessions.ts";
import type { Signal } from "../../src/providers/claude/signals.ts";

/** `store` is the plain `Roster`: its `entry` sees every provider, the proxy's only Claude's. */
export type ClaudeRoster = Roster & ClaudeSessions & { readonly store: Roster };

export function claudeRoster(
  options: RosterOptions & Omit<ClaudeSessionsOptions, "roster">,
): ClaudeRoster {
  const roster = new Roster(options);
  const claude = new ClaudeSessions({ ...options, roster });
  const apply = (signal: Signal | { kind: "sweep"; at: { wall: number; mono: number } }) =>
    signal.kind === "sweep" ? roster.sweep(signal.at) : claude.apply(signal as Signal);
  return new Proxy(roster, {
    get(_target, key) {
      if (key === "apply") return apply;
      if (key === "store") return roster;
      const owner = key in claude ? claude : roster;
      const value = (owner as unknown as Record<string | symbol, unknown>)[key];
      return typeof value === "function" ? value.bind(owner) : value;
    },
  }) as unknown as ClaudeRoster;
}
