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
  if (isRemoteHealth(value)) return remoteLine(value);
  if (value === null || typeof value !== "object") return String(value);
  const parts = Object.entries(value).map(([key, inner]) => `${key} ${String(inner)}`);
  return `(${parts.join(", ")})`;
}

interface RemoteLike {
  state: string;
  reason?: string | null;
  fix?: string | null;
}

function isRemoteHealth(value: unknown): value is RemoteLike {
  return (
    typeof value === "object" &&
    value !== null &&
    "checkedAt" in value &&
    typeof (value as { state?: unknown }).state === "string"
  );
}

/** FB-65: `remote ok`, `remote notConfigured` or `remote down (notRunning; fix: tailscale up)`. */
function remoteLine(remote: RemoteLike): string {
  if (remote.state !== "down") return remote.state;
  const fix = remote.fix ? `; fix: ${remote.fix}` : "";
  return `down (${remote.reason ?? "unknown"}${fix})`;
}
