/**
 * Provider setup module (FB-49 P10, AD-115): what a plugin package exports at `<package>/setup`
 * so the CLI's `install`, `uninstall` and `doctor` can set up and check the plugin's own pieces
 * (hooks, tokens, MCP servers, drift checks) without knowing the agent. The CLI keeps the
 * generic shell (state dir, config, link, service, session hosts, remote checks) and calls the
 * setup of every connected package. Types plus the identity helper `defineSetup()`; one error
 * class lets a setup say "doctor cannot run" (exit 2).
 *
 * Not part of the plugin wire protocol (`./v2`): this runs in the CLI process, never in the core.
 */
import type { AdminCensus, AdminStatus } from "../v1/index.ts";

/** One file as the CLI's atomic editor read it. */
export interface SetupFileState {
  /** The path the bytes live at: the input path, or its final symlink target. */
  target: string;
  /** True when the input path is a symlink. */
  viaLink: boolean;
  bytes: Buffer | null;
  mtimeMs: number | null;
  /** Permission bits, or null when the file is absent. */
  mode: number | null;
}

/** What an edit wants: new bytes, deletion of the file, or no change. */
export type SetupEditResult = { write: Buffer } | { delete: true } | null;

/** The CLI's backed-by-atomic-write file helpers (FB-82 X3), injected so a setup never copies them. */
export interface SetupFiles {
  readState(path: string): SetupFileState;
  /** Reads, asks `edit` for the change and commits it only if the file is unchanged since the read. */
  editAtomically(
    path: string,
    edit: (before: SetupFileState) => SetupEditResult,
  ): { before: SetupFileState; result: SetupEditResult };
  writeAtomic(path: string, bytes: Buffer, mode: number): void;
}

export interface SetupContext {
  env: Record<string, string | undefined>;
  /** `process.platform` stand-in (tests). */
  platform: string;
  /** The node that runs the core and the hooks. */
  nodePath: string;
  uid: number;
  /** The folder that holds `node_modules`: the agent-hub checkout, or a bundle's `current`. */
  repoRoot: string;
  /** The hub's packages folder (`<repoRoot>/packages`, or `<repoRoot>/node_modules/@agent-hub` in a bundle). */
  packagesDir: string;
  now(): Date;
  /** The user's home (`env.HOME`). */
  userHome: string;
  /** The hub state dir (`AGENT_HUB_HOME`, default `<home>/.agent-hub`). */
  stateDir: string;
  binDir: string;
  backupDir: string;
  /** Test overrides for this plugin (`InstallContext.setupInputs[id]`); the plugin validates them. */
  inputs: Record<string, unknown>;
  /** The effective `providerOptions.<id>` of `config.json` (plus the legacy top-level keys for Claude). */
  options: Record<string, unknown>;
  /** The whole parsed `config.json` (an empty object when absent). */
  config: Record<string, unknown>;
  /** The flat install manifest as it was before this run changed it; null when absent or invalid. */
  manifest: Record<string, unknown> | null;
  files: SetupFiles;
  /** A stand-in for `@agent-hub/platform/ipc` (tests). */
  ipc?: unknown;
  /** How long a `stop` of a running agent may take before it is ended (tests; default 10 s). */
  agentStopGraceMs?: number;
}

/** The agents of a plugin that outlive the hub, as `uninstall` prints them. */
export interface RunningAgents {
  /** One line per running agent. */
  agents: string[];
  /**
   * What these agents need in the state dir, kept while any of them runs: a file name, a folder
   * name with a trailing `/`, or `name*` for a file and its `name-…` siblings.
   */
  keep: string[];
}

export interface StoppedAgents {
  agents: Array<{
    line: string;
    /** What happened, in a few words. */
    outcome: string;
    /** True when the agent may still run. */
    running: boolean;
  }>;
  keep: string[];
}

export interface PreflightCheck {
  name: string;
  ok: boolean;
  detail: string;
}

/** Flags the CLI passes through (`{ rotateToken }`); a setup reads the ones it knows. */
export type SetupFlags = Readonly<Record<string, boolean>>;

export interface SetupPlan {
  /** Lines of the plan above the `Files:` block (the plugin's settings edits and servers). */
  settings: string[];
  /** `Files:` lines right after the state dir line. */
  filesEarly: string[];
  /** `Files:` lines right before the manifest line. */
  filesLate: string[];
}

