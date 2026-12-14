import { describe, expect, it } from "vitest";
import { safeName, sniff } from "./upload-files.ts";

const bytes = (...values: number[]) => Uint8Array.from(values);
const ascii = (text: string) => Uint8Array.from(Buffer.from(text, "latin1"));
function ftyp(brand: string): Uint8Array {
  return Uint8Array.from([
    0,
    0,
    0,
    0x18,
    ...ascii("ftyp"),
    ...ascii(brand.padEnd(4, " ")),
    0,
    0,
    0,
    0,
  ]);
}

describe("safeName", () => {
  const cases: Array<[string, string, string]> = [
    ["traversal", "../../etc/passwd", "passwd"],
    ["windows path", "C:\\Users\\me\\a\\b.txt", "b.txt"],
    ["backslash", "a\\b", "b"],
    ["NUL", "a\u0000b.txt", "ab.txt"],
    ["RTL override", "evil\u202Egnp.exe", "evilgnp.exe"],
    ["control chars", "a\u0007\u001bb.png", "ab.png"],
    ["leading dots", "...hidden.txt", "hidden.txt"],
    ["dotfile", ".bashrc", "bashrc"],
    ["only dots", "..", "file"],
    ["empty", "", "file"],
    ["spaces and brackets kept", "My shot (1) +x.png", "My shot (1) +x.png"],
    ["emoji", "party 🎉.png", "party _.png"],
    ["unicode letters kept", "знімок екрана.png", "знімок екрана.png"],
    ["shell chars", "a;b$(c)`d`|e.txt", "a_b_(c)_d__e.txt"],
    ["trailing dots", "name...", "name"],
  ];
  it.each(cases)("%s", (_label, input, expected) => {
    expect(safeName(input)).toBe(expected);
  });

  it("limits a 300-byte name to 100 UTF-8 bytes and keeps the extension", () => {
    const name = safeName(`${"я".repeat(150)}.png`);
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(100);
    expect(name.endsWith(".png")).toBe(true);
    expect(safeName(`${"a".repeat(300)}.mp4`)).toHaveLength(100);
  });

  it("composes to NFC", () => {
    expect(safeName("e\u0301.txt")).toBe(safeName("\u00e9.txt"));
  });

  it("corrects the extension to the sniffed kind", () => {
    const jpeg = sniff(bytes(0xff, 0xd8, 0xff, 0xe0), false);
    expect(safeName("photo.heic", jpeg)).toBe("photo.jpg");
    expect(safeName("photo", jpeg)).toBe("photo.jpg");
    expect(safeName("photo.JPEG", jpeg)).toBe("photo.JPEG");
    expect(safeName("notes.txt", sniff(ascii("hello"), false))).toBe("notes.txt");
    expect(safeName("x.exe", sniff(bytes(1, 2, 3, 0), false))).toBe("x.exe");
  });
});

describe("sniff", () => {
  const table: Array<[string, Uint8Array, string, string]> = [
    ["png", bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0), "image", "image/png"],
    ["jpeg", bytes(0xff, 0xd8, 0xff, 0xdb), "image", "image/jpeg"],
    ["gif", ascii("GIF89a\u0001\u0000"), "image", "image/gif"],
    [
      "webp",
      Uint8Array.from([...ascii("RIFF"), 1, 2, 3, 4, ...ascii("WEBPVP8 ")]),
      "image",
      "image/webp",
    ],
    ["heic", ftyp("heic"), "image", "image/heic"],
    ["heif", ftyp("mif1"), "image", "image/heif"],
    ["mp4", ftyp("isom"), "video", "video/mp4"],
    ["mov", ftyp("qt"), "video", "video/quicktime"],
    ["webm", bytes(0x1a, 0x45, 0xdf, 0xa3, 0x9f), "video", "video/webm"],
    ["pdf", ascii("%PDF-1.7\n"), "pdf", "application/pdf"],
    ["text", Uint8Array.from(Buffer.from("héllo\nworld", "utf8")), "text", "text/plain"],
    ["binary", bytes(0x7f, 0x45, 0x4c, 0x46, 0, 1), "other", "application/octet-stream"],
    ["empty", bytes(), "other", "application/octet-stream"],
    ["invalid utf-8", bytes(0xc3, 0x28, 0x61), "other", "application/octet-stream"],
  ];
  it.each(table)("%s", (_label, head, kind, mime) => {
    expect(sniff(head, false)).toMatchObject({ kind, mime });
  });

  it("allows a multi-byte character cut by the head's end only when more follows", () => {
    const cut = Uint8Array.from(Buffer.from("ab\u00e9", "utf8").subarray(0, 3));
    expect(sniff(cut, true).kind).toBe("text");
    expect(sniff(cut, false).kind).toBe("other");
  });

  it("ignores a lying extension (an exe name with PNG bytes is an image)", () => {
    expect(sniff(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), false).kind).toBe("image");
  });
});
