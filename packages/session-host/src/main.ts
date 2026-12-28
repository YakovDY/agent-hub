/**
 * agent-hub session host entry point (AD-39): one detached process per hub-held session,
 * started by the core's launcher with the spec on stdin.
 *
 * Exit codes: 0 stopped (command, idle stop, SIGTERM/SIGINT) or the agent ended, 1 CLI/SDK
 * failure or unusable spec, 70 uncaught error, 75 another host holds this session. The socket
 * file is removed on every exit but 75 (where it belongs to the other host).
 *
 * FB-82 X8: on win32 the host listens on a named pipe, `spec.endpoint` (missing: exit 1), and
 * every connection first proves the host token (see `@agent-hub/platform/ipc`); the pipe name
 * taken is `EADDRINUSE`, exit 75. There is no socket file to probe or remove.
 *
 * FB-7: with `spec.swttchHolder` the host also registers as a Swttch holder (see
 * `swttch-holder.ts`) and removes its entry on every exit path.
 *
 * Signals (AD-39): SIGTERM and SIGINT end the input, take the CLI down within 10 s and exit
 * `signal` (0); a second signal is ignored. SIGHUP is logged and ignored.
 *
 * `AGENT_HUB_HOST_IDLE_STOP_MS` overrides the spec's `idleStopMin` in ms (test knob only: the
 * launcher strips every `AGENT_HUB_*` variable, so a production host never sees it).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileGuard } from "@agent-hub/platform/fs";
import { ipc } from "@agent-hub/platform/ipc";
import { detectLayout } from "@agent-hub/platform/layout";
import { SessionHost } from "./host.ts";
import { createHostLog, type HostLog } from "./log.ts";
import { HostExitCodes, hostSocketName } from "./protocol/v1.ts";
import { HostServer } from "./server.ts";
import { parseSpec, readStdin } from "./spec.ts";
import { hostTitle, SwttchHolder } from "./swttch-holder.ts";

function errorCode(error: unknown): string {
  return String((error as NodeJS.ErrnoException | null)?.code ?? "unknown");
}

/** The test-only idle-stop override in ms, or undefined when unset or not a whole number. */
function idleStopOverride(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+$/.test(value)) return undefined;
  return Number(value);
}

async function main(): Promise<void> {
  process.title = "agent-hub-host";
  const spec = parseSpec(await readStdin());
  if (spec === null) {
    createHostLog(null, "unknown").error("spec_invalid", {});
    process.exit(HostExitCodes.failure);
  }
  // FB-118: from a bundle the title also names the version, which the executable may not.
  process.title = hostTitle(spec.sessionId, detectLayout(import.meta.url).version);
  const log: HostLog = createHostLog(spec.logDir, spec.sessionId);

  // Signals: the host owns its CLI, so it never dies by a signal's default action (which
  // would skip the `exit` handler and leave the socket file behind).
  let host: SessionHost | null = null;
  let signalled = false;
  const onStopSignal = (signal: NodeJS.Signals) => {
    if (signalled) {
      log.info("signal_ignored", { signal, why: "stopping" });
      return;
    }
    signalled = true;
    log.info("signal", { signal });
    // Before the host runs there is no CLI yet: exit at once (the socket, if any, goes too).
    if (host === null) process.exit(HostExitCodes.ok);
    host.terminate("signal");
  };
  process.on("SIGTERM", onStopSignal);
  process.on("SIGINT", onStopSignal);
  process.on("SIGHUP", () => log.info("signal_ignored", { signal: "SIGHUP" }));

  let token: string;
  try {
    fileGuard.secureDirSync(spec.hostsDir);
    token = readFileSync(spec.tokenPath, "utf8").trim();
    if (token.length === 0) throw Object.assign(new Error("empty token"), { code: "EMPTY" });
  } catch (error) {
    log.error("host_setup_failed", { code: errorCode(error) });
    process.exit(HostExitCodes.failure);
  }

  // Pipes (win32): the launcher made the name; a host without one cannot be reached.
  let address = join(spec.hostsDir, hostSocketName(spec.sessionId));
  if (ipc.pipes) {
    if (spec.endpoint === undefined) {
      log.error("host_setup_failed", { code: "NO_ENDPOINT" });
      process.exit(HostExitCodes.failure);
    }
    address = spec.endpoint;
  }
  let server: HostServer;
  try {
    server = new HostServer({
      socketPath: address,
      token,
      log,
      ready: () => (host as SessionHost).readyFrame(),
      afterReady: () => {
        const running = host as SessionHost;
        return [
          running.commandsFrame(),
          running.contextFrame(),
          running.backgroundFrame(),
          running.suggestionFrame(),
        ].filter((frame): frame is NonNullable<typeof frame> => frame !== null);
      },
      onCommand: (frame) => (host as SessionHost).handle(frame),
    });
  } catch (error) {
    // Pipes: a token too short for the handshake.
    log.error("host_setup_failed", { code: errorCode(error) });
    process.exit(HostExitCodes.failure);
  }
  process.on("exit", () => server.removeSocket());

  let locked: "ok" | "locked";
  try {
    locked = await server.listen();
  } catch (error) {
    log.error("listen_failed", { code: errorCode(error) });
    process.exit(HostExitCodes.failure);
  }
  if (locked === "locked") {
    log.warn("host_locked", {});
    process.exit(HostExitCodes.locked);
  }

  const idleStopMs = idleStopOverride(process.env.AGENT_HUB_HOST_IDLE_STOP_MS);
  // FB-7: the Swttch holder (entry + control route), only when the core's spec asks for it.
  let holder: SwttchHolder | null = null;
  process.on("exit", () => holder?.removeEntrySync());
  const running = new SessionHost({
    spec,
    log,
    ...(idleStopMs !== undefined ? { idleStopMs } : {}),
    send: (frame) => server.send(frame),
    onReady: (claudePid) => {
      if (spec.swttchHolder === undefined || host === null) return;
      const created = new SwttchHolder({
        registryDir: spec.swttchHolder.registryDir,
        sessionId: spec.sessionId,
        cwd: spec.cwd,
        host,
        log,
      });
      holder = created;
      created.start(claudePid).catch(() => log.warn("swttch_holder_failed", {}));
    },
    onFinish: (_reason, code) => {
      const closing = holder?.close() ?? Promise.resolve();
      void closing
        .catch(() => {})
        .then(() => server.close())
        .finally(() => process.exit(code));
    },
  });
  host = running;

  process.on("uncaughtException", (error) => {
    log.error("uncaught_exception", { name: error.name });
    void running.killCli().finally(() => {
      holder?.removeEntrySync();
      server.removeSocket();
      process.exit(HostExitCodes.uncaught);
    });
  });
  // The SDK may reject promises nobody awaits once the CLI is gone; the stream's own failure
  // path decides the exit, so these are only logged.
  process.on("unhandledRejection", (error) => {
    log.warn("unhandled_rejection", { name: error instanceof Error ? error.name : "unknown" });
  });

  log.info("host_started", {
    mode: spec.mode,
    pid: process.pid,
    permissionMode: spec.permissionMode ?? null,
  });
  running.start();
}

await main();
