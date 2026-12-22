/**
 * Claude's part of `agent-hub doctor` (story 1.11; R9; AD-35; moved here by FB-49 P10): the
 * signals E01 relies on (Claude Code and Swttch versions, `agents --json` rows, hook fields,
 * Swttch actions, SDK `listSessions` keys) and Claude's part of the install, against the
 * baseline. The CLI reads the core's census and status and passes them in; the generic checks
 * (service, push, remote) stay in the CLI.
 */

import {
  type DiagnoseInput,
  SetupCannotRunError,
  type SetupCheck,
  type SetupContext,
} from "@agent-hub/contract/provider/setup";
import { readNpmPins } from "@agent-hub/platform/npm-package";
import { swttchSupported } from "../swttch/supported.ts";
import {
  agentsCensusCheck,
  agentsCheck,
  conversationCensusCheck,
  conversationSdkCheck,
  historyCheck,
  holdProblems,
  hookFieldsCheck,
  hostProtocolCheck,
  installChecks,
  permissionPromptCheck,
  sdkVersionCheck,
  skipped,
  subagentTraceCheck,
  swttchCheck,
  TITLES,
  versionsCheck,
} from "./checks.ts";
import { FixtureError, readFixture } from "./fixture.ts";
import { claudeInputs, claudePaths, resolveClaudeBin } from "./inputs.ts";
import { readEvents } from "./settings-block.ts";
import {
  BaselineError,
  claudeVersion,
  readAgents,
  readEventFields,
  readInstallFacts,
  readRecordedCanUseTool,
  readRecordedConversation,
  readSdkVersion,
  readSupportedVersions,
} from "./sources.ts";

const NO_RECORDED_PROMPT = "no recorded can_use_tool request for this Claude Code version";

/** The historical order of the report (the CLI sorts by it; generic ids sit where they always did). */
export const REPORT_LAYOUT = [
  "versions",
  "core",
  "agents.live",
  "agents.fixture",
  "agents.census",
  "hooks.fields",
  "swttch.capabilities",
  "history.sdk",
  "subagents.trace",
  "permission.prompt",
  "sdk.version",
  "conversation.sdk",
  "conversation.census",
  "host.protocol",
  "push.delivery",
  "install.block",
  "install.launchagent",
  "install.node",
  "install.meta",
  "install.shim",
  "install.mcp",
  "install.hold",
] as const;

/** Swttch is a macOS tool: elsewhere doctor prints no Swttch check, version or text. */
function withSwttch<T>(ctx: SetupContext, value: T): T | undefined {
  return swttchSupported(ctx.platform) ? value : undefined;
}

function fixtureChecks(ctx: SetupContext, dir: string): SetupCheck[] {
  const inputs = claudeInputs(ctx);
  const supported = readSupportedVersions(inputs.supportedVersionsPath);
  const events = readEventFields(inputs.eventsPath);
  let entries: ReturnType<typeof readEvents>;
  try {
    entries = readEvents(inputs.eventsPath);
  } catch {
    throw new BaselineError("events.json cannot be read");
  }
  const fixture = readFixture(dir);
  return [
    versionsCheck(
      { claude: fixture.claudeVersion, swttch: withSwttch(ctx, fixture.swttchVersion) },
      supported,
    ),
    agentsCheck("agents.fixture", fixture.agents),
    hookFieldsCheck(fixture.hookFieldSets, events),
    ...(swttchSupported(ctx.platform) ? [swttchCheck(fixture.swttch)] : []),
    historyCheck(fixture.history),
    subagentTraceCheck(fixture.subagentMeta, "fixture"),
    permissionPromptCheck(fixture.canUseTool),
    sdkVersionCheck(fixture.sdkVersion, supported.sdk, "fixture"),
    conversationSdkCheck(fixture.conversation),
    skipped("conversation.census", "fixture mode"),
    skipped("host.protocol", "fixture mode"),
    ...installChecks(
      "skip",
      fixture.settings === null ? null : holdProblems(fixture.settings, entries),
    ),
  ];
}

/** FB-105: the version the bundle pins, or null (a checkout, a bundle without a pin). */
function sdkPin(ctx: SetupContext): string | null {
  try {
    return readNpmPins(ctx.repoRoot)[0]?.version ?? null;
  } catch {
    return null;
  }
}

