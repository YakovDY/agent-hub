/**
 * Runs `agent-hub install` or `uninstall` from sources on a throw-away `HOME` for the E04 gate
 * (`run-e04.ts`, step 8). Every system call comes from the environment the gate passes: the
 * recording `launchctl` and `lsof` stubs and a fake built core; `/bin/launchctl`, the real
 * `~/.claude` and `~/.agent-hub` are never reached because `HOME` is the temp one and the
 * `launchctl` of the context is the stub.
 *
 * Usage (env `E04_HOME`, `E04_OFFSET`, `E04_LAUNCHCTL`, `E04_LSOF`, `E04_CORE_MAIN`,
 * `E04_MCP_MAIN`, `E04_NO_TAILSCALE`): node --conditions=development install-driver.ts
 * <install|uninstall> [flags]
 */
import { defaultInstallContext } from "../../packages/cli/src/install/context.ts";
import { run } from "../../packages/cli/src/main.ts";

function need(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  if (name === "E04_HOME" && !value.startsWith("/tmp/") && !value.startsWith("/private/tmp/")) {
    throw new Error("E04_HOME must be a temp dir");
  }
  return value;
}

const ctx = {
  ...defaultInstallContext(),
  env: {
    HOME: need("E04_HOME"),
    AGENT_HUB_PORT_OFFSET: need("E04_OFFSET"),
    PATH: "/usr/bin:/bin",
  },
  coreMain: need("E04_CORE_MAIN"),
  setupInputs: { claude: { mcpShareMain: need("E04_MCP_MAIN") } },
  launchctl: need("E04_LAUNCHCTL"),
  lsof: need("E04_LSOF"),
  tailscaleAppPath: need("E04_NO_TAILSCALE"),
};

process.exitCode = await run(process.argv.slice(2), undefined, ctx);
