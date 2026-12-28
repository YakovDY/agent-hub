/**
 * FB-126: this computer's name, told to signed-in devices and linked or pairing hubs only; never
 * in `GET /api/meta` and never in a log. The user's one is `config.json` `deviceName`.
 */
import { hostname } from "node:os";
import { editConfigFile } from "../config-write.ts";

/** 1 to 64 characters after trimming, no control characters; null: none set. */
export function cleanDeviceName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name.length >= 1 && name.length <= 64 && !/\p{Cc}/u.test(name) ? name : null;
}

export class DeviceName {
  private custom: string | null;
  private readonly path: string;
  private readonly system: string;

  constructor(path: string, written: unknown, system: string = hostname()) {
    this.path = path;
    this.custom = cleanDeviceName(written);
    this.system = cleanDeviceName(system.replace(/\p{Cc}/gu, "").slice(0, 64)) ?? "agent-hub";
  }

  current(): { deviceName: string; deviceNameCustom: boolean } {
    return { deviceName: this.custom ?? this.system, deviceNameCustom: this.custom !== null };
  }

  /** Empty: back to the system's host name. Throws when the file cannot be written. */
  set(value: string): void {
    const next = cleanDeviceName(value);
    editConfigFile(this.path, (config) => {
      if (next === null) delete config.deviceName;
      else config.deviceName = next;
    });
    this.custom = next;
  }
}
