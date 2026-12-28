import { type EventEnvelope, EventTypes, type ResyncFrame } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client.ts";
import * as devices from "../api/devices.ts";
import * as api from "../api/machines.ts";
import {
  type MachinesDeps,
  MachinesStore,
  PAIR_REQUESTS_POLL_MS,
  PairRequestsStore,
} from "./machines.ts";

vi.mock("../api/devices.ts");
vi.mock("../api/machines.ts");

const T = "2026-12-01T10:00:00.000Z";

function deps() {
  let listener: (event: EventEnvelope) => void = () => {};
  let control: (frame: ResyncFrame) => void = () => {};
  const value: MachinesDeps = {
    authed: (call) => call("token"),
    socket: {
      onEvent: (next) => {
        listener = next;
        return () => {};
      },
      onControl: (next) => {
        control = next;
        return () => {};
      },
    },
  };
  const resync = () => control({ op: "resync" } as ResyncFrame);
  const emit = (type: string, data: Record<string, unknown>) =>
    listener({ epoch: "e", seq: 1, type, at: T, data });
  return { value, emit, resync };
}

const pairing = {
  pairingId: "mp_01J00000000000000000000000",
  origin: "https://pc:47843",
  label: "pc",
  code: "000001",
  state: "pending" as const,
  reason: null,
  expiresAt: T,
};
const request = (n: number, createdAt: string) => ({
  requestId: `pr_01J0000000000000000000000${n}`,
  name: "pc",
  code: "123456",
  createdAt,
  expiresAt: T,
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("machines store", () => {
  it("reads the list again after a resync of the same core", async () => {
    const fake = deps();
    const store = new MachinesStore();
    store.start(fake.value);
    vi.mocked(api.getMachines).mockResolvedValue({ items: [], pairings: [pairing] });
    await store.load();
    vi.mocked(api.getMachines).mockResolvedValue({ items: [], pairings: [] });
    fake.resync();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().pairings).toEqual([]);
  });

  it("cancels a pairing that starts after its dialog was closed", async () => {
    const fake = deps();
    const store = new MachinesStore();
    store.start(fake.value);
    const closed = new AbortController();
    vi.mocked(api.pairMachine).mockImplementation(async () => {
      closed.abort();
      return { machine: null, pairing };
    });
    await store.pair({ origin: pairing.origin }, closed.signal);
    expect(api.cancelMachinePairing).toHaveBeenCalledWith("token", pairing.pairingId);
    expect(store.getState().pairings).toEqual([]);
  });

  it("does not call a list failed that an event has just brought", async () => {
    const fake = deps();
    const store = new MachinesStore();
    store.start(fake.value);
    vi.mocked(api.getMachines).mockImplementation(async () => {
      fake.emit(EventTypes.machinesChanged, { items: [], pairings: [] });
      throw new Error("down");
    });
    await store.load();
    expect(store.getState().failed).toBe(false);
  });

  it("hides everything for a core without computers", async () => {
    vi.mocked(api.getMachines).mockRejectedValue(new ApiError(404, "not_found", "x"));
    const store = new MachinesStore();
    store.start(deps().value);
    await store.load();
    expect(store.getState().support).toBe("no");
  });

  it("keeps the started pairing until the list drops it", async () => {
    vi.mocked(api.getMachines).mockResolvedValue({ items: [], pairings: [] });
    vi.mocked(api.pairMachine).mockResolvedValue({ machine: null, pairing });
    const fake = deps();
    const store = new MachinesStore();
    store.start(fake.value);
    await store.load();
    await store.pair({ origin: pairing.origin });
    expect(store.getState().pairings).toHaveLength(1);
    fake.emit(EventTypes.machinesChanged, { items: [], pairings: [] });
    expect(store.getState().pairings).toHaveLength(0);
  });

  it("never lets an older read overwrite an event", async () => {
    const fake = deps();
    const store = new MachinesStore();
    store.start(fake.value);
    vi.mocked(api.getMachines).mockImplementation(async () => {
      fake.emit(EventTypes.machinesChanged, { items: [], pairings: [pairing] });
      return { items: [], pairings: [] };
    });
    await store.load();
    expect(store.getState().pairings).toHaveLength(1);
  });
});

describe("pair requests store", () => {
  it("asks the core again while a request shows, and drops what the core no longer lists", async () => {
    const fake = deps();
    const store = new PairRequestsStore();
    store.start(fake.value);
    // `expiresAt` is long past by this device's clock: only the core's word counts.
    const one = request(1, T);
    vi.mocked(api.getPairRequests).mockResolvedValue({ items: [one] });
    fake.emit(EventTypes.pairRequestsChanged, { items: [one] });
    await vi.advanceTimersByTimeAsync(PAIR_REQUESTS_POLL_MS);
    expect(store.getState().items).toHaveLength(1);
    // A failed read keeps asking.
    vi.mocked(api.getPairRequests).mockRejectedValueOnce(new Error("down"));
    await vi.advanceTimersByTimeAsync(PAIR_REQUESTS_POLL_MS);
    vi.mocked(api.getPairRequests).mockResolvedValue({ items: [] });
    await vi.advanceTimersByTimeAsync(PAIR_REQUESTS_POLL_MS);
    expect(store.getState().items).toEqual([]);
    const calls = vi.mocked(api.getPairRequests).mock.calls.length;
    await vi.advanceTimersByTimeAsync(PAIR_REQUESTS_POLL_MS * 5);
    expect(api.getPairRequests).toHaveBeenCalledTimes(calls);
  });

  it("reads again after a resync of the same core", async () => {
    const fake = deps();
    const store = new PairRequestsStore();
    store.start(fake.value);
    vi.mocked(api.getPairRequests).mockResolvedValue({ items: [request(1, T)] });
    fake.resync();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().items).toHaveLength(1);
    store.stop();
  });

  it("queues the oldest first and closes by itself", async () => {
    vi.mocked(api.getPairRequests).mockResolvedValue({ items: [] });
    const fake = deps();
    const store = new PairRequestsStore();
    store.start(fake.value);
    fake.emit(EventTypes.pairRequestsChanged, {
      items: [request(2, "2026-12-01T11:00:00.000Z"), request(1, T)],
    });
    expect(store.getState().items[0]?.requestId).toBe(request(1, T).requestId);
    fake.emit(EventTypes.pairRequestsChanged, { items: [] });
    expect(store.getState().items).toEqual([]);
  });

  it("drops an answered or vanished request; another failure keeps it", async () => {
    const fake = deps();
    const store = new PairRequestsStore();
    store.start(fake.value);
    const one = request(1, T);
    fake.emit(EventTypes.pairRequestsChanged, { items: [one] });
    vi.mocked(api.answerPairRequest).mockRejectedValueOnce(new ApiError(500, "internal", "x"));
    await expect(store.answer(one.requestId, true)).rejects.toThrow();
    expect(store.getState().items).toHaveLength(1);
    vi.mocked(api.answerPairRequest).mockRejectedValueOnce(
      new ApiError(404, "pair_request_not_found", "x"),
    );
    await store.answer(one.requestId, true);
    expect(store.getState().items).toEqual([]);
  });
});

