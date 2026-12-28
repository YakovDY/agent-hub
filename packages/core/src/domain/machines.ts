/**
 * FB-83/FB-99: the machines of this hub (AD-120, AD-122). It keeps the records, pairs with
 * another hub (the matching code, or a pairing link), finds hubs in the tailnet and tells the
 * runtime which links to run. A step that fails leaves nothing behind: no file, no worker, and a
 * device already accepted over there is revoked.
 *
 * FB-116: a computer may also be added and reached through a linked one (`machine-roads.ts`);
 * the link plugins get the roads from here.
 *
 * Logs carry machine and pairing ids and codes only: never a key, a token, a nonce, a code, a
 * host name or an origin.
 */
import {
  CORE_GATEWAY_FEATURE,
  type DeviceRight,
  ErrorCodes,
  hubPageOrigin,
  type Machine,
  type MachineDiscovery,
  type MachineLinkStatus,
  type MachineList,
  type MachinePairing,
  type PublicKeyJwk,
  type ReachableComputer,
  toTime,
} from "@agent-hub/contract";
import type { ViaRoad } from "@agent-hub/contract/provider/v2";
import { ulid } from "ulid";
import type { Logger } from "../log.ts";
import type { TailscaleExec } from "../remote-check.ts";
import { MachineRoads } from "./machine-roads.ts";
import {
  HubClient,
  type HubMeta,
  MachineError,
  machineOrigin,
  parsePairingLink,
} from "./machines-client.ts";
import { discover } from "./machines-discovery.ts";
import { type MachineRecord, MachineStore } from "./machines-store.ts";

const POLL_MS = 2000;
const MAX_PENDING = 3;
/**
 * How long a pair request lives, counted here from its creation. The other side's `expiresAt` is
 * not used: a computer in the middle could keep the code on the screen, and a clock may be wrong.
 */
const REQUEST_MS = 5 * 60_000;
/** When to try again to revoke a device that a failed pairing left on the other hub. */
const CLEANUP_MS: readonly number[] = [5000, 30_000, 120_000, 600_000];
/** FB-116: how often the gateways are asked what they are linked to. */
const LEARN_MS = 60_000;
/** While a right was just asked for, or a page looks: its answer should show soon. */
const EAGER_MS = 5000;
const EAGER_FOR_MS = 5 * 60_000;

/** What the machines need of the provider runtime (the domain does not import it). */
export interface MachineRuntime {
  /** Starts the link of a record; false when the id is in use. */
  add(record: MachineRecord): boolean;
  remove(id: string): Promise<void>;
  reconnect(id: string): Promise<void>;
  rename(id: string, label: string): void;
  takenIds(): readonly string[];
  /** The link as the provider shows it; null before the runtime knows it. */
  status(id: string): MachineLinkStatus | null;
  /** FB-116: hands the link the computer's own address and the roads through others. */
  roads(id: string, origin: string | null, roads: ViaRoad[]): void;
}

export interface MachinesOptions {
  /** `<home>/machines`. */
  dir: string;
  log: Logger;
  runtime: MachineRuntime;
  publish: (list: MachineList) => void;
  /** Drops what the link's plugin stored. */
  forgetState: (id: string) => void;
  clientVersion: string;
  /** Our boot epoch and core id: the other hub must be neither. */
  epoch: string;
  ownCoreId: () => string | null;
  ownOrigin: () => string | null;
  /** The name the other hub shows when it asks its user to confirm. */
  deviceName: () => string;
  tailscale: () => TailscaleExec | null;
  fetch?: typeof fetch;
  now?: () => number;
  pollMs?: number;
  cleanupMs?: readonly number[];
  learnMs?: number;
  /** Is version `a` newer than `b`. */
  newer?: (a: string, b: string) => boolean;
}

interface Keys {
  publicKey: PublicKeyJwk;
  privateKeyJwk: MachineRecord["privateKeyJwk"];
}

/** FB-126: the name the user gave here, and one to use when the computer tells none. */
interface Names {
  given?: string | undefined;
  known?: string | undefined;
}

/** Whom a pairing is with: an address, or a computer reached through a linked one. */
type Target = { origin: string } | { coreId: string; through: string };

const targetKey = (target: Target) => ("origin" in target ? target.origin : target.coreId);

