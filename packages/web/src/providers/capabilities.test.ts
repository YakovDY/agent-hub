import { ProviderInfo } from "@agent-hub/contract";
import { describe, expect, it } from "vitest";
import { BARE_INFO, FULL_INFO } from "../testing/provider-fixtures.ts";
import {
  BARE_PROVIDER,
  can,
  effectiveProviders,
  historyProviders,
  LEGACY_PROVIDER,
  launchProviders,
  onlyImages,
  providerById,
  providerIdOfSessionId,
  providerOf,
  providerOfSession,
  providerText,
  requestProviderId,
  uploadsImagesOnly,
} from "./capabilities.ts";

const bare = effectiveProviders([BARE_INFO]);
const full = effectiveProviders([FULL_INFO, BARE_INFO]);

describe("can", () => {
  it("is true for a flag set to true or a present object, false for anything else", () => {
    expect(can(FULL_INFO, "sessions")).toBe(true);
    expect(can(FULL_INFO, "uploads")).toBe(true);
    expect(can(FULL_INFO, "uploads.images")).toBe(true);
    expect(can(FULL_INFO, "conversation.outline")).toBe(true);
    expect(can(FULL_INFO, "subagents.watchdog")).toBe(true);
    expect(can(FULL_INFO, "usage")).toBe(false);
    expect(can(FULL_INFO, "context")).toBe(false);
    expect(can(BARE_INFO, "sessions")).toBe(true);
    for (const path of [
      "launch",
      "history",
      "uploads",
      "commands",
      "models",
      "subagents",
    ] as const) {
      expect(can(BARE_INFO, path)).toBe(false);
    }
    expect(can(undefined, "sessions")).toBe(false);
  });

  it("treats an empty object as present and a false flag as absent", () => {
    const provider = {
      ...BARE_INFO,
      capabilities: { sessions: true as const, uploads: {}, conversation: { outline: false } },
    };
    expect(can(provider, "uploads")).toBe(true);
    expect(can(provider, "uploads.images")).toBe(false);
    expect(can(provider, "conversation")).toBe(true);
    expect(can(provider, "conversation.outline")).toBe(false);
  });
});

describe("effectiveProviders and providerOf", () => {
  it("is the one legacy provider when the snapshot had no providers", () => {
    for (const none of [null, undefined]) {
      const list = effectiveProviders(none);
      expect(list).toEqual([LEGACY_PROVIDER]);
      expect(list[0]?.legacy).toBe(true);
    }
    expect(effectiveProviders(null)).toBe(effectiveProviders(null));
  });

  it("wraps real providers once per list", () => {
    const list = [BARE_INFO];
    expect(effectiveProviders(list)).toBe(effectiveProviders(list));
    expect(effectiveProviders(list)[0]?.legacy).toBe(false);
    expect(effectiveProviders([])).toEqual([]);
  });

  it("finds a session's provider: by id, the first when absent, the bare one when unknown", () => {
    expect(providerOf(full, { provider: "bare" }).id).toBe("bare");
    // An absent provider is the default (Claude) one, never the first of the list (P14).
    expect(providerOf(full, {})).toBe(BARE_PROVIDER);
    expect(providerOf(full, undefined)).toBe(BARE_PROVIDER);
    expect(providerOf(full, { provider: "gone" })).toBe(BARE_PROVIDER);
    expect(can(providerOf(full, { provider: "gone" }), "launch")).toBe(false);
    expect(providerOf([], {})).toBe(BARE_PROVIDER);
    expect(providerById(full, "bare")?.name).toBe("Bare");
    expect(providerById(full, "nope")).toBeUndefined();
  });
});

