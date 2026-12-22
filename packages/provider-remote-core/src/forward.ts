/**
 * The seam between the link and the provider protocol. A forwarder turns the mirror into
 * provider events; the sessions and projects of the other hub are added here (R3). This first one
 * reports the link alone.
 */
import type { ProviderContext } from "@agent-hub/contract/provider/v2";
import type { RemoteLink } from "./link.ts";

export type Forwarder = (link: RemoteLink, ctx: ProviderContext) => () => void;

export const forwardNothing: Forwarder = () => () => {};
