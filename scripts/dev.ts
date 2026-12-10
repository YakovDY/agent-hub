/**
 * `npm run dev`: the dev core (sources, --watch) on its own home and offset ports, plus the
 * Vite dev server for the web client with /api proxied to the dev core (47900).
 * Never uses ~/.agent-hub or ports 47800/47801. Ctrl-C stops both.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

const children: ChildProcess[] = [
  spawn(process.execPath, ["--conditions=development", "--watch", "packages/core/src/main.ts"], {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      AGENT_HUB_HOME: join(homedir(), ".agent-hub-dev"),
      AGENT_HUB_PORT_OFFSET: "100",
      AGENT_HUB_DEV: "1",
    },
  }),
  spawn(process.execPath, [join(root, "node_modules/vite/bin/vite.js")], {
    cwd: join(root, "packages/web"),
    stdio: "inherit",
  }),
];

let stopping = false;
function stopAll(signal: NodeJS.Signals): void {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
  }
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => stopAll(signal));
}

let remaining = children.length;
let exitCode = 0;
for (const child of children) {
  child.on("exit", (code) => {
    // A child ending on its own stops the other and decides the exit code; after Ctrl-C
    // (or SIGTERM) both are expected to end, by signal or with 0.
    if (!stopping) exitCode = code ?? 1;
    stopAll("SIGTERM");
    remaining -= 1;
    if (remaining === 0) process.exit(exitCode);
  });
}
