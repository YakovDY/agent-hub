/**
 * Which real-`claude` suites a change can break (FB-35). Pure: changed repo-relative paths in, a
 * plan out. `e2e/src/select.ts` (`npm run e2e:changed`) feeds it a git range and runs the plan;
 * the same table is documented in `docs/environment.md`.
 *
 * The rules are conservative in one direction only: a path no rule knows, and every shared
 * building block (contract, core wiring, store, harness), selects the whole set. Web, docs,
 * art, spikes and unit-test files select nothing.
 */
import { GATE_GROUPS, type GateGroup } from "./gate/groups.ts";

/** Every vitest e2e file, by name without `.e2e.test.ts`. */
export const E2E_FILES = [
  "attention",
  "commands-listing",
  "continue-in-hub",
  "continue",
  "conversation",
  "held-hook",
  "history",
  "hooks",
  "interface",
  "launch",
  "machines",
  "machines-control",
  "machines-files",
  "machines-gateway",
  "machines-old",
  "machines-open",
  "metrics",
  "outlive",
  "permission-mode",
  "providers",
  "providers-mixed",
  "push",
  "question",
  "recovery",
  "remote",
  "restart-attention",
  "roster",
  "share",
  "signed-out",
  "subagents",
  "suggestion",
  "swttch-holder",
  "swttch",
  "tty-hold",
  "uploads",
  "watchdog",
] as const;
export type E2eFile = (typeof E2E_FILES)[number];

export interface Selection {
  gate: GateGroup[];
  files: E2eFile[];
}

export interface Rule {
  name: string;
  /** Tested against the repo-relative path with `/` separators. */
  match: RegExp;
  gate: readonly GateGroup[];
  files: readonly E2eFile[];
}

const NONE: Rule["gate"] = [];
const CORE = "packages/core/src/";
const CLAUDE = "packages/provider-claude/src/";

