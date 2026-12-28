/** One HTTP request to the other hub: no redirects, a time limit, a size limit. */

/** The largest answer (and socket frame) read from another hub. */
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const SYSTEM_TIMERS: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/**
 * Why a request did not give an answer, or why the link is not usable: `unreachable`,
 * `timeout`, `redirect`, `too_large`, `bad_answer`, `stopped`, `unpaired`, `outdated`,
 * `main_outdated`, or the other hub's own error code.
 */
export class LinkError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "LinkError";
    this.code = code;
  }
}

export interface HttpResponse {
  status: number;
  /** The parsed JSON body; null when there is none. */
  body: unknown;
}

export interface HttpRequest {
  method: string;
  body?: unknown;
  token?: string;
  /** FB-116: the road's own headers. */
  headers?: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal;
}

async function readLimited(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new LinkError("too_large");
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export async function httpRequest(
  fetchFn: typeof fetch,
  timers: Timers,
  url: string,
  request: HttpRequest,
): Promise<HttpResponse> {
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => controller.abort();
  const timer = timers.setTimeout(() => {
    timedOut = true;
    abort();
  }, request.timeoutMs);
  request.signal?.addEventListener("abort", abort);
  if (request.signal?.aborted) abort();
  try {
    const response = await fetchFn(url, {
      method: request.method,
      headers: {
        ...request.headers,
        ...(request.body === undefined ? {} : { "content-type": "application/json" }),
        ...(request.token ? { authorization: `Bearer ${request.token}` } : {}),
      },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      throw new LinkError("redirect");
    }
    const text = await readLimited(response);
    let body: unknown = null;
    try {
      body = text === "" ? null : JSON.parse(text);
    } catch {
      body = null;
    }
    return { status: response.status, body };
  } catch (error) {
    const stopped = request.signal?.aborted === true;
    // The rest of an unwanted answer (a redirect's body) is not waited for.
    abort();
    if (error instanceof LinkError) throw error;
    if (timedOut) throw new LinkError("timeout");
    throw new LinkError(stopped ? "stopped" : "unreachable");
  } finally {
    timers.clearTimeout(timer);
    request.signal?.removeEventListener("abort", abort);
  }
}

/** The `error.code` of an API error envelope; `http_<status>` without one. */
export function errorCodeOf(response: HttpResponse): string {
  const code = (response.body as { error?: { code?: unknown } } | null)?.error?.code;
  return typeof code === "string" ? code.slice(0, 64) : `http_${response.status}`;
}
