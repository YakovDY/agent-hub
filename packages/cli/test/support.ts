import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const CLI_MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));

export interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** One POSIX-shell word: `script -c` on util-linux takes the whole command as a shell string. */
function shellQuote(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

/**
 * Runs the CLI from sources. With `tty`, it runs under `script`, which gives the CLI a
 * pseudo-terminal on stdin and stdout (stdin of `script` itself is /dev/null): BSD/macOS
 * `script -q /dev/null cmd...`, util-linux `script -qec 'cmd' /dev/null` (X11).
 */
export function runCli(
  args: string[],
  options: { home: string; tty: boolean },
): Promise<CliResult> {
  const command = [process.execPath, "--conditions=development", CLI_MAIN, ...args];
  const [file, ...argv] = !options.tty
    ? command
    : process.platform === "linux"
      ? ["script", "-qec", command.map(shellQuote).join(" "), "/dev/null"]
      : ["/usr/bin/script", "-q", "/dev/null", ...command];
  return new Promise((resolve, reject) => {
    const child = spawn(file ?? "", argv, {
      env: { ...process.env, AGENT_HUB_HOME: options.home },
      stdio: [options.tty ? "ignore" : "pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.stdin?.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), 40_000);
    child.on("error", reject);
    child.on("exit", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

/** `XXXX-XXXX` codes anywhere in a text. */
export const CODE_PATTERN = /[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}/g;
