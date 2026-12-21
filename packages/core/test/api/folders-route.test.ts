/**
 * FB-97 over HTTP: `GET /api/v1/folders` (token, a phone's token, home by default, the error
 * codes, and no path in the log). Real folders in a sandbox.
 */
import { chmodSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FolderListing } from "@agent-hub/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestApi, pairedDevice, type TestApi } from "../support/api.ts";
import type { DeviceClient } from "../support/device-client.ts";
import { createSandbox, type Sandbox } from "../support/sandbox.ts";

describe("folders route (FB-97)", () => {
  let api: TestApi;
  let sandbox: Sandbox;
  let client: DeviceClient;
  let home: string;

  beforeEach(async () => {
    sandbox = createSandbox("folders");
    home = sandbox.dir("home");
    sandbox.dir("home/alpha/inner");
    sandbox.dir("home/.hidden");
    writeFileSync(join(home, "note.txt"), "x");
    symlinkSync(join(home, "alpha"), join(home, "link-to-alpha"));
    api = await createTestApi({ homeDir: home });
    client = await pairedDevice(api);
  });
  afterEach(async () => {
    await api.close();
    sandbox.remove();
  });

  const get = (query: string, token: string | null = client.token) =>
    client.http({
      method: "GET",
      url: `/api/v1/folders${query}`,
      ...(token === null ? {} : { token }),
    });

  it("needs a token; a phone's token works", async () => {
    expect((await get("", null)).status).toBe(401);
    const phone = await pairedDevice(api, "Phone");
    const response = await get("", phone.token);
    expect(response.status).toBe(200);
  });

  it("lists home by default, folders only, hidden on request", async () => {
    const listing = FolderListing.parse((await get("")).body);
    expect(listing.path).toBe(home);
    expect(listing.status).toBe("home");
    expect(listing.folders.map((f) => f.name)).toEqual(["alpha", "link-to-alpha"]);
    expect(listing.folders[1]?.path).toBe(join(home, "alpha"));
    const shown = FolderListing.parse((await get("?hidden=1")).body);
    expect(shown.folders.map((f) => f.name)).toContain(".hidden");
  });

  it("answers 400, 404, 400 (registration's status) and 403", async () => {
    const code = async (query: string) => {
      const response = await get(query);
      return [response.status, (response.body as { error: { code: string } }).error.code];
    };
    expect(await code("?path=relative/x")).toEqual([400, "bad_request"]);
    expect(await code(`?path=${encodeURIComponent(join(home, "nope"))}`)).toEqual([
      404,
      "path_not_found",
    ]);
    expect(await code(`?path=${encodeURIComponent(join(home, "note.txt"))}`)).toEqual([
      400,
      "path_not_directory",
    ]);
    const locked = sandbox.dir("home/locked");
    chmodSync(locked, 0o000);
    try {
      // A process that can read anything (root) cannot be refused.
      if (process.getuid?.() !== 0) {
        expect(await code(`?path=${encodeURIComponent(locked)}`)).toEqual([
          403,
          "path_not_readable",
        ]);
      }
    } finally {
      chmodSync(locked, 0o700);
    }
  });

  it("logs the result and the count, never the path", async () => {
    const secret = sandbox.dir("home/very-secret-client-name");
    await get(`?path=${encodeURIComponent(secret)}`);
    await get(`?path=${encodeURIComponent(join(home, "missing-secret-name"))}`);
    const log = api.logLines.join("\n");
    expect(log).toContain("folders_listed");
    expect(log).not.toContain("secret");
    expect(log).not.toContain(home);
  });
});
