/**
 * FB-46 S4, the pure parts of `npm run memory`: reading `ps` and `footprint` output, picking the
 * processes a browser started, naming them, summing, comparing with the limits and printing the
 * table. No process is started here (see `run.ts`), so all of it is unit-tested.
 */

export interface PsRow {
  pid: number;
  ppid: number;
  args: string;
}

/** `ps -axo pid=,ppid=,args=` output as rows (malformed lines are skipped). */
export function parsePs(output: string): PsRow[] {
  const rows: PsRow[] = [];
  for (const line of output.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (match) rows.push({ pid: Number(match[1]), ppid: Number(match[2]), args: match[3] ?? "" });
  }
  return rows;
}

/** `root` and every process below it (children, grandchildren, ...), root first, by pid. */
export function descendants(rows: PsRow[], root: number): PsRow[] {
  const byParent = new Map<number, PsRow[]>();
  for (const row of rows) {
    const siblings = byParent.get(row.ppid) ?? [];
    siblings.push(row);
    byParent.set(row.ppid, siblings);
  }
  const found: PsRow[] = [];
  const self = rows.find((row) => row.pid === root);
  if (self) found.push(self);
  const queue = [root];
  const seen = new Set(queue);
  while (queue.length > 0) {
    const pid = queue.shift() as number;
    for (const child of byParent.get(pid) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      found.push(child);
      queue.push(child.pid);
    }
  }
  return found;
}

/**
 * `phys_footprint` in bytes from `footprint -p <pid> --noCategories -f bytes`, the figure
 * Activity Monitor's Memory column shows; null when the line is missing (the process is gone).
 */
export function parseFootprint(output: string): number | null {
  const match = /phys_footprint:\s*([\d,]+)/.exec(output);
  if (!match) return null;
  return Number((match[1] ?? "").replaceAll(",", ""));
}

export type ProcessKind = "browser" | "renderer" | "gpu" | "network" | "storage" | "other";

/** What a Chromium process is, from its `--type=` flag (the browser process has none). */
export function kindOf(args: string): ProcessKind {
  const type = /--type=([\w-]+)/.exec(args)?.[1];
  if (type === undefined) return "browser";
  if (type === "renderer") return "renderer";
  if (type === "gpu-process") return "gpu";
  if (type === "utility") {
    const sub = /--utility-sub-type=([\w.]+)/.exec(args)?.[1] ?? "";
    if (sub.endsWith("NetworkService")) return "network";
    if (sub.endsWith("StorageService")) return "storage";
  }
  return "other";
}

export interface Sample {
  pid: number;
  kind: ProcessKind;
  bytes: number;
}

export interface Breakdown {
  totalMb: number;
  byKindMb: Record<ProcessKind, number>;
  processes: number;
}

const MB = 1_000_000;
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Sums the samples in MB (10^6 bytes, as the spike reported), in total and per kind. */
export function breakdown(samples: Sample[]): Breakdown {
  const byKind: Record<ProcessKind, number> = {
    browser: 0,
    renderer: 0,
    gpu: 0,
    network: 0,
    storage: 0,
    other: 0,
  };
  let total = 0;
  for (const sample of samples) {
    byKind[sample.kind] += sample.bytes;
    total += sample.bytes;
  }
  const byKindMb = Object.fromEntries(
    Object.entries(byKind).map(([kind, bytes]) => [kind, round1(bytes / MB)]),
  ) as Record<ProcessKind, number>;
  return { totalMb: round1(total / MB), byKindMb, processes: samples.length };
}

/** One measured page: a scenario with the meadow on or off. */
export interface Measurement {
  scenario: string;
  meadow: "on" | "off";
  totalMb: number;
  byKindMb: Record<ProcessKind, number>;
}