/** First match wins; order matters (specific before general). */
export const RULES: readonly Rule[] = [
  // FB-106: the example interface and the library it is built on. Their e2e and `interface:smoke`
  // start no real `claude`.
  {
    name: "client library and example interface",
    match:
      /^(examples\/interface-minimal\/(?!.*\.md$)|packages\/client\/(src|scripts)\/(?!.*\.test\.ts$))/,
    gate: NONE,
    files: ["interface"],
  },
  // Nothing a real `claude` can notice.
  {
    name: "unit tests only",
    match: /(?<!\.e2e)\.test\.tsx?$|^packages\/[^/]+\/test\/|\.snap$|\/fixtures\//,
    gate: NONE,
    files: [],
  },
  {
    name: "web client and its library, docs, art, spikes, planning, tooling",
    match:
      /^(packages\/(web|client)\/|docs\/|spikes\/|_bmad|\.claude\/|\.github\/|scripts\/|skills-lock\.json$|biome\.json$|[^/]+\.md$|packages\/cli\/|e2e\/src\/memory\/)/,
    gate: NONE,
    files: [],
  },
  // The tutorial plugin is loaded by no e2e suite: its own tests and `typecheck` cover it. Prose
  // about an example or a package is read by nothing that runs.
  {
    name: "tutorial plugin and READMEs",
    match: /^examples\/provider-tutorial\/|(^|\/)README\.md$/,
    gate: NONE,
    files: [],
  },
  // FB-49 P10: Claude's setup module runs only inside the CLI (install, uninstall, doctor); the
  // core never loads it and no real `claude` session notices a change there.
  {
    name: "provider setup modules (CLI only)",
    match: /^packages\/provider-claude\/src\/setup(\/|\.ts$)/,
    gate: NONE,
    files: [],
  },
  // FB-62 uploads: store, routes, delivery into sessions, the attachment block in the reader.
  {
    name: "uploads and attachments",
    match: new RegExp(
      `^(${CORE}(domain/(uploads|upload-files|attachments)|api/upload-routes|store/uploads)|${CLAUDE}transcript/attachments)`,
    ),
    gate: ["E02"],
    files: ["uploads", "conversation", "launch", "providers", "providers-mixed"],
  },
  // FB-97: the folder browser reads folder names only; no session, no `claude` involved.
  {
    name: "folder browser",
    match: new RegExp(`^${CORE}(domain/folders[^/]*|api/folders-route)\\.ts$`),
    gate: NONE,
    files: [],
  },
  // FB-64: the hub's own update (service, routes, the database-copy probe); no session, no `claude`.
  {
    name: "hub update",
    match: new RegExp(`^${CORE}(domain/updates/|api/updates-routes\\.ts$|check-store\\.ts$)`),
    gate: NONE,
    files: [],
  },
  // FB-83: another hub's link, the machines and their projects; no real `claude`.
  {
    name: "machines and the link to another hub",
    match: new RegExp(
      `^(packages/provider-remote-core/|${CORE}(domain/(machines[^/]*|machine-[^/]*|foreign-[^/]*|owners)|api/(machines-routes|depth|core-files|gateway/[^/]*))\\.ts$)`,
    ),
    gate: NONE,
    files: [
      "machines",
      "machines-control",
      "machines-files",
      "machines-gateway",
      "machines-open",
      "providers",
    ],
  },
  // FB-95: the sign-in state, the folder-trust answer and what reads them.
  {
    name: "sign-in state and folder trust",
    match: new RegExp(`^(${CLAUDE}(account|folder-trust)\\.ts|${CORE}providers/launch)`),
    gate: NONE,
    files: ["signed-out"],
  },
  // Hooks and ingress.
  {
    name: "hooks and ingress",
    match: new RegExp(
      `^(packages/hook-shim/|${CLAUDE}hook-ingress/|e2e/src/support/hook-settings\\.ts$)`,
    ),
    gate: ["E01", "E03"],
    files: [
      "hooks",
      "held-hook",
      "attention",
      "question",
      "restart-attention",
      "recovery",
      "metrics",
      "subagents",
      "tty-hold",
      "signed-out",
    ],
  },
  // Approvals, questions, attention.
  {
    name: "attention and approvals",
    match: new RegExp(
      `^(${CLAUDE}attention/|${CLAUDE}control/approval-responder|${CORE}api/attention-|${CORE}store/attention)`,
    ),
    gate: ["E03"],
    files: [
      "attention",
      "held-hook",
      "question",
      "restart-attention",
      "tty-hold",
      "providers",
      "providers-mixed",
    ],
  },
  // Subagent watchdog.
  {
    name: "subagent watchdog",
    match: new RegExp(`^(${CLAUDE}watchdog/|${CORE}domain/watchdog/|${CORE}api/watchdog-)`),
    gate: ["E04"],
    // FB-49 P12: `domain/watchdog/` also watches the subagents of other plugins.
    files: ["watchdog", "subagents", "providers", "providers-mixed"],
  },
  // FB-49 P12: the consumer of every plugin's attention, subagent and turn events, the turn
  // ledger and the control gateway also serve Claude's messages, launches and interrupts, so
  // they keep selecting the whole set (as when they were unmapped), providers included.
  {
    name: "plugin events, turn ledger and control gateway",
    match: new RegExp(`^${CORE}(domain/plugin-turns|providers/plugin-events|api/steer-control)`),
    gate: GATE_GROUPS,
    files: E2E_FILES,
  },
  // FB-49 provider plugins: the runtime, the gateway, the worker entry, the v2 contract and the
  // reference plugin. The providers e2e starts no real `claude`; providers-mixed does (Claude and
  // the reference plugin side by side, FB-49 P12-P14 mixed paths).
  {
    name: "provider runtime, v2 contract and reference plugin",
    match: new RegExp(
      `^(${CORE}providers/(runtime/(markers|v1-adapter)|gateway|usage|plugin-worker)|${CORE}api/(usage-routes|session-context-route)|${CLAUDE}(usage|context)/|packages/contract/src/provider/|examples/provider-reference/|e2e/src/providers\\.e2e)`,
    ),
    gate: NONE,
    files: ["providers", "providers-mixed", "signed-out"],
  },
  // The generic attention domain: plugins feed it, the attention suites notice it.
  {
    name: "generic attention domain",
    match: new RegExp(`^${CORE}domain/attention`),
    gate: ["E03"],
    files: [
      "providers",
      "providers-mixed",
      "attention",
      "held-hook",
      "question",
      "restart-attention",
      "tty-hold",
    ],
  },
  // Session host, launch, continue, messaging, Swttch.
  {
    name: "session host and control",
    match: new RegExp(
      `^(packages/session-host/|${CLAUDE}host-link/|${CLAUDE}control/|${CLAUDE}swttch/|${CORE}api/(session|steer)-commands)`,
    ),
    gate: ["E02"],
    files: [
      "launch",
      "continue",
      "continue-in-hub",
      "outlive",
      "permission-mode",
      "suggestion",
      "conversation",
      "swttch",
      "swttch-holder",
      "attention",
      "uploads",
      "signed-out",
    ],
  },
  // Conversation and history reading.
  {
    name: "conversation and history reading",
    match: new RegExp(
      `^(${CLAUDE}(transcript/|conversation|read-ops)|${CORE}domain/(conversation|history|transcript)|${CORE}api/(conversation|history)-)`,
    ),
    gate: ["E02"],
    // providers-mixed lists Claude's history beside a plugin's.
    files: ["conversation", "history", "subagents", "providers-mixed"],
  },
  // Roster reducer, sessions, polling.
  {
    name: "roster reducer and sessions",
    match: new RegExp(
      `^(${CLAUDE}(roster|sessions|sink|signals|process-probe|agents-poller/|index)|${CORE}domain/(roster|membership|projects|activity)|${CORE}api/(snapshot-route|census))`,
    ),
    gate: ["E01", "E04"],
    files: ["roster", "history", "recovery", "metrics", "swttch", "providers-mixed", "signed-out"],
  },
  // Skill and command listing.
  {
    name: "command listing",
    match: new RegExp(`^${CLAUDE}commands/`),
    gate: NONE,
    files: ["commands-listing"],
  },
  // Artifacts and sharing.
  {
    name: "artifacts and sharing",
    match: new RegExp(
      `^(packages/mcp-share/|${CORE}api/artifact-routes|${CORE}domain/artifacts|${CORE}store/artifacts)`,
    ),
    gate: NONE,
    files: ["share"],
  },
  // Remote access, pairing, push.
  {
    name: "remote access, auth and push",
    match: new RegExp(
      `^(${CORE}api/(access|auth|depth|devices-routes|pair-requests-routes|remote-routes|request-auth|host-guard|push)|${CORE}remote-access|${CORE}store/(devices|remote-port)|e2e/src/support/(tls-proxy|fake-push))`,
    ),
    gate: ["E06"],
    files: ["remote", "push", "signed-out"],
  },
  // Metrics.
  {
    name: "metrics",
    match: new RegExp(`^(${CORE}domain/metrics/|${CORE}api/metrics-route)`),
    gate: NONE,
    files: ["metrics"],
  },
  // A gate runner or a single e2e file changed: just that one.
  ...E2E_FILES.map(
    (file): Rule => ({
      name: `e2e test ${file}`,
      match: new RegExp(`^e2e/src/${file}\\.e2e\\.test\\.ts$`),
      gate: NONE,
      files: [file],
    }),
  ),
  ...(["02", "03", "04", "06"] as const).map(
    (n): Rule => ({
      name: `gate runner E${n}`,
      match: new RegExp(`^e2e/src/run-e${n}\\.ts$`),
      gate: [`E${n}` as GateGroup],
      files: [],
    }),
  ),
  {
    name: "gate runner E01",
    match: /^e2e\/src\/(run\.ts|gate\/)/,
    gate: ["E01"],
    files: [],
  },
];

/** Paths that select everything: shared wiring and the harness itself. */
export const EVERYTHING = "shared building block or unmapped path";

export interface Plan extends Selection {
  /** `path -> rule name` for the report; `EVERYTHING` for the conservative fallback. */
  reasons: { path: string; rule: string }[];
  all: boolean;
}

/** Maps repo-relative changed paths to the suites that can be affected. */
export function planFor(paths: readonly string[]): Plan {
  const gate = new Set<GateGroup>();
  const files = new Set<E2eFile>();
  const reasons: Plan["reasons"] = [];
  let all = false;
  for (const raw of paths) {
    const path = raw.replaceAll("\\", "/");
    const rule = RULES.find((r) => r.match.test(path));
    if (!rule) {
      all = true;
      reasons.push({ path, rule: EVERYTHING });
      continue;
    }
    reasons.push({ path, rule: rule.name });
    for (const group of rule.gate) gate.add(group);
    for (const file of rule.files) files.add(file);
  }
  if (all) {
    return { gate: [...GATE_GROUPS], files: [...E2E_FILES], reasons, all };
  }
  return {
    gate: GATE_GROUPS.filter((group) => gate.has(group)),
    files: E2E_FILES.filter((file) => files.has(file)),
    reasons,
    all,
  };
}
