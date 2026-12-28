/** FB-116: what another computer says of itself, and where a page may be sent on to. */
import { describe, expect, it } from "vitest";
import { hubPageOrigin, remoteSessionId, safeNextPath } from "../src/index.ts";

describe("hubPageOrigin", () => {
  it("takes https, and http on a loopback name", () => {
    for (const [value, origin] of [
      ["https://pc.example.ts.net:47843", "https://pc.example.ts.net:47843"],
      ["https://pc.example.ts.net/", "https://pc.example.ts.net"],
      ["http://127.0.0.1:47800", "http://127.0.0.1:47800"],
      ["http://localhost:47800", "http://localhost:47800"],
      ["http://[::1]:47800", "http://[::1]:47800"],
    ]) {
      expect(hubPageOrigin(value)).toBe(origin);
    }
  });

  it("refuses everything that could be another kind of link", () => {
    for (const value of [
      "javascript:alert(1)",
      "data:text/html,x",
      "file:///etc/passwd",
      "http://evil.example",
      "http://127.0.0.1.evil.example",
      "https://a:b@pc.example",
      "https://pc.example/path",
      "https://pc.example/#code=1",
      "https://pc.example/?q",
      "//pc.example",
      "",
      `https://${"a".repeat(600)}`,
      7,
      null,
      undefined,
    ]) {
      expect([value, hubPageOrigin(value)]).toEqual([value, null]);
    }
  });
});

describe("safeNextPath", () => {
  it("takes a path of the interface as it is", () => {
    for (const path of ["/", "/m/", "/sessions/a%3Ab", "/m/s/x", "/settings?x=1#y", "/pairing"]) {
      expect(safeNextPath(path)).toBe(path);
    }
  });

  it("refuses another host or scheme, the API and the pairing pages", () => {
    for (const path of [
      "//evil.example",
      "/\\evil.example",
      "\\/evil.example",
      "https://evil.example",
      "javascript:alert(1)",
      "sessions/a",
      "/\t/evil.example",
      "/\n/evil.example",
      "/.//evil.example",
      "/x/..//evil.example",
      "/api",
      "/api/v1/snapshot",
      "/x/../api/meta",
      "/pair",
      "/m/pair",
      "/x/../pair",
      `/${"a".repeat(3000)}`,
      "",
      null,
      7,
    ]) {
      expect([path, safeNextPath(path)]).toEqual([path, null]);
    }
  });
});

describe("remoteSessionId", () => {
  it("gives the other hub its own id back", () => {
    expect(remoteSessionId("p.codex.abc")).toBe("codex:abc");
    expect(remoteSessionId("3f2a")).toBe("3f2a");
  });
});