/** The checked-in limits (`limits.json`): MB per scenario, plus the cap on what the meadow adds. */
export interface Limits {
  /** Largest allowed total with the meadow on, per scenario name. */
  meadowOnMb: Record<string, number>;
  /** Largest allowed total with the meadow off, per scenario name. */
  meadowOffMb: Record<string, number>;
  /** Largest allowed on-minus-off difference, per scenario name (the meadow's own share). */
  meadowShareMb: Record<string, number>;
}

export interface Violation {
  scenario: string;
  what: string;
  measuredMb: number;
  limitMb: number;
}

/** Reads `limits.json`'s content; throws on a wrong shape so a typo never silently passes. */
export function parseLimits(json: string): Limits {
  const raw = JSON.parse(json) as Record<string, unknown>;
  const table = (key: string): Record<string, number> => {
    const value = raw[key];
    if (typeof value !== "object" || value === null) throw new Error(`limits: ${key} missing`);
    for (const [name, limit] of Object.entries(value)) {
      if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= 0) {
        throw new Error(`limits: ${key}.${name} must be a positive number`);
      }
    }
    return value as Record<string, number>;
  };
  return {
    meadowOnMb: table("meadowOnMb"),
    meadowOffMb: table("meadowOffMb"),
    meadowShareMb: table("meadowShareMb"),
  };
}

/**
 * Every limit a measurement exceeds. A scenario without a limit is a violation too (a new
 * scenario must get its numbers in `limits.json`), as is a scenario measured on only one side.
 */
export function checkLimits(measurements: Measurement[], limits: Limits): Violation[] {
  const violations: Violation[] = [];
  if (measurements.length === 0) {
    return [{ scenario: "-", what: "nothing was measured", measuredMb: 0, limitMb: 0 }];
  }
  const scenarios = [...new Set(measurements.map((m) => m.scenario))];
  for (const scenario of scenarios) {
    const on = measurements.find((m) => m.scenario === scenario && m.meadow === "on");
    const off = measurements.find((m) => m.scenario === scenario && m.meadow === "off");
    const check = (what: string, measuredMb: number, limitMb: number | undefined) => {
      if (limitMb === undefined) {
        violations.push({ scenario, what: `${what} (no limit set)`, measuredMb, limitMb: 0 });
      } else if (measuredMb > limitMb) {
        violations.push({ scenario, what, measuredMb, limitMb });
      }
    };
    if (on) check("meadow on, total", on.totalMb, limits.meadowOnMb[scenario]);
    if (off) check("meadow off, total", off.totalMb, limits.meadowOffMb[scenario]);
    if (on && off) {
      check(
        "meadow share (on - off)",
        round1(on.totalMb - off.totalMb),
        limits.meadowShareMb[scenario],
      );
    } else {
      violations.push({
        scenario,
        what: "meadow on and off must both be measured",
        measuredMb: 0,
        limitMb: 0,
      });
    }
  }
  return violations;
}

/** The result table: per scenario, meadow on and off, with the process-kind split. */
export function formatTable(measurements: Measurement[], limits: Limits): string {
  const header = [
    "scenario",
    "meadow",
    "total MB",
    "limit MB",
    "browser",
    "gpu",
    "renderer",
    "other",
  ];
  const rows = measurements.map((m) => {
    const limit = (m.meadow === "on" ? limits.meadowOnMb : limits.meadowOffMb)[m.scenario];
    const k = m.byKindMb;
    return [
      m.scenario,
      m.meadow,
      m.totalMb.toFixed(1),
      limit === undefined ? "-" : String(limit),
      k.browser.toFixed(1),
      k.gpu.toFixed(1),
      k.renderer.toFixed(1),
      (k.network + k.storage + k.other).toFixed(1),
    ];
  });
  const all = [header, ...rows];
  const widths = header.map((_, col) => Math.max(...all.map((row) => (row[col] ?? "").length)));
  const line = (row: string[]) =>
    row
      .map((cell, col) =>
        col < 2 ? cell.padEnd(widths[col] ?? 0) : cell.padStart(widths[col] ?? 0),
      )
      .join("  ");
  return all.map(line).join("\n");
}
