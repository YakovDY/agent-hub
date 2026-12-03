/** `sendAcrossDrops` (AD-77): one `commandId`, a resend only after the link is back. */
import { describe, expect, it, vi } from "vitest";
import { answerAttention } from "./attention.ts";
import { ApiError, NetworkError } from "./client.ts";
import { sendAcrossDrops } from "./resend.ts";

describe("sendAcrossDrops", () => {
  it("resends once with the same commandId after the link returns and gives the result", async () => {
    const ids: string[] = [];
    const waits: number[] = [];
    const result = await sendAcrossDrops(
      async (commandId) => {
        ids.push(commandId);
        if (ids.length === 1) throw new NetworkError("The core is not reachable.");
        return "done";
      },
      async (since) => {
        waits.push(since);
        return true;
      },
      { now: () => 42 },
    );
    expect(result).toBe("done");
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[0]).toMatch(/^cmd_/);
    expect(waits).toEqual([42]);
  });

  it("rethrows when the link does not come back, on other errors and after the rounds", async () => {
    const down = new NetworkError("The core is not reachable.");
    await expect(
      sendAcrossDrops(
        async () => {
          throw down;
        },
        async () => false,
      ),
    ).rejects.toBe(down);

    const refused = new ApiError(409, "already_resolved", "gone");
    const wait = vi.fn(async () => true);
    await expect(
      sendAcrossDrops(async () => {
        throw refused;
      }, wait),
    ).rejects.toBe(refused);
    expect(wait).not.toHaveBeenCalled();

    let runs = 0;
    await expect(
      sendAcrossDrops(
        async () => {
          runs += 1;
          throw down;
        },
        async () => true,
        { rounds: 2 },
      ),
    ).rejects.toBe(down);
    expect(runs).toBe(3);
  });
});

describe("answerAttention commandId", () => {
  it("sends the given commandId so a resend is the same command", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        throw new TypeError("network down");
      }),
    );
    try {
      await expect(
        answerAttention("tok", { attentionId: "att_1", behavior: "allow", commandId: "cmd_FIXED" }),
      ).rejects.toBeInstanceOf(NetworkError);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(bodies.length).toBeGreaterThan(1);
    for (const body of bodies) {
      expect(body.commandId).toBe("cmd_FIXED");
      expect(body.attentionId).toBe("att_1");
    }
  });
});
