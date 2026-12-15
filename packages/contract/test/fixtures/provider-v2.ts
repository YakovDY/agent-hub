import type { Manifest } from "../../src/provider/v2.ts";
import type { SessionContext, UsageSnapshot } from "../../src/v1/providers.ts";

const T = "2026-12-15T10:00:00.000Z";

/** A Claude-like manifest: most capabilities, four project markers, a few texts. */
export const fullManifest: Manifest = {
  id: "claude",
  name: "Claude Code",
  version: "1.0.0",
  api: 2,
  agent: { name: "claude", supported: ">=2.1.0" },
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
    usage: true,
    context: { categories: true },
    activity: { toolErrors: true, background: true },
    diagnose: true,
  },
  texts: {
    "option.permissions": { en: "Permissions", uk: "Дозволи" },
    "answer_at.phpstorm": { en: "Answer in PhpStorm" },
  },
  projectMarkers: [".claude", "CLAUDE.md", "CLAUDE.local.md", ".mcp.json"],
};

export const minimalManifest: Manifest = {
  id: "demo",
  name: "Demo",
  version: "0.1.0",
  api: 2,
  agent: { name: "demo" },
  capabilities: { sessions: true },
  texts: {},
};

/** Two usage windows; the tightest has 9% left. */
export const usageSnapshot: UsageSnapshot = {
  indicator: { valuePct: 9, label: "9%", tone: "critical" },
  panel: {
    title: "Account and usage",
    sections: [
      { title: "Account", rows: [{ kind: "text", label: "Plan", value: "Max" }] },
      {
        title: "Limits",
        rows: [
          {
            kind: "bar",
            label: "5 hours",
            usedPct: 91,
            valueText: "91%",
            resetsAt: T,
            tone: "critical",
          },
          { kind: "bar", label: "7 days", usedPct: 40 },
          { kind: "note", text: "Resets on a rolling window." },
        ],
      },
    ],
  },
  fetchedAt: T,
  refreshable: true,
};

export const sessionContext: SessionContext = {
  usedTokens: 42_100,
  limitTokens: 200_000,
  pct: 21,
  approximate: false,
  at: T,
};
