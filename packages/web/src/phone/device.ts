/**
 * Phone detection for the shared pairing link (FB-19): Settings makes one `/pair` link for a
 * phone or a computer, and the web entry moves a phone to `/m/pair` before it renders.
 */

/** What the browser tells about itself; read by `deviceSignals`, passed in so tests stay pure. */
export type DeviceSignals = {
  /** `navigator.userAgentData.mobile` (Chromium); `undefined` where the API is missing. */
  uaMobile: boolean | undefined;
  /** `matchMedia("(pointer: coarse)").matches`. */
  coarsePointer: boolean;
  /** The shorter side of `screen`, in CSS pixels, so a phone held sideways still counts. */
  screenShortSide: number;
};

/** The widest screen still taken for a phone when the browser does not say (FB-19). */
export const PHONE_MAX_SCREEN = 820;

/** `userAgentData.mobile` when the browser has it; else a coarse pointer on a narrow screen. */
export function isPhoneDevice(signals: DeviceSignals): boolean {
  if (signals.uaMobile !== undefined) return signals.uaMobile;
  return signals.coarsePointer && signals.screenShortSide <= PHONE_MAX_SCREEN;
}

/** Where a page at `pathname` + `hash` must move to on this device, or `null` to stay. */
export function phonePairRedirect(
  location: { pathname: string; hash: string },
  signals: DeviceSignals,
): string | null {
  if (location.pathname !== "/pair" || !isPhoneDevice(signals)) return null;
  return `/m/pair${location.hash}`;
}

/** The signals of the running browser. */
export function deviceSignals(): DeviceSignals {
  const nav = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
  const uaMobile = nav.userAgentData?.mobile;
  return {
    uaMobile: typeof uaMobile === "boolean" ? uaMobile : undefined,
    coarsePointer: window.matchMedia?.("(pointer: coarse)").matches ?? false,
    screenShortSide: Math.min(window.screen.width, window.screen.height),
  };
}
