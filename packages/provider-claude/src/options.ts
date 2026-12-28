/**
 * FB-94: Claude's settings, owned by the plugin: the schema, the defaults and the port offset.
 * The core hands them over as `welcome.options`: `providerOptions.claude`, over the top-level
 * `config.json` keys that `agentHub.legacyConfigKeys` of this package names (both lists must
 * name the same keys). A wrong value stops the core (`bad_options`, with the key).
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { expandHome, isAbsoluteAnyOs, resolveProgram } from "@agent-hub/platform/paths";
import { z } from "zod";

const port = z.number().int().min(0).max(65535);
const ms = z.number().int().positive();

const SWTTCH_REGISTRY = "~/.claude-code-gui/cli-registry";

const SwttchOptions = z.object({
  enabled: z.boolean().default(true),
  /** FB-7: session hosts register as Swttch holders (needs `enabled` and a pinned Swttch). */
  holder: z.boolean().default(true),
  registryDir: z.string().min(1).default(SWTTCH_REGISTRY),
});

export const ClaudeOptionsFile = z.object({
  hookPort: port.default(47801),
  claudeBin: z.string().min(1).optional(),
  pollBusyMs: ms.default(4000),
  pollIdleMs: ms.default(15000),
  pollDebounceMs: ms.default(300),
  pollMinGapMs: ms.default(1000),
  pollTimeoutMs: ms.default(4000),
  reconcilePollTimeoutMs: ms.default(2000),
  hookGraceMs: ms.default(1000),
  endTombstoneMs: ms.default(10000),
  swttch: SwttchOptions.default({ enabled: true, holder: true, registryDir: SWTTCH_REGISTRY }),
  // E02 story 2: session hosts (AD-39, AD-41).
  maxHosts: z.number().int().min(0).default(12),
  launchTimeoutMs: ms.default(20000),
  hostCommandTimeoutMs: ms.default(5000),
  allowBypassLaunch: z.boolean().default(false),
  /** Idle stop of a host after this many minutes (0 = never); applied from E02 story 3. */
  hostIdleStopMin: z.number().int().min(0).default(60),
  /** Host entry script; default: this checkout's session host (source in dev, else built). */
  sessionHostEntry: z.string().min(1).optional(),
  /**
   * Dev and test only: MCP servers a dev core (`AGENT_HUB_DEV=1`) hands its session hosts
   * (the SDK `mcpServers` option); ignored otherwise. The real install registers the share
   * server at user scope instead (AD-47).
   */
  devMcpServers: z.record(z.string(), z.unknown()).optional(),
  // E03 story 2: held PermissionRequest hooks (AD-52, AD-50).
  /** Held `PermissionRequest` connections at once; beyond it 204 and a logged `hold_refused`. */
  attentionMaxHeld: z.number().int().positive().default(200),
  /** How long an unmatched `PermissionRequest` waits for its `PreToolUse`. */
  attentionMatchWaitMs: z.number().int().positive().default(500),
  // E03 story 4: released PhpStorm prompts may be answered through the plugin route's
  // `answer_tool` (AD-56). On since story 3.6's manual acceptance passed (D1 b, 2026-12-06).
  pluginAnswerFallback: z.boolean().default(true),
  /**
   * FB-115: session hosts ask Claude Code to propose the user's next message
   * (`Session.suggestion`). A host that already runs keeps what it was started with; with this
   * off the plugin drops its proposals.
   */
  promptSuggestions: z.boolean().default(true),
  /**
   * FB-119: hosted sessions started in one of these folders, or inside one, accept messages
   * from other local Claude sessions, whatever the user's `crossSessionInbound` says. A host
   * that already runs keeps what it was started with.
   */
  peerMessageProjects: z
    .array(
      z
        .string()
        .refine(
          (path) => path === "~" || path.startsWith("~/") || isAbsoluteAnyOs(path),
          "must be an absolute path",
        ),
    )
    .default([]),
});

/** Effective options: `hookPort` includes `AGENT_HUB_PORT_OFFSET`, paths are absolute. */
export interface ClaudeOptions extends Omit<z.output<typeof ClaudeOptionsFile>, "claudeBin"> {
  /** Absolute path, or the bare name `claude` to be found on `PATH`. */
  claudeBin: string;
}

export class ClaudeOptionsError extends Error {
  /** Dotted key path below the options; `(root)` when unknown. */
  readonly key: string;
  constructor(key: string, message: string) {
    super(message);
    this.name = "ClaudeOptionsError";
    this.key = key;
  }
}

/**
 * Where the `claude` binary is when the options do not say: `~/.local/bin/claude` (win32:
 * `claude.exe`) when it exists; on win32 else what `PATH` resolves to (an npm `claude.cmd` shim
 * is unwrapped to its exe); else the bare name.
 */
export function defaultClaudeBin(
  deps: {
    platform?: string;
    home?: string;
    exists?: (path: string) => boolean;
    resolveProgram?: (name: string) => string | null;
  } = {},
): string {
  const win = (deps.platform ?? process.platform) === "win32";
  const exists = deps.exists ?? existsSync;
  const local = (win ? win32 : posix).join(
    deps.home ?? homedir(),
    ".local",
    "bin",
    win ? "claude.exe" : "claude",
  );
  if (exists(local)) return local;
  if (!win) return "claude";
  return (deps.resolveProgram ?? ((name: string) => resolveProgram(name)))("claude") ?? "claude";
}

/** Validates the options and applies defaults and the port offset; throws `ClaudeOptionsError`. */
export function parseClaudeOptions(
  raw: Record<string, unknown>,
  portOffset: number,
): { options: ClaudeOptions; unknownKeys: string[] } {
  const result = ClaudeOptionsFile.safeParse(raw);
  if (!result.success) {
    const issue = result.error.issues[0];
    const key = issue && issue.path.length > 0 ? issue.path.join(".") : "(root)";
    throw new ClaudeOptionsError(key, issue?.message ?? "invalid value");
  }
  const file = result.data;
  const hookPort = file.hookPort === 0 ? 0 : file.hookPort + portOffset;
  if (hookPort > 65535) {
    throw new ClaudeOptionsError("hookPort", "port plus AGENT_HUB_PORT_OFFSET > 65535");
  }
  // The core reports unknown top-level keys; inside `swttch` only the plugin knows them.
  const swttch = typeof raw.swttch === "object" && raw.swttch !== null ? raw.swttch : {};
  return {
    options: {
      ...file,
      hookPort,
      claudeBin: file.claudeBin ? expandHome(file.claudeBin) : defaultClaudeBin(),
      ...(file.sessionHostEntry ? { sessionHostEntry: expandHome(file.sessionHostEntry) } : {}),
      swttch: { ...file.swttch, registryDir: expandHome(file.swttch.registryDir) },
      peerMessageProjects: file.peerMessageProjects.map((path) => expandHome(path)),
    },
    unknownKeys: Object.keys(swttch)
      .filter((key) => !(key in SwttchOptions.shape))
      .map((key) => `swttch.${key}`),
  };
}
