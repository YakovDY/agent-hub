/**
 * agent-hub session host entry point (AD-39): one detached process per hub-held session,
 * started by the core's launcher with the spec on stdin.
 *
 * Exit codes: 0 stopped or the agent ended, 1 CLI/SDK failure or unusable spec, 70 uncaught
 * error, 75 another host holds this session. The socket file is removed on every exit but 75
 * (where it belongs to the other host).
 */
import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HostExitCodes, hostSocketName } from "@agent-hub/contract/host";
import { SessionHost } from "./host.ts";
import { createHostLog, type HostLog } from "./log.ts";
import { HostServer } from "./server.ts";
import { parseSpec, readStdin } from "./spec.ts";

function errorCode(error: unknown): string {
  return String((error as NodeJS.ErrnoException | null)?.code ?? "unknown");
}

async function main(): Promise<void> {
  process.title = "agent-hub-host";
  const spec = parseSpec(await readStdin());
  if (spec === null) {
    createHostLog(null, "unknown").error("spec_invalid", {});
    process.exit(HostExitCodes.failure);
  }
  process.title = `agent-hub-host ${spec.sessionId.slice(0, 8)}`;
  const log: HostLog = createHostLog(spec.logDir, spec.sessionId);

  let token: string;
  try {
    mkdirSync(spec.hostsDir, { recursive: true, mode: 0o700 });
    chmodSync(spec.hostsDir, 0o700);
    token = readFileSync(spec.tokenPath, "utf8").trim();
    if (token.length === 0) throw Object.assign(new Error("empty token"), { code: "EMPTY" });
  } catch (error) {
    log.error("host_setup_failed", { code: errorCode(error) });
    process.exit(HostExitCodes.failure);
  }

  let host: SessionHost | null = null;
  const server = new HostServer({
    socketPath: join(spec.hostsDir, hostSocketName(spec.sessionId)),
    token,
    log,
    ready: () => (host as SessionHost).readyFrame(),
    onCommand: (frame) => (host as SessionHost).handle(frame),
  });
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

  const running = new SessionHost({
    spec,
    log,
    send: (frame) => server.send(frame),
    onFinish: (_reason, code) => {
      void server.close().finally(() => process.exit(code));
    },
  });
  host = running;

  process.on("uncaughtException", (error) => {
    log.error("uncaught_exception", { name: error.name });
    void running.killCli().finally(() => {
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
