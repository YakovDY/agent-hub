/**
 * Doctor's result model (story 1.11, AD-35): one `Check` per signal or install fact, and the
 * report's exit code (0 no `fail`, 1 any `fail`). Details carry names only: field and key
 * names, enum values, action names, versions. Never paths, titles, prompts or tokens.
 */

export type CheckStatus = "pass" | "warn" | "fail" | "skip";

export interface Check {
  id: string;
  title: string;
  status: CheckStatus;
  details: string[];
}

export interface DoctorReport {
  mode: "live" | "fixture";
  /** 0 when no check failed (warnings and skips allowed), 1 on drift. */
  exitCode: 0 | 1;
  checks: Check[];
}

/** A check whose status follows its findings: any `fails` → fail, else any `warns` → warn. */
export function checkFrom(
  id: string,
  title: string,
  findings: { fails?: readonly string[]; warns?: readonly string[]; passes?: readonly string[] },
): Check {
  const fails = [...new Set(findings.fails ?? [])];
  const warns = [...new Set(findings.warns ?? [])];
  const status: CheckStatus = fails.length > 0 ? "fail" : warns.length > 0 ? "warn" : "pass";
  const details = status === "pass" ? [...(findings.passes ?? [])] : [...fails, ...warns];
  return { id, title, status, details };
}

export function buildReport(mode: DoctorReport["mode"], checks: Check[]): DoctorReport {
  return { mode, exitCode: checks.some((c) => c.status === "fail") ? 1 : 0, checks };
}

/** `PASS|WARN|FAIL|SKIP  <id>  <title>`, indented details, then the totals line. */
export function formatReport(report: DoctorReport): string {
  const lines: string[] = [];
  for (const check of report.checks) {
    lines.push(`${check.status.toUpperCase().padEnd(4)}  ${check.id}  ${check.title}`);
    for (const detail of check.details) lines.push(`      ${detail}`);
  }
  const failed = report.checks.filter((c) => c.status === "fail").length;
  const warnings = report.checks.filter((c) => c.status === "warn").length;
  lines.push(`doctor: ${failed} failed, ${warnings} warnings`);
  return `${lines.join("\n")}\n`;
}
