/**
 * FB-62 S2: the host's side of uploads: `additionalDirectories` in the spec reaches the CLI
 * (`--add-dir`), a message with `images` becomes `[text, image...]` of checked and sniffed
 * files, and `set_additional_directories` widens a running host. Fake CLI, no `claude`.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sniffImage } from "../src/images.ts";
import { type HostClient, startHost, type TestHost } from "./support.ts";

const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a8f50000000049454e44ae426082",
  "hex",
);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const GIF = Buffer.from("GIF89a\u0001\u0000\u0001\u0000", "latin1");
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]);
const HEIC = Buffer.concat([
  Buffer.from([0, 0, 0, 0x18]),
  Buffer.from("ftypheic"),
  Buffer.alloc(8),
]);

const hosts: TestHost[] = [];
const clients: HostClient[] = [];
const temp: string[] = [];
const SLOW_MS = 25_000;

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const target of hosts.splice(0)) await target.dispose();
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ah-up-")));
  temp.push(dir);
  return dir;
}

async function open(
  uploads: string | null,
  log: string,
): Promise<{ h: TestHost; client: HostClient }> {
  const h = await startHost({
    spec: uploads ? { additionalDirectories: [uploads] } : {},
    env: { FAKE_CLAUDE_LOG: log },
  });
  hosts.push(h);
  const client = await h.connect();
  clients.push(client);
  await client.waitFor((f) => f.t === "ready");
  return { h, client };
}

function logged(log: string): Array<Record<string, unknown>> {
  try {
    return readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  } catch {
    return [];
  }
}

/** The log lines once `count` of them match `kind` (the CLI reads the message after the ack). */
async function waitLogged(
  log: string,
  kind: "user" | "control",
  count: number,
): Promise<Array<Record<string, unknown>>> {
  for (let i = 0; i < 200; i += 1) {
    const found = logged(log).filter((entry) => kind in entry);
    if (found.length >= count) return found;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`no ${kind} line in the fake CLI log`);
}

describe("sniffImage", () => {
  it("knows PNG, JPEG, GIF and WebP by magic bytes, and nothing else", () => {
    expect(sniffImage(PNG)).toBe("image/png");
    expect(sniffImage(JPEG)).toBe("image/jpeg");
    expect(sniffImage(GIF)).toBe("image/gif");
    expect(sniffImage(WEBP)).toBe("image/webp");
    expect(sniffImage(HEIC)).toBeNull();
    expect(sniffImage(Buffer.from("not an image at all"))).toBeNull();
    expect(sniffImage(Buffer.alloc(0))).toBeNull();
  });
});

