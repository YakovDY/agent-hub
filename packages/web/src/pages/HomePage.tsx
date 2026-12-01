import type { Device } from "@agent-hub/contract";
import { useSocketStatus } from "../app-state.ts";
import { linkTo } from "../router.ts";

const SOCKET_LABEL = {
  idle: "Not connected",
  connecting: "Connecting…",
  live: "Live",
  reconnecting: "Reconnecting…",
} as const;

/** The sidebar home. Projects and sessions arrive with the next stories. */
export function HomePage({ device }: { device: Device }) {
  const socket = useSocketStatus();
  return (
    <section>
      <p className="muted">
        Signed in as <strong>{device.name}</strong> ·{" "}
        <span data-socket={socket}>{SOCKET_LABEL[socket]}</span>
      </p>
      <p className="muted">No projects yet.</p>
      <p>
        <a href="/settings" onClick={linkTo("/settings")}>
          Settings
        </a>
      </p>
    </section>
  );
}
