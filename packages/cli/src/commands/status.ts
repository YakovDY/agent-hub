import { AdminProviders, AdminStatus } from "@agent-hub/contract";
import type { Ipc } from "@agent-hub/platform/ipc";
import { adminRequest, CoreUnreachableError, unreachableText } from "../admin-client.ts";
import type { InstallContext } from "../install/context.ts";
import { installPaths } from "../install/context.ts";
import { readManifest } from "../install/manifest.ts";
import { buildService } from "../install/service.ts";
import { Exit, type Io } from "../io.ts";

/** `agent-hub status`: version, epoch, ports, counts and health from `GET /admin/v1/status`. */
export async function statusCommand(
  io: Io,
  socketPath?: string,
  ipc?: Ipc,
  ctx?: InstallContext,
): Promise<Exit> {
  let status: AdminStatus;
  try {
    status = AdminStatus.parse(
      await adminRequest("GET", "/admin/v1/status", {
        ...(socketPath ? { socketPath } : {}),
        ...(ipc ? { ipc } : {}),
      }),
    );
  } catch (error) {
    if (error instanceof CoreUnreachableError) {
      io.err(unreachableText("status", error));
      if (ctx) await serviceLine(io, ctx);
    } else {
      io.err(`agent-hub status: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    return Exit.error;
  }
  const { counts, ports } = status;
  const providers = await providersLine(socketPath, ipc);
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
      ...(providers === null ? [] : [`providers ${providers}`]),
      "",
    ].join("\n"),
  );
  return Exit.ok;
}

/** The core is down: one more stderr line with what the OS says about its service. */
async function serviceLine(io: Io, ctx: InstallContext): Promise<void> {
  try {
    const paths = installPaths(ctx);
    const manifest = readManifest(paths.manifest);
    if (manifest === null) return;
    const service = await buildService(ctx, paths, manifest);
    const state = await service.status();
    const words = !state.loaded
      ? "is not loaded"
      : state.running === null
        ? "is loaded"
        : state.running
          ? "is loaded and running"
          : "is loaded but not running";
    io.err(`agent-hub status: the service (${service.kind}, ${service.label}) ${words}.\n`);
  } catch {
    // The hint is best effort.
  }
}

/**
 * FB-49 P10: the connected providers from `GET /admin/v1/providers`, as `claude 0.1.0 (api 2, on)`
 * (an off one: `(api 2, off: crash_loop)`). Null when the core has no such route (404) or the
 * answer is unusable: the line is left out and `status` still exits 0.
 */
async function providersLine(socketPath?: string, ipc?: Ipc): Promise<string | null> {
  try {
    return formatProviders(
      AdminProviders.parse(
        await adminRequest("GET", "/admin/v1/providers", {
          ...(socketPath ? { socketPath } : {}),
          ...(ipc ? { ipc } : {}),
        }),
      ),
    );
  } catch {
    return null;
  }
}

/** The entries as `claude 0.1.0 (api 2, on)`, joined by `; `; null when there are none. */
export function formatProviders(answer: AdminProviders): string | null {
  if (answer.providers.length === 0) return null;
  return answer.providers
    .map((entry) => {
      const state = entry.state === "off" ? `off: ${entry.offReason ?? "unknown"}` : entry.state;
      return `${entry.id ?? `#${entry.index}`} ${entry.version ?? "?"} (api ${entry.api ?? "?"}, ${state})`;
    })
    .join("; ");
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