async function liveChecks(ctx: SetupContext, input: DiagnoseInput): Promise<SetupCheck[]> {
  const inputs = claudeInputs(ctx);
  const paths = claudePaths(ctx);
  const supported = readSupportedVersions(inputs.supportedVersionsPath);
  const events = readEventFields(inputs.eventsPath);
  let entries: ReturnType<typeof readEvents>;
  try {
    entries = readEvents(inputs.eventsPath);
  } catch {
    throw new BaselineError("events.json cannot be read");
  }
  const claudeBin = resolveClaudeBin(ctx);
  const [version, agents, install] = await Promise.all([
    claudeVersion(claudeBin),
    readAgents(claudeBin),
    readInstallFacts(ctx, paths, claudeBin, entries),
  ]);
  const census = input.census ?? { ok: false, problem: "no census", unreachable: true };

  const recorded = readRecordedConversation(inputs.fixturesDir, version);
  const recordedPrompt = readRecordedCanUseTool(inputs.fixturesDir, version);
  const checks: SetupCheck[] = [];
  if (census.ok) {
    const versions = census.census.swttch.backends
      .map((backend) => backend.version)
      .filter((v): v is string => v !== null);
    checks.push(
      versionsCheck({ claude: version, swttch: withSwttch(ctx, versions[0] ?? null) }, supported),
    );
    checks.push({
      id: "core",
      title: TITLES.core,
      status: "pass",
      details: ["the census answered over admin.sock"],
    });
    checks.push(agentsCheck("agents.live", agents));
    checks.push(agentsCensusCheck(census.census.poll));
    checks.push(
      hookFieldsCheck(
        Object.fromEntries(
          Object.entries(census.census.hookFields).map(([event, fields]) => [event, [fields]]),
        ),
        events,
        census.census.hookFieldSeen
          ? { now: ctx.now().getTime(), times: census.census.hookFieldSeen }
          : undefined,
      ),
    );
    if (swttchSupported(ctx.platform)) checks.push(swttchCheck(census.census.swttch));
    checks.push(historyCheck(census.census.history));
    checks.push(subagentTraceCheck(census.census.subagentMetaKeys, "live"));
    checks.push(permissionPromptCheck(recordedPrompt, NO_RECORDED_PROMPT));
    checks.push(
      sdkVersionCheck(readSdkVersion(inputs.sdkPackagePath), supported.sdk, "live", sdkPin(ctx)),
    );
    checks.push(
      conversationSdkCheck(recorded, "no recorded conversation for this Claude Code version"),
    );
    checks.push(conversationCensusCheck(census.census.conversation?.unrecognized));
    checks.push(hostProtocolCheck(census.census.hostProtocol));
  } else {
    const why = "core not reachable";
    checks.push(versionsCheck({ claude: version, swttch: withSwttch(ctx, null) }, supported));
    checks.push({ id: "core", title: TITLES.core, status: "fail", details: [census.problem] });
    checks.push(agentsCheck("agents.live", agents));
    checks.push(skipped("agents.census", why));
    checks.push(skipped("hooks.fields", why));
    if (swttchSupported(ctx.platform)) checks.push(skipped("swttch.capabilities", why));
    checks.push(skipped("history.sdk", why));
    checks.push(skipped("subagents.trace", why));
    checks.push(permissionPromptCheck(recordedPrompt, NO_RECORDED_PROMPT));
    checks.push(
      sdkVersionCheck(readSdkVersion(inputs.sdkPackagePath), supported.sdk, "live", sdkPin(ctx)),
    );
    checks.push(
      conversationSdkCheck(recorded, "no recorded conversation for this Claude Code version"),
    );
    checks.push(skipped("conversation.census", why));
    checks.push(skipped("host.protocol", why));
  }
  checks.push(...installChecks(install));
  return checks;
}

export async function claudeDiagnose(
  ctx: SetupContext,
  input: DiagnoseInput,
): Promise<SetupCheck[]> {
  try {
    return input.mode === "fixture"
      ? fixtureChecks(ctx, input.fixtureDir ?? "")
      : await liveChecks(ctx, input);
  } catch (error) {
    if (error instanceof BaselineError || error instanceof FixtureError) {
      throw new SetupCannotRunError(error.message);
    }
    throw error;
  }
}
