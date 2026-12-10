/**
 * Skeleton of a provider plugin (FB-15, see `docs/providers.md`). Copy this file outside any
 * client project, replace `readSessions`, and name the copy by absolute path in `config.json`
 * under `providers`. It runs in a worker thread with the user's rights; it only reports.
 * Type-checked by the core's `tsc`, not tested.
 */
import type { AgentProvider, ProviderContext } from "@agent-hub/contract/provider";

/** What the plugin knows about one session of its agent. */
interface Seen {
  id: string;
  cwd: string;
  state: "working" | "waiting" | "idle";
  title?: string;
  pid?: number;
}

/** Replace with a read of your agent's own session list. Return only sessions that are open. */
async function readSessions(): Promise<Seen[]> {
  return [];
}

const POLL_MS = 5000;
let timer: NodeJS.Timeout | undefined;
let stopped = false;
let known = new Set<string>();

async function tick(ctx: ProviderContext): Promise<void> {
  const now = new Set<string>();
  for (const seen of await readSessions()) {
    now.add(seen.id);
    // A full picture on every tick; the core ignores a report that changed nothing.
    ctx.report({
      type: "session",
      sessionId: seen.id,
      cwd: seen.cwd,
      state: seen.state,
      title: seen.title ?? null,
      pid: seen.pid ?? null,
    });
  }
  // A session that vanished is over.
  for (const id of known) if (!now.has(id)) ctx.report({ type: "ended", sessionId: id });
  known = now;
}

const provider: AgentProvider = {
  id: "skeleton",
  name: "Skeleton agent",
  start(ctx) {
    // The next tick is scheduled only after the previous one finished, so ticks never overlap.
    const loop = async (): Promise<void> => {
      await tick(ctx).catch(() => undefined);
      if (!stopped) timer = setTimeout(() => void loop(), POLL_MS);
    };
    void loop();
  },
  stop() {
    stopped = true;
    clearTimeout(timer);
  },
};

export default provider;
