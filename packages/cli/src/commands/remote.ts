import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { remoteOriginProblem } from "@agent-hub/contract";
import { editAtomically } from "../install/atomic.ts";
import {
  InstallConfigError,
  type InstallContext,
  installPaths,
  readInstallConfig,
} from "../install/context.ts";
import { restartCommands } from "../install/service.ts";
import { Exit, type Io } from "../io.ts";

const USAGE = "usage: agent-hub remote set-origin <https-url> | agent-hub remote setup\n";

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
  if (sub === "setup") {
    if (args.length > 1) {
      io.err(`agent-hub remote setup: takes no arguments.\n${USAGE}`);
      return Exit.usage;
    }
    return setupSteps(io, ctx);
  }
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
      ...(await restartCommands(ctx)).map((command) => `  ${command}`),
      "",
    ].join("\n"),
  );
  return Exit.ok;
}

/** `agent-hub remote setup`: prints the steps with the configured ports; runs nothing (AD-78). */
async function setupSteps(io: Io, ctx: InstallContext): Promise<Exit> {
  let apiPort: number;
  let hookPort: number;
  try {
    ({ apiPort, hookPort } = readInstallConfig(ctx, installPaths(ctx)));
  } catch (error) {
    if (!(error instanceof InstallConfigError)) throw error;
    io.err(`agent-hub remote setup: ${error.message}.\n`);
    return Exit.error;
  }
  io.out(
    [
      "Set up the private tunnel (this command only prints the steps; it runs nothing):",
      "",
      "1. Install the Tailscale Standalone app on this Mac and on your client devices, in one tailnet.",
      "2. Give this Mac a neutral machine name such as `desk`: no person, client or project names,",
      "   because the name appears in public certificate logs.",
      "3. In the Tailscale admin console, turn on MagicDNS and HTTPS certificates.",
      "4. Map the hub's API port to the tailnet on HTTPS port 47843:",
      `     tailscale serve --bg --https=47843 http://127.0.0.1:${apiPort}`,
      "   Port 443 stays free for local dev servers (DDEV). Any free port works if it matches the origin.",
      `5. Never run \`tailscale funnel\`, and never map the hook port ${hookPort}.`,
      "6. Save the origin, then restart the core:",
      "     agent-hub remote set-origin https://<name>.<tailnet>.ts.net:47843",
      ...(await restartCommands(ctx)).map((command) => `     ${command}`),
      "7. Check the setup:",
      "     agent-hub doctor",
      "8. Pair a device over the tunnel:",
      "     agent-hub pair --remote [--phone]",
      "",
    ].join("\n"),
  );
  return Exit.ok;
}
