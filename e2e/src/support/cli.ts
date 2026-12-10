/** Helpers the gate scripts share: the CLI from sources and the env port offset. */
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { REPO_ROOT } from "./paths.ts";

const run = promisify(execFile);

const CLI_MAIN = join(REPO_ROOT, "packages", "cli", "src", "main.ts");

/** `AGENT_HUB_PORT_OFFSET` when set and non-zero, else undefined (a free offset is picked). */
export function envOffset(): number | undefined {
  const raw = process.env.AGENT_HUB_PORT_OFFSET;
  if (raw === undefined || raw === "" || raw === "0") return undefined;
  const offset = Number(raw);
  if (!Number.isInteger(offset) || offset < 1 || offset + 47801 > 65535) {
    throw new Error("AGENT_HUB_PORT_OFFSET must be a positive integer port offset");
  }
  return offset;
}

/** Runs the CLI from sources; resolves its exit code and output (never rejects on exit ≠ 0). */
export async function cli(
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await run(
      process.execPath,
      ["--conditions=development", CLI_MAIN, ...args],
      { env, timeout: 60_000, maxBuffer: 4 * 1024 * 1024 },
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failure = error as { code?: unknown; stdout?: string; stderr?: string };
    return {
      code: typeof failure.code === "number" ? failure.code : -1,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
    };
  }
}
