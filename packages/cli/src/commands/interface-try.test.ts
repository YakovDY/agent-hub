import { describe, expect, it } from "vitest";
import { controlRefusal, coreEnv, isTryPort } from "./interface-try.ts";

describe("the control address of `interface try`", () => {
  const host = "127.0.0.1:5000";

  it("answers a program and an address typed by hand", () => {
    expect(controlRefusal({ host }, 5000)).toBeNull();
    expect(controlRefusal({ host: "localhost:5000", "sec-fetch-site": "none" }, 5000)).toBeNull();
  });

  it("refuses whatever a web page sends, and another host name", () => {
    for (const headers of [
      { host, origin: "http://evil.example" },
      { host, origin: "http://localhost:5001" },
      { host, origin: "null" },
      { host, "sec-fetch-site": "cross-site" },
      { host, "sec-fetch-site": "same-site" },
      { host, "sec-fetch-site": "same-origin" },
      { host: "evil.example:5000" },
      {},
    ]) {
      expect(controlRefusal(headers, 5000), JSON.stringify(headers)).not.toBeNull();
    }
  });
});

describe("--port of `interface try`", () => {
  it("is a plain port, never the real hub's", () => {
    expect(isTryPort(48123)).toBe(true);
    for (const port of [null, 47800, 47801, 0, 80, 70000, 1.5, Number.NaN]) {
      expect(isTryPort(port), String(port)).toBe(false);
    }
  });
});

describe("the throwaway hub's environment", () => {
  it("keeps what Windows itself needs, whatever the case of the names, and nothing of the user", () => {
    const env = coreEnv(
      "T",
      { SYSTEMROOT: "D:\\Win", windir: "D:\\Win", Path: "C:\\claude", ANTHROPIC_API_KEY: "x" },
      "win32",
    );
    expect(env.SystemRoot).toBe("D:\\Win");
    expect(env.PATH).toBe("D:\\Win\\System32;D:\\Win");
    expect(Object.keys(env)).not.toContain("ANTHROPIC_API_KEY");
    expect(JSON.stringify(env)).not.toContain("claude");
  });
});
