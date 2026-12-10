// Node 26 exports `Database` from node:sqlite, with `DatabaseSync` as its deprecated alias
// (verified on 26.13.0). @types/node 26.6.11 declares only `DatabaseSync`, so this adds the
// current name. Drop it once @types/node declares `Database`.
import type { DatabaseSync } from "node:sqlite";

declare module "node:sqlite" {
  export const Database: typeof DatabaseSync;
  export type Database = DatabaseSync;
}
