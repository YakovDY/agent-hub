/**
 * FB-83 (R2b): the other hubs ("machines") this hub shows. Every route and command here is for a
 * person's device only. Nothing here carries a key, a device id or a pairing link.
 */
import { z } from "zod";
import { Time } from "./common.ts";
import { CoreOs } from "./folders.ts";
import { CoreId } from "./gateway.ts";
import { MachineLinkStatus } from "./providers.ts";

/** The provider id of the machine's link. */
export const MachineId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
export type MachineId = z.infer<typeof MachineId>;

export const MachineLabel = z.string().trim().min(1).max(64);
export type MachineLabel = z.infer<typeof MachineLabel>;

export const Machine = MachineLinkStatus.omit({ roadCores: true }).extend({
  id: MachineId,
  label: z.string().min(1).max(64),
  /** The other hub's address; empty for a computer reached only through another one (FB-116). */
  origin: z.string(),
  addedAt: Time,
  /**
   * FB-116: the road in use, as the machines it goes through, the first one first; empty:
   * direct. Absent: not known.
   */
  via: z.array(MachineId).max(3).optional(),
  /** FB-116: that computer lets this one use it as a way to others. */
  gateway: z.boolean().optional(),
});
export type Machine = z.infer<typeof Machine>;

/** `mp_` + ULID. */
export const MachinePairingId = z.string().regex(/^mp_[0-9A-HJKMNP-TV-Z]{26}$/);
export type MachinePairingId = z.infer<typeof MachinePairingId>;

export const MachinePairingState = z.enum(["pending", "declined", "expired", "failed"]);
export type MachinePairingState = z.infer<typeof MachinePairingState>;

/**
 * A pairing started here and waiting for the other hub's user. An accepted one leaves the list:
 * its machine is in `items`.
 */
export const MachinePairing = z.object({
  pairingId: MachinePairingId,
  origin: z.string(),
  label: z.string(),
  /** Six digits, to compare with the other hub's screen. */
  code: z.string().regex(/^[0-9]{6}$/),
  state: MachinePairingState,
  /** `failed`: an error code (`machine_known`, `machine_is_self`, ...); else null. */
  reason: z.string().nullable(),
  expiresAt: Time,
  /** FB-116: a pairing through that machine (`origin` is then empty) with the computer `coreId`. */
  via: MachineId.optional(),
  coreId: CoreId.optional(),
});
export type MachinePairing = z.infer<typeof MachinePairing>;

/** FB-116: a computer not added here yet that a linked one can carry this hub to. */
export const ReachableComputer = z.object({
  coreId: CoreId,
  /** The name the user of the machine `via` gave it. */
  label: z.string().min(1).max(64),
  /** The machine it is known through. */
  via: MachineId,
  /** That machine's link to it. */
  link: MachineLinkStatus.shape.link,
});
export type ReachableComputer = z.infer<typeof ReachableComputer>;

/** `GET /api/v1/machines` and the data of `machines.changed`. */
export const MachineList = z.object({
  items: z.array(Machine),
  pairings: z.array(MachinePairing),
  /** FB-116: absent from an older hub. */
  reachable: z.array(ReachableComputer).optional(),
});
export type MachineList = z.infer<typeof MachineList>;

/** A hub found in the tailnet. `name` is the computer's tailnet name. */
export const DiscoveredHub = z.object({
  origin: z.string(),
  name: z.string(),
  os: CoreOs.nullable(),
  version: z.string(),
  state: z.enum(["ready", "outdated", "main_outdated"]),
  /** This hub already has a machine at this address. */
  known: z.boolean(),
});
export type DiscoveredHub = z.infer<typeof DiscoveredHub>;

/**
 * `GET /api/v1/machines/discover`. `silent`: the user's online computers where no hub answered
 * (`os` as Tailscale names it). `problem`: why nothing could be looked for (`cli_missing`,
 * `not_running`, `unreadable`; open), else null.
 */
export const MachineDiscovery = z.object({
  hubs: z.array(DiscoveredHub),
  silent: z.array(z.object({ name: z.string(), os: z.string() })),
  problem: z.string().nullable(),
});
export type MachineDiscovery = z.infer<typeof MachineDiscovery>;
