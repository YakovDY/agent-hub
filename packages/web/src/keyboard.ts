/**
 * FB-102: which keyboard the device showing the hub has, and how its shortcuts are written. It is
 * the browser's system, never the core's: a Mac's hub opened on Windows shows Windows keys. Every
 * shortcut shown to people is written here (`keyboard.test.ts` forbids the Mac symbols elsewhere).
 */
import { deviceSignals, isPhoneDevice } from "./phone/device.ts";

export type PlatformSource = { userAgentData?: { platform?: string }; platform?: string };

function browserNavigator(): PlatformSource | undefined {
  return typeof navigator === "undefined" ? undefined : (navigator as Navigator & PlatformSource);
}

/** The browser's name of its system in lower case ("macos", "win32"); "" when it says nothing. */
export function platformName(nav: PlatformSource | undefined = browserNavigator()): string {
  return (nav?.userAgentData?.platform || nav?.platform || "").toLowerCase();
}

export interface KeyboardDevice {
  platform: string;
  phone: boolean;
}

/** An iPad's Safari calls itself a Mac and has a coarse pointer: an Apple keyboard, not a phone. */
function thisDevice(): KeyboardDevice {
  const platform = platformName();
  const apple = platform.startsWith("mac") || platform.startsWith("ipad");
  return {
    platform,
    phone: !apple && typeof window !== "undefined" && isPhoneDevice(deviceSignals()),
  };
}

const SHORTCUTS = {
  submit: { apple: "⌘↵", other: "Ctrl+Enter" },
  model: { apple: "⌥M", other: "Alt+M" },
} as const;

/** How to write a shortcut on this device; null on a phone, where no keys are shown. */
export function shortcutText(
  shortcut: keyof typeof SHORTCUTS,
  device: KeyboardDevice = thisDevice(),
): string | null {
  if (device.phone) return null;
  const apple = /^(mac|ipad|iphone|ipod|ios)/.test(device.platform);
  return SHORTCUTS[shortcut][apple ? "apple" : "other"];
}

/**
 * The model picker's shortcut: ⌥M / Alt+M by the physical key ("µ" on a Mac keyboard). Never
 * with Ctrl, which is how Windows reports AltGr.
 */
export function opensModelPicker(event: {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  code: string;
}): boolean {
  return event.altKey && !event.ctrlKey && !event.metaKey && event.code === "KeyM";
}