/** One doctor check (the CLI's report shape). */
export interface SetupCheck {
  id: string;
  title: string;
  status: "pass" | "warn" | "fail" | "skip";
  details: string[];
}

export interface DiagnoseInput {
  mode: "live" | "fixture";
  /** `--fixture <dir>`. */
  fixtureDir?: string;
  /** The core's census over `admin.sock`, as the CLI read it (live mode). */
  census?: { ok: true; census: AdminCensus } | { ok: false; problem: string; unreachable: boolean };
  /** The core's admin status, or null when it did not answer. */
  status?: AdminStatus | null;
}

/**
 * What `agent-hub setup` asks before it changes anything (FB-98 D3): is the agent's program
 * there, and is it signed in. Each line is one plain sentence for the user.
 */
export interface SetupReadiness {
  /** What was found (printed as it is). */
  found: string[];
  /** Said, never stops the setup (e.g. "not signed in"). */
  warnings: string[];
  /** Stops the setup with nothing changed; each line says what to do. */
  stops: string[];
}

export interface ProviderSetup<State = unknown> {
  /** The provider id (`providerOptions.<id>`, manifest-free). */
  id: string;
  /** Optional: what `agent-hub setup` checks first (no model turn, nothing changed). */
  readiness?(ctx: SetupContext): Promise<SetupReadiness>;
  /** Read-only checks before anything changes; `state` goes back into `plan` and `install`. */
  preflight(ctx: SetupContext): Promise<{ checks: PreflightCheck[]; state: State }>;
  plan(ctx: SetupContext, state: State, flags: SetupFlags): SetupPlan;
  /**
   * Applies the setup. `io.out` prints a line block as it is done; `io.record` persists the
   * plugin's manifest fields (flat keys, none of `version`, `installedAt`, `setups`,
   * `plistPath`, `label`, `service`) and may be called again as more is done, so a failure later still
   * leaves what was done on record. A failure throws (`SetupStepError` names the step).
   */
  install(ctx: SetupContext, state: State, flags: SetupFlags, io: SetupInstallIo): Promise<void>;
  /** Plan lines for uninstall (`manifest` null: nothing valid recorded). */
  uninstallPlan(ctx: SetupContext, manifest: Record<string, unknown> | null): string[];
  /** Undoes what install did; a step that fails without stopping uninstall goes to `io.err`. */
  uninstall(
    ctx: SetupContext,
    manifest: Record<string, unknown> | null,
    io: SetupUninstallIo,
  ): Promise<void>;
  /** The first directory of the service's PATH (Claude: the dir of its binary), or null. */
  servicePathBin?(ctx: SetupContext, state: State): string | null;
  /**
   * Optional: the agents that still run without the hub. `hubRuns` is true while the hub may
   * still hold their connections, so a busy one is not waited for. Throws when it cannot tell.
   */
  runningAgents?(ctx: SetupContext, options: { hubRuns: boolean }): Promise<RunningAgents>;
  /** Optional: stops them all (`uninstall --stop-hosts`; the hub is stopped). */
  stopAgents?(ctx: SetupContext): Promise<StoppedAgents>;
  diagnose(ctx: SetupContext, input: DiagnoseInput): Promise<SetupCheck[]>;
  /** Historical check order of the report (ids may name generic checks too). */
  reportLayout?: readonly string[];
}

export interface SetupInstallIo {
  out(text: string): void;
  record(fields: Record<string, unknown>): void;
}

export interface SetupUninstallIo {
  out(text: string): void;
  err(text: string): void;
}

/** A failure the CLI reports as `failed at <step>: <message>`. */
export class SetupStepError extends Error {
  readonly step: string;
  constructor(step: string, message: string) {
    super(message);
    this.name = "SetupStepError";
    this.step = step;
  }
}

/** The identity helper a package's `setup` module wraps its default export in. */
export function defineSetup<State>(setup: ProviderSetup<State>): ProviderSetup<State> {
  return setup;
}

/** Thrown by `diagnose` when doctor itself cannot run (an unreadable baseline, a bad fixture dir). */
export class SetupCannotRunError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SetupCannotRunError";
  }
}

/** By name, so it also holds across two copies of this module. */
export function isSetupCannotRun(error: unknown): error is Error {
  return error instanceof Error && error.name === "SetupCannotRunError";
}
