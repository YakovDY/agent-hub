/** The one error of getting a release and the package it leaves out (FB-64 D4, FB-105). */

export type UpdateFetchCode =
  | "network"
  | "not_found"
  | "manifest"
  | "signature"
  | "platform"
  | "size"
  | "hash"
  | "space"
  | "unpack"
  | "npm_network"
  | "npm_not_found"
  | "npm_hash";

export class UpdateFetchError extends Error {
  readonly code: UpdateFetchCode;
  /** FB-105: the file a user may fetch by hand, and where the hub looks for it. */
  way: { url: string; file: string } | undefined;
  constructor(code: UpdateFetchCode, message: string, way?: { url: string; file: string }) {
    super(message);
    this.name = "UpdateFetchError";
    this.code = code;
    this.way = way;
  }
}
