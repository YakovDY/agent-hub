import { z } from "zod";
import type { TakenPort } from "../remote-access.ts";
import { type Db, getMeta, setMeta } from "./db.ts";

const KEY = "remote_serve";

const Taken = z.object({ port: z.number().int(), apiPort: z.number().int(), origin: z.string() });

/** FB-99: the serve port the hub itself took, the only one it may turn off again. */
export function takenPortStore(db: Db): {
  load(): TakenPort | null;
  save(taken: TakenPort | null): void;
} {
  return {
    load() {
      const stored = getMeta(db, KEY);
      if (stored === null || stored === "") return null;
      try {
        const parsed = Taken.safeParse(JSON.parse(stored));
        return parsed.success ? parsed.data : null;
      } catch {
        return null;
      }
    },
    save(taken) {
      setMeta(db, KEY, taken === null ? "" : JSON.stringify(taken));
    },
  };
}
