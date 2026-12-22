/**
 * The smallest provider plugin that works (docs/plugins, chapter 2). It shows one idle session in
 * your first active project. It can only be watched: no message, no launch, no conversation.
 */
import {
  defineProvider,
  type ProjectInfo,
  type ProviderContext,
} from "@agent-hub/contract/provider/v2";

function report(projects: ProjectInfo[], ctx: ProviderContext): void {
  const project = projects.find((candidate) => candidate.active);
  if (!project) return;
  ctx.emit("session.upsert", {
    sessionId: "hello-1",
    cwd: project.root,
    state: "idle",
    title: "Hello from my plugin",
  });
}

export default defineProvider({
  manifest: {
    id: "hello",
    name: "Hello Agent",
    version: "0.1.0",
    api: 2,
    agent: { name: "hello-agent" },
    capabilities: { sessions: true },
    texts: {},
  },
  notes: {
    // The first thing the hub sends: your projects, your options, your storage.
    welcome: ({ projects }, ctx) => report(projects, ctx),
    // The user added, changed or removed a project while the hub runs.
    "projects.set": ({ projects }, ctx) => report(projects, ctx),
  },
  ops: {
    // "Are you ready?" An empty object means yes.
    start: () => ({}),
  },
});
