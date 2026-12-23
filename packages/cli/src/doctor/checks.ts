/**
 * The doctor checks the CLI itself owns (story 1.11, AD-35; FB-49 P10): the service install
 * facts (LaunchAgent, node path, `/api/meta`), push delivery and the skipped placeholders. Every
 * check about a plugin's own signals and install lives in the plugin's setup module
 * (`<package>/setup`, `diagnose`).
 */
import {
  checkInterfaceFolder,
  type InterfaceGuards,
  parseInterfaceDir,
} from "@agent-hub/platform/interface-folder";
import type { ServiceKind } from "@agent-hub/platform/service";
import { type Check, checkFrom } from "./report.ts";

/** Titles of the checks the CLI owns, by id. */
export const TITLES = {
  "push.delivery": "Push subscriptions deliver",
  "install.launchagent": "LaunchAgent is loaded",
  "install.node": "Plist node path exists",
  "install.meta": "/api/meta answers",
  "install.acl": "State dir and secret files are private to the user",
  "interface.folder": "Your own interface folder is usable",
  "remote.tailscale": "Tailscale CLI and state",
  "remote.serve": "Tailscale serve maps only the API port",
  "remote.funnel": "Tailscale Funnel is off",
  "remote.origin": "remoteOrigin matches the tailnet name",
  "remote.name": "Machine name carries no project name",
  "remote.listen": "Core listens on loopback only",
} as const;

/**
 * `push.delivery` (E06 story 3): warns when a push subscription has failed for a day; counts
 * only (`health.push` of the admin status), never an endpoint. A core that reports none passes.
 */
export function pushDeliveryCheck(health: unknown): Check {
  const title = TITLES["push.delivery"];
  const push = (health as { push?: unknown } | null | undefined)?.push as
    | { enabled?: unknown; subscriptions?: unknown; failingForDay?: unknown }
    | undefined;
  if (push === undefined || typeof push.subscriptions !== "number") {
    return checkFrom("push.delivery", title, { passes: ["no push subscriptions reported"] });
  }
  const failing = typeof push.failingForDay === "number" ? push.failingForDay : 0;
  return checkFrom("push.delivery", title, {
    warns:
      failing > 0
        ? [`${failing} push subscription(s) have failed for a day; turn Alerts off and on again`]
        : [],
    passes: [
      push.enabled === false
        ? "push is turned off in config.json"
        : `${push.subscriptions} push subscription(s), none failing for a day`,
    ],
  });
}

/**
 * `interface.folder` (FB-106): only when `interfaceDir` is written in `config.json`, so other
 * reports stay as they are. A problem is a warning (the standard interface is shown); no path.
 */
export function interfaceChecks(
  raw: unknown,
  guards: InterfaceGuards,
  env: NodeJS.ProcessEnv,
): Check[] {
  if (raw === undefined || raw === null) return [];
  const value = parseInterfaceDir(raw, { env });
  const check = value.dir === null ? null : checkInterfaceFolder(value.dir, guards);
  const problem = value.problem ?? (check?.ok === false ? check.problem : null);
  return [
    checkFrom("interface.folder", TITLES["interface.folder"], {
      warns: problem === null ? [] : [`${problem}; see agent-hub interface show`],
      passes: ["the folder is usable"],
    }),
  ];
}

/** What doctor found about the service install (gathered only when the manifest is valid). */
export interface ServiceFacts {
  /** The manager's `status().loaded` (launchd: `launchctl print` succeeded). */
  launchctlPrintOk: boolean;
  /** Null when the plist, unit or task file or the program in it could not be read. */
  nodePathExists: boolean | null;
  metaOk: boolean;
  /** FB-112: why the service cannot start the core, with the way out; the row fails with it. */
  blocked?: string;
}

/** The ids stay the same on every OS (reports and plugins name them); the words follow the kind. */
const SERVICE_IDS = ["install.launchagent", "install.node", "install.meta"] as const;

interface ServiceWords {
  loadedTitle: string;
  nodeTitle: string;
  loadedFail: string;
  loadedPass: string;
  nodeUnreadable: string;
  nodeMissing: string;
  nodePass: string;
}

