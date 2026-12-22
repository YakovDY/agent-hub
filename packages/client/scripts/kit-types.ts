/**
 * The declaration files of the start kit: what is reachable from the library's main entry, with
 * the contract's and zod's copied in and every import made relative, so that the package needs
 * nothing else.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

export interface TypeRoots {
  /** `packages/client/dist` and `packages/contract/dist`: what `tsc -b` wrote. */
  client: string;
  contract: string;
  /** The zod package. */
  zod: string;
}

/**
 * A comment or a string, so that nothing inside one is taken for an import, or an import's
 * specifier (`from "x"`, `import("x")`, `import "x"`).
 */
const TOKEN =
  /(\/\*[\s\S]*?\*\/|\/\/[^\n]*)|(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])([^"'\n]+)\3|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)/g;

/** The declaration file of an import without its extension, or null. */
function declarationAt(path: string): string | null {
  const stem = path.replace(/(\.d)?\.[cm]?[tj]s$/, "");
  for (const file of [`${stem}.d.ts`, join(path, "index.d.ts")]) {
    if (existsSync(file)) return file;
  }
  return null;
}

/**
 * Writes `<out>/client/**`, `<out>/contract/**` and `<out>/zod/**`; the entry is
 * `<out>/client/index.d.ts`. `edit` may change a file of the library's own. Returns the paths
 * written, relative to `out`.
 */
export function writeKitTypes(
  roots: TypeRoots,
  out: string,
  edit: (file: string, text: string) => string = (_, text) => text,
): string[] {
  const entry = join(roots.client, "index.d.ts");
  const target = (file: string): string => {
    for (const [name, root] of Object.entries(roots)) {
      const rel = relative(root, file);
      if (!rel.startsWith("..")) return join(name, rel);
    }
    throw new Error(`a declaration outside the three packages: ${file}`);
  };
  const resolveImport = (from: string, spec: string): string => {
    let path: string;
    if (spec.startsWith(".")) path = join(dirname(from), spec);
    else if (spec === "@agent-hub/contract") path = join(roots.contract, "index");
    else if (spec === "zod" || spec.startsWith("zod/")) path = join(roots.zod, spec.slice(4));
    else throw new Error(`${from} imports ${spec}, which the kit does not carry`);
    const found = declarationAt(path);
    if (found === null) throw new Error(`${from} imports ${spec}: no declaration file`);
    return found;
  };

  const queue = [entry];
  const seen = new Set(queue);
  const written: string[] = [];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    const at = target(file);
    const text = readFileSync(file, "utf8").replace(
      TOKEN,
      (match, comment, keyword, quote, spec, string) => {
        if (comment !== undefined || string !== undefined) return match;
        const next = resolveImport(file, spec);
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
        let path = relative(dirname(at), target(next)).split(sep).join("/");
        if (!path.startsWith(".")) path = `./${path}`;
        return `${keyword}${quote}${path.replace(/\.d\.ts$/, ".js")}${quote}`;
      },
    );
    mkdirSync(dirname(join(out, at)), { recursive: true });
    // The source maps stay behind.
    writeFileSync(join(out, at), edit(at, text.replace(/\n\/\/# sourceMappingURL=.*$/m, "")));
    written.push(at.split(sep).join("/"));
  }
  return written.sort();
}
