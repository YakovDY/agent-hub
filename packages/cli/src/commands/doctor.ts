/**
 * `agent-hub doctor [--json] [--fixture <dir>]` (story 1.11; R9; AD-35): compares the signals
 * E01 relies on (Claude Code and Swttch versions, `agents --json` rows, hook fields, Swttch
 * actions, SDK `listSessions` keys) and the install with the baseline.
 *
 * Exit codes: 0 no `fail` (warnings and skips allowed), 1 any `fail` (drift), 2 doctor itself
 * cannot run (usage, an unreadable baseline, an unusable fixture dir, an unexpected throw).
 * Output holds names only (fields, keys, enum values, actions, versions).
 */
import { join } from "node:path";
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
  pushDeliveryCheck,
  sdkVersionCheck,
  skipped,
  subagentTraceCheck,
  swttchCheck,
  TITLES,
  versionsCheck,
} from "../doctor/checks.ts";
import { FixtureError, readFixture } from "../doctor/fixture.ts";
import {
  findTailscale,
  REMOTE_IDS,
  type RemoteExec,
  remoteChecks,
  remoteExec,
} from "../doctor/remote.ts";
import { buildReport, type Check, type DoctorReport, formatReport } from "../doctor/report.ts";
import {
  BaselineError,
  claudeVersion,
  readAgents,
  readCensus,
  readEventFields,
  readInstallFacts,
  readRecordedCanUseTool,
  readRecordedConversation,
  readSdkVersion,
  readStatus,
  readSupportedVersions,
} from "../doctor/sources.ts";
import {
  InstallConfigError,
  type InstallContext,
  installPaths,
  readInstallConfig,
  readRemoteOrigin,
} from "../install/context.ts";
import { readEvents } from "../install/settings-block.ts";
import { Exit, type Io } from "../io.ts";

export const DOCTOR_USAGE = `Usage: agent-hub doctor [--json] [--fixture <dir>]

  --json            print the report as JSON
  --fixture <dir>   check recorded files instead of live sources
`;

const NO_RECORDED_PROMPT = "no recorded can_use_tool request for this Claude Code version";

interface DoctorFlags {
  json: boolean;
  fixture: string | null;
}

function parseFlags(args: readonly string[]): DoctorFlags | string {
  const flags: DoctorFlags = { json: false, fixture: null };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--json") flags.json = true;
    else if (arg === "--fixture") {
      const dir = args[i + 1];
      if (dir === undefined || dir.length === 0 || dir.startsWith("--")) {
        return "--fixture needs a directory";
      }
      flags.fixture = dir;
      i += 1;
    } else return `unknown option "${arg}"`;
  }
  return flags;
}

async function fixtureReport(ctx: InstallContext, dir: string): Promise<DoctorReport> {
  const supported = readSupportedVersions(ctx.supportedVersionsPath);
  const events = readEventFields(ctx.eventsPath);
  let entries: ReturnType<typeof readEvents>;
  try {
    entries = readEvents(ctx.eventsPath);
  } catch {
    throw new BaselineError("events.json cannot be read");
  }
  const fixture = readFixture(dir);
  const checks: Check[] = [
    versionsCheck({ claude: fixture.claudeVersion, swttch: fixture.swttchVersion }, supported),
    agentsCheck("agents.fixture", fixture.agents),
    hookFieldsCheck(fixture.hookFieldSets, events),
    swttchCheck(fixture.swttch),
    historyCheck(fixture.history),
    subagentTraceCheck(fixture.subagentMeta, "fixture"),
    permissionPromptCheck(fixture.canUseTool),
    sdkVersionCheck(fixture.sdkVersion, supported.sdk, "fixture"),
    conversationSdkCheck(fixture.conversation),
    skipped("conversation.census", "fixture mode"),
    skipped("host.protocol", "fixture mode"),
    skipped("push.delivery", "fixture mode"),
    ...installChecks(
      "skip",
      fixture.settings === null ? null : holdProblems(fixture.settings, entries),
    ),
    ...REMOTE_IDS.map((id) => skipped(id, "fixture mode")),
  ];
  return buildReport("fixture", checks);
}