/** launchd's words are the historical ones and must not change (the macOS report is a contract). */
const SERVICE_WORDS: Record<ServiceKind, ServiceWords> = {
  launchd: {
    loadedTitle: TITLES["install.launchagent"],
    nodeTitle: TITLES["install.node"],
    loadedFail: "launchctl print failed: the LaunchAgent is not loaded",
    loadedPass: "launchctl print succeeded",
    nodeUnreadable: "the plist's ProgramArguments cannot be read",
    nodeMissing: "the node in the plist's ProgramArguments does not exist",
    nodePass: "the node in the plist exists",
  },
  "systemd-user": {
    loadedTitle: "systemd user unit is loaded",
    nodeTitle: "Unit node path exists",
    loadedFail:
      "systemctl --user show failed or the unit agent-hub-core is not loaded; fix: agent-hub install --yes",
    loadedPass: "systemctl --user show: the unit is loaded",
    nodeUnreadable: "the unit's ExecStart cannot be read",
    nodeMissing: "the node in the unit's ExecStart does not exist; fix: agent-hub install --yes",
    nodePass: "the node in the unit exists",
  },
  "task-scheduler": {
    loadedTitle: "Scheduled task is registered",
    nodeTitle: "Task node path exists",
    loadedFail:
      "the logon task agent-hub-core is not registered, or PowerShell could not ask (Get-ScheduledTask); fix: agent-hub install --yes",
    loadedPass: "Get-ScheduledTask: the logon task is registered",
    nodeUnreadable: "the task file's action cannot be read",
    nodeMissing: "the node in the task's action does not exist; fix: agent-hub install --yes",
    nodePass: "the node in the task exists",
  },
  "wsl-task": {
    loadedTitle: "Scheduled task is registered",
    nodeTitle: "Task node path exists",
    loadedFail:
      "the Windows logon task for this distro is not registered, or PowerShell could not ask (powershell.exe from WSL); fix: agent-hub install --yes",
    loadedPass: "Get-ScheduledTask: the logon task for this distro is registered",
    nodeUnreadable: "the task file's action cannot be read",
    nodeMissing: "the node in the task's action does not exist; fix: agent-hub install --yes",
    nodePass: "the node in the task exists",
  },
};

function serviceTitles(kind: ServiceKind): [string, string, string] {
  const words = SERVICE_WORDS[kind];
  return [words.loadedTitle, words.nodeTitle, TITLES["install.meta"]];
}

/**
 * The service install checks. `facts` null (no valid manifest: a dev or e2e home) warns each as
 * "not installed in this home"; `"skip"` (fixture mode) skips each. `kind` picks the words
 * (default launchd, whose output is byte-for-byte the historical one).
 */
export function serviceChecks(
  facts: ServiceFacts | null | "skip",
  kind: ServiceKind = "launchd",
): Check[] {
  const titles = serviceTitles(kind);
  const rows: Array<readonly [string, string]> = SERVICE_IDS.map((id, i) => [
    id,
    titles[i] as string,
  ]);
  if (facts === "skip") {
    return rows.map(([id, title]) => ({
      id,
      title,
      status: "skip" as const,
      details: ["fixture mode"],
    }));
  }
  if (facts === null) {
    return rows.map(([id, title]) =>
      checkFrom(id, title, { warns: ["not installed in this home"] }),
    );
  }
  const words = SERVICE_WORDS[kind];
  const [agent, node, meta] = rows as [
    readonly [string, string],
    readonly [string, string],
    readonly [string, string],
  ];
  return [
    checkFrom(agent[0], agent[1], {
      fails:
        facts.blocked !== undefined
          ? [facts.blocked]
          : facts.launchctlPrintOk
            ? []
            : [words.loadedFail],
      passes: [words.loadedPass],
    }),
    checkFrom(node[0], node[1], {
      fails:
        facts.nodePathExists === null
          ? [words.nodeUnreadable]
          : facts.nodePathExists
            ? []
            : [words.nodeMissing],
      passes: [words.nodePass],
    }),
    checkFrom(meta[0], meta[1], {
      fails: facts.metaOk ? [] : ["/api/meta did not answer"],
      passes: ["/api/meta answered"],
    }),
  ];
}

/** A check that could not run (e.g. the core did not answer). */
export function skipped(id: keyof typeof TITLES, why: string): Check {
  return { id, title: TITLES[id], status: "skip", details: [why] };
}
