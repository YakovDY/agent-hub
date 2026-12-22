/**
 * The process a Windows logon task runs (FB-82 X9). A task has no environment block, no log
 * files, and Microsoft does not say whether a non-zero exit counts as a failure, so this runner
 * sets the environment, appends the core's output to the logs and starts it again 10 s after a
 * non-zero exit or a signal while the task file exists. A zero exit ends the runner with 0;
 * SIGTERM, SIGINT and SIGHUP go on to the core as SIGTERM and end the runner without a restart.
 *
 *   node service-runner.js --home <dir> --offset <n> [--path-bin <bin>] --out <log> --err <log>
 *        --while <task file> [--retry-ms <n>] -- <node> <core> [args]
 */
import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { delimiter, dirname } from "node:path";

export interface RunnerOptions {
  home: string;
  offset: number;
  pathBin: string | null;
  out: string;
  err: string;
  whileFile: string | null;
  retryMs: number;
  command: string[];
}

export function parseRunnerArgs(argv: readonly string[]): RunnerOptions | string {
  const options: RunnerOptions = {
    home: "",
    offset: 0,
    pathBin: null,
    out: "",
    err: "",
    whileFile: null,
    retryMs: 10_000,
    command: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] as string;
    if (arg === "--") {
      options.command = argv.slice(i + 1) as string[];
      break;
    }
    const value = argv[i + 1];
    if (value === undefined) return `${arg} needs a value`;
    i += 1;
    if (arg === "--home") options.home = value;
    else if (arg === "--offset") options.offset = Number(value);
    else if (arg === "--path-bin") options.pathBin = value;
    else if (arg === "--out") options.out = value;
    else if (arg === "--err") options.err = value;
    else if (arg === "--while") options.whileFile = value;
    else if (arg === "--retry-ms") options.retryMs = Number(value);
    else return `unknown option ${arg}`;
  }
  if (options.command.length === 0) return "no command after --";
  if (options.out === "" || options.err === "") return "--out and --err are required";
  if (!Number.isInteger(options.offset) || !Number.isFinite(options.retryMs)) {
    return "--offset and --retry-ms must be numbers";
  }
  return options;
}

/** The core's environment: `AGENT_HUB_HOME`, the offset and a PATH led by the binary's folder. */
export function runnerEnv(base: NodeJS.ProcessEnv, options: RunnerOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  if (options.home !== "") env.AGENT_HUB_HOME = options.home;
  if (options.offset !== 0) env.AGENT_HUB_PORT_OFFSET = String(options.offset);
  if (options.pathBin !== null) {
    const key = Object.keys(env).find((name) => name.toLowerCase() === "path") ?? "PATH";
    const dir = dirname(options.pathBin);
    env[key] = env[key] ? `${dir}${delimiter}${env[key]}` : dir;
  }
  return env;
}

export async function runService(
  options: RunnerOptions,
  base: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  let stopping = false;
  let child: ChildProcess | null = null;
  let wake: (() => void) | null = null;
  const onSignal = () => {
    stopping = true;
    child?.kill("SIGTERM");
    wake?.();
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, onSignal);
  const [command, ...args] = options.command as [string, ...string[]];
  const env = runnerEnv(base, options);
  try {
    for (;;) {
      if (options.whileFile !== null && !existsSync(options.whileFile)) return 0;
      mkdirSync(dirname(options.out), { recursive: true });
      mkdirSync(dirname(options.err), { recursive: true });
      const outFd = openSync(options.out, "a");
      const errFd = openSync(options.err, "a");
      const exit = await new Promise<{ code: number | null }>((done) => {
        try {
          child = spawn(command, args, {
            env,
            stdio: ["ignore", outFd, errFd],
            windowsHide: true,
          });
        } catch {
          done({ code: 1 });
          return;
        }
        child.once("error", () => done({ code: 1 }));
        child.once("exit", (code) => done({ code }));
      });
      child = null;
      closeSync(outFd);
      closeSync(errFd);
      if (stopping || exit.code === 0) return 0;
      appendFileSync(
        options.err,
        `${new Date().toISOString()} service-runner: the core ended (${exit.code ?? "signal"}); next start in ${options.retryMs} ms\n`,
      );
      if (options.whileFile !== null && !existsSync(options.whileFile)) return 0;
      await new Promise<void>((resume) => {
        const timer = setTimeout(resume, options.retryMs);
        wake = () => {
          clearTimeout(timer);
          resume();
        };
      });
      wake = null;
      if (stopping) return 0;
      if (options.whileFile !== null && !existsSync(options.whileFile)) return 0;
    }
  } finally {
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.off(signal, onSignal);
  }
}

if (import.meta.main) {
  const parsed = parseRunnerArgs(process.argv.slice(2));
  if (typeof parsed === "string") {
    process.stderr.write(`service-runner: ${parsed}\n`);
    process.exitCode = 2;
  } else {
    process.exitCode = await runService(parsed);
  }
}
