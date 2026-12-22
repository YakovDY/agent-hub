import { ulid } from "ulid";
import type { Db } from "./db.ts";
import { getMeta, setMeta } from "./db.ts";

/**
 * FB-83: the identity of this hub (`core_` + ULID), minted once and kept in `meta` for the life
 * of the database. Another hub uses it to refuse itself and a machine it already has.
 */
export function coreIdOf(db: Db): string {
  const stored = getMeta(db, "core_id");
  if (stored !== null) return stored;
  const minted = `core_${ulid()}`;
  setMeta(db, "core_id", minted);
  return minted;
}
