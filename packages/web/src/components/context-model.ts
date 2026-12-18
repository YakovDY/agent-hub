/** FB-49 P11: the context ring's texts, tone and geometry (pure; the strings are Ukrainian). */
import type { ContextCategory, SessionContext } from "@agent-hub/contract";
import { t } from "../i18n/uk.ts";

export type ContextTone = "normal" | "warn" | "critical";

/** Below 70 normal, 70 to 89 warning, 90 and above critical. */
export function contextTone(pct: number): ContextTone {
  if (pct >= 90) return "critical";
  if (pct >= 70) return "warn";
  return "normal";
}

const NUMBER = new Intl.NumberFormat("uk");

export function formatTokens(value: number): string {
  return NUMBER.format(value);
}

/** "25%", or "≈25%" for an estimate. */
export function percentText(context: SessionContext): string {
  return `${context.approximate ? "≈" : ""}${Math.round(context.pct)}%`;
}

/** "49 200 з 200 000 токенів". */
export function tokensText(context: SessionContext): string {
  return t("context.tokens", {
    used: formatTokens(context.usedTokens),
    limit: formatTokens(context.limitTokens),
  });
}

/** The tooltip: the tokens line, with a note for an estimate. */
export function tooltipText(context: SessionContext): string {
  return context.approximate
    ? t("context.tooltipApprox", { tokens: tokensText(context) })
    : tokensText(context);
}

/** "Контекст: 25%, 49 200 з 200 000 токенів". */
export function ariaText(context: SessionContext): string {
  return t("context.name", { percent: percentText(context), tokens: tokensText(context) });
}

/** Whether a click opens the breakdown: exact values of a provider that offers the categories. */
export function clickable(context: SessionContext, categories: boolean): boolean {
  return categories && !context.approximate;
}

export const RING_RADIUS = 5.5;
export const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

/** The filled arc's `stroke-dasharray`. */
export function ringDash(pct: number): string {
  const filled = (Math.max(0, Math.min(100, pct)) / 100) * RING_LENGTH;
  return `${filled.toFixed(2)} ${RING_LENGTH.toFixed(2)}`;
}

/** A category row's token count, formatted. */
export function rowTokensText(row: ContextCategory): string {
  return formatTokens(row.tokens);
}
