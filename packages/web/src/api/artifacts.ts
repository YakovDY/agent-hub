import { ArtifactList } from "@agent-hub/contract";
import { NetworkError, requestJson, toApiError } from "./client.ts";

/** `GET /api/v1/sessions/{sessionId}/artifacts`: the session's shared files, newest first. */
export function listArtifacts(token: string, sessionId: string): Promise<ArtifactList> {
  return requestJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}/artifacts`, {
    token,
    schema: ArtifactList,
  });
}

/** The content route of a shared artifact. */
export function artifactContentUrl(artifactId: string): string {
  return `/api/v1/artifacts/${encodeURIComponent(artifactId)}/content`;
}

/** The core's route for a file a conversation mentions (confined to the session's project). */
export function sessionFileUrl(sessionId: string, path: string): string {
  return `/api/v1/sessions/${encodeURIComponent(sessionId)}/file?path=${encodeURIComponent(path)}`;
}

/** Bytes the core served, as a `Blob`, with the headers the viewer reads. */
export interface FetchedContent {
  blob: Blob;
  /** The bare type from `Content-Type` (`text/markdown`). */
  type: string;
  /** `X-Agent-Hub-Changed` (artifacts only); null when absent. */
  changed: boolean | null;
}

/**
 * One authenticated content read (`fetch` with the Bearer token, so no token ever travels in
 * a URL). Error answers keep the core's envelope as an `ApiError`, like `requestJson`.
 */
export async function fetchContent(token: string, url: string): Promise<FetchedContent> {
  let response: Response;
  try {
    response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  } catch {
    throw new NetworkError("The core is not reachable.");
  }
  if (!response.ok) {
    let json: unknown;
    try {
      json = await response.json();
    } catch {
      json = undefined;
    }
    throw toApiError(response.status, json);
  }
  const blob = await response.blob();
  const type = (response.headers.get("content-type") ?? "application/octet-stream")
    .split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  const changed = response.headers.get("x-agent-hub-changed");
  return {
    blob,
    type: type || "application/octet-stream",
    changed: changed === null ? null : changed === "1",
  };
}
