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

/** Name, version, licence field and licence texts of each package, sorted by name then version. */
export function collectLicenses(modulesDir) {
  return listPackages(modulesDir)
    .map(({ dir, pkg }) => ({
      name: pkg.name,
      version: pkg.version ?? "?",
      license: licenseField(pkg),
      texts: readdirSync(dir)
        .filter((f) => LICENSE_FILE.test(f))
        .sort()
        .map((f) => readFileSync(join(dir, f), "utf8").trim()),
    }))
    .sort((a, b) => (a.name + a.version < b.name + b.version ? -1 : 1));
}

export function licensesText(packages, nodeLicensePath, nodeVersion) {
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
  return `${parts.join("\n")}\n`;
}
