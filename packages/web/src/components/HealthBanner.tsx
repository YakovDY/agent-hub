import type { Health } from "@agent-hub/contract";

/** The health banner: shown while the core's `claude agents --json` polls fail. */
export function HealthBanner({ health }: { health: Health }) {
  if (health.agentsPoll !== "failing") return null;
  return (
    <div className="banner health" role="alert" data-banner="agents-poll-failing">
      <strong>Session polling is failing</strong>{" "}
      <span className="muted">
        The core cannot read <code>claude agents --json</code>; states may be out of date.
      </span>
    </div>
  );
}
