/**
 * One command of the other hub's API v1, sent there under one id (FB-83 R5): at most once
 * however often it is asked, and never "not delivered" when it may have been. Shared by the
 * control ops and the registration of a project.
 */
import { ErrorCodes } from "@agent-hub/contract";
import { ProviderError } from "@agent-hub/contract/provider/v2";
import { isOnline, REASON_OFFLINE } from "./call.ts";
import { errorCodeOf, type HttpResponse, LinkError } from "./http.ts";
import type { RemoteLink } from "./link.ts";

/** The waits before a repeat while the link says it is up. */
export const RETRY_MS: readonly number[] = [250, 500, 1000, 2000];

/** Answers that say the request was turned away before the command was looked up. */
const BEFORE_THE_COMMAND = new Set([401, 403, 421, 429]);

export type Body = Record<string, unknown> & { commandId: string };
export type Raw = Record<string, unknown>;

export const record = (value: unknown): Raw =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Raw) : {};

/** An API refusal as the core takes it from a plugin. */
export function refusal(
  status: number,
  code: string,
  message: string,
  details?: Raw,
): ProviderError {
  return new ProviderError("refused", code, {
    details: { status, code, message, ...(details ? { details } : {}) },
  });
}

export function unknownOutcome(): ProviderError {
  return refusal(502, ErrorCodes.unknownOutcome, "It is not known whether this command ran.");
}

export function notSent(): ProviderError {
  return refusal(502, ErrorCodes.machineUnreachable, "The other computer cannot be reached.", {
    reason: REASON_OFFLINE,
  });
}

/** Of the other hub's error details, only these codes pass. */
export function detailsThere(value: unknown): Raw | undefined {
  const details = record(value);
  const kept = Object.fromEntries(
    ["reason", "stage", "holder"].flatMap((name) => {
      const one = details[name];
      return typeof one === "string" ? [[name, one.slice(0, 64)]] : [];
    }),
  );
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/** Null: not the hub's own words (a tunnel's page, say). */
function errorThere(response: HttpResponse): { code: string; details?: Raw } | null {
  const error = record(record(response.body).error);
  if (typeof error.code !== "string") return null;
  const details = detailsThere(error.details);
  return { code: errorCodeOf(response), ...(details ? { details } : {}) };
}

export interface Sender {
  /** The other hub's 200 answer to the command (its `result`), or the refusal to throw. */
  send(name: string, body: Body, ms: number): Promise<Raw>;
  stop(): void;
}

/** `outdated`: the refusal when the hub there is too old for these commands; null: it is not. */
export function createSender(link: RemoteLink, outdated: () => ProviderError | null): Sender {
  const waits = new Set<() => void>();
  let stopped = false;

  /** Resolves after `ms`, or at once when the link's status changes and `onStatus` is set. */
  const pause = (ms: number, onStatus: boolean): Promise<void> =>
    new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        unlisten?.();
        waits.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      const unlisten = onStatus ? link.onStatus(done) : null;
      waits.add(done);
    });

  /**
   * One attempt: the other hub's response, or null when none came. It is given up when its time
   * is over, whatever holds it (also a sign-in), and when the link was lost and is back: the old
   * connection may hang until the deadline, and the same id can be asked for again. An attempt
   * given up sends nothing any more.
   */
  const attemptOnce = (
    name: string,
    body: Body,
    timeoutMs: number,
    onSend: () => void,
  ): Promise<HttpResponse | null> =>
    new Promise((resolve, reject) => {
      let open = true;
      let broken = false;
      const close = (): boolean => {
        if (!open) return false;
        open = false;
        clearTimeout(timer);
        unlisten();
        return true;
      };
      const end = (response: HttpResponse | null) => {
        if (close()) resolve(response);
      };
      const timer = setTimeout(() => end(null), timeoutMs);
      const unlisten = link.onStatus((status) => {
        if (status.link !== "online") broken = true;
        else if (broken) end(null);
      });
      link
        .request(`/api/v1/commands/${name}`, {
          method: "POST",
          body,
          urgent: true,
          timeoutMs,
          onSend: () => {
            if (!open) throw new LinkError("timeout");
            onSend();
          },
        })
        .then(end, (error: unknown) => {
          if (error instanceof LinkError) end(null);
          else if (close()) reject(error);
        });
    });

  async function send(name: string, body: Body, ms: number): Promise<Raw> {
    if (!isOnline(link)) throw notSent();
    const old = outdated();
    if (old !== null) throw old;
    const deadline = Date.now() + ms;
    /** Whether any byte of it left: after that "not delivered" is never said. */
    let sent = false;
    /** Whether an attempt left and no answer of the hub came back. */
    let lost = false;
    for (let attempt = 0; ; attempt += 1) {
      const left = deadline - Date.now();
      const { link: state } = link.status;
      // The pairing or the versions are gone: there is nothing to wait for.
      const over = stopped || (state !== "online" && state !== "connecting" && state !== "offline");
      if (left <= 0 || over || (state === "online" && outdated() !== null)) {
        throw sent ? unknownOutcome() : notSent();
      }
      if (state !== "online") {
        if (!sent) throw notSent();
        await pause(left, true);
        continue;
      }
      let leaving = false;
      let response: HttpResponse | null;
      try {
        response = await attemptOnce(name, body, left, () => {
          sent = true;
          leaving = true;
        });
      } catch {
        throw unknownOutcome();
      }
      if (response !== null) {
        const answer = record(response.body);
        if (response.status === 200 && answer.status === "accepted") return record(answer.result);
        const error = errorThere(response);
        if (error !== null) {
          const notItsVerdict = lost && BEFORE_THE_COMMAND.has(response.status);
          if (
            notItsVerdict ||
            response.status === 500 ||
            error.code === ErrorCodes.unknownOutcome
          ) {
            throw unknownOutcome();
          }
          throw refusal(
            response.status,
            error.code,
            "The other computer refused the command.",
            error.details,
          );
        }
      }
      if (!sent) throw notSent();
      if (leaving) lost = true;
      const wait = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)] ?? 2000;
      await pause(Math.max(0, Math.min(wait, deadline - Date.now())), false);
    }
  }

  return {
    send,
    stop() {
      stopped = true;
      for (const done of [...waits]) done();
    },
  };
}
