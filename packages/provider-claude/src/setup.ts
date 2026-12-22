/**
 * Claude's setup module (FB-49 P10, AD-115): what `agent-hub install`, `uninstall` and `doctor`
 * do for Claude Code, found by the CLI at `@agent-hub/provider-claude/setup` from the connected
 * `providers` list. Runs in the CLI process only; nothing here is loaded by the core.
 */
import { defineSetup } from "@agent-hub/contract/provider/setup";
import { claudeDiagnose, REPORT_LAYOUT } from "./setup/diagnose.ts";
import { claudeRunningAgents, claudeStopAgents } from "./setup/hosts.ts";
import { claudeInstall, claudePlan } from "./setup/install.ts";
import { claudePreflight } from "./setup/preflight.ts";
import { claudeReadiness } from "./setup/readiness.ts";
import { claudeUninstall, claudeUninstallPlan } from "./setup/uninstall.ts";

export default defineSetup({
  id: "claude",
  readiness: claudeReadiness,
  preflight: claudePreflight,
  plan: claudePlan,
  install: claudeInstall,
  uninstallPlan: claudeUninstallPlan,
  uninstall: claudeUninstall,
  runningAgents: claudeRunningAgents,
  stopAgents: claudeStopAgents,
  servicePathBin: (_ctx, state) => state.claudeBin,
  diagnose: claudeDiagnose,
  reportLayout: REPORT_LAYOUT,
});
