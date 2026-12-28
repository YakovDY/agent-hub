/**
 * FB-116: the road through a linked computer (AD-127, AD-128). A core that is linked to another
 * one carries requests to it for a caller it knows; the far core still checks `authorization`
 * itself. Nothing here names an address, a device or a key.
 */
import { z } from "zod";
import { MachineLinkStatus } from "./providers.ts";

/** The caller's token for the gateway; for a road of several steps one per step, comma-separated. */
export const GATEWAY_TOKEN_HEADER = "x-agent-hub-gate";

/** At most this many gateways in one road, none of them twice. */
export const GATEWAY_MAX_STEPS = 3;

export const CoreId = z.string().regex(/^core_[0-9A-HJKMNP-TV-Z]{26}$/);
export type CoreId = z.infer<typeof CoreId>;

/** A computer this core is linked to, as `GET /api/v1/links` names it. */
export const LinkedComputer = z.object({
  coreId: CoreId,
  /** The name this core's user gave it. */
  label: z.string().min(1).max(64),
  link: MachineLinkStatus.shape.link,
});
export type LinkedComputer = z.infer<typeof LinkedComputer>;

export const LinkedComputers = z.object({ items: z.array(LinkedComputer) });
export type LinkedComputers = z.infer<typeof LinkedComputers>;
