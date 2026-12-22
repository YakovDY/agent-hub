import { describe, expect, it, vi } from "vitest";
import { NetworkError } from "../src/client.ts";
import { sendAcrossDrops } from "../src/resend.ts";

describe("sendAcrossDrops", () => {
  it("runs again under the same commandId once the link is back", async () => {
    const ids: string[] = [];
    const run = vi.fn(async (commandId: string) => {
      ids.push(commandId);
      if (ids.length < 3) throw new NetworkError("down");
      return "done";
    });
    expect(await sendAcrossDrops(run, async () => true)).toBe("done");
    expect(new Set(ids).size).toBe(1);
  });

  it("gives up when the link stays down or the command was refused", async () => {
    const down = vi.fn(async () => {
      throw new NetworkError("down");
    });
    await expect(sendAcrossDrops(down, async () => false)).rejects.toBeInstanceOf(NetworkError);
    expect(down).toHaveBeenCalledTimes(1);
    const refused = vi.fn(async () => {
      throw new Error("refused");
    });
    await expect(sendAcrossDrops(refused, async () => true)).rejects.toThrow("refused");
    expect(refused).toHaveBeenCalledTimes(1);
  });
});
