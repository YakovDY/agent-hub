import { mkdtempSync, rmSync, statSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AdminPairingCode, AdminStatus, ErrorEnvelope } from "@agent-hub/contract";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildAdmin } from "../../src/api/admin.ts";
import { createTestApi, META, pairedDevice, type TestApi } from "../support/api.ts";
import { DeviceClient } from "../support/device-client.ts";

describe("admin app", () => {
  let api: TestApi;
  let admin: FastifyInstance;
  beforeEach(async () => {
    api = await createTestApi();
    admin = buildAdmin({
      meta: () => META,
      log: api.log,
      db: api.db,
      auth: api.auth,
      apiPort: api.port,
      hookPort: () => 48978,
      pid: 4242,
      startedAt: "2026-12-01T10:00:00.000Z",
    });
  });
  afterEach(async () => {
    await admin.close();
    await api.close();
  });

  it("POST /admin/v1/pairing-codes returns a fresh code that pairs once", async () => {
    const response = await admin.inject({ method: "POST", url: "/admin/v1/pairing-codes" });
    expect(response.statusCode).toBe(200);
    const code = AdminPairingCode.parse(response.json());
    expect(code.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(code.url).toBe(`http://localhost:${api.port()}/pair#code=${code.code}`);
    const client = await DeviceClient.create(api.http);
    await client.pair(code.code);
    const second = await DeviceClient.create(api.http);
    expect((await second.pairRaw(code.code)).status).toBe(401);
  });

  it("GET /admin/v1/status reports versions, epoch, ports, counts and health", async () => {
    await pairedDevice(api);
    const response = await admin.inject({ method: "GET", url: "/admin/v1/status" });
    expect(response.statusCode).toBe(200);
    expect(AdminStatus.parse(response.json())).toEqual({
      coreVersion: "0.1.0",
      apiVersion: 1,
      epoch: META.epoch,
      pid: 4242,
      startedAt: "2026-12-01T10:00:00.000Z",
      ports: { api: api.port(), hook: 48978 },
      counts: { devices: 1, projects: 0, sessions: 0, sockets: 0 },
      health: { store: "ok" },
    });
  });

  it("answers unknown admin paths with the not_found envelope", async () => {
    const response = await admin.inject({ method: "GET", url: "/admin/v1/nope" });
    expect(response.statusCode).toBe(404);
    expect(ErrorEnvelope.parse(response.json()).error.code).toBe("not_found");
  });

  it("POST /admin/v1/debug/clock-jump is 404 unless dev", async () => {
    const response = await admin.inject({
      method: "POST",
      url: "/admin/v1/debug/clock-jump",
      payload: { ms: 60_000 },
    });
    expect(response.statusCode).toBe(404);
    expect(ErrorEnvelope.parse(response.json()).error.code).toBe("not_found");
  });

  it("POST /admin/v1/debug/clock-jump in dev: 202 {} and the callback gets ms; bad bodies 400", async () => {
    const jumps: number[] = [];
    const dev = buildAdmin({
      meta: () => META,
      log: api.log,
      db: api.db,
      auth: api.auth,
      apiPort: api.port,
      hookPort: () => 48978,
      pid: 4242,
      startedAt: "2026-12-01T10:00:00.000Z",
      dev: true,
      onClockJump: (ms) => jumps.push(ms),
    });
    try {
      const ok = await dev.inject({
        method: "POST",
        url: "/admin/v1/debug/clock-jump",
        payload: { ms: 60_000 },
      });
      expect(ok.statusCode).toBe(202);
      expect(ok.json()).toEqual({});
      expect(jumps).toEqual([60_000]);
      expect(api.logLines.map((l) => JSON.parse(l))).toContainEqual(
        expect.objectContaining({ event: "clock_jump_requested", ms: 60_000 }),
      );
      for (const payload of [
        { ms: 0 },
        { ms: 1.5 },
        { ms: "60000" },
        { ms: 86_400_001 },
        {},
        "not json",
      ]) {
        const bad = await dev.inject({
          method: "POST",
          url: "/admin/v1/debug/clock-jump",
          ...(typeof payload === "string"
            ? { payload, headers: { "content-type": "application/json" } }
            : { payload }),
        });
        expect(bad.statusCode, JSON.stringify(payload)).toBe(400);
        expect(ErrorEnvelope.parse(bad.json()).error.code).toBe("bad_request");
      }
      const max = await dev.inject({
        method: "POST",
        url: "/admin/v1/debug/clock-jump",
        payload: { ms: 86_400_000 },
      });
      expect(max.statusCode).toBe(202);
      expect(jumps).toEqual([60_000, 86_400_000]);
    } finally {
      await dev.close();
    }
  });

  it("listens on a Unix socket path (HTTP over the socket)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ah-"));
    const path = join(dir, "admin.sock");
    try {
      await admin.listen({ path });
      expect(statSync(path).isSocket()).toBe(true);
      const body = await new Promise<string>((resolve, reject) => {
        const request = httpRequest({ socketPath: path, path: "/admin/v1/status" }, (response) => {
          let text = "";
          response.on("data", (chunk) => {
            text += String(chunk);
          });
          response.on("end", () => resolve(text));
        });
        request.on("error", reject);
        request.end();
      });
      expect(AdminStatus.parse(JSON.parse(body)).pid).toBe(4242);
    } finally {
      await admin.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
