/** FB-49 P2: project-marker matching (AD-111): existence only, one level, cached, memory only. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MARKER_MAX_AGE_MS, MarkerMatcher } from "./markers.ts";

describe("MarkerMatcher", () => {
  let root: string;
  let clock: number;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ah-markers-"));
    clock = 1_000_000;
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const matcher = (
    markers: string[] | undefined,
    projectRoot = () => root,
    extra: Partial<ConstructorParameters<typeof MarkerMatcher>[0]> = {},
  ) =>
    new MarkerMatcher({
      projects: () => [{ projectId: "prj_A", root: projectRoot() }],
      markers: () => markers,
      now: () => clock,
      ...extra,
    });

  it("matches a plain name, a directory and a one-level glob by existence", () => {
    writeFileSync(join(root, "DEMO.md"), "");
    mkdirSync(join(root, ".demo"));
    writeFileSync(join(root, "x.demo"), "");
    expect(matcher([".demo", "DEMO.md", "*.demo"]).matches("prj_A", "demo")).toBe(true);
    expect(matcher(["DEMO.md"]).matches("prj_A", "demo")).toBe(true);
    expect(matcher([".demo"]).matches("prj_A", "demo")).toBe(true);
    expect(matcher(["*.demo"]).matches("prj_A", "demo")).toBe(true);
    expect(matcher(["*.nope", "NOPE.md"]).matches("prj_A", "demo")).toBe(false);
  });

  it("never reads a file, recurses, or leaves the root", () => {
    mkdirSync(join(root, "sub"));
    writeFileSync(join(root, "sub", "deep.demo"), "");
    expect(matcher(["*.demo"]).matches("prj_A", "demo")).toBe(false);
    expect(matcher(["sub/*.demo"]).matches("prj_A", "demo")).toBe(false);
    expect(matcher(["../x", "/etc/hosts"]).matches("prj_A", "demo")).toBe(false);
  });

  it("is false for no markers, an unknown project and a missing root", () => {
    expect(matcher(undefined).matches("prj_A", "demo")).toBe(false);
    expect(matcher([]).matches("prj_A", "demo")).toBe(false);
    expect(matcher(["x"]).matches("prj_unknown", "demo")).toBe(false);
    expect(matcher(["*.x", "x"], () => join(root, "gone")).matches("prj_A", "demo")).toBe(false);
  });

  it("caches an answer until invalidated or ten minutes old", () => {
    const m = matcher(["DEMO.md"]);
    expect(m.matches("prj_A", "demo")).toBe(false);
    writeFileSync(join(root, "DEMO.md"), "");
    expect(m.matches("prj_A", "demo")).toBe(false);
    m.invalidate();
    expect(m.matches("prj_A", "demo")).toBe(true);
    rmSync(join(root, "DEMO.md"));
    expect(m.matches("prj_A", "demo")).toBe(true);
    m.invalidateProvider("other");
    expect(m.matches("prj_A", "demo")).toBe(true);
    m.invalidateProvider("demo");
    expect(m.matches("prj_A", "demo")).toBe(false);
    writeFileSync(join(root, "DEMO.md"), "");
    clock += MARKER_MAX_AGE_MS + 1;
    expect(m.matches("prj_A", "demo")).toBe(true);
  });

  it("lists the root once per scan for any number of globs", () => {
    let listings = 0;
    const m = matcher(["*.a", "*.b", "c*"], () => root, {
      names: () => {
        listings += 1;
        return [];
      },
    });
    expect(m.matches("prj_A", "demo")).toBe(false);
    expect(listings).toBe(1);
  });

  it("skips an absolute marker of either OS and, on win32, a backslash escape", () => {
    const seen: string[] = [];
    const exists = (path: string) => {
      seen.push(path);
      return false;
    };
    matcher(["/etc/x", "C:\\x", "c:/x", "..\\x", "a\\..\\b", "ok.md"], () => root, {
      exists,
      platform: "win32",
    }).matches("prj_A", "demo");
    expect(seen).toEqual([join(root, "ok.md")]);
    seen.length = 0;
    // POSIX: a backslash is an ordinary file-name character, as before.
    matcher(["/etc/x", "C:\\x", "C:/x", "..\\x"], () => root, {
      exists,
      platform: "darwin",
    }).matches("prj_A", "demo");
    expect(seen).toEqual([join(root, "C:\\x"), join(root, "C:/x"), join(root, "..\\x")]);
  });
});
