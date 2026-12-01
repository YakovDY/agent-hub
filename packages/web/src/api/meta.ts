import { Meta } from "@agent-hub/contract";
import { requestJson } from "./client.ts";

/** `GET /api/meta`, parsed with the contract (unknown fields are ignored). */
export function fetchMeta(signal?: AbortSignal): Promise<Meta> {
  return requestJson("/api/meta", { schema: Meta, ...(signal ? { signal } : {}) });
}