describe("providerText", () => {
  const provider = {
    ...BARE_INFO,
    texts: {
      both: { en: "Hello {name}", uk: "Привіт {name}" },
      only_en: { en: "English" },
    },
  };
  it("takes uk, then en, and fills {name} placeholders", () => {
    expect(providerText(provider, "both")).toBe("Привіт {name}");
    expect(providerText(provider, "both", { name: "Ян" })).toBe("Привіт Ян");
    expect(providerText(provider, "only_en")).toBe("English");
    expect(providerText(provider, "only_en", { name: "x" })).toBe("English");
  });
  it("is null for a missing code, a prototype key or no provider", () => {
    expect(providerText(provider, "missing")).toBeNull();
    expect(providerText(provider, "constructor")).toBeNull();
    expect(providerText(undefined, "both")).toBeNull();
  });
  it("leaves an unknown placeholder as written", () => {
    expect(providerText(provider, "both", { other: "x" })).toBe("Привіт {name}");
  });
});

describe("launch and history providers", () => {
  it("keeps connected providers that can launch or list history", () => {
    const off = { ...FULL_INFO, id: "off", state: "off" as const };
    const list = effectiveProviders([FULL_INFO, BARE_INFO, off]);
    expect(launchProviders(list).map((p) => p.id)).toEqual(["alpha"]);
    expect(historyProviders(list).map((p) => p.id)).toEqual(["alpha"]);
    expect(launchProviders(bare)).toEqual([]);
    expect(historyProviders(bare)).toEqual([]);
  });
});

describe("request helpers", () => {
  it("sends no provider id for the legacy provider", () => {
    expect(requestProviderId(LEGACY_PROVIDER)).toBeUndefined();
    expect(requestProviderId(undefined)).toBeUndefined();
    expect(requestProviderId(full[0])).toBe("alpha");
  });
  it("narrows uploads to images only when files are not declared", () => {
    const images = {
      ...BARE_INFO,
      capabilities: { sessions: true as const, uploads: { images: true } },
    };
    expect(uploadsImagesOnly(images)).toBe(true);
    expect(uploadsImagesOnly(FULL_INFO)).toBe(false);
    expect(uploadsImagesOnly(BARE_INFO)).toBe(false);
    const files = [
      new File(["a"], "a.png", { type: "image/png" }),
      new File(["b"], "b.txt", { type: "text/plain" }),
    ];
    expect(onlyImages(files).map((f) => f.name)).toEqual(["a.png"]);
  });
  it("accepts the fixtures as contract providers", () => {
    expect(ProviderInfo.safeParse(FULL_INFO).success).toBe(true);
    expect(ProviderInfo.safeParse(BARE_INFO).success).toBe(true);
  });
});

describe("the provider of a session the roster does not know (FB-49 P14)", () => {
  const claude = { ...FULL_INFO, id: "claude", name: "Claude Code" };
  const ref = { ...FULL_INFO, id: "ref", name: "Reference" };
  const list = effectiveProviders([claude, ref]);

  it("names the provider by the id's prefix, else the default one", () => {
    expect(providerIdOfSessionId("ref:s1")).toBe("ref");
    expect(providerIdOfSessionId("0f3a-uuid")).toBe("claude");
    expect(providerOfSession(list, undefined, "ref:s1").id).toBe("ref");
    expect(providerOfSession(list, undefined, "0f3a-uuid").id).toBe("claude");
  });

  it("a prefix of a provider that is not connected is the bare provider, never another one", () => {
    expect(providerOfSession(list, undefined, "gone:s1")).toBe(BARE_PROVIDER);
    expect(providerOfSession(effectiveProviders([ref]), undefined, "plain-id")).toBe(BARE_PROVIDER);
  });

  it("a roster session keeps its own provider", () => {
    expect(providerOfSession(list, { provider: "ref" }, "x").id).toBe("ref");
  });

  it("the legacy list (a core without providers) stays the one Claude", () => {
    const legacy = effectiveProviders(null);
    expect(providerOfSession(legacy, undefined, "abc")).toBe(LEGACY_PROVIDER);
    expect(providerOf(legacy, {})).toBe(LEGACY_PROVIDER);
  });
});
