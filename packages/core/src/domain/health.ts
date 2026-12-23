/**
 * `Health` as the core serves it (FB-94): what plugins report with `health.changed`, merged over
 * the default without naming a field, and the core's own `remote` (the tunnel check). A hub where
 * no plugin reports health answers the default alone, as every release before did.
 */
import {
  DEFAULT_HEALTH,
  EventTypes,
  type Health,
  type RemoteHealth,
  type Time,
} from "@agent-hub/contract";
import type { EventBus } from "../events/bus.ts";

export interface HealthReport {
  health: Partial<Health>;
  /** Kept, not published. */
  quiet?: boolean;
  cause?: { source: string; at: Time };
}

export class HealthState {
  private health: Health = DEFAULT_HEALTH;
  private remote: RemoteHealth | undefined;
  private reported = false;
  private readonly bus: EventBus;

  constructor(bus: EventBus) {
    this.bus = bus;
  }

  current(): Health {
    return { ...this.health, ...(this.reported && this.remote ? { remote: this.remote } : {}) };
  }

  apply(report: HealthReport): void {
    const { remote: _coreOwned, ...part } = report.health;
    this.health = { ...this.health, ...part };
    this.reported = true;
    if (report.quiet === true) return;
    const { cause } = report;
    const origin = cause ? { source: cause.source, sourceAt: Date.parse(cause.at) } : null;
    this.bus.withOrigin(origin, () => this.publish());
  }

  setRemote(remote: RemoteHealth): void {
    this.remote = remote;
    this.publish();
  }

  private publish(): void {
    this.bus.publish(EventTypes.healthUpdated, { health: this.current() });
  }
}
