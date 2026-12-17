/**
 * The doctor checks the CLI itself owns (story 1.11, AD-35; FB-49 P10): the service install
 * facts (LaunchAgent, node path, `/api/meta`), push delivery and the skipped placeholders. Every
 * check about a plugin's own signals and install lives in the plugin's setup module
 * (`<package>/setup`, `diagnose`).
 */
import { type Check, checkFrom } from "./report.ts";

/** Titles of the checks the CLI owns, by id. */
export const TITLES = {
  "push.delivery": "Push subscriptions deliver",
  "install.launchagent": "LaunchAgent is loaded",
  "install.node": "Plist node path exists",
  "install.meta": "/api/meta answers",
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

/** What doctor found about the service install (gathered only when the manifest is valid). */
export interface ServiceFacts {
  launchctlPrintOk: boolean;
  /** Null when the plist or its `ProgramArguments` could not be read. */
  nodePathExists: boolean | null;
  metaOk: boolean;
}

const SERVICE_CHECKS = [
  ["install.launchagent", TITLES["install.launchagent"]],
  ["install.node", TITLES["install.node"]],
  ["install.meta", TITLES["install.meta"]],
] as const;

/**
 * The service install checks. `facts` null (no valid manifest: a dev or e2e home) warns each as
 * "not installed in this home"; `"skip"` (fixture mode) skips each.
 */
export function serviceChecks(facts: ServiceFacts | null | "skip"): Check[] {
  if (facts === "skip") {
    return SERVICE_CHECKS.map(([id, title]) => ({
      id,
      title,
      status: "skip" as const,
      details: ["fixture mode"],
    }));
  }
  if (facts === null) {
    return SERVICE_CHECKS.map(([id, title]) =>
      checkFrom(id, title, { warns: ["not installed in this home"] }),
    );
  }
  const [agent, node, meta] = SERVICE_CHECKS;
  return [
    checkFrom(agent[0], agent[1], {
      fails: facts.launchctlPrintOk
        ? []
        : ["launchctl print failed: the LaunchAgent is not loaded"],
      passes: ["launchctl print succeeded"],
    }),
    checkFrom(node[0], node[1], {
      fails:
        facts.nodePathExists === null
          ? ["the plist's ProgramArguments cannot be read"]
          : facts.nodePathExists
            ? []
            : ["the node in the plist's ProgramArguments does not exist"],
      passes: ["the node in the plist exists"],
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
