import { AdminStatus } from "@agent-hub/contract";
import { adminRequest, CoreUnreachableError } from "../admin-client.ts";
import { Exit, type Io } from "../io.ts";

/** `agent-hub status`: version, epoch, ports, counts and health from `GET /admin/v1/status`. */
export async function statusCommand(io: Io, socketPath?: string): Promise<Exit> {
  let status: AdminStatus;
  try {
    status = AdminStatus.parse(
      await adminRequest("GET", "/admin/v1/status", socketPath ? { socketPath } : {}),
    );
  } catch (error) {
    if (error instanceof CoreUnreachableError) {
      io.err("agent-hub status: the core is not running.\n");
    } else {
      io.err(`agent-hub status: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    return Exit.error;
  }
  const { counts, ports } = status;
  const health = Object.entries(status.health)
    .map(([key, value]) => `${key} ${healthValue(value)}`)
    .join(", ");
  io.out(
    [
      `agent-hub core ${status.coreVersion} (API v${status.apiVersion})`,
      `epoch    ${status.epoch}`,
      `pid      ${status.pid}, started ${status.startedAt}`,
      `ports    api ${ports.api}, hook ${ports.hook}`,
      `counts   devices ${counts.devices}, projects ${counts.projects}, sessions ${counts.sessions}, sockets ${counts.sockets}`,
      `health   ${health}`,
      "",
    ].join("\n"),
  );
  return Exit.ok;
}

/** A health entry is a word (`store ok`) or a flat object such as `push`: `enabled true, subscriptions 2`. */
function healthValue(value: unknown): string {
  if (value === null || typeof value !== "object") return String(value);
  const parts = Object.entries(value).map(([key, inner]) => `${key} ${String(inner)}`);
  return `(${parts.join(", ")})`;
}
