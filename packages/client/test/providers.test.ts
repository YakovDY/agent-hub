import type { ProviderInfo } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { BARE_PROVIDER, can, providerOf, providerText } from "../src/providers.ts";

const claude: ProviderInfo = {
  ...BARE_PROVIDER,
  id: "claude",
  capabilities: { sessions: true, launch: true, uploads: { images: true, files: false } },
  texts: { hello: { uk: "Привіт, {name}", en: "Hello, {name}" }, only: { en: "English" } },
};
const other: ProviderInfo = { ...BARE_PROVIDER, id: "other" };

describe("provider helpers", () => {
  it("reads declared capabilities only", () => {
    expect(can(claude, "launch")).toBe(true);
    expect(can(claude, "uploads.images")).toBe(true);
    expect(can(claude, "uploads.files")).toBe(false);
    expect(can(claude, "stop")).toBe(false);
    expect(can(undefined, "launch")).toBe(false);
  });

  it("finds a session's provider; no field is the default, an unknown id can do nothing", () => {
    expect(providerOf([other, claude], {})).toBe(claude);
    expect(providerOf([other, claude], { provider: "other" })).toBe(other);
    expect(providerOf([claude], { provider: "gone" })).toBe(BARE_PROVIDER);
    expect(providerOf(null, {})).toBe(BARE_PROVIDER);
  });

  it("takes the text of the locale, else English", () => {
    const uk = { locale: "uk", args: { name: "Ян" } };
    expect(providerText(claude, "hello", uk)).toBe("Привіт, Ян");
    expect(providerText(claude, "hello")).toBe("Hello, {name}");
    expect(providerText(claude, "only", { locale: "uk" })).toBe("English");
    expect(providerText(claude, "constructor")).toBeNull();
    expect(providerText(claude, "hello", { locale: "toString" })).toBe("Hello, {name}");
  });
});
