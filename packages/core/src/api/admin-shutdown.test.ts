import { describe, expect, it } from "vitest";
import { buildAdmin } from "./admin.ts";

const log = { info() {}, warn() {}, error() {}, debug() {}, stderrOnly() {} };

function admin(ready: boolean, run: () => void) {
  return buildAdmin({
    meta: () => ({ epoch: "ep_01J00000000000000000000000" }) as never,
    log: log as never,
    pid: 4242,
    shutdown: { ready: () => ready, run },
  } as never);
}

describe("POST /admin/v1/shutdown", () => {
  it("answers 503 while booting and does not stop", async () => {
    let runs = 0;
    const app = admin(false, () => runs++);
    const res = await app.inject({ method: "POST", url: "/admin/v1/shutdown" });
    expect(res.statusCode).toBe(503);
    expect(runs).toBe(0);
  });

  it("answers 202 {pid, epoch} with connection: close", async () => {
    const app = admin(true, () => {});
    const res = await app.inject({ method: "POST", url: "/admin/v1/shutdown" });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ pid: 4242, epoch: "ep_01J00000000000000000000000" });
    expect(res.headers.connection).toBe("close");
  });

  it("is 404 without the hook", async () => {
    const app = buildAdmin({ meta: () => ({}), log, pid: 1 } as never);
    const res = await app.inject({ method: "POST", url: "/admin/v1/shutdown" });
    expect(res.statusCode).toBe(404);
  });
});
