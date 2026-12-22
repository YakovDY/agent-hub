/** THIRD-PARTY-LICENSES.txt: name, version, licence field and licence file text of each dependency. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { walk } from "./util.mjs";

const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\..*)?$/i;

function licenseField(pkg) {
  if (typeof pkg.license === "string") return pkg.license;
  if (pkg.license?.type) return pkg.license.type;
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map((l) => l.type ?? l).join(" OR ");
  return "UNKNOWN";
}

/** Every package under `modulesDir` (nested ones too): `{dir, pkg}`, sorted by path. */
export function listPackages(modulesDir) {
  const found = [];
  for (const item of walk(modulesDir)) {
    if (!item.stat.isFile() || !item.rel.endsWith("/package.json")) continue;
    // Only a package's own manifest, not a nested fixture's: its folder sits right under a
    // `node_modules` (or under an `@scope` folder that does).
    const segs = ["node_modules", ...item.rel.split("/")];
    const at = segs.length - 2;
    const direct =
      segs[at - 1] === "node_modules" ||
      (segs[at - 1]?.startsWith("@") && segs[at - 2] === "node_modules");
    if (!direct) continue;
    try {
      const pkg = JSON.parse(readFileSync(item.abs, "utf8"));
      if (typeof pkg.name === "string") found.push({ dir: join(item.abs, ".."), pkg });
    } catch {
      // not a manifest
    }
  }
  return found;
}

/** Name, version, licence field and licence texts of the package in `dir`. */
export function packageLicense(dir, pkg) {
  const manifest = pkg ?? JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  return {
    name: manifest.name,
    version: manifest.version ?? "?",
    license: licenseField(manifest),
    texts: readdirSync(dir)
      .filter((f) => LICENSE_FILE.test(f))
      .sort()
      .map((f) => readFileSync(join(dir, f), "utf8").trim()),
  };
}

/** Name, version, licence field and licence texts of each package, sorted by name then version. */
export function collectLicenses(modulesDir) {
  return listPackages(modulesDir)
    .map(({ dir, pkg }) => packageLicense(dir, pkg))
    .sort((a, b) => (a.name + a.version < b.name + b.version ? -1 : 1));
}

/** `notIncluded` lists the pins of what the bundle leaves out (FB-105). */
export function licensesText(packages, nodeLicensePath, nodeVersion, notIncluded = []) {
  const bar = "=".repeat(78);
  const parts = ["Third-party software in this bundle.", ""];
  if (nodeLicensePath && existsSync(nodeLicensePath)) {
    parts.push(bar, `Node.js ${nodeVersion} (the binary in node/)`, bar);
    parts.push(readFileSync(nodeLicensePath, "utf8").trim(), "");
  }
  for (const p of packages) {
    parts.push(bar, `${p.name} ${p.version}`, `License: ${p.license}`, bar);
    parts.push(p.texts.length > 0 ? p.texts.join("\n\n") : "(no licence file in the package)", "");
  }
  for (const { name, version } of notIncluded) {
    parts.push(bar, "Not in this archive", bar);
    parts.push(
      `${name} ${version}`,
      `https://www.npmjs.com/package/${name}/v/${version}`,
      "Copyright (c) Anthropic PBC. All rights reserved.",
      "",
      "The hub's installer and updater fetch this package from the npm registry to your computer",
      "and check its SHA-512. It comes with its own licence file, and your use of it is under",
      "Anthropic's terms:",
      "https://code.claude.com/docs/en/legal-and-compliance",
      "https://www.anthropic.com/legal/commercial-terms",
      "",
    );
  }
  return `${parts.join("\n")}\n`;
}
