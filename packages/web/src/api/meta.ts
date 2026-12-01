import { Meta } from "@agent-hub/contract";

/** `GET /api/meta`, parsed with the contract (unknown fields are ignored). */
export async function fetchMeta(signal?: AbortSignal): Promise<Meta> {
  const response = await fetch("/api/meta", {
    headers: { accept: "application/json" },
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error(`GET /api/meta answered ${response.status}`);
  return Meta.parse(await response.json());
}
