import { type EventEnvelope, EventTypes } from "@agent-hub/contract";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client.ts";
import * as api from "../api/machines.ts";
import { type MachinesDeps, MachinesStore, PairRequestsStore } from "./machines.ts";

vi.mock("../api/machines.ts");

const T = "2026-12-01T10:00:00.000Z";

function deps() {
  let listener: (event: EventEnvelope) => void = () => {};
  const value: MachinesDeps = {
    authed: (call) => call("token"),
    socket: {
      onEvent: (next) => {
        listener = next;
        return () => {};
      },
    },
  };
  const emit = (type: string, data: Record<string, unknown>) =>
    listener({ epoch: "e", seq: 1, type, at: T, data });
  return { value, emit };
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

describe("machines store", () => {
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
