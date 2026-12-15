/**
 * FB-49 P2: the built-in Claude provider as the runtime lists it (`Snapshot.providers`,
 * `GET /admin/v1/providers`). Claude is still wired by hand, so this is a static entry with no
 * transport; P4 replaces it with the plugin's own manifest and this file goes away.
 */
import type { ProviderInfo } from "@agent-hub/contract";

export function claudeInfo(coreVersion: string): ProviderInfo {
  return {
    id: "claude",
    name: "Claude Code",
    version: coreVersion,
    state: "on",
    capabilities: {
      sessions: true,
      subagents: { watchdog: { signs: ["event", "output", "cpu"] } },
      conversation: { outline: true, subagentTraces: true, live: true },
      history: true,
      launch: true,
      continue: true,
      message: true,
      interrupt: true,
      stop: true,
      takeOver: true,
      attention: { permission: true, question: true },
      commands: true,
      models: { effort: true, switchRunning: true },
      uploads: { images: true, files: true },
      artifacts: true,
      activity: { toolErrors: true, background: true },
    },
    texts: {},
    notices: [],
  };
}