describe("session host uploads (FB-62)", { timeout: 60_000 }, () => {
  it("hands the session's uploads folder to the CLI as --add-dir", async () => {
    const dir = folder();
    const { h } = await open(dir, join(folder(), "log.jsonl"));
    await h.waitForSocket();
    const argv = await (async () => {
      for (let i = 0; i < 100; i += 1) {
        try {
          return h.record().argv;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }
      throw new Error("no record");
    })();
    // The SDK writes the flag as `--add-dir <dir>` or `--add-dir=<dir>`.
    const at = argv.findIndex((arg) => arg === "--add-dir" || arg.startsWith("--add-dir="));
    expect(at).toBeGreaterThan(-1);
    const value = argv[at]?.startsWith("--add-dir=") ? argv[at]?.slice(10) : argv[at + 1];
    expect(value).toBe(dir);
  });

  it("sends [text, image...] of checked, sniffed files and leaves the rest out", async () => {
    const dir = folder();
    const outside = folder();
    const log = join(folder(), "log.jsonl");
    const { client } = await open(dir, log);
    // The type the frame claims is advisory: a JPEG labelled PNG goes as JPEG.
    writeFileSync(join(dir, "a.png"), PNG);
    writeFileSync(join(dir, "b.jpg"), JPEG);
    writeFileSync(join(dir, "fake.png"), "plain text named png");
    writeFileSync(join(dir, "photo.heic"), HEIC);
    writeFileSync(join(outside, "other.png"), PNG);
    mkdirSync(join(dir, "sub"));
    const ack = await client.command(
      {
        t: "message",
        id: "m1",
        text: "look [[silent]]",
        msgId: "msg_1",
        images: [
          { path: join(dir, "a.png"), mediaType: "image/png" },
          { path: join(dir, "b.jpg"), mediaType: "image/png" },
          { path: join(dir, "fake.png"), mediaType: "image/png" },
          { path: join(dir, "photo.heic"), mediaType: "image/heic" },
          { path: join(outside, "other.png"), mediaType: "image/png" },
          { path: join(dir, "missing.png"), mediaType: "image/png" },
          { path: join(dir, "sub"), mediaType: "image/png" },
        ],
      },
      SLOW_MS,
    );
    expect(ack.ok).toBe(true);
    const content = (await waitLogged(log, "user", 1))[0]?.user as Array<Record<string, unknown>>;
    expect(content[0]).toEqual({ type: "text", text: "look [[silent]]" });
    expect(content.slice(1)).toEqual([
      {
        type: "image",
        source: { type: "base64", media_type: "image/png", data: PNG.toString("base64") },
      },
      {
        type: "image",
        source: { type: "base64", media_type: "image/jpeg", data: JPEG.toString("base64") },
      },
    ]);
  });

  it("keeps a text-only message a plain string", async () => {
    const log = join(folder(), "log.jsonl");
    const { client } = await open(folder(), log);
    await client.command(
      { t: "message", id: "m1", text: "plain [[silent]]", msgId: "msg_1" },
      SLOW_MS,
    );
    expect((await waitLogged(log, "user", 1))[0]?.user).toBe("plain [[silent]]");
  });

  it("set_additional_directories widens a running host; relative paths are refused", async () => {
    const log = join(folder(), "log.jsonl");
    const late = folder();
    writeFileSync(join(late, "late.png"), PNG);
    const { client } = await open(null, log);
    // Before the grant the file is outside every readable folder.
    await client.command(
      {
        t: "message",
        id: "m0",
        text: "first [[silent]]",
        msgId: "msg_0",
        images: [{ path: join(late, "late.png"), mediaType: "image/png" }],
      },
      SLOW_MS,
    );
    const bad = await client.command({
      t: "set_additional_directories",
      id: "d0",
      directories: ["rel/dir"],
    });
    expect(bad).toMatchObject({ ok: false, code: "bad_frame" });
    const ok = await client.command(
      { t: "set_additional_directories", id: "d1", directories: [late] },
      SLOW_MS,
    );
    expect(ok.ok).toBe(true);
    await client.command(
      {
        t: "message",
        id: "m1",
        text: "second [[silent]]",
        msgId: "msg_1",
        images: [{ path: join(late, "late.png"), mediaType: "image/png" }],
      },
      SLOW_MS,
    );
    // Host 0.3.0 also sends `get_settings` after init (FB-72): pick the flag settings request.
    let control:
      | { subtype: string; settings: { permissions: { additionalDirectories: string[] } } }
      | undefined;
    for (let i = 0; i < 200 && !control; i += 1) {
      control = logged(log)
        .map((entry) => entry.control as { subtype: string } | undefined)
        .find((c) => c?.subtype === "apply_flag_settings") as typeof control;
      if (!control) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!control) throw new Error("no apply_flag_settings in the fake CLI log");
    expect(control.subtype).toBe("apply_flag_settings");
    expect(control.settings.permissions.additionalDirectories).toEqual([late]);
    const users = (await waitLogged(log, "user", 2)).map((entry) => entry.user);
    expect(users[0]).toBe("first [[silent]]");
    expect(Array.isArray(users[1]) && (users[1] as unknown[]).length).toBe(2);
  });

  it("keeps message order when an earlier message still reads its images", async () => {
    const dir = folder();
    const log = join(folder(), "log.jsonl");
    const { client } = await open(dir, log);
    // A big image makes the first message slower than the text-only one behind it.
    writeFileSync(join(dir, "big.png"), Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024)]));
    const first = client.command(
      {
        t: "message",
        id: "m1",
        text: "one [[silent]]",
        msgId: "msg_1",
        images: [{ path: join(dir, "big.png"), mediaType: "image/png" }],
      },
      SLOW_MS,
    );
    const second = client.command(
      { t: "message", id: "m2", text: "two [[silent]]", msgId: "msg_2" },
      SLOW_MS,
    );
    await Promise.all([first, second]);
    const users = (await waitLogged(log, "user", 2)).map((entry) => entry.user);
    expect(JSON.stringify(users[0])).toContain("one [[silent]]");
    expect(users[1]).toBe("two [[silent]]");
  });

  it("refuses an image that is empty or over the cap", async () => {
    const dir = folder();
    const log = join(folder(), "log.jsonl");
    const { client } = await open(dir, log);
    writeFileSync(join(dir, "empty.png"), "");
    writeFileSync(join(dir, "huge.png"), Buffer.concat([PNG, Buffer.alloc(4 * 1024 * 1024)]));
    await client.command(
      {
        t: "message",
        id: "m1",
        text: "x [[silent]]",
        msgId: "msg_1",
        images: [
          { path: join(dir, "empty.png"), mediaType: "image/png" },
          { path: join(dir, "huge.png"), mediaType: "image/png" },
        ],
      },
      SLOW_MS,
    );
    expect((await waitLogged(log, "user", 1))[0]?.user).toBe("x [[silent]]");
  });
});
