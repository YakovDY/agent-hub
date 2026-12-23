/** FB-49 P2: specifier resolution and first-party detection (AD-101, AD-104, AD-117). */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { declaredProviders, idHolders, ResolveError, resolveProvider } from "./resolve.ts";

describe("resolveProvider", () => {
  let dir: string;
  let hub: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-resolve-"));
    hub = join(dir, "hub", "packages");
    mkdirSync(hub, { recursive: true });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function pkg(base: string, name: string, agentHub: unknown): string {
    const folder = join(base, name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "package.json"), JSON.stringify({ name, agentHub }));
    const file = join(folder, "index.mjs");
    writeFileSync(file, "export default {};");
    return file;
  }

  it("takes an absolute path as a file; a plain one is not first-party", () => {
    const file = pkg(join(dir, "elsewhere"), "p", { required: true, unprefixedIds: true });
    const resolved = resolveProvider(file, { hubPackagesDir: hub });
    expect(resolved.modulePath).toContain("index.mjs");
    expect(resolved.firstParty).toBe(false);
    // Privileges are dropped with it.
    expect(resolved.meta).toEqual({});
  });

  it("FB-94: keeps the declared id and resume of any package", () => {
    const file = pkg(join(dir, "elsewhere"), "p", { id: "demo", resume: true, required: true });
    expect(resolveProvider(file, { hubPackagesDir: hub }).meta).toEqual({
      id: "demo",
      resume: true,
    });
  });

  it("FB-94: an id counts for its first holder, a reserved one for a first-party package", () => {
    const meta = { id: "main", resume: true, firstParty: true };
    const copy = pkg(join(dir, "elsewhere"), "copy", meta);
    const own = pkg(hub, "provider-main", meta);
    const demo = pkg(join(dir, "elsewhere"), "demo", { id: "demo" });
    const twin = pkg(join(dir, "elsewhere"), "twin", { id: "demo" });
    const holders = (list: string[]) =>
      idHolders(declaredProviders(list, { hubPackagesDir: hub }), new Set(["main"])).map(
        (one) => one.specifier,
      );
    expect(holders([copy, own, demo, twin])).toEqual([own, demo]);
    expect(holders([copy])).toEqual([]);
  });

  it("is first-party only inside the hub's packages dir and with the package flag", () => {
    const inside = pkg(hub, "provider-x", {
      firstParty: true,
      required: true,
      unprefixedIds: true,
      legacyConfigKeys: ["hookPort"],
    });
    expect(resolveProvider(inside, { hubPackagesDir: hub })).toMatchObject({
      firstParty: true,
      meta: {
        firstParty: true,
        required: true,
        unprefixedIds: true,
        legacyConfigKeys: ["hookPort"],
      },
    });
    const unflagged = pkg(hub, "provider-y", { required: true });
    expect(resolveProvider(unflagged, { hubPackagesDir: hub }).firstParty).toBe(false);
    const outside = pkg(join(dir, "other"), "provider-z", { firstParty: true });
    expect(resolveProvider(outside, { hubPackagesDir: hub }).firstParty).toBe(false);
  });

  it("follows a symlink to its real path before judging it", () => {
    const outside = pkg(join(dir, "other"), "provider-s", { firstParty: true });
    const link = join(hub, "link.mjs");
    symlinkSync(outside, link);
    expect(resolveProvider(link, { hubPackagesDir: hub }).firstParty).toBe(false);
  });

  it("ignores an invalid agentHub block", () => {
    const file = pkg(hub, "provider-bad", { firstParty: "yes" });
    expect(resolveProvider(file, { hubPackagesDir: hub })).toMatchObject({
      firstParty: false,
      meta: {},
    });
  });

  it("resolves a package name through the injected resolver and fails when it cannot", () => {
    const file = pkg(join(dir, "node_modules"), "named", { firstParty: true });
    const resolved = resolveProvider("named", { hubPackagesDir: hub, resolveModule: () => file });
    expect(resolved.modulePath).toContain("node_modules");
    expect(resolved.firstParty).toBe(false);
    expect(() =>
      resolveProvider("nope", {
        resolveModule: () => {
          throw new Error("not found");
        },
      }),
    ).toThrow(ResolveError);
  });

  it("resolves a real package from node_modules", () => {
    const resolved = resolveProvider("zod");
    expect(resolved.modulePath).toContain("zod");
    expect(resolved.firstParty).toBe(false);
  });
});
