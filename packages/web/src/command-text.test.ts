import type { ProviderInfo } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { steerReasonText } from "./command-text.ts";
import { t } from "./i18n/uk.ts";
import { LEGACY_PROVIDER } from "./providers/capabilities.ts";

function withTexts(texts: ProviderInfo["texts"]): ProviderInfo {
  return { ...LEGACY_PROVIDER, texts };
}

describe("steerReasonText: the code shows only when it is the only clue", () => {
  it("no reason, no line", () => {
    expect(steerReasonText(null)).toBeNull();
  });

  it("words from the generic table: no code", () => {
    expect(steerReasonText("not_live")).toBe(t("errors.steerReason.not_live"));
  });

  it("words from the provider's catalogue win over the table: no code", () => {
    const provider = withTexts({
      "steer_reason.not_live": { en: "Agent asleep", uk: "Агент спить" },
    });
    expect(steerReasonText("not_live", provider)).toBe("Агент спить");
    const other = withTexts({
      "steer_reason.odd_one": { en: "Odd reason", uk: "Незвичайна причина" },
    });
    expect(steerReasonText("odd_one", other)).toBe("Незвичайна причина");
  });

  it("only the generic 'cannot' text left: the code stays", () => {
    const text = steerReasonText("odd_one") ?? "";
    expect(text).toContain(t("errors.steer.cannot"));
    expect(text).toContain("odd_one");
  });
});
