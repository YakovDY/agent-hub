import { describe, expect, it } from "vitest";
import { type DeviceSignals, isPhoneDevice, phonePairRedirect } from "./device.ts";

const desktop: DeviceSignals = { uaMobile: undefined, coarsePointer: false, screenShortSide: 1080 };
const phone: DeviceSignals = { uaMobile: undefined, coarsePointer: true, screenShortSide: 412 };

describe("isPhoneDevice", () => {
  it("trusts userAgentData.mobile when the browser has it", () => {
    expect(isPhoneDevice({ ...desktop, uaMobile: true })).toBe(true);
    expect(isPhoneDevice({ ...phone, uaMobile: false })).toBe(false);
  });

  it("falls back to a coarse pointer on a screen up to 820 px", () => {
    expect(isPhoneDevice(phone)).toBe(true);
    expect(isPhoneDevice({ ...phone, screenShortSide: 820 })).toBe(true);
    expect(isPhoneDevice({ ...phone, screenShortSide: 821 })).toBe(false);
    expect(isPhoneDevice({ ...phone, coarsePointer: false })).toBe(false);
    expect(isPhoneDevice(desktop)).toBe(false);
  });
});

describe("phonePairRedirect", () => {
  it("moves a phone from /pair to /m/pair keeping the code", () => {
    expect(phonePairRedirect({ pathname: "/pair", hash: "#code=K7QM-2XRT" }, phone)).toBe(
      "/m/pair#code=K7QM-2XRT",
    );
    expect(phonePairRedirect({ pathname: "/pair", hash: "" }, phone)).toBe("/m/pair");
  });

  it("leaves a desktop and every other path alone", () => {
    expect(phonePairRedirect({ pathname: "/pair", hash: "#code=A" }, desktop)).toBeNull();
    expect(phonePairRedirect({ pathname: "/m/pair", hash: "#code=A" }, phone)).toBeNull();
    expect(phonePairRedirect({ pathname: "/settings", hash: "" }, phone)).toBeNull();
  });
});
