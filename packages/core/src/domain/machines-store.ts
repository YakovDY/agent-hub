/**
 * FB-83: one file per machine, `<home>/machines/<id>.json` (0600; the access list on Windows).
 * The file is the switch: the core runs one link for each. It holds the key of our device on the
 * other hub. An unreadable file is skipped with one log line and never deleted.
 */
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CoreOs, DeviceId, MachineId, MachineLabel, Time } from "@agent-hub/contract";
import { fileGuard } from "@agent-hub/platform/fs";
import { z } from "zod";
import type { Logger } from "../log.ts";
import { machineOrigin } from "./machines-client.ts";

const Common = z.object({
  id: MachineId,
  label: MachineLabel,
  deviceId: DeviceId,
  privateKeyJwk: z.looseObject({ kty: z.literal("EC"), d: z.string() }),
  coreId: z.string().min(1),
  addedAt: Time,
  /**
   * FB-126: the label follows the computer's own name; `custom`: only one the user set there,
   * since the linked hub it was added through had a name for it (Windows and WSL of one PC have
   * the same host name). A name given by hand here drops the mark.
   */
  follows: z.enum(["name", "custom"]).optional().catch(undefined),
  /** FB-125: the computer's system, kept while it is away. */
  os: CoreOs.optional().catch(undefined),
});

/** As `machineOrigin` gives it: an edited file must not send our proof of the key elsewhere. */
const Origin = z.string().refine((origin) => machineOrigin(origin) === origin);

/**
 * `version` 1 has its own address, as before FB-116. Version 2 has none (reached through another
 * computer only): an older core cannot read it, skips it and keeps the file.
 */
export const MachineRecord = z.discriminatedUnion("version", [
  Common.extend({ version: z.literal(1), origin: Origin }),
  Common.extend({ version: z.literal(2), origin: z.undefined().optional() }),
]);
export type MachineRecord = z.infer<typeof MachineRecord>;

export class MachineStore {
  private readonly dir: string;
  private readonly log: Logger;

  constructor(dir: string, log: Logger) {
    this.dir = dir;
    this.log = log;
  }

  private path(id: string): string {
    return join(this.dir, `${id}.json`);
  }

  /** Every readable record, by id. */
  load(): MachineRecord[] {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") this.log.warn("machines_unreadable", { code });
      return [];
    }
    const records: MachineRecord[] = [];
    for (const name of names.sort()) {
      // A write that was cut off left a copy of the key.
      if (/\.json\.\d+\.tmp$/.test(name)) rmSync(join(this.dir, name), { force: true });
      if (!name.endsWith(".json")) continue;
      const id = name.slice(0, -".json".length);
      try {
        const record = MachineRecord.parse(JSON.parse(readFileSync(this.path(id), "utf8")));
        if (record.id !== id) throw new Error("id does not match the file");
        fileGuard.secureFileSync(this.path(id));
        records.push(record);
      } catch {
        // The id is logged only when it has the form of one.
        this.log.warn("machine_file_skipped", {
          machine: MachineId.safeParse(id).success ? id : "-",
        });
      }
    }
    return records;
  }

  /** Whether a file of this name exists, readable or not: its id is not given away. */
  holds(id: string): boolean {
    try {
      return readdirSync(this.dir).includes(`${id}.json`);
    } catch {
      return false;
    }
  }

  write(record: MachineRecord): void {
    fileGuard.secureDirSync(this.dir);
    const tmp = `${this.path(record.id)}.${process.pid}.tmp`;
    try {
      // win32: the file gets its own private list before the key is in it (no-op elsewhere).
      fileGuard.prepareSecretSync(tmp);
      writeFileSync(tmp, `${JSON.stringify(record)}\n`, { mode: 0o600 });
      fileGuard.secureFileSync(tmp);
      fileGuard.renameReplace(tmp, this.path(record.id));
    } finally {
      rmSync(tmp, { force: true });
    }
  }

  remove(id: string): void {
    rmSync(this.path(id), { force: true });
  }
}
