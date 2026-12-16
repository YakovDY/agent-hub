/**
 * Claude Code behind the `AgentProvider` interface (FB-15). `main.ts` builds the parts in boot
 * order (the hook port is the second single-instance lock, hooks apply before the reconcile);
 * the provider only starts and stops them.
 */
import { type AgentProvider, CLAUDE_PROVIDER } from "@agent-hub/contract/provider";
import type { AgentsPoller } from "./agents-poller/poller.ts";
import type { AttentionDomain } from "./attention/domain.ts";
import type { HeldHooks } from "./hook-ingress/held.ts";
import type { HostLinks } from "./host-link/link.ts";
import type { HostWatcher } from "./host-link/watch.ts";
import type { ProcessProbe } from "./process-probe.ts";
import type { SwttchRegistry } from "./swttch/registry.ts";
import type { TitleRefresher } from "./transcript/titles.ts";
import type { WatchdogDomain } from "./watchdog/domain.ts";

export interface ClaudeParts {
  registry: SwttchRegistry;
  poller: AgentsPoller;
  probe: ProcessProbe;
  watchdog: WatchdogDomain;
  hostWatcher: HostWatcher;
  links: HostLinks;
  attention: AttentionDomain;
  held: HeldHooks;
  /** FB-5: the SDK title reader; optional so tests that build the provider need none. */
  titles?: TitleRefresher;
}

/** The Claude provider; both calls are synchronous. */
export type ClaudeProvider = AgentProvider & { start(): void; stop(): void };

/** Built by `main.ts` in boot order; it reports through `OwnSessions`, so `start` ignores `ctx`. */
export function claudeProvider(parts: ClaudeParts): ClaudeProvider {
  return {
    id: CLAUDE_PROVIDER,
    name: "Claude Code",
    start() {
      parts.registry.start();
      parts.poller.start();
      parts.probe.start();
      parts.watchdog.start();
      parts.hostWatcher.start();
      parts.titles?.start();
    },
    stop() {
      parts.titles?.stop();
      parts.poller.stop();
      parts.probe.stop();
      parts.registry.stop();
      parts.watchdog.stop();
      // The watcher stops first, then links close without signals; the hosts and their agents
      // keep running (AD-39).
      parts.hostWatcher.stop();
      parts.links.closeAll();
      // Every held hook gets 204 before any listener closes, so no shim lingers (AD-52).
      parts.attention.stop();
      parts.held.releaseAll();
    },
  };
}
