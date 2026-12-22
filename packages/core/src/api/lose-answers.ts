/**
 * FB-106, throwaway hubs only (`agent-hub interface try`): for a while, commands run as always but
 * their answers never leave, so an interface can be tried against a lost connection.
 */
import type { Server } from "node:http";

const COMMANDS = /^\/api\/v1\/command(s\/|-outcomes)/;

/** Returns the switch: lose the answers for `seconds` from now (0: stop). */
export function installLoseAnswers(server: Server, now = Date.now): (seconds: number) => void {
  let until = 0;
  server.prependListener("request", (request, response) => {
    if (now() >= until || !COMMANDS.test(request.url ?? "")) return;
    response.end = (() => {
      request.socket.destroy();
      return response;
    }) as typeof response.end;
  });
  return (seconds) => {
    until = now() + seconds * 1000;
  };
}
