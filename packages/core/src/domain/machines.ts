/**
 * FB-83/FB-99: the machines of this hub (AD-120, AD-122). It keeps the records, pairs with
 * another hub (the matching code, or a pairing link), finds hubs in the tailnet and tells the
 * runtime which links to run. A step that fails leaves nothing behind: no file, no worker, and a
 * device already accepted over there is revoked.
 *
 * Logs carry machine and pairing ids and codes only: never a key, a token, a nonce, a code, a
 * host name or an origin.
 */
import {
  ErrorCodes,
  type Machine,
  type MachineDiscovery,
  type MachineLinkStatus,
  type MachineList,
  type MachinePairing,
  type PublicKeyJwk,
  toTime,
} from "@agent-hub/contract";
import { ulid } from "ulid";
import type { Logger } from "../log.ts";
import type { TailscaleExec } from "../remote-check.ts";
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
  deviceName: string;
  tailscale: () => TailscaleExec | null;
  fetch?: typeof fetch;
  now?: () => number;
  pollMs?: number;
  cleanupMs?: readonly number[];
  /** Is version `a` newer than `b`. */
  newer?: (a: string, b: string) => boolean;
}

interface Keys {
  publicKey: PublicKeyJwk;
  privateKeyJwk: MachineRecord["privateKeyJwk"];
}

interface Pending {
  view: MachinePairing;
  keys: Keys;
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
  /** Pairings on their way to `pending`, by origin. */
  private readonly opening = new Map<string, Promise<MachinePairing>>();
  private readonly removing = new Map<string, Promise<{ revoked: boolean }>>();
  private readonly cleanups = new Set<NodeJS.Timeout>();
  private discovering: Promise<MachineDiscovery> | null = null;
  private readonly unlinked = new Set<(coreId: string) => void>();
  private published = "";
  private stopped = false;

  constructor(options: MachinesOptions) {
    this.options = options;
    this.store = new MachineStore(options.dir, options.log);
    this.client = new HubClient(options.fetch);
    this.now = options.now ?? Date.now;
    this.newer = options.newer ?? newerVersion;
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
  }

  // --- reads ------------------------------------------------------------------------------

