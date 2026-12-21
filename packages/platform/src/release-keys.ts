/**
 * The public halves of the release signing keys (Ed25519, raw 32 bytes, base64). `npm run
 * release:keys` writes them between the markers; the first one signs, any one verifies. Empty
 * until the keys are made.
 */
// release-keys:begin
export const RELEASE_PUBLIC_KEYS: readonly string[] = [];
// release-keys:end