async function liveReport(ctx: InstallContext): Promise<DoctorReport> {
  const supported = readSupportedVersions(ctx.supportedVersionsPath);
  const events = readEventFields(ctx.eventsPath);
  let entries: ReturnType<typeof readEvents>;
  try {
    entries = readEvents(ctx.eventsPath);
  } catch {
    throw new BaselineError("events.json cannot be read");
  }
  const paths = installPaths(ctx);
  const config = readInstallConfig(ctx, paths);
  const socketPath = join(paths.stateDir, "admin.sock");
  const [version, agents, census, install, status] = await Promise.all([
    claudeVersion(config.claudeBin),
    readAgents(config.claudeBin),
    readCensus(socketPath),
    readInstallFacts(ctx, paths, config, entries),
    readStatus(socketPath),
  ]);

  const recorded = readRecordedConversation(ctx.fixturesDir, version);
  const recordedPrompt = readRecordedCanUseTool(ctx.fixturesDir, version);
  const checks: Check[] = [];
  if (census.ok) {
    const versions = census.census.swttch.backends
      .map((backend) => backend.version)
      .filter((v): v is string => v !== null);
    checks.push(versionsCheck({ claude: version, swttch: versions[0] ?? null }, supported));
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
    checks.push(swttchCheck(census.census.swttch));
    checks.push(historyCheck(census.census.history));
    checks.push(subagentTraceCheck(census.census.subagentMetaKeys, "live"));
    checks.push(permissionPromptCheck(recordedPrompt, NO_RECORDED_PROMPT));
    checks.push(sdkVersionCheck(readSdkVersion(ctx.sdkPackagePath), supported.sdk, "live"));
    checks.push(
      conversationSdkCheck(recorded, "no recorded conversation for this Claude Code version"),
    );
    checks.push(conversationCensusCheck(census.census.conversation?.unrecognized));
    checks.push(hostProtocolCheck(census.census.hostProtocol));
    checks.push(pushDeliveryCheck(status?.health));
  } else {
    const why = "core not reachable";
    checks.push(versionsCheck({ claude: version, swttch: null }, supported));
    checks.push({ id: "core", title: TITLES.core, status: "fail", details: [census.problem] });
    checks.push(agentsCheck("agents.live", agents));
    checks.push(skipped("agents.census", why));
    checks.push(skipped("hooks.fields", why));
    checks.push(skipped("swttch.capabilities", why));
    checks.push(skipped("history.sdk", why));
    checks.push(skipped("subagents.trace", why));
    checks.push(permissionPromptCheck(recordedPrompt, NO_RECORDED_PROMPT));
    checks.push(sdkVersionCheck(readSdkVersion(ctx.sdkPackagePath), supported.sdk, "live"));
    checks.push(
      conversationSdkCheck(recorded, "no recorded conversation for this Claude Code version"),
    );
    checks.push(skipped("conversation.census", why));
    checks.push(skipped("host.protocol", why));
    checks.push(skipped("push.delivery", why));
  }
  checks.push(...installChecks(install));
  const tailscaleBin = findTailscale(ctx);
  const exec: RemoteExec = (role, args) =>
    remoteExec(role, role === "tailscale" ? (tailscaleBin ?? "") : ctx.lsof, args);
  checks.push(
    ...(await remoteChecks({
      tailscaleBin,
      exec,
      apiPort: status?.ports.api ?? config.apiPort,
      hookPort: status?.ports.hook ?? config.hookPort,
      corePid: status?.pid ?? null,
      remoteOrigin: readRemoteOrigin(paths),
      projectNames: census.ok ? (census.census.projectNames ?? []) : [],
    })),
  );
  return buildReport("live", checks);
}

export async function doctorCommand(
  args: readonly string[],
  io: Io,
  ctx: InstallContext,
): Promise<Exit> {
  const flags = parseFlags(args);
  if (typeof flags === "string") {
    io.err(`agent-hub doctor: ${flags}.\n${DOCTOR_USAGE}`);
    return Exit.usage;
  }
  let report: DoctorReport;
  try {
    report =
      flags.fixture === null ? await liveReport(ctx) : await fixtureReport(ctx, flags.fixture);
  } catch (error) {
    if (
      error instanceof BaselineError ||
      error instanceof FixtureError ||
      error instanceof InstallConfigError
    ) {
      // Names only: a config path in the message is cut to its file name.
      const message = error.message.split(installPaths(ctx).config).join("config.json");
      io.err(`agent-hub doctor: cannot run: ${message}.\n`);
    } else {
      const name = error instanceof Error ? error.name : "unknown";
      io.err(`agent-hub doctor: failed unexpectedly (${name}).\n`);
    }
    return Exit.usage;
  }
  io.out(flags.json ? `${JSON.stringify(report, null, 2)}\n` : formatReport(report));
  return report.exitCode === 0 ? Exit.ok : Exit.error;
}
