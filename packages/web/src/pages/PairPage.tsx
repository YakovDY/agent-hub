import { type FormFactor, safeNextPath } from "@agent-hub/contract";
import { type FormEvent, useState } from "react";
import { ApiError, NetworkError } from "../api/client.ts";
import { session } from "../auth/session.ts";
import { type PlainKey, t } from "../i18n/uk.ts";
import { type PlatformSource, platformName } from "../keyboard.ts";
import { navigate } from "../router.ts";

const ERROR_TEXT: Record<string, PlainKey> = {
  pairing_code_invalid: "errors.pair.pairing_code_invalid",
  pairing_code_expired: "errors.pair.pairing_code_expired",
  pairing_locked: "errors.pair.pairing_locked",
  rate_limited: "errors.pair.rate_limited",
  key_invalid: "errors.pair.key_invalid",
  bad_request: "errors.pair.bad_request",
};

function codeFromHash(): string {
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  return params.get("code") ?? "";
}

/** `#next=`: where to go once paired (FB-116); only a path inside this interface. */
export function nextFromHash(hash: string = window.location.hash): string | null {
  return safeNextPath(new URLSearchParams(hash.replace(/^#/, "")).get("next"));
}

function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    return Object.hasOwn(ERROR_TEXT, error.code)
      ? t(ERROR_TEXT[error.code] as PlainKey)
      : t("errors.pair.failed", { code: error.code });
  }
  if (error instanceof NetworkError) return t("errors.networkDown");
  return t("errors.pair.generic");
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
  const [next] = useState(() => nextFromHash());
  const [name, setName] = useState(defaultName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await submitPairing({ code, name, formFactor }, (c, n, f) => session.pair(c, n, f));
      navigate(next ?? home, { replace: true });
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h2>{t("pair.heading")}</h2>
      {next !== null && code !== "" ? (
        <p>{t("pair.fromHub")}</p>
      ) : (
        <p className="muted">
          {t("pair.hintBefore")}
          <code>agent-hub pair</code>
          {t("pair.hintAfter")}
        </p>
      )}
      <form className="form" onSubmit={onSubmit}>
        <label>
          {t("pair.code")}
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
          {t("pair.deviceName")}
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} required />
        </label>
        <button type="submit" disabled={busy || code.trim() === "" || name.trim() === ""}>
          {busy ? t("pair.pairing") : t("pair.submit")}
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

/** Default name for a desktop browser: its platform (Mac, Windows, Linux), else a plain "browser". */
export function desktopDeviceName(nav?: PlatformSource): string {
  const raw = platformName(nav);
  if (raw.startsWith("mac")) return t("pair.device.mac");
  if (raw.startsWith("win")) return t("pair.device.windows");
  if (raw.includes("linux")) return t("pair.device.linux");
  return t("pair.device.other");
}