describe("answering a paired hub's question (FB-116)", () => {
  const asked = (rights: string[]) =>
    ({ deviceId: "dev_1", name: "Mac", rights, createdAt: T }) as never;

  async function answer(held: string[] | undefined, rights: string[], accept: boolean) {
    const store = new PairRequestsStore();
    vi.mocked(api.getPairRequests).mockResolvedValue({ items: [], rightsRequests: [] });
    store.start(deps().value);
    vi.mocked(devices.listDevices).mockResolvedValue([
      { deviceId: "dev_1", ...(held ? { rights: held } : {}) } as never,
    ]);
    await store.answerRights(asked(rights), accept);
    store.stop();
    return vi.mocked(api.setDeviceRights).mock.calls.at(-1)?.[2];
  }

  it("adds what was asked to what the hub already has", async () => {
    expect(await answer(["projects"], ["gateway"], true)).toEqual(["projects", "gateway"]);
    expect(await answer(undefined, ["gateway"], true)).toEqual(["gateway"]);
    expect(await answer(["gateway"], ["projects"], true)).toEqual(["projects", "gateway"]);
  });

  it("keeps what it had when refused", async () => {
    expect(await answer(["projects"], ["gateway"], false)).toEqual(["projects"]);
    expect(await answer(undefined, ["projects", "gateway"], false)).toEqual([]);
  });

  it("sends no right this page cannot name", async () => {
    expect(await answer(["projects"], ["root"], true)).toEqual(["projects"]);
  });
});
