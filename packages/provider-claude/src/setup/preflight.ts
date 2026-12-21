/**
 * Claude's install preflight (story 1.6, criterion 2; moved here by FB-49 P10): read-only
 * checks that must pass before anything changes. Each failure names its check.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import {
  isSetupCannotRun,
  type PreflightCheck,
  type SetupContext,
} from "@agent-hub/contract/provider/setup";
import { claudeInputs, claudePaths, mcpEnv, resolveClaudeBin } from "./inputs.ts";
import { type McpState, mcpGet } from "./mcp.ts";
import { type EventEntry, readEvents, settingsShapeProblem } from "./settings-block.ts";

/** What preflight found, handed back to `plan` and `install`. */
export interface ClaudeState {
  /** Absolute path, or null when no `claude` was found. */
  claudeBin: string | null;
  /** `claude mcp get agent-hub` (E02 story 6); null when `claude` was not usable. */
  mcp: McpState | null;
  events: EventEntry[];
}

function runVersion(bin: string): Promise<string | null> {
  return new Promise((done) => {
    execFile(bin, ["--version"], { timeout: 5000, shell: false, windowsHide: true }, (error) => {
      if (!error) {
        done(null);
        return;
      }
      const code = (error as NodeJS.ErrnoException & { killed?: boolean }).killed
        ? "timed out after 5 s"
        : `failed (${String((error as NodeJS.ErrnoException).code ?? "error")})`;
      done(code);
    });
  });
}

export async function claudePreflight(
  ctx: SetupContext,
): Promise<{ checks: PreflightCheck[]; state: ClaudeState }> {
  const checks: PreflightCheck[] = [];
  const add = (name: string, problem: string | null, okDetail: string) =>
    checks.push({ name, ok: problem === null, detail: problem ?? okDetail });
  const inputs = claudeInputs(ctx);
  const paths = claudePaths(ctx);
  const events = readEvents(inputs.eventsPath);

  let claudeBin: string | null = null;
  let claudeUsable = false;
  let configProblem: string | null = null;
  try {
    claudeBin = resolveClaudeBin(ctx);
  } catch (error) {
    if (!isSetupCannotRun(error)) throw error;
    configProblem = error.message;
    add("config", configProblem, "");
  }
  if (configProblem === null) {
    if (claudeBin === null) {
      add("claudeBin", "claude not found (~/.local/bin/claude or PATH); set claudeBin", "");
    } else {
      const failure = await runVersion(claudeBin);
      claudeUsable = failure === null;
      add("claudeBin", failure === null ? null : `${claudeBin} --version ${failure}`, claudeBin);
    }
  }

  // E02 story 6: the share server is built, and the name `agent-hub` is free or ours.
  add(
    "mcpShare",
    existsSync(inputs.mcpShareMain) ? null : `${inputs.mcpShareMain} is missing; run npm run build`,
    inputs.mcpShareMain,
  );
  let mcp: McpState | null = null;
  if (claudeBin && claudeUsable) {
    mcp = await mcpGet(mcpEnv(ctx), claudeBin);
    add(
      "mcpServer",
      mcp === "foreign"
        ? "another MCP server named agent-hub is registered (claude mcp get agent-hub); remove it first"
        : null,
      mcp === "ours"
        ? "agent-hub (this install)"
        : mcp === "stale"
          ? "agent-hub (another place: replaced)"
          : "agent-hub: not registered",
    );
  }

  let settingsProblem: string | null = null;
  try {
    const state = ctx.files.readState(paths.settings);
    if (state.bytes === null && state.viaLink) {
      settingsProblem = `${paths.settings} is a dangling symlink`;
    } else if (state.bytes !== null) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(state.bytes.toString("utf8"));
      } catch {
        parsed = undefined;
        settingsProblem = `${paths.settings} is not valid JSON`;
      }
      if (settingsProblem === null) settingsProblem = settingsShapeProblem(parsed);
    }
  } catch (error) {
    settingsProblem = `${paths.settings} cannot be read (${String((error as NodeJS.ErrnoException).code ?? "error")})`;
  }
  add("settings", settingsProblem, paths.settings);

  return { checks, state: { claudeBin, mcp, events } };
}
