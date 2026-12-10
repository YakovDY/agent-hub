/** The gate's step groups, in run order; `npm run e2e -- --only E01,E04` selects some of them. */
export const GATE_GROUPS = ["E01", "E02", "E03", "E04", "E06"] as const;
export type GateGroup = (typeof GATE_GROUPS)[number];

/**
 * Parses `--only E01,E04` (or `AGENT_HUB_E2E_ONLY`): the groups to run, in gate order; all of
 * them when absent. Throws on an unknown group name.
 */
export function parseOnly(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
): GateGroup[] {
  const at = argv.indexOf("--only");
  const raw = at >= 0 ? argv[at + 1] : env.AGENT_HUB_E2E_ONLY;
  if (raw === undefined || raw === "") return [...GATE_GROUPS];
  const wanted = raw.split(",").map((part) => part.trim().toUpperCase());
  for (const name of wanted) {
    if (!(GATE_GROUPS as readonly string[]).includes(name)) {
      throw new Error(`--only: unknown group "${name}" (known: ${GATE_GROUPS.join(", ")})`);
    }
  }
  return GATE_GROUPS.filter((group) => wanted.includes(group));
}
