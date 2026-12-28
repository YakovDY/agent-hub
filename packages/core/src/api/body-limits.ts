/** Request body limits of the interface API. */

/** Request bodies above this are refused with 400 `bad_request` (arch-epic Limits). */
export const BODY_LIMIT_BYTES = 64 * 1024;

/**
 * Commands that carry the user's text (Architect decision, E02 story 2): up to 100 000
 * characters of UTF-8 plus JSON overhead, so the 64 KiB limit must not refuse them.
 */
export const LARGE_BODY_LIMIT_BYTES = 512 * 1024;
export const LARGE_BODY_PATHS: ReadonlySet<string> = new Set([
  "/api/v1/commands/sessions.launch",
  "/api/v1/commands/sessions.sendMessage",
  "/api/v1/commands/sessions.continue",
]);

/**
 * FB-62: the upload route streams its body to disk. The global check lets any declared length
 * through; the route itself answers 413 per kind (a video 200 MB, anything else 50 MB), before
 * it opens a file.
 */
export const UPLOAD_PATH = "/api/v1/uploads";

/** The body limit of a request path: 512 KiB for the text commands, else 64 KiB. */
export function bodyLimitOf(url: string): number {
  const path = url.split("?", 1)[0] ?? "";
  // The road has one limit of its own, for whatever route of the far computer (`gateway/`).
  if (path === UPLOAD_PATH || path.startsWith("/api/v1/via/")) return Number.POSITIVE_INFINITY;
  return LARGE_BODY_PATHS.has(path) ? LARGE_BODY_LIMIT_BYTES : BODY_LIMIT_BYTES;
}
