import type { FormFactor } from "@agent-hub/contract";
import { type FormEvent, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { session } from "../auth/session.ts";
import { navigate } from "../router.ts";

const ERROR_TEXT: Record<string, string> = {
  pairing_code_invalid: "This code is not valid. Run `agent-hub pair` for a new one.",
  pairing_code_expired: "This code has expired. Run `agent-hub pair` for a new one.",
  pairing_locked: "Too many wrong tries. Run `agent-hub pair` for a new code.",
  rate_limited: "Too many attempts. Wait a minute and try again.",
  key_invalid: "The core refused this browser's key. Reload the page and try again.",
  bad_request: "Check the code and the device name (1 to 64 characters).",
};

function codeFromHash(): string {
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  return params.get("code") ?? "";
}

function errorText(error: unknown): string {
  if (error instanceof ApiError) return ERROR_TEXT[error.code] ?? `Pairing failed (${error.code}).`;
  if (error instanceof NetworkError) return "The core is not reachable.";
  return "Pairing failed.";
}

/** What the form sends: `formFactor` only when the page is not the desktop one. */
export async function submitPairing(
  input: { code: string; name: string; formFactor?: FormFactor | undefined },
  pair: (code: string, name: string, formFactor?: FormFactor) => Promise<void>,
): Promise<void> {
  const code = input.code.trim();
  const name = input.name.trim();
  if (input.formFactor === undefined) await pair(code, name);
  else await pair(code, name, input.formFactor);
}

/**
 * `/pair` (and the phone's `/m/pair`): code from `#code=` or typed, device name, Pair; then
 * `home`.
 */
export function PairPage({
  formFactor,
  home = "/",
  defaultName = desktopDeviceName(),
}: {
  formFactor?: FormFactor;
  home?: string;
  defaultName?: string;
} = {}) {
  const [code, setCode] = useState(codeFromHash);
  const [name, setName] = useState(defaultName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await submitPairing({ code, name, formFactor }, (c, n, f) => session.pair(c, n, f));
      navigate(home, { replace: true });
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h2>Pair this browser</h2>
      <p className="muted">
        Run <code>agent-hub pair</code> in the Mac terminal and open its link, or type its code.
      </p>
      <form className="form" onSubmit={onSubmit}>
        <label>
          Pairing code
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="K7QM-2XRT"
            autoComplete="off"
            spellCheck={false}
            required
          />
        </label>
        <label>
          Device name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} required />
        </label>
        <button type="submit" disabled={busy || code.trim() === "" || name.trim() === ""}>
          {busy ? "Pairing…" : "Pair"}
        </button>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}

/** Default name for a desktop browser: its platform ("Windows browser", "Mac browser"), else "Browser". */
export function desktopDeviceName(
  nav:
    | { userAgentData?: { platform?: string }; platform?: string }
    | undefined = typeof navigator === "undefined"
    ? undefined
    : (navigator as Navigator & { userAgentData?: { platform?: string } }),
): string {
  const raw = (nav?.userAgentData?.platform || nav?.platform || "").toLowerCase();
  if (raw.startsWith("mac")) return "Mac browser";
  if (raw.startsWith("win")) return "Windows browser";
  if (raw.includes("linux")) return "Linux browser";
  return "Browser";
}
