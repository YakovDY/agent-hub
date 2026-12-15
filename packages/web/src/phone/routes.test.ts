import { describe, expect, it } from "vitest";
import { t } from "../i18n/uk.ts";
import {
  applyPhoneHead,
  isPhonePath,
  PHONE_MANIFEST,
  PHONE_METRICS_PATH,
  parsePhonePath,
  phoneAttentionPath,
  phoneHistoryPath,
  phoneLaunchPath,
  phoneSessionPath,
} from "./routes.ts";

describe("phone routes", () => {
  it("chooses the layout by path only", () => {
    expect(isPhonePath("/m")).toBe(true);
    expect(isPhonePath("/m/")).toBe(true);
    expect(isPhonePath("/m/s/x")).toBe(true);
    expect(isPhonePath("/")).toBe(false);
    expect(isPhonePath("/metrics")).toBe(false);
    expect(isPhonePath("/sessions/m")).toBe(false);
  });

  it("parses the phone views and falls back to Attention", () => {
    expect(parsePhonePath("/m")).toEqual({ kind: "attention" });
    expect(parsePhonePath("/m/")).toEqual({ kind: "attention" });
    expect(parsePhonePath("/m/sessions")).toEqual({ kind: "sessions" });
    expect(parsePhonePath("/m/settings/")).toEqual({ kind: "settings" });
    expect(parsePhonePath("/m/pair")).toEqual({ kind: "pair" });
    expect(parsePhonePath("/m/s/abc")).toEqual({ kind: "session", sessionId: "abc" });
    expect(parsePhonePath("/m/a/att_1")).toEqual({ kind: "request", attentionId: "att_1" });
    expect(parsePhonePath("/m/nonsense")).toEqual({ kind: "attention" });
    expect(parsePhonePath("/m/s/")).toEqual({ kind: "attention" });
  });

  it("FB-81: parses launch, History and metrics", () => {
    expect(parsePhonePath("/m/metrics")).toEqual({ kind: "metrics" });
    expect(parsePhonePath(PHONE_METRICS_PATH)).toEqual({ kind: "metrics" });
    expect(parsePhonePath("/m/launch/prj_1")).toEqual({ kind: "launch", projectId: "prj_1" });
    expect(parsePhonePath("/m/history/prj_1/")).toEqual({ kind: "history", projectId: "prj_1" });
    expect(parsePhonePath("/m/launch/")).toEqual({ kind: "attention" });
    expect(parsePhonePath("/m/history/%E0")).toEqual({ kind: "attention" });
    expect(parsePhonePath(phoneLaunchPath("a b"))).toEqual({ kind: "launch", projectId: "a b" });
    expect(parsePhonePath(phoneHistoryPath("a/b"))).toEqual({ kind: "history", projectId: "a/b" });
  });

  it("round-trips ids through the builders", () => {
    expect(parsePhonePath(phoneSessionPath("a b/c"))).toEqual({
      kind: "session",
      sessionId: "a b/c",
    });
    expect(parsePhonePath(phoneAttentionPath("att_9"))).toEqual({
      kind: "request",
      attentionId: "att_9",
    });
  });

  it("points the document at the phone manifest and title", () => {
    const attrs: Record<string, string> = {};
    const doc = {
      title: "agent-hub",
      querySelector: (selector: string) =>
        selector === 'link[rel="manifest"]'
          ? {
              setAttribute: (name: string, value: string) => {
                attrs[name] = value;
              },
            }
          : null,
    };
    applyPhoneHead(doc);
    expect(doc.title).toBe(t("app.titleMobile"));
    expect(attrs.href).toBe(PHONE_MANIFEST);
  });
});
