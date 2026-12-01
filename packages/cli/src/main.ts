/**
 * `agent-hub` CLI. `pair` and `status` talk to the core over the local admin socket
 * (`$AGENT_HUB_HOME/admin.sock`, AD-29). `install`, `uninstall` and `doctor` arrive with
 * later E01 stories.
 *
 * Exit codes: 0 ok, 1 core not reachable or error, 2 usage or no TTY.
 */
import { pairCommand } from "./commands/pair.ts";
import { statusCommand } from "./commands/status.ts";
import { Exit, type Io, processIo } from "./io.ts";

const USAGE = `Usage: agent-hub <command>

Commands:
  pair     Print a one-time code, URL and QR to pair a device (needs a terminal)
  status   Show the running core's version, epoch, ports, counts and health
`;

const LATER = new Set(["install", "uninstall", "doctor"]);

export async function run(argv: readonly string[], io: Io = processIo): Promise<Exit> {
  const [command, ...rest] = argv;
  if (command === "-h" || command === "--help" || command === "help") {
    io.out(USAGE);
    return Exit.ok;
  }
  if (rest.length > 0 && (command === "pair" || command === "status")) {
    io.err(`agent-hub ${command}: takes no arguments.\n${USAGE}`);
    return Exit.usage;
  }
  if (command === "pair") return pairCommand(io);
  if (command === "status") return statusCommand(io);
  if (command !== undefined && LATER.has(command)) {
    io.err(`agent-hub: command "${command}" is not available yet.\n`);
    return Exit.error;
  }
  io.err(command === undefined ? USAGE : `agent-hub: unknown command "${command}".\n${USAGE}`);
  return Exit.usage;
}

if (import.meta.main) {
  process.exitCode = await run(process.argv.slice(2));
}
