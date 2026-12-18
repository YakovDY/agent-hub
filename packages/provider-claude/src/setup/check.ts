/** A doctor check as the CLI's report holds it, and the builder that sets its status. */
import type { SetupCheck } from "@agent-hub/contract/provider/setup";

export type Check = SetupCheck;
export type CheckStatus = SetupCheck["status"];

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
