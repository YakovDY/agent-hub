/** FB-126: `hub.configure` and where the name is told. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DeviceName } from "../../src/domain/device-name.ts";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import { newCommandId } from "../support/device-client.ts";

describe("hub.configure (FB-126)", () => {
  let api: TestApi;
  let dir: string;
  afterEach(async () => {
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("sets and clears the name, and /api/meta never tells it", async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-hub-"));
    const deviceName = new DeviceName(join(dir, "config.json"), undefined, "host");
    api = await createTestApi({ deviceName, listen: true });
    const client = await pairedDevice(api);
    const set = await client.command("hub.configure", {
      commandId: newCommandId(),
      deviceName: "Study",
    });
    expect(set.status).toBe(200);
    expect(deviceName.current()).toEqual({ deviceName: "Study", deviceNameCustom: true });
    const meta = await client.http({ method: "GET", url: "/api/meta" });
    expect(JSON.stringify(meta.body)).not.toContain("Study");
    await client.command("hub.configure", { commandId: newCommandId(), deviceName: "" });
    expect(deviceName.current()).toEqual({ deviceName: "host", deviceNameCustom: false });
  });
});
