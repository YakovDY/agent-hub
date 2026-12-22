import { readTolerant } from "@agent-hub/client/internal";
import { UPLOAD_NAME_HEADER, Upload } from "@agent-hub/contract";
import { type ContentOwner, fetchContent, ownerQuery } from "./artifacts.ts";
import { ApiError, NetworkError, toApiError } from "./client.ts";

/** `GET /api/v1/uploads/{uploadId}/content`: an image upload, served for chat thumbnails only. */
export function uploadContentUrl(uploadId: string, owner: ContentOwner = {}): string {
  return `/api/v1/uploads/${encodeURIComponent(uploadId)}/content${ownerQuery(owner)}`;
}

/** The image's bytes as a `Blob` (Bearer header; the token never travels in a URL). */
export async function fetchUploadImage(
  token: string,
  uploadId: string,
  owner: ContentOwner = {},
): Promise<Blob> {
  return (await fetchContent(token, uploadContentUrl(uploadId, owner))).blob;
}

/**
 * `POST /api/v1/uploads`: the route a file goes to (`sessionId` binds it to a running session;
 * `projectId` stages it on the computer of a launch form's project).
 */
export function uploadUrl(sessionId: string | null, projectId?: string): string {
  return `/api/v1/uploads${ownerQuery({ sessionId, projectId })}`;
}

/** How a finished request's body reads, for the error envelope. */
function parseJson(text: string): unknown {
  try {
    return text === "" ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * One file as a raw body (no multipart): `X-Upload-Name` is the percent-encoded name and the
 * `Content-Type` the browser's advisory type. XHR, not `fetch`, because only XHR reports upload
 * progress in every browser the phone uses. Rejects with `AbortError` when `signal` aborts.
 */
export function uploadFile(
  token: string,
  file: File,
  options: {
    sessionId: string | null;
    projectId?: string | undefined;
    onProgress?: (loaded: number) => void;
    signal?: AbortSignal;
  },
): Promise<Upload> {
  return new Promise<Upload>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", uploadUrl(options.sessionId, options.projectId));
    request.setRequestHeader("authorization", `Bearer ${token}`);
    request.setRequestHeader(UPLOAD_NAME_HEADER, encodeURIComponent(file.name));
    request.setRequestHeader("content-type", file.type || "application/octet-stream");
    request.upload.onprogress = (event) => options.onProgress?.(event.loaded);
    request.onload = () => {
      const json = parseJson(request.responseText);
      if (request.status >= 200 && request.status < 300) {
        try {
          resolve(readTolerant(Upload, json));
        } catch {
          reject(new ApiError(request.status, "unknown", "The core's answer was not an upload."));
        }
      } else {
        reject(toApiError(request.status, json));
      }
    };
    request.onerror = () => reject(new NetworkError("The core is not reachable."));
    request.ontimeout = request.onerror;
    request.onabort = () => reject(new DOMException("aborted", "AbortError"));
    const { signal } = options;
    if (signal) {
      if (signal.aborted) {
        reject(new DOMException("aborted", "AbortError"));
        return;
      }
      signal.addEventListener("abort", () => request.abort(), { once: true });
    }
    request.send(file);
  });
}

/** `DELETE /api/v1/uploads/{uploadId}`: removes a not-yet-sent upload (204; 409 once sent). */
export async function deleteUpload(
  token: string,
  uploadId: string,
  owner: ContentOwner = {},
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`/api/v1/uploads/${encodeURIComponent(uploadId)}${ownerQuery(owner)}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    });
  } catch {
    throw new NetworkError("The core is not reachable.");
  }
  if (!response.ok) throw toApiError(response.status, await response.json().catch(() => undefined));
}
