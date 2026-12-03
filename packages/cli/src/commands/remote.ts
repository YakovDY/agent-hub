import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { remoteOriginProblem } from "@agent-hub/contract";
import { editAtomically } from "../install/atomic.ts";
import { type InstallContext, installPaths, LAUNCHD_LABEL } from "../install/context.ts";
import { Exit, type Io } from "../io.ts";

const USAGE = "usage: agent-hub remote set-origin <https-url>\n";

/**
 * `agent-hub remote set-origin <https-url>`: validates the tunnel's origin (AD-71) and writes
 * only `remoteOrigin` into `config.json`, atomically, keeping every other key. The core reads
 * its config at start, so the change applies after a restart; nothing is started or stopped here.
 */
export async function remoteCommand(
  args: readonly string[],
  io: Io,
  ctx: InstallContext,
): Promise<Exit> {
  const [sub, origin, ...extra] = args;
  if (sub !== "set-origin" || origin === undefined || extra.length > 0) {
    io.err(`agent-hub remote: ${USAGE}`);
    return Exit.usage;
  }
  const problem = remoteOriginProblem(origin);
  if (problem !== null) {
    io.err(`agent-hub remote set-origin: the origin ${problem}.\n${USAGE}`);
    return Exit.usage;
  }
  const { config } = installPaths(ctx);
  try {
    mkdirSync(dirname(config), { recursive: true, mode: 0o700 });
    editAtomically(config, (before) => {
      let current: Record<string, unknown> = {};
      if (before.bytes !== null) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(before.bytes.toString("utf8"));
        } catch {
          throw new Error(`${config} is not valid JSON; it was not changed`);
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          throw new Error(`${config} must hold a JSON object; it was not changed`);
        }
        current = parsed as Record<string, unknown>;
      }
      if (current.remoteOrigin === origin) return null;
      return {
        write: Buffer.from(`${JSON.stringify({ ...current, remoteOrigin: origin }, null, 2)}\n`),
      };
    });
  } catch (error) {
    io.err(
      `agent-hub remote set-origin: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return Exit.error;
  }
  io.out(
    [
      `remoteOrigin is ${origin} in ${config}.`,
      "The core reads its config at start. Restart it to apply the change:",
      `  launchctl kickstart -k gui/${ctx.uid}/${LAUNCHD_LABEL}`,
      "",
    ].join("\n"),
  );
  return Exit.ok;
}
