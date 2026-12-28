import { z } from "zod";
import { Time } from "./common.ts";
import { PairingCode } from "./devices.ts";
import { Epoch } from "./meta.ts";
import { MachineLink, ProviderState } from "./providers.ts";
import { FormFactor, PairingTarget } from "./remote.ts";

/**
 * Local admin socket (`$AGENT_HUB_HOME/admin.sock`, AD-29). These shapes are for the CLI
 * only and are not part of the interface API's `schema/v1.json`.
 */

/** `POST /admin/v1/pairing-codes` body (optional; E06): the code's target and form factor. */
export const AdminPairingRequest = z.object({
  target: PairingTarget.optional(),
  formFactor: FormFactor.optional(),
});
export type AdminPairingRequest = z.infer<typeof AdminPairingRequest>;

/** `POST /admin/v1/pairing-codes`. */
export const AdminPairingCode = PairingCode;
export type AdminPairingCode = z.infer<typeof AdminPairingCode>;

/** `GET /admin/v1/status`. `health` is open: later stories add the `Health` fields. */
export const AdminStatus = z.object({
  coreVersion: z.string(),
  apiVersion: z.literal(1),
  epoch: Epoch,
  pid: z.number().int(),
  startedAt: Time,
  ports: z.object({
    api: z.number().int(),
    hook: z.number().int(),
  }),
  /**
   * The API on `[::1]` beside `127.0.0.1` (`localhost` stands for both): `taken` when another
   * program listens there, `unavailable` without IPv6. Absent from an older core.
   */
  apiIpv6: z.enum(["on", "taken", "unavailable"]).optional(),
  counts: z.object({
    devices: z.number().int(),
    projects: z.number().int(),
    sessions: z.number().int(),
    sockets: z.number().int(),
  }),
  health: z.looseObject({
    store: z.enum(["ok", "failing"]),
  }),
  /**
   * FB-83 R8: the other computers this hub shows, for `doctor`; absent when there is none. No
   * address or label: `id` is the local name of the entry, `missing` the features it lacks.
   */
  machines: z
    .array(
      z.object({
        id: z.string(),
        link: MachineLink,
        since: Time,
        version: z.string().nullable(),
        missing: z.array(z.string()),
        /** FB-116: the road in use, by local names of entries; empty: its own address. */
        via: z.array(z.string()).optional(),
        /** FB-116: it has no address of its own and no linked computer gives a road to it. */
        noRoad: z.boolean().optional(),
      }),
    )
    .optional(),
});
export type AdminStatus = z.infer<typeof AdminStatus>;

/** `POST /admin/v1/shutdown` answer (202): the core that is stopping. */
export const AdminShutdown = z.object({
  pid: z.number().int(),
  epoch: Epoch,
});
export type AdminShutdown = z.infer<typeof AdminShutdown>;

/**
 * `GET /admin/v1/census` (AD-29, AD-35): what doctor compares with its baseline. Names only:
 * field and key names, unmapped `status` values (≤32 printable characters), Swttch action
 * names and versions. Never paths, titles, prompts or tokens. One exception: `projectNames`
 * (registered project names, E06 AD-78) is for doctor's local machine-name comparison, never printed.
 */
export const AdminCensus = z.object({
  /** Union of top-level hook field names per event (Claude's `hookFieldCensus` storage key). */
  hookFields: z.record(z.string(), z.array(z.string())),
  poll: z.object({
    /** When the last parsed `claude agents --json` poll ended; null before the first. */
    at: Time.nullable(),
    /** Distinct sorted key sets of that poll's rows (every object item, valid or not). */
    rowKeySets: z.array(z.array(z.string())),
    /** `status` values the reducer does not map, seen since the core started. */
    unknownStatuses: z.array(z.string()),
  }),
  swttch: z.object({
    health: z.enum(["ok", "absent", "failing", "disabled"]),
    /** The current backends' `capabilities` (`meta.swttch_capabilities`). */
    backends: z.array(z.object({ actions: z.array(z.string()), version: z.string().nullable() })),
  }),
  /** Distinct sorted key sets of the `meta.json` files read since the core started (E04, AD-70). */
  subagentMetaKeys: z.array(z.array(z.string())).default([]),
  /** `listSessions({dir: <first root>, limit: 1})`: the first item's top-level keys. */
  history: z.object({
    status: z.enum(["ok", "no_project", "empty", "failing"]),
    keys: z.array(z.string()),
  }),
  /**
   * E02 additions (AD-35): when each hook field was last seen (epoch ms as `Time`, null when
   * unknown, e.g. a census persisted before times were kept), the conversation mapper's
   * unrecognized `{type, subtype}` counts since the core started, and the host protocol
   * version the core speaks.
   */
  hookFieldSeen: z.record(z.string(), z.record(z.string(), Time.nullable())).optional(),
  conversation: z
    .object({
      unrecognized: z.array(
        z.object({ type: z.string(), subtype: z.string().nullable(), count: z.number().int() }),
      ),
    })
    .optional(),
  hostProtocol: z.number().int().optional(),
  /**
   * E06 (AD-78): registered project names, for doctor to compare with the tunnel machine name.
   * Compared locally and never printed.
   */
  projectNames: z.array(z.string()).optional(),
});
export type AdminCensus = z.infer<typeof AdminCensus>;

/**
 * `GET /admin/v1/providers` (FB-49, AD-103): every `providers` entry as the runtime sees it,
 * including the ones that never came up. For `agent-hub status` and `doctor`; no session data.
 */
export const AdminProviderEntry = z.object({
  /** Position in `config.providers`. */
  index: z.number().int().min(0),
  /** The provider id once known (accepted or claimed); null before a hello. */
  id: z.string().nullable(),
  name: z.string().nullable(),
  /** The plugin's own version (v1 plugins: "1"). */
  version: z.string().nullable(),
  /** The protocol the plugin speaks (1 or 2); null before a hello. */
  api: z.number().int().nullable(),
  /** The agent CLI the plugin drives (`manifest.agent.name`); null for v1 plugins. */
  agent: z.string().nullable(),
  state: ProviderState,
  /** Why it is off: `bad_hello`, `id_taken`, `api_unsupported`, `flood`, `crash_loop`, … */
  offReason: z.string().nullable(),
});
export type AdminProviderEntry = z.infer<typeof AdminProviderEntry>;

export const AdminProviders = z.object({ providers: z.array(AdminProviderEntry) });
export type AdminProviders = z.infer<typeof AdminProviders>;
