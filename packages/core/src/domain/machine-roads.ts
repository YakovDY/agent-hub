/**
 * FB-116 (AD-126): the roads to another computer. A road is its own address, or goes through
 * linked computers that let us (`gateway`), at most `GATEWAY_MAX_STEPS`, none twice. Roads are
 * worked out from what each gateway says it is linked to; only the address is stored.
 *
 * The gate token of a step is our own device's sign-in at that computer, kept here. So the key of
 * a gateway never leaves the core: a link plugin gets tokens only.
 */
import { CORE_GATEWAY_FEATURE, GATEWAY_MAX_STEPS, type LinkedComputer } from "@agent-hub/contract";
import type { ViaRoad } from "@agent-hub/contract/provider/v2";
import { type HubClient, MachineError } from "./machines-client.ts";
import type { MachineRecord } from "./machines-store.ts";

/** A gateway takes its token for 12 h; an older one is replaced before it runs out. */
const TOKEN_RENEW_MS = 11 * 60 * 60_000;
/** A token this young is not replaced again, however often a road is refused. */
const TOKEN_MIN_MS = 2000;

export type Computer = Pick<MachineRecord, "coreId" | "origin" | "deviceId" | "privateKeyJwk">;

/** One way to a computer: the base of its API, and what the gateways on the way need. */
export interface Way {
  /** Core ids of the gateways, the first one first; empty: its own address. */
  via: string[];
  base: string;
  gate: string | null;
}

/**
 * The chains of gateways to `target`, shortest first and in a stable order. The first one has an
 * address of its own; each next one is in the list of the one before; so is the target.
 */
export function chainsTo(
  target: string,
  computers: readonly Pick<Computer, "coreId" | "origin">[],
  lists: ReadonlyMap<string, ReadonlySet<string>>,
  own: string | null,
): string[][] {
  const known = new Set(computers.map((one) => one.coreId));
  const out: string[][] = [];
  const walk = (chain: string[]) => {
    const list = lists.get(chain.at(-1) as string);
    if (!list) return;
    if (list.has(target)) out.push(chain);
    if (chain.length >= GATEWAY_MAX_STEPS) return;
    for (const next of list) {
      if (next === target || next === own || chain.includes(next) || !known.has(next)) continue;
      walk([...chain, next]);
    }
  };
  for (const one of computers) {
    if (one.origin === undefined || one.coreId === target || one.coreId === own) continue;
    walk([one.coreId]);
  }
  return out.sort((a, b) => a.length - b.length || a.join().localeCompare(b.join()));
}

export interface RoadsOptions {
  /** The linked computers, without those being removed. */
  computers: () => Computer[];
  client: HubClient;
  ownCoreId: () => string | null;
  now: () => number;
}

export class MachineRoads {
  private readonly options: RoadsOptions;
  /** What each gateway says it is linked to; one that does not let us is not in here. */
  private readonly lists = new Map<string, LinkedComputer[]>();
  private readonly tokens = new Map<string, { token: string; at: number }>();
  private readonly signing = new Map<string, Promise<string>>();

  constructor(options: RoadsOptions) {
    this.options = options;
  }

  /** Whether that computer lets us use it as a gateway. */
  lets(coreId: string): boolean {
    return this.lists.has(coreId);
  }

  /** What the gateways know: each with the gateway it is known through. */
  listed(): Array<LinkedComputer & { through: string }> {
    return [...this.lists]
      .sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([through, items]) => items.map((item) => ({ ...item, through })));
  }

  chains(target: string): string[][] {
    const lists = new Map(
      [...this.lists].map(([coreId, items]) => [coreId, new Set(items.map((item) => item.coreId))]),
    );
    return chainsTo(target, this.options.computers(), lists, this.options.ownCoreId());
  }

  forget(coreId: string): void {
    this.lists.delete(coreId);
    this.tokens.delete(coreId);
  }

  /** Its token was refused: the next way signs in anew. */
  dropToken(coreId: string): void {
    const held = this.tokens.get(coreId);
    if (held && this.options.now() - held.at >= TOKEN_MIN_MS) this.tokens.delete(coreId);
  }

  private computer(coreId: string): Computer | undefined {
    return this.options.computers().find((one) => one.coreId === coreId);
  }

  /** A client that sends the gate tokens with every request. */
  client(way: Way): HubClient {
    return way.gate === null ? this.options.client : this.options.client.through(way.gate);
  }

  /** The way of one chain to `target`; null when a gateway of it cannot be signed in at. */
  private async way(target: string, via: string[]): Promise<Way | null> {
    const [first = target, ...rest] = [...via, target];
    const origin = this.computer(first)?.origin;
    if (origin === undefined) return null;
    const base = origin + rest.map((coreId) => `/api/v1/via/${coreId}`).join("");
    const gates: string[] = [];
    try {
      for (let step = 0; step < via.length; step += 1) {
        const at = await this.way(via[step] as string, via.slice(0, step));
        if (at === null) return null;
        gates.push(await this.token(via[step] as string, at));
      }
    } catch {
      return null;
    }
    return { via, base, gate: gates.length > 0 ? gates.join(", ") : null };
  }

  /** Our token at a computer, asked for by `way` when none is held. */
  private token(coreId: string, way: Way): Promise<string> {
    const held = this.tokens.get(coreId);
    if (held && this.options.now() - held.at < TOKEN_RENEW_MS) return Promise.resolve(held.token);
    let signing = this.signing.get(coreId);
    if (!signing) {
      signing = (async () => {
        const record = this.computer(coreId);
        if (!record) throw new MachineError("machine_not_found", 404, "Unknown machine.");
        const token = await this.client(way).signInWith(
          way.base,
          record.deviceId,
          record.privateKeyJwk,
        );
        this.tokens.set(coreId, { token, at: this.options.now() });
        return token;
      })().finally(() => this.signing.delete(coreId));
      this.signing.set(coreId, signing);
    }
    return signing;
  }

  /** Every way to a computer: its own address first, then through the others. */
  async ways(target: string): Promise<Way[]> {
    const origin = this.computer(target)?.origin;
    const direct: Way[] = origin === undefined ? [] : [{ via: [], base: origin, gate: null }];
    const vias = await Promise.all(this.chains(target).map((via) => this.way(target, via)));
    return [...direct, ...vias.filter((way): way is Way => way !== null)];
  }

  /** The roads of a computer as its link plugin takes them. */
  async roads(target: string): Promise<ViaRoad[]> {
    const ways = await this.ways(target);
    return ways.flatMap(({ via, base, gate }) => (gate === null ? [] : [{ via, base, gate }]));
  }

  /**
   * Asks a computer what it is linked to. It keeps the last answer while it does not answer,
   * and drops it when it says no (the right was taken back, or it does not do this).
   */
  async learn(coreId: string, features: readonly string[] | undefined): Promise<void> {
    if (features !== undefined && !features.includes(CORE_GATEWAY_FEATURE)) {
      this.lists.delete(coreId);
      return;
    }
    for (const way of await this.ways(coreId)) {
      try {
        const token = await this.token(coreId, way);
        const answer = await this.client(way).links(way.base, token);
        if (answer === "expired") {
          this.tokens.delete(coreId);
          continue;
        }
        if (answer === "refused") this.lists.delete(coreId);
        else if (answer !== null) this.lists.set(coreId, answer);
        return;
      } catch (error) {
        if (!(error instanceof MachineError)) throw error;
        // A gateway on the way may have forgotten us.
        for (const step of way.via) this.dropToken(step);
      }
    }
  }
}
