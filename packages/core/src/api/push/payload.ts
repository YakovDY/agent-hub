/**
 * The push plaintext (AD-74, AD-19): `{"v":1,"t":...,"id":...}` padded with trailing spaces to
 * exactly 128 bytes, so an `attention` and a `test` push have the same ciphertext length and the
 * request size says nothing. It is built from a type and an id only: there is no way to hand it
 * a summary, a session, a project or a prompt.
 */
import type { PushPayload } from "@agent-hub/contract";

export const PAYLOAD_BYTES = 128;

export function buildPayload(type: PushPayload["t"], id: string): string {
  const json = JSON.stringify({ v: 1, t: type, id } satisfies PushPayload);
  if (Buffer.byteLength(json) > PAYLOAD_BYTES) throw new Error("push payload too long");
  return json.padEnd(PAYLOAD_BYTES, " ");
}
