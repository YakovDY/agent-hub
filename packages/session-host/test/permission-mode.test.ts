/**
 * FB-110: the host's `set_permission_mode` against the fake CLI (no `claude`): the applied mode
 * comes back in the ack and in a `settings` frame, a mode the agent changes itself is reported the
 * same way, and `bypassPermissions` is refused unless the session was launched with it.
 */
import { afterEach, describe, expect, it } from "vitest";
import { hostTellsPermissionMode } from "../src/protocol/v1.ts";
import { type Frame, type HostClient, startHost, type TestHost } from "./support.ts";

const hosts: TestHost[] = [];
const clients: HostClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const target of hosts.splice(0)) await target.dispose();
});

async function open(spec: Record<string, unknown> = {}, env: Record<string, string> = {}) {
  const h = await startHost({ spec, env });
  hosts.push(h);
  const client = await h.connect();
  clients.push(client);
  const ready = await client.waitFor((f) => f.t === "ready");
  // The SDK is up once it answered `initialize`, which is what the commands or settings say.
  await client.waitFor((f) => f.t === "settings" || f.t === "commands");
  return { h, client, ready };
}

const setMode = (client: HostClient, mode: string) =>
  client.command({ t: "set_permission_mode", id: `p-${mode}`, mode });

const settingsWith = (mode: string) => (f: Frame) =>
  f.t === "settings" && f.permissionMode === mode;

describe("session host permission mode (FB-110)", { timeout: 60_000 }, () => {
  it("says the launch mode in ready, applies a switch and reports it", async () => {
    const { client, ready } = await open({ permissionMode: "default" });
    expect(ready).toMatchObject({ permissionMode: "default", bypassAllowed: false });
    const before = client.frames.length;
    const ack = await setMode(client, "plan");
    expect(ack).toMatchObject({ ok: true, detail: { permissionMode: "plan" } });
    await client.waitFor(settingsWith("plan"), 5_000, before);
  });

  it("acks the mode the agent applied when it differs from the asked one", async () => {
    const { client } = await open(
      { permissionMode: "acceptEdits" },
      { FAKE_CLAUDE_MODE_ANSWER: "default" },
    );
    const ack = await setMode(client, "plan");
    expect(ack).toMatchObject({ ok: true, detail: { permissionMode: "default" } });
  });

  it("claims no mode the answer does not name, and reports what the stream names next", async () => {
    const { client } = await open({ permissionMode: "plan" }, { FAKE_CLAUDE_MODE_ANSWER: "none" });
    const before = client.frames.length;
    const ack = await setMode(client, "acceptEdits");
    expect(ack).toMatchObject({ ok: true, detail: { unconfirmed: true } });
    expect(client.frames.some(settingsWith("acceptEdits"))).toBe(false);
    // The stream still names the old mode: reported, though the host knew it before.
    await client.command({ t: "message", id: "m0", text: "go [[mode-change]]", msgId: "msg_1" });
    await client.waitFor(settingsWith("plan"), 10_000, before);
  });

  it("counts a mode the stream named during the switch as confirmed", async () => {
    const { client } = await open(
      { permissionMode: "default" },
      { FAKE_CLAUDE_MODE_ANSWER: "stream" },
    );
    const ack = await setMode(client, "plan");
    expect(ack).toMatchObject({ ok: true, detail: { permissionMode: "plan" } });
  });

  it("answers bad_frame for a mode the agent refuses", async () => {
    const { client } = await open({ permissionMode: "default" });
    const ack = await setMode(client, "auto");
    expect(ack).toMatchObject({ ok: false, code: "bad_frame" });
    expect(client.frames.some(settingsWith("auto"))).toBe(false);
  });

  it("reports a mode the agent changes itself", async () => {
    const { client } = await open({ permissionMode: "default" });
    const before = client.frames.length;
    await client.command({ t: "message", id: "m0", text: "go [[mode-change]]", msgId: "msg_1" });
    await client.waitFor(settingsWith("plan"), 10_000, before);
  });

  it("refuses bypassPermissions in a session not launched with it", async () => {
    const { client } = await open({ permissionMode: "default" });
    const ack = await setMode(client, "bypassPermissions");
    expect(ack).toMatchObject({ ok: false, code: "bad_frame" });
    expect(client.frames.some(settingsWith("bypassPermissions"))).toBe(false);
  });

  it("returns to bypassPermissions in a session launched with it", async () => {
    const { client, ready } = await open({ permissionMode: "bypassPermissions" });
    expect(ready).toMatchObject({ bypassAllowed: true });
    expect((await setMode(client, "plan")).ok).toBe(true);
    expect((await setMode(client, "bypassPermissions")).ok).toBe(true);
  });

  it("tells modes from host 0.6.0", () => {
    expect(hostTellsPermissionMode("0.6.0")).toBe(true);
    expect(hostTellsPermissionMode("0.5.0")).toBe(false);
    expect(hostTellsPermissionMode(null)).toBe(false);
  });
});
