import { describe, expect, it } from "vitest";
import {
  ASK_START,
  acceptAsk,
  coreDemandedConsent,
  declineAsk,
  pressAction,
} from "./update-ask.ts";

describe("the update card's question", () => {
  it("sends at once when nothing needs consent", () => {
    expect(pressAction(ASK_START, false)).toEqual({ state: ASK_START, send: true });
  });

  it("asks first when consent is needed and sends nothing", () => {
    expect(pressAction(ASK_START, true)).toEqual({ state: { asking: true }, send: false });
  });

  it("a press while the question is open does nothing", () => {
    expect(pressAction({ asking: true }, true)).toEqual({ state: { asking: true }, send: false });
  });

  it("accept sends and closes; decline and Escape close and send nothing", () => {
    expect(acceptAsk()).toEqual({ state: { asking: false }, send: true });
    expect(declineAsk()).toEqual({ state: { asking: false }, send: false });
  });

  it("asks when the core demanded consent the card did not know about", () => {
    expect(coreDemandedConsent(ASK_START)).toEqual({ asking: true });
    expect(coreDemandedConsent({ asking: true })).toEqual({ asking: true });
  });
});