  private machine(record: MachineRecord): Machine {
    const status = this.options.runtime.status(record.id);
    return {
      id: record.id,
      label: record.label,
      origin: record.origin,
      addedAt: record.addedAt,
      link: status?.link ?? "connecting",
      since: status?.since ?? record.addedAt,
      lastSeenAt: status?.lastSeenAt ?? null,
      version: status?.version ?? null,
      os: status?.os ?? null,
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

  list(): MachineList {
    return {
      items: [...this.records.values()].map((record) => this.machine(record)),
      pairings: [...this.pending.values()]
        .filter((pairing) => !pairing.cancelled)
        .map((pairing) => pairing.view),
    };
  }

  /** FB-116: what the road may lead to, with the address only the core uses. */
  links(): Array<{ coreId: string; label: string; origin: string; link: Machine["link"] }> {
    return [...this.records.values()]
      .filter((record) => !this.removing.has(record.id))
      .map((record) => {
        const { coreId, origin } = record;
        const { label, link } = this.machine(record);
        return { coreId, label, origin, link };
      });
  }

  /** Called as soon as a computer is being removed. */
  onUnlinked(listener: (coreId: string) => void): () => void {
    this.unlinked.add(listener);
    return () => this.unlinked.delete(listener);
  }

  /** Publishes `machines.changed` when the list differs from the last one sent. */
  changed(): void {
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
      knownOrigins: new Set([...this.records.values()].map((record) => record.origin)),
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

  private async check(origin: string): Promise<HubMeta> {
    if (origin === this.options.ownOrigin()) {
      throw new MachineError(ErrorCodes.machineIsSelf, 409, "This address is this hub.");
    }
    if (this.known(origin)) {
      throw new MachineError(ErrorCodes.machineKnown, 409, "This hub is already connected.");
    }
    const meta = await this.client.meta(origin);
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
    label?: string | undefined;
  }): Promise<{ machine: Machine | null; pairing: MachinePairing | null }> {
    if (input.link !== undefined) {
      const link = parsePairingLink(input.link);
      if (!link) {
        throw new MachineError(ErrorCodes.machineLinkInvalid, 400, "Not a pairing link.");
      }
      await this.check(link.origin);
      const keys = await newKeys();
      const deviceId = await this.client.pairWithCode(
        link.origin,
        link.code,
        this.options.deviceName,
        keys.publicKey,
      );
      try {
        const machine = await this.finish(link.origin, input.label, keys, deviceId);
        this.changed();
        return { machine, pairing: null };
      } catch (error) {
        await this.abandon(link.origin, deviceId, keys.privateKeyJwk);
        throw error;
      }
    }
    const origin = machineOrigin(input.origin ?? "");
    if (!origin) {
      throw new MachineError(ErrorCodes.machineAddressInvalid, 400, "Not a hub address.");
    }
    const open = [...this.pending.values()].filter(
      (pairing) => !pairing.cancelled && pairing.view.state === "pending",
    );
    const same = open.find((pairing) => pairing.view.origin === origin);
    if (same) return { machine: null, pairing: same.view };
    let opening = this.opening.get(origin);
    if (!opening) {
      if (open.length + this.opening.size >= MAX_PENDING) {
        throw new MachineError(ErrorCodes.pairRequestsFull, 429, "Too many pairings are open.");
      }
      opening = this.open(origin, input.label).finally(() => this.opening.delete(origin));
      this.opening.set(origin, opening);
    }
    return { machine: null, pairing: await opening };
  }

  private async open(origin: string, label: string | undefined): Promise<MachinePairing> {
    await this.check(origin);
    const keys = await newKeys();
    const clientNonce = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
      "base64url",
    );
    const startedAt = this.now();
    const request = await this.client.requestPairing(
      origin,
      this.options.deviceName,
      keys.publicKey,
      clientNonce,
    );
    const pairing: Pending = {
      view: {
        pairingId: `mp_${ulid()}`,
        origin,
        label: label ?? hostLabel(origin),
        code: "",
        state: "pending",
        reason: null,
        expiresAt: toTime(startedAt + REQUEST_MS),
      },
      keys,
      requestId: request.requestId,
      clientNonce,
      deadline: startedAt + REQUEST_MS,
      deviceId: null,
      cancelled: false,
      timer: null,
    };
    try {
      const code = await this.client.revealPairing(origin, request, keys.publicKey, clientNonce);
      pairing.view = { ...pairing.view, code };
    } catch (error) {
      // The request may be on the other hub's screen all the same: an acceptance is watched for
      // and revoked.
      pairing.cancelled = true;
      this.pending.set(pairing.view.pairingId, pairing);
      this.schedule(pairing);
      throw error;
    }
    // An ended pairing of the same address is replaced.
    for (const [id, other] of this.pending) {
      if (other.view.origin === origin && other.view.state !== "pending") this.pending.delete(id);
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
    const { origin } = pairing.view;
    const answer =
      pairing.deviceId === null
        ? await this.client.pairingStatus(
            origin,
            pairing.requestId,
            pairing.clientNonce,
            Math.max(1000, Math.min(10_000, pairing.deadline - this.now())),
          )
        : { deviceId: pairing.deviceId };
    if (this.stopped) return;
    const over = this.now() >= pairing.deadline;
    if (over && answer && "deviceId" in answer) {
      await this.abandon(origin, answer.deviceId, pairing.keys.privateKeyJwk);
      this.end(pairing, "expired", null);
      return;
    }
    if (answer && "deviceId" in answer) {
      pairing.deviceId = answer.deviceId;
      try {
        await this.finish(
          origin,
          pairing.view.label,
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
        await this.abandon(origin, answer.deviceId, pairing.keys.privateKeyJwk);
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
    origin: string,
    label: string | undefined,
    keys: Keys,
    deviceId: string,
    cancelled: () => boolean = () => false,
  ): Promise<Machine> {
    const token = await this.signIn(origin, deviceId, keys.privateKeyJwk);
    const coreId = await this.client.coreId(origin, token);
    if (coreId === null) {
      throw new MachineError(ErrorCodes.machineOutdated, 409, "Update the other hub.");
    }
    if (coreId === this.options.ownCoreId()) {
      throw new MachineError(ErrorCodes.machineIsSelf, 409, "This address is this hub.");
    }
    if (
      this.known(origin) ||
      [...this.records.values()].some((record) => record.coreId === coreId)
    ) {
      throw new MachineError(ErrorCodes.machineKnown, 409, "This hub is already connected.");
    }
    // The user may have cancelled while the hub was answering.
    if (cancelled()) {
      throw new MachineError(ErrorCodes.machinePairingNotFound, 404, "Cancelled.");
    }
    const name = label ?? hostLabel(origin);
    const record: MachineRecord = {
      version: 1,
      id: this.freeId(name, origin),
      label: name,
      origin,
      deviceId,
      privateKeyJwk: keys.privateKeyJwk,
      coreId,
      addedAt: toTime(this.now()),
    };
    this.store.write(record);
    this.records.set(record.id, record);
    if (!this.start(record)) {
      this.records.delete(record.id);
      this.store.remove(record.id);
      throw new MachineError(ErrorCodes.internal, 500, "The link could not be started.");
    }
    this.options.log.info("machine_added", { machine: record.id });
    return this.machine(record);
  }

  /** Revokes our device after a failed pairing: now, and later when the hub cannot be reached. */
  private async abandon(
    origin: string,
    deviceId: string,
    key: MachineRecord["privateKeyJwk"],
    tries = 0,
  ): Promise<void> {
    if (await this.revoke(origin, deviceId, key)) return;
    const delay = (this.options.cleanupMs ?? CLEANUP_MS)[tries];
    if (this.stopped || delay === undefined) {
      this.options.log.warn("machine_device_left", {});
      return;
    }
    const timer = setTimeout(() => {
      this.cleanups.delete(timer);
      void this.abandon(origin, deviceId, key, tries + 1);
    }, delay);
    timer.unref();
    this.cleanups.add(timer);
  }

  /** A slug of the label, else of the host name, that no provider and no file holds. */
  private freeId(label: string, origin: string): string {
    const base = slug(label) || slug(hostLabel(origin)) || "machine";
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
    const record = { ...this.record(id), label };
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
    const revoked = await this.revoke(record.origin, record.deviceId, record.privateKeyJwk);
    await this.options.runtime.remove(id);
    this.options.forgetState(id);
    // Last: until here no new machine can get this id.
    this.store.remove(id);
    this.records.delete(id);
    this.options.log.info("machine_removed", { machine: id, revoked });
    this.changed();
    return { revoked };
  }

  private async signIn(
    origin: string,
    deviceId: string,
    jwk: MachineRecord["privateKeyJwk"],
  ): Promise<string> {
    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    );
    return this.client.signIn(origin, deviceId, key);
  }

  private async revoke(
    origin: string,
    deviceId: string,
    jwk: MachineRecord["privateKeyJwk"],
  ): Promise<boolean> {
    try {
      const token = await this.signIn(origin, deviceId, jwk);
      return await this.client.revoke(origin, token, deviceId);
    } catch (error) {
      // Already revoked over there.
      return error instanceof MachineError && error.details?.code === "device_unknown";
    }
  }
}
