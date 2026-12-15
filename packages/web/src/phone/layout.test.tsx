import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { t } from "../i18n/uk.ts";
import { LayoutSwitch } from "./LayoutSwitch.tsx";
import {
  desktopCounterpart,
  LAYOUT_KEY,
  type LayoutStorage,
  layoutRedirect,
  phoneCounterpart,
  readLayout,
  switchTarget,
  writeLayout,
} from "./layout.ts";

function memory(initial?: string): LayoutStorage & { value: string | undefined } {
  const store = { value: initial } as LayoutStorage & { value: string | undefined };
  store.getItem = () => store.value ?? null;
  store.setItem = (_key: string, value: string) => {
    store.value = value;
  };
  return store;
}

const throwing: LayoutStorage = {
  getItem() {
    throw new Error("blocked");
  },
  setItem() {
    throw new Error("blocked");
  },
};

describe("layout preference", () => {
  it("defaults to the phone layout and reads what was stored", () => {
    expect(readLayout(memory())).toBe("phone");
    expect(readLayout(memory("desktop"))).toBe("desktop");
    expect(readLayout(memory("junk"))).toBe("phone");
    expect(readLayout(null)).toBe("phone");
  });

  it("writes under one key", () => {
    const store = memory();
    writeLayout("desktop", store);
    expect(store.value).toBe("desktop");
    expect(LAYOUT_KEY).toBe("agent-hub.layout");
  });

  it("survives a storage that throws", () => {
    expect(readLayout(throwing)).toBe("phone");
    expect(() => writeLayout("desktop", throwing)).not.toThrow();
  });
});

describe("layout route mapping", () => {
  it("maps a phone route to its desktop route", () => {
    expect(desktopCounterpart("/m/s/a b")).toBe("/sessions/a%20b");
    expect(desktopCounterpart("/m/a/att_1")).toBe("/attention/att_1");
    expect(desktopCounterpart("/m/settings")).toBe("/settings");
    expect(desktopCounterpart("/m/")).toBe("/");
    expect(desktopCounterpart("/m/sessions")).toBe("/");
    expect(desktopCounterpart("/m/metrics")).toBe("/metrics");
    expect(desktopCounterpart("/m/launch/prj_1")).toBe("/projects/prj_1/launch");
    expect(desktopCounterpart("/m/history/prj_1")).toBe("/projects/prj_1/history");
  });

  it("maps a desktop route to its phone route", () => {
    expect(phoneCounterpart("/sessions/s1")).toBe("/m/s/s1");
    expect(phoneCounterpart("/sessions/s1/subagents/ag1")).toBe("/m/s/s1");
    expect(phoneCounterpart("/attention/att_1")).toBe("/m/a/att_1");
    expect(phoneCounterpart("/attention")).toBe("/m/");
    expect(phoneCounterpart("/settings")).toBe("/m/settings");
    expect(phoneCounterpart("/metrics")).toBe("/m/metrics");
    expect(phoneCounterpart("/projects/prj_1/launch")).toBe("/m/launch/prj_1");
    expect(phoneCounterpart("/projects/prj_1/history")).toBe("/m/history/prj_1");
    expect(phoneCounterpart("/projects/%E0/history")).toBe("/m/");
  });

  it("picks the other layout from the one you are in", () => {
    expect(switchTarget("/m/s/s1", "phone")).toBe("/sessions/s1");
    expect(switchTarget("/sessions/s1", "desktop")).toBe("/m/s/s1");
  });
});

describe("layout redirect", () => {
  it("moves the phone layout to the desktop one when that is chosen", () => {
    expect(layoutRedirect({ path: "/m/", preference: "desktop", isPhone: true })).toBe("/");
    expect(layoutRedirect({ path: "/m/s/s1", preference: "desktop", isPhone: false })).toBe(
      "/sessions/s1",
    );
    expect(layoutRedirect({ path: "/m/", preference: "phone", isPhone: true })).toBeNull();
  });

  it("moves the desktop layout to the phone one only on a phone", () => {
    expect(layoutRedirect({ path: "/", preference: "phone", isPhone: true })).toBe("/m/");
    expect(layoutRedirect({ path: "/sessions/s1", preference: "phone", isPhone: true })).toBe(
      "/m/s/s1",
    );
    expect(layoutRedirect({ path: "/", preference: "phone", isPhone: false })).toBeNull();
    expect(layoutRedirect({ path: "/", preference: "desktop", isPhone: true })).toBeNull();
  });

  it("never moves the pairing pages", () => {
    expect(layoutRedirect({ path: "/pair", preference: "phone", isPhone: true })).toBeNull();
    expect(layoutRedirect({ path: "/m/pair", preference: "desktop", isPhone: true })).toBeNull();
  });
});

describe("layout switch", () => {
  it("is the 'Десктоп: ' toggle: off in the phone layout, on in the desktop one", () => {
    const fromPhone = renderToStaticMarkup(<LayoutSwitch from="phone" />);
    expect(fromPhone).toContain(t("layout.desktopToggle"));
    expect(fromPhone).toContain('role="switch"');
    expect(fromPhone).toContain('aria-checked="false"');
    const fromDesktop = renderToStaticMarkup(<LayoutSwitch from="desktop" />);
    expect(fromDesktop).toContain(t("layout.desktopToggle"));
    expect(fromDesktop).toContain('aria-checked="true"');
  });
});