/** How the other computer is asked right now. */
interface Reach {
  base: string;
  client: HubClient;
}

interface Pending {
  target: Target;
  view: MachinePairing;
  keys: Keys;
  names: Names;
  requestId: string;
  clientNonce: string;
  /** From then on nothing is accepted any more. */
  deadline: number;
  /** Our device there, once accepted. */
  deviceId: string | null;
  /** Cancelled by the user: an acceptance that still comes is revoked. */
  cancelled: boolean;
  timer: NodeJS.Timeout | null;
}

async function newKeys(): Promise<Keys> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const { x, y } = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return {
    publicKey: { kty: "EC", crv: "P-256", x: x ?? "", y: y ?? "" },
    privateKeyJwk: jwk as MachineRecord["privateKeyJwk"],
  };
}

function numbers(version: string): number[] {
  return (version.split(/[-+]/)[0] ?? "").split(".").map((part) => Number(part) || 0);
}

function newerVersion(a: string, b: string): boolean {
  const left = numbers(a);
  const right = numbers(b);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

/** The computer's name in an address: the first label of a host name. */
function hostLabel(origin: string): string {
  const url = new URL(origin);
  if (/^[\d.]+$|^\[|^localhost$/.test(url.hostname)) {
    return url.port ? `hub-${url.port}` : "hub";
  }
  return url.hostname.split(".")[0] ?? url.hostname;
}

function slug(text: string): string {
  const base = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, 24)
    .replace(/-+$/, "");
  return base;
}

export class Machines {
  private readonly options: MachinesOptions;
  private readonly store: MachineStore;
  private readonly client: HubClient;
  private readonly now: () => number;
  private readonly newer: (a: string, b: string) => boolean;
  private readonly records = new Map<string, MachineRecord>();
  private loaded = false;
  private readonly pending = new Map<string, Pending>();
  /** Pairings on their way to `pending`, by their target. */
  private readonly opening = new Map<string, Promise<MachinePairing>>();
  private readonly removing = new Map<string, Promise<{ revoked: boolean }>>();
  private readonly cleanups = new Set<NodeJS.Timeout>();
  private discovering: Promise<MachineDiscovery> | null = null;
  private readonly unlinked = new Set<(coreId: string) => void>();
  private published = "";
  private stopped = false;
  private readonly roads: MachineRoads;
  /** The machines whose link is up, to notice one that comes up. */
  private readonly online = new Set<string>();
  /** What each link was last given, as text. */
  private readonly pushed = new Map<string, string>();
  /** Learning and handing out run one after another. */
  private work: Promise<void> = Promise.resolve();
  private learnTimer: NodeJS.Timeout | null = null;
  private learnedAt = 0;
  private eagerUntil = 0;

  constructor(options: MachinesOptions) {
    this.options = options;
    this.store = new MachineStore(options.dir, options.log);
    this.client = new HubClient(options.fetch);
    this.now = options.now ?? Date.now;
    this.newer = options.newer ?? newerVersion;
    this.roads = new MachineRoads({
      computers: () => [...this.records.values()],
      client: this.client,
      ownCoreId: options.ownCoreId,
      now: this.now,
    });
  }

  /** Starts a link for every record; a record that is this hub or a double is not started. */
  load(): void {
    this.loaded = true;
    for (const record of this.store.load()) {
      const double = [...this.records.values()].some((other) => other.coreId === record.coreId);
      const self = record.coreId === this.options.ownCoreId();
      if (self || double || !this.start(record)) {
        this.options.log.warn("machine_file_skipped", { machine: record.id });
        continue;
      }
      this.records.set(record.id, record);
    }
    this.changed();
    this.schedulePoll();
  }

  /** False when the runtime does not take the link. */
  private start(record: MachineRecord): boolean {
    try {
      return this.options.runtime.add(record);
    } catch {
      return false;
    }
  }

  stop(): void {
    this.stopped = true;
    for (const pairing of this.pending.values()) {
      if (pairing.timer) clearTimeout(pairing.timer);
    }
    for (const timer of this.cleanups) clearTimeout(timer);
    this.cleanups.clear();
    if (this.learnTimer) clearTimeout(this.learnTimer);
  }

  // --- reads ------------------------------------------------------------------------------

  private machine(record: MachineRecord): Machine {
    const status = this.options.runtime.status(record.id);
    const via = status?.roadCores?.map((coreId) => this.byCore(coreId)?.id);
    return {
      id: record.id,
      label: record.label,
      origin: record.origin ?? "",
      addedAt: record.addedAt,
      coreId: record.coreId,
      // What the other hub says of itself is data: only a pure page address comes through.
      pageOrigin: hubPageOrigin(status?.remoteOrigin) ?? hubPageOrigin(record.origin),
      gateway: this.roads.lets(record.coreId),
      ...(via?.every((id) => id !== undefined) ? { via: via as string[] } : {}),
      link: status?.link ?? "connecting",
      since: status?.since ?? record.addedAt,
      lastSeenAt: status?.lastSeenAt ?? null,
      version: status?.version ?? null,
      os: status?.os ?? record.os ?? null,
      ...(status?.features ? { features: status.features } : {}),
    };
  }

  /**
   * Whether the pairing of `since` (ms) is over: removed here, also when another one took its id
   * later. That one may be another computer, which would truly say it never got the command.
   */
  gone(id: string, since: number): boolean {
    if (!this.loaded) return false;
    const record = this.records.get(id);
    return record === undefined || Date.parse(record.addedAt) > since;
  }

  /** FB-116: no address of its own, and no gateway that lets us leads to it. */
  roadless(id: string): boolean {
    const record = this.records.get(id);
    return (
      record !== undefined &&
      record.origin === undefined &&
      this.roads.chains(record.coreId).length === 0
    );
  }

  private byCore(coreId: string): MachineRecord | undefined {
    return [...this.records.values()].find((record) => record.coreId === coreId);
  }

  /** FB-116: what the gateways know and this hub does not have yet, one row each. */
  private reachable(): ReachableComputer[] {
    const found = new Map<string, ReachableComputer>();
    for (const { coreId, label, link, through } of this.roads.listed()) {
      const via = this.byCore(through)?.id;
      if (via === undefined || coreId === this.options.ownCoreId() || this.byCore(coreId)) continue;
      // Of several, one that reaches it now.
      if (!found.has(coreId) || (link === "online" && found.get(coreId)?.link !== "online")) {
        found.set(coreId, { coreId, label, via, link });
      }
    }
    return [...found.values()];
  }

  list(): MachineList {
    return {
      reachable: this.reachable(),
      items: [...this.records.values()].map((record) => this.machine(record)),
      pairings: [...this.pending.values()]
        .filter((pairing) => !pairing.cancelled)
        .map((pairing) => pairing.view),
    };
  }

  /**
   * FB-116: what the road may lead to, with the address only the core uses. Only computers with an
   * address of their own: the gateway goes nowhere but to an address of a record.
   */
  links(): Array<{ coreId: string; label: string; origin: string; link: Machine["link"] }> {
    return [...this.records.values()].flatMap((record) => {
      const { coreId, origin } = record;
      if (origin === undefined || this.removing.has(record.id)) return [];
      const { label, link } = this.machine(record);
      return [{ coreId, label, origin, link }];
    });
  }

  /** Called as soon as a computer is being removed. */
  onUnlinked(listener: (coreId: string) => void): () => void {
    this.unlinked.add(listener);
    return () => this.unlinked.delete(listener);
  }

  /** Publishes `machines.changed` when the list differs from the last one sent. */
  changed(): void {
    this.keepFacts();
    this.watchLinks();
    this.publishList();
  }

  /** What a link tells of its computer and the record keeps: the name it follows, the system. */
  private keepFacts(): void {
    for (const record of [...this.records.values()]) {
      if (this.removing.has(record.id)) continue;
      const status = this.options.runtime.status(record.id);
      const followed =
        record.follows === "name" || (record.follows === "custom" && status?.deviceNameCustom);
      const label = (followed && status?.deviceName) || record.label;
      const os = status?.os ?? record.os;
      if (label === record.label && os === record.os) continue;
      const next: MachineRecord = { ...record, label, ...(os ? { os } : {}) };
      try {
        this.store.write(next);
      } catch {
        this.options.log.warn("machine_file_unwritable", { machine: record.id });
        continue;
      }
      this.records.set(next.id, next);
      if (label !== record.label) this.options.runtime.rename(next.id, label);
    }
  }

  // --- roads (FB-116) ---------------------------------------------------------------------

  /** A link that came up is asked what it knows; one that is not paired any more is forgotten. */
  private watchLinks(): void {
    const came: MachineRecord[] = [];
    for (const record of this.records.values()) {
      const link = this.options.runtime.status(record.id)?.link;
      if (link === "online" && !this.online.has(record.id)) came.push(record);
      if (link === "online") this.online.add(record.id);
      else this.online.delete(record.id);
      if (link === "unpaired") this.roads.forget(record.coreId);
    }
    if (came.length > 0) void this.refresh(came);
  }

  private run(job: () => Promise<void>): Promise<void> {
    this.work = this.work
      .then(() => (this.stopped ? undefined : job()))
      .catch(() => {
        this.options.log.warn("machine_roads_failed", {});
      });
    return this.work;
  }

  /** Asks these computers (default: all that are up) and hands every link its roads. */
  refresh(records?: readonly MachineRecord[]): Promise<void> {
    return this.run(async () => {
      const ask = records ?? [...this.records.values()].filter((one) => this.online.has(one.id));
      if (records === undefined) this.learnedAt = this.now();
      await Promise.all(
        ask.map((record) =>
          this.roads.learn(record.coreId, this.options.runtime.status(record.id)?.features),
        ),
      );
      await this.handOut();
      this.publishList();
    });
  }

  /** A page looks: asked again unless that was just done. */
  refreshSoon(): void {
    if (this.now() - this.learnedAt >= EAGER_MS && this.online.size > 0) void this.refresh();
  }

  /** `force`: these links wait for their roads, changed or not. */
  private async handOut(force: readonly string[] = []): Promise<void> {
    for (const record of [...this.records.values()]) {
      const roads = await this.roads.roads(record.coreId);
      // Removed while its gateways were asked.
      if (this.records.get(record.id) === undefined) continue;
      const origin = record.origin ?? null;
      const text = JSON.stringify([origin, roads]);
      // Nothing to say to a link that never had a road through others.
      if (roads.length === 0 && !this.pushed.has(record.id) && !force.includes(record.id)) continue;
      if (text === this.pushed.get(record.id) && !force.includes(record.id)) continue;
      this.pushed.set(record.id, text);
      this.options.runtime.roads(record.id, origin, roads);
    }
  }

  /** A link's road was refused by a gateway: sign in there anew and hand the roads again. */
  roadRefused(id: string, via: readonly string[]): void {
    void this.run(async () => {
      for (const coreId of via) {
        this.roads.dropToken(coreId);
        const gate = this.byCore(coreId);
        if (gate) {
          await this.roads.learn(coreId, this.options.runtime.status(gate.id)?.features);
        }
      }
      await this.handOut([id]);
      this.publishList();
    });
  }

  /** The right `gateway` was asked of a computer: its answer is looked for more often. */
  expectRight(): void {
    this.eagerUntil = this.now() + EAGER_FOR_MS;
    this.schedulePoll();
  }

  private schedulePoll(): void {
    if (this.stopped) return;
    if (this.learnTimer) clearTimeout(this.learnTimer);
    const eager = this.now() < this.eagerUntil;
    this.learnTimer = setTimeout(
      () => void this.refresh().then(() => this.schedulePoll()),
      this.options.learnMs ?? (eager ? EAGER_MS : LEARN_MS),
    );
    this.learnTimer.unref();
  }

  private publishList(): void {
    const list = this.list();
    const text = JSON.stringify(list);
    if (text === this.published) return;
    this.published = text;
    this.options.publish(list);
  }

  /** Two dialogs share one search. */
  discover(): Promise<MachineDiscovery> {
    this.discovering ??= discover({
      exec: this.options.tailscale(),
      client: this.client,
      epoch: this.options.epoch,
      knownOrigins: new Set([...this.records.values()].flatMap((record) => record.origin ?? [])),
      clientVersion: this.options.clientVersion,
      newer: this.newer,
    }).finally(() => {
      this.discovering = null;
    });
    return this.discovering;
  }

  // --- pairing ----------------------------------------------------------------------------

  private known(origin: string): boolean {
    return [...this.records.values()].some((record) => record.origin === origin);
  }

  /** How a target is asked now; null: no way to it answers. */
  private async reach(target: Target): Promise<Reach | null> {
    if ("origin" in target) return { base: target.origin, client: this.client };
    const ways = await this.roads.ways(target.coreId);
    for (const way of ways.filter((one) => one.via.at(-1) === target.through)) {
      const client = this.roads.client(way);
      try {
        await client.meta(way.base);
        return { base: way.base, client };
      } catch (error) {
        if (!(error instanceof MachineError)) throw error;
      }
    }
    return null;
  }

  private async check(target: Target, reach: Reach): Promise<HubMeta> {
    if ("origin" in target && target.origin === this.options.ownOrigin()) {
      throw new MachineError(ErrorCodes.machineIsSelf, 409, "This address is this hub.");
    }
    if ("origin" in target && this.known(target.origin)) {
      throw new MachineError(ErrorCodes.machineKnown, 409, "This hub is already connected.");
    }
    const meta = await reach.client.meta(reach.base);
    if (meta.epoch === this.options.epoch) {
      throw new MachineError(ErrorCodes.machineIsSelf, 409, "This address is this hub.");
    }
    if (meta.apiVersion > 1 || this.newer(meta.minClientVersion, this.options.clientVersion)) {
      throw new MachineError(ErrorCodes.hubOutdated, 409, "Update this hub.");
    }
    if (!HubClient.linkable(meta)) {
      throw new MachineError(ErrorCodes.machineOutdated, 409, "Update the other hub.");
    }
    return meta;
  }

  async pair(input: {
    origin?: string | undefined;
    link?: string | undefined;
    via?: string | undefined;
    coreId?: string | undefined;
    label?: string | undefined;
  }): Promise<{ machine: Machine | null; pairing: MachinePairing | null }> {
    if (input.link !== undefined) {
      const link = parsePairingLink(input.link);
      if (!link) {
        throw new MachineError(ErrorCodes.machineLinkInvalid, 400, "Not a pairing link.");
      }
      const target = { origin: link.origin };
      const reach = { base: link.origin, client: this.client };
      await this.check(target, reach);
      const keys = await newKeys();
      const deviceId = await this.client.pairWithCode(
        link.origin,
        link.code,
        this.options.deviceName(),
        keys.publicKey,
      );
      try {
        const names = { given: input.label };
        const machine = await this.finish(target, reach, names, keys, deviceId);
        this.changed();
        return { machine, pairing: null };
      } catch (error) {
        await this.abandon(target, deviceId, keys.privateKeyJwk);
        throw error;
      }
    }
    let target: Target;
    let known: string | undefined;
    if (input.via !== undefined && input.coreId !== undefined) {
      const found = await this.throughMachine(input.via, input.coreId);
      target = { coreId: input.coreId, through: found.through };
      known = found.label;
    } else {
      const origin = machineOrigin(input.origin ?? "");
      if (!origin) {
        throw new MachineError(ErrorCodes.machineAddressInvalid, 400, "Not a hub address.");
      }
      target = { origin };
    }
    const key = targetKey(target);
    const open = [...this.pending.values()].filter(
      (pairing) => !pairing.cancelled && pairing.view.state === "pending",
    );
    const same = open.find((pairing) => targetKey(pairing.target) === key);
    if (same) return { machine: null, pairing: same.view };
    let opening = this.opening.get(key);
    if (!opening) {
      if (open.length + this.opening.size >= MAX_PENDING) {
        throw new MachineError(ErrorCodes.pairRequestsFull, 429, "Too many pairings are open.");
      }
      opening = this.open(target, { given: input.label, known }).finally(() =>
        this.opening.delete(key),
      );
      this.opening.set(key, opening);
    }
    return { machine: null, pairing: await opening };
  }

  /** FB-116: the computer `coreId` as the machine `via` knows it now. */
  private async throughMachine(via: string, coreId: string) {
    const gate = this.record(via);
    if (coreId === this.options.ownCoreId()) {
      throw new MachineError(ErrorCodes.machineIsSelf, 409, "That computer is this one.");
    }
    if (this.byCore(coreId)) {
      throw new MachineError(ErrorCodes.machineKnown, 409, "This hub is already connected.");
    }
    await this.refresh([gate]);
    const found = this.roads
      .listed()
      .find((item) => item.through === gate.coreId && item.coreId === coreId);
    if (!found) {
      throw new MachineError(
        ErrorCodes.machineUnreachable,
        502,
        "That computer cannot be reached through this one.",
      );
    }
    return found;
  }

  private async open(target: Target, names: Names): Promise<MachinePairing> {
    const reach = await this.reach(target);
    if (!reach) {
      throw new MachineError(ErrorCodes.machineUnreachable, 502, "The other hub does not answer.");
    }
    const meta = await this.check(target, reach);
    const keys = await newKeys();
    const clientNonce = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
      "base64url",
    );
    const startedAt = this.now();
    // An older hub refuses the whole request for a right's name it does not know.
    const rights: DeviceRight[] = meta.features.includes(CORE_GATEWAY_FEATURE)
      ? ["projects", "gateway"]
      : ["projects"];
    const request = await reach.client.requestPairing(
      reach.base,
      this.options.deviceName(),
      keys.publicKey,
      clientNonce,
      rights,
    );
    const through =
      "origin" in target ? null : { via: this.byCore(target.through)?.id, coreId: target.coreId };
    const pairing: Pending = {
      target,
      view: {
        pairingId: `mp_${ulid()}`,
        origin: "origin" in target ? target.origin : "",
        label:
          names.given ?? names.known ?? ("origin" in target ? hostLabel(target.origin) : "hub"),
        code: "",
        state: "pending",
        reason: null,
        expiresAt: toTime(startedAt + REQUEST_MS),
        ...(through?.via ? { via: through.via, coreId: through.coreId } : {}),
      },
      keys,
      names,
      requestId: request.requestId,
      clientNonce,
      deadline: startedAt + REQUEST_MS,
      deviceId: null,
      cancelled: false,
      timer: null,
    };
    try {
      const code = await reach.client.revealPairing(
        reach.base,
        request,
        keys.publicKey,
        clientNonce,
      );
      pairing.view = { ...pairing.view, code };
    } catch (error) {
      // The request may be on the other hub's screen all the same: an acceptance is watched for
      // and revoked.
      pairing.cancelled = true;
      this.pending.set(pairing.view.pairingId, pairing);
      this.schedule(pairing);
      throw error;
    }
    // An ended pairing with the same computer is replaced.
    for (const [id, other] of this.pending) {
      if (targetKey(other.target) === targetKey(target) && other.view.state !== "pending") {
        this.pending.delete(id);
      }
    }
    this.pending.set(pairing.view.pairingId, pairing);
    this.options.log.info("machine_pairing", { pairing: pairing.view.pairingId });
    this.schedule(pairing);
    this.changed();
    return pairing.view;
  }

  private schedule(pairing: Pending): void {
    if (this.stopped) return;
    pairing.timer = setTimeout(() => {
      pairing.timer = null;
      void this.poll(pairing);
    }, this.options.pollMs ?? POLL_MS);
    pairing.timer.unref();
  }

  private end(pairing: Pending, state: MachinePairing["state"], reason: string | null): void {
    this.options.log.info("machine_pairing_ended", {
      pairing: pairing.view.pairingId,
      state,
      reason,
    });
    if (pairing.cancelled) {
      this.pending.delete(pairing.view.pairingId);
      return;
    }
    pairing.view = { ...pairing.view, state, reason };
    this.changed();
  }

  private async poll(pairing: Pending): Promise<void> {
    if (this.stopped) return;
    const { target } = pairing;
    const reach = await this.reach(target);
    const answer =
      pairing.deviceId !== null
        ? { deviceId: pairing.deviceId }
        : reach &&
          (await reach.client.pairingStatus(
            reach.base,
            pairing.requestId,
            pairing.clientNonce,
            Math.max(1000, Math.min(10_000, pairing.deadline - this.now())),
          ));
    if (this.stopped) return;
    const over = this.now() >= pairing.deadline;
    if (over && answer && "deviceId" in answer) {
      await this.abandon(target, answer.deviceId, pairing.keys.privateKeyJwk);
      this.end(pairing, "expired", null);
      return;
    }
    if (answer && "deviceId" in answer) {
      pairing.deviceId = answer.deviceId;
      try {
        if (!reach) {
          throw new MachineError(ErrorCodes.machineUnreachable, 502, "No way to the other hub.");
        }
        await this.finish(
          target,
          reach,
          pairing.names,
          pairing.keys,
          answer.deviceId,
          () => pairing.cancelled,
        );
        this.pending.delete(pairing.view.pairingId);
        this.changed();
      } catch (error) {
        const code = error instanceof MachineError ? error.code : ErrorCodes.internal;
        if (code === ErrorCodes.machineUnreachable) {
          // Accepted in time, but the hub went away: asked again until the request is over.
          this.schedule(pairing);
          return;
        }
        await this.abandon(target, answer.deviceId, pairing.keys.privateKeyJwk);
        this.end(pairing, "failed", code);
      }
      return;
    }
    if (answer && answer.status !== "pending") {
      this.end(pairing, answer.status, null);
      return;
    }
    if (over) {
      this.end(pairing, "expired", null);
      return;
    }
    this.schedule(pairing);
  }

  /**
   * The other hub accepted the device: check who it is, write the record, start the link. A
   * failure leaves nothing here; the caller then abandons the device over there.
   */
  private async finish(
    target: Target,
    { base, client }: Reach,
    names: Names,
    keys: Keys,
    deviceId: string,
    cancelled: () => boolean = () => false,
  ): Promise<Machine> {
    const token = await client.signInWith(base, deviceId, keys.privateKeyJwk);
    const { coreId, deviceName, custom } = await client.identity(base, token);
    if (coreId === null) {
      throw new MachineError(ErrorCodes.machineOutdated, 409, "Update the other hub.");
    }
    if (coreId === this.options.ownCoreId()) {
      throw new MachineError(ErrorCodes.machineIsSelf, 409, "This address is this hub.");
    }
    if ("coreId" in target && coreId !== target.coreId) {
      throw new MachineError(ErrorCodes.machineUnreachable, 502, "Another computer answered.");
    }
    const origin = "origin" in target ? target.origin : undefined;
    const known = () => new MachineError(ErrorCodes.machineKnown, 409, "Already connected.");
    const same = this.byCore(coreId);
    if ((origin !== undefined && this.known(origin)) || (same && (same.origin || !origin))) {
      throw known();
    }
    // The user may have cancelled while the hub was answering.
    if (cancelled()) {
      throw new MachineError(ErrorCodes.machinePairingNotFound, 404, "Cancelled.");
    }
    if (same && origin !== undefined) {
      // A computer reached through another one has an address too. It keeps the device (and
      // the rights) it has, if that one works there; the new device goes.
      await this.client.signInWith(origin, same.deviceId, same.privateKeyJwk).catch(() => {
        throw known();
      });
      await client.revoke(base, token, deviceId).catch(() => false);
      return this.addressed(same, origin);
    }
    const name =
      names.given ??
      (custom ? deviceName : null) ??
      names.known ??
      deviceName ??
      (origin === undefined ? "hub" : hostLabel(origin));
    const common = {
      id: this.freeId(name, origin),
      label: name,
      deviceId,
      privateKeyJwk: keys.privateKeyJwk,
      coreId,
      addedAt: toTime(this.now()),
      ...(names.given === undefined
        ? { follows: names.known === undefined ? ("name" as const) : ("custom" as const) }
        : {}),
    };
    const record: MachineRecord =
      origin === undefined ? { version: 2, ...common } : { version: 1, ...common, origin };
    this.store.write(record);
    this.records.set(record.id, record);
    if (!this.start(record)) {
      this.records.delete(record.id);
      this.store.remove(record.id);
      throw new MachineError(ErrorCodes.internal, 500, "The link could not be started.");
    }
    this.options.log.info("machine_added", { machine: record.id });
    // Not waited for: a gateway that does not answer must not hold the command.
    void this.run(() => this.handOut());
    return this.machine(record);
  }

  private async addressed(record: MachineRecord, origin: string): Promise<Machine> {
    const next: MachineRecord = { ...record, version: 1, origin };
    this.store.write(next);
    this.records.set(next.id, next);
    this.options.log.info("machine_address_added", { machine: next.id });
    void this.run(() => this.handOut([next.id]));
    return this.machine(next);
  }

  /** Revokes our device after a failed pairing: now, and later when the hub cannot be reached. */
  private async abandon(
    target: Target,
    deviceId: string,
    key: MachineRecord["privateKeyJwk"],
    tries = 0,
  ): Promise<void> {
    const reach = await this.reach(target);
    if (reach && (await this.revoke(reach, deviceId, key))) return;
    const delay = (this.options.cleanupMs ?? CLEANUP_MS)[tries];
    if (this.stopped || delay === undefined) {
      this.options.log.warn("machine_device_left", {});
      return;
    }
    const timer = setTimeout(() => {
      this.cleanups.delete(timer);
      void this.abandon(target, deviceId, key, tries + 1);
    }, delay);
    timer.unref();
    this.cleanups.add(timer);
  }

  /** A slug of the label, else of the host name, that no provider and no file holds. */
  private freeId(label: string, origin: string | undefined): string {
    const base = slug(label) || (origin ? slug(hostLabel(origin)) : "") || "machine";
    const taken = new Set([...this.options.runtime.takenIds(), ...this.records.keys()]);
    let id = base;
    for (let n = 2; taken.has(id) || this.store.holds(id); n += 1) id = `${base}-${n}`;
    return id;
  }

  cancelPairing(pairingId: string): void {
    const pairing = this.pending.get(pairingId);
    if (!pairing || pairing.cancelled) {
      throw new MachineError(ErrorCodes.machinePairingNotFound, 404, "Unknown pairing.");
    }
    // A pending one is watched on: the other side may still accept it.
    if (pairing.view.state === "pending") pairing.cancelled = true;
    else this.pending.delete(pairingId);
    this.changed();
  }

  // --- one machine ------------------------------------------------------------------------

  private record(id: string): MachineRecord {
    const record = this.records.get(id);
    if (!record) throw new MachineError(ErrorCodes.machineNotFound, 404, "Unknown machine.");
    return record;
  }

  rename(id: string, label: string): Machine {
    // A name given by hand always wins over the computer's own (FB-126).
    const record = { ...this.record(id), label, follows: undefined };
    this.store.write(record);
    this.records.set(id, record);
    this.options.runtime.rename(id, label);
    this.changed();
    return this.machine(record);
  }

  async reconnect(id: string): Promise<Machine> {
    const record = this.record(id);
    await this.options.runtime.reconnect(id);
    this.changed();
    return this.machine(record);
  }

  /** `revoked` false: the other hub could not be told; its user revokes the device. */
  async remove(id: string): Promise<{ revoked: boolean }> {
    const record = this.record(id);
    let removal = this.removing.get(id);
    if (!removal) {
      removal = this.removeRecord(record).finally(() => this.removing.delete(id));
      this.removing.set(id, removal);
    }
    return removal;
  }

  private async removeRecord(record: MachineRecord): Promise<{ revoked: boolean }> {
    const { id } = record;
    for (const listener of this.unlinked) listener(record.coreId);
    const revoked = await this.revokeThere(record);
    await this.options.runtime.remove(id);
    this.options.forgetState(id);
    // Last: until here no new machine can get this id.
    this.store.remove(id);
    this.records.delete(id);
    this.pushed.delete(id);
    this.online.delete(id);
    this.roads.forget(record.coreId);
    this.options.log.info("machine_removed", { machine: id, revoked });
    // Whoever was reached through it loses that road.
    void this.run(() => this.handOut());
    this.changed();
    return { revoked };
  }

  /** Our own device there, revoked over whichever road gets through. */
  private async revokeThere(record: MachineRecord): Promise<boolean> {
    for (const way of await this.roads.ways(record.coreId)) {
      const reach = { base: way.base, client: this.roads.client(way) };
      if (await this.revoke(reach, record.deviceId, record.privateKeyJwk)) return true;
    }
    return false;
  }

  private async revoke(
    { base, client }: Reach,
    deviceId: string,
    jwk: MachineRecord["privateKeyJwk"],
  ): Promise<boolean> {
    try {
      const token = await client.signInWith(base, deviceId, jwk);
      return await client.revoke(base, token, deviceId);
    } catch (error) {
      // Already revoked over there.
      return error instanceof MachineError && error.details?.code === "device_unknown";
    }
  }
}
