/**
 * AD-80: the client needs no inline script and no `eval`; styles may be inline attributes.
 * FB-62 S3 amendment: `blob:` images and videos (bytes fetched with the token and shown from
 * an object URL: chat thumbnails, image artifacts).
 */
export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
