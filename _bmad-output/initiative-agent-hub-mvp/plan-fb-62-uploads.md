# FB-62 — Upload files, screenshots and videos into a session: design and build plan

Status: design, 2026-12-14. No code yet. Source: `docs/backlog.md` FB-62. Build only on the user's go.

## Intent

The user attaches files (screenshots, photos, videos, documents) in the composer or the launch form, on the desktop or the phone over the tailnet. The core keeps the hub's copy under the state dir for 12 h, tells the agent the absolute paths (and, where the route allows, shows images to the model directly), and the agent copies what it wants to keep. After 12 h the hub's copy is gone and the chat shows the attachment as expired.

## Binding rules (cited, not re-derived)

- AGENTS.md: no third-party relay or storage; the upload travels only browser → tailnet → core on this Mac.
- Spine AD-18 (store holds metadata, not content; logs follow the same rule), AD-20 (no content between sessions), AD-11/AD-12 (API v1, paired device keys).
- E02 AD-40 (message router: host vs plugin route), AD-41 (launcher, host spec), AD-45 (`serveFile` headers), AD-46 (hub-origin hash ledger), AD-48 (no raw HTML in chat).
- E06 AD-71 (loopback + tunnel only), AD-80 (CSP on every response).

## Facts checked for this plan (2026-12-14)

- Agent SDK 0.3.333 `SDKUserMessage.message` is a full `MessageParam`: `content` may be an array of `text` / `image` / `document` blocks (`sdk.d.ts` 7174ff). The host today pushes `content: text` (`session-host/src/host.ts` `message()`).
- SDK `Options.additionalDirectories?: string[]` exists (CLI `--add-dir`, Claude Code 2.1.346). `Query.applyFlagSettings({ permissions: { additionalDirectories } })` can widen the scope while the session runs (settings sent by the starting program are honoured). A PermissionUpdate `addDirectories` (session destination) exists, so a permission card's "allow for this session" suggestion can add the folder.
- Claude Code treats folders outside the working directories as outside: `Read` there asks for permission in `default` / `acceptEdits` (to be confirmed by spike S0, see below; no spike in `spikes/` covers it yet).
- The core generates the session id before spawning a launch (`launcher.ts`: `randomUUID()` then `start()`), so the uploads folder of a new session is known at spawn.
- API auth is a bearer header (`request-auth.ts`), so `<img src>` cannot fetch protected bytes; the client fetches with the token and shows a `blob:` URL. CSP AD-80 has `img-src 'self' data:` and no `media-src`: `blob:` images and videos are blocked today. Note: `ArtifactPage.tsx` already renders image artifacts via `URL.createObjectURL`, which the current CSP should block; check it in the browser (likely a latent bug, fixed by the same CSP change).
- Body limits: 64 KiB default, 512 KiB for the text commands (`body-limits.ts`, enforced in `server.ts` `onRequest`). The hook ingress sets `requestTimeout: 0`; the API server's timeout must be checked for long uploads.
- `ConversationItem.user_text` origin `hub` comes from the SHA-256 of the full text in `hub_messages` (AD-46); `conversation.ts` maps a user `image` block to a `user_text` item with text `[image]`.
- The Swttch control route `send_message` carries `text` only (`swttch/control.ts`).

## Decisions

### D1 — Transport: one raw-body upload per file

- `POST /api/v1/uploads` with the file bytes as the body (no multipart): `Content-Type` = the browser's type (advisory only), `Content-Length` required (no chunked bodies: 411), `X-Upload-Name` = the original file name, percent-encoded UTF-8. Optional `?sessionId=<uuid>` binds it to a session at once (composer); without it the upload is staged (launch form). Answer 201 `{ uploadId, name, kind, mime, bytes, expiresAt }`.
- `DELETE /api/v1/uploads/:uploadId` removes it at once (the user removed it before sending, or cancelled). Only a not-yet-sent upload may be deleted (409 after it was sent).
- `GET /api/v1/uploads/:uploadId/content` serves an image back for chat thumbnails only (D8).
- Why raw and one file per request: no new dependency (`@fastify/multipart` / busboy), per-file progress, cancel and retry in the client, a size check before the first byte (`Content-Length`), and simple streaming to disk.
- Implementation shape: the route lives in its own encapsulated Fastify plugin with a catch-all content-type parser that hands the raw stream to the handler (no buffering); `bodyLimitOf` gains the upload path with the per-file cap; the handler pipes `request.raw` through a byte counter into `<dest>.part` (opened `O_CREAT|O_EXCL|O_NOFOLLOW`, mode 0600), aborts at the cap (413, `.part` removed), sniffs the first 4 KiB (D7), then renames to the final name. A client disconnect removes the `.part`.
- Auth and limits: the same `requireToken` + rate-limit `onRequest` hooks as every API v1 route, before any byte is read. Host guard (AD-71) unchanged. At most 3 uploads in flight per device (429 beyond).
- Timeouts: the API server's `requestTimeout` must not cut a slow phone upload (100 MB at 2 Mbit/s ≈ 7 min): set the upload route's socket timeout to 30 min, keep the others unchanged; verify Fastify 5's server default during S1.
- CSP: `connect-src 'self'` is enough (same-origin XHR). Change AD-80 only for previews: `img-src 'self' data: blob:; media-src 'self' blob:` (D9). Record as an AD-80 amendment in `docs/decisions.md`.

### D2 — Limits (contract constants; config may lower them, never raise above them without a contract change)

| Limit | Value | Why |
|---|---|---|
| Per file, video | 200 MB | a 1–2 min 1080p phone clip; iOS already compresses picked videos |
| Per file, anything else | 50 MB | screenshots and documents are far smaller; leaves room for PDFs |
| Files per message | 10 | composer stays readable |
| Bytes per message | 300 MB | one video plus screenshots |
| Uploads folder total (quota) | 2 GB (`uploads.maxTotalBytes`) | the disk filled once (decisions 2026-12-11) |
| Free disk floor | refuse when free space after the write would drop under 5 GB | same reason |
| Staged (launch form) uploads not launched | expire like any other: 12 h | one rule |

Refusals: 413 `upload_too_large`, 507 `upload_quota` (quota or disk floor), 415 `upload_type` (D7), 409 `upload_expired` / `upload_bound_elsewhere`. New error codes go into the contract's closed list. The client reads the limits from the contract constants (and the snapshot `meta` when config lowers them) and checks before uploading.

### D3 — Storage

- Root: `<stateDir>/uploads/` (`~/.agent-hub/uploads/`, the realpath), mode 0700; per session `uploads/<sessionId>/` (0700); staged `uploads/staged/` (0700); files `<ulid>-<safe name>` (0600, never executable). `sessionId` must be a UUID before it is joined into a path; every final path is checked with `isUnder(realpath(uploadsRoot))`.
- Safe name: basename only (strip anything up to the last `/` or `\`), NFC, drop control characters, bidi overrides and NUL, replace characters outside `[\p{L}\p{N} ._()+-]` with `_`, no leading dot, at most 100 UTF-8 bytes with the extension kept, empty → `file`; the extension is corrected to the sniffed kind when they disagree (`photo.heic` sniffed as JPEG becomes `photo.jpg`).
- Index: a new SQLite table `uploads` (migration): `id`, `session_id` (null while staged), `device_id`, `safe_name`, `kind`, `mime`, `bytes`, `created_at`, `expires_at` (= created + 12 h), `sent_at`, `message_id`, `deleted_at`. AD-18 amendment: the store holds the safe name and size (metadata) and never the bytes; the uploads folder is the one place the hub keeps user file content, temporary by rule. Rows are purged 7 days after `deleted_at` (retention table).
- Logs: upload id, session id, kind, byte count, outcome. Never the name, never content (the existing AD-18 log rule; add a log test).
- Isolation (AD-20): an upload bound to session A is refused for session B (409 `upload_bound_elsewhere`); a staged upload binds once, to the session the launch creates. Any paired device may attach any of the user's uploads (single user); `device_id` is kept for the audit only.

### D4 — How the agent receives the files, per route

The client sends `attachments: uploadId[]` with `sessions.sendMessage`, `sessions.continue` and `sessions.launch`; `text` / `prompt` may then be empty (schema: `min(1)` unless attachments are present). The core, never the client, composes the final text, so a client cannot inject paths:

```
<user text>

<hub-attachments expires="2026-12-15T09:30:00Z">
The user attached these files through agent-hub. They are temporary: the hub deletes them 12 hours after upload (at the time above). Copy anything you need to keep into a folder of your own (for example inside the project) before then. You cannot view videos directly; extract frames (for example with ffmpeg) if you need to see them.
- /Users/…/.agent-hub/uploads/<sessionId>/01J…-screenshot.png (image/png, 412 KB)
- /Users/…/.agent-hub/uploads/<sessionId>/01J…-clip.mp4 (video/mp4, 38 MB)
</hub-attachments>
```

The video sentence appears only when a video is attached. `expires` is the earliest expiry among the files. The ledger hashes this composed text (AD-46), so hub origin works unchanged on every route.

| Route | Text | Images to the model | Read permission |
|---|---|---|---|
| SDK session host (hub-launched, continued, taken over) | composed text | yes: the message's `content` becomes `[text, image…]` for each image of type PNG/JPEG/GIF/WebP up to 3.75 MB (the API's 5 MB base64 cap); larger images go by path only | none needed: the host spawns with `additionalDirectories: [<uploads>/<sessionId>]` |
| Swttch plugin route (PhpStorm holds the session) | composed text | no (text only) | Claude Code asks to read outside the project: the prompt shows in PhpStorm and through the held `PermissionRequest` hook as the hub's attention card (E03); "allow for this session" adds the folder |
| New launch | the composed first prompt (`firstMessage`) and its images | as host | at spawn, as host |
| No channel (terminal, background) | attach is not offered (the composer is already disabled) | — | — |

Host protocol (additive, `HOST_PROTOCOL_VERSION` minor bump):
- `HostSpec.additionalDirectories?: string[]` → SDK `additionalDirectories`. The launcher creates `uploads/<sessionId>/` (0700) before every launch, continue and take-over spawn and always passes it, so a later attachment needs no permission. Only the session's own folder, never the uploads root or the state dir (the agent must not see other sessions' files, `hub.db` or the tokens).
- `MessageFrame.images?: { path, mediaType }[]`: the host reads each file itself (same user, inside the uploads folder only, re-checked) and builds base64 `image` blocks, so megabytes never cross the host socket. A host whose `ready.hostVersion` predates the field gets text only (the core checks the version; old hosts still running after an upgrade keep working).
- Hosts started before FB-62 lack the directory: the core sends `set_additional_directories` only if S0 proves `applyFlagSettings` works for it; otherwise the agent's first `Read` raises a normal permission card. Not worth more machinery.

Images inline and the transcript: an inline image is stored base64 in the client project's transcript by Claude Code itself (the same as pasting a screenshot into the terminal); the 12 h rule covers the hub's copy only. See user question Q2.

### D5 — The 12 h sweep

- One sweeper in the core: on boot (after the store opens) and every 10 min (`setInterval`, `unref`): delete files whose `expires_at <= now` (set `deleted_at`), `.part` files older than 1 h, files in the uploads folder with no row and an mtime older than 12 h (orphans after a crash), and empty `uploads/<sessionId>/` folders of sessions that are not live. A live host-held session keeps its (empty) folder, because its `additionalDirectories` points there.
- No per-file timers: deletion may run up to 10 min late, but everything the user sees uses `expires_at`, so the chat turns "expired" on time. The sweeper logs counts only.
- Config: `uploads.ttlHours` (default 12; tests shorten it), `uploads.maxTotalBytes`.

### D6 — The chat knows an attachment expired

- The conversation mapper (`transcript/conversation.ts`) recognises a trailing `<hub-attachments …>` block in a top-level `user_text` whose origin is `hub` (never in agent or elsewhere text, so a typed copy cannot spoof it). It strips the block from `text` and adds `attachments: [{ uploadId, name, kind, bytes, expired, preview }]` (new optional field on `ConversationItem`, additive contract change). `uploadId` and `name` come from the path pattern `<uploadsRoot>/<sessionId>/<ulid>-<name>`; `expired` is true when the row is missing, deleted or past `expires_at`, or the file is gone; `preview` is true for a not-expired image.
- The `image` blocks of that same message fold into it (no `[image]` items for them).
- Each attachment also carries `expiresAt`, so an open chat flips to "expired" on time without a server push; the server's `expired` flag (recomputed on every read, not cached) covers early deletion (removed before send, quota, missing file). The block parse itself is cached with the reader's existing per-item caches.

### D7 — Types and sniffing

- The core trusts magic bytes, not the browser's type or the extension. Kinds: `image` (PNG, JPEG, GIF, WebP, HEIC/HEIF), `video` (MP4/MOV `ftyp`, WebM), `pdf`, `text` (valid UTF-8 without NUL in the first 4 KiB), `other`.
- Accepted: any kind (see Q1; recommended), since the agent decides what to do with a file and the hub never executes or serves it (files are 0600, never `+x`). If the user prefers an allowlist, `other` is refused with 415.
- HEIC: Claude cannot view it; it goes by path only. iOS Safari converts camera-roll photos to JPEG when the `accept` list does not name HEIC explicitly, so most phone photos arrive as JPEG.

### D8 — Serving uploads back

- Only images, only while not expired, only for chat thumbnails and the composer's previews on other devices: `GET /api/v1/uploads/:id/content` through `serveFile` (AD-45 headers: sniffed type, `nosniff`, `sandbox; default-src 'none'`, `no-store`). Videos, PDFs and other files are never served back; the chat shows a chip (icon, name, size, state). No server-side thumbnail generation (no image library); the client scales with CSS and caches the blob per item.

### D9 — Web client

- Composer (`ConversationPage.tsx` `Composer`, shared by `PhoneConversation.tsx`) and the launch form (`LaunchPage.tsx`): a paperclip button opening `<input type="file" multiple accept="image/*,video/*,application/pdf,text/*,*/*">` (no `capture` attribute: iOS then offers Photo Library, Take Photo or Video, and Choose File); drag-and-drop on the composer with a drop overlay; paste of files and screenshots from the clipboard (`clipboardData.files`) in the textarea.
- An attachment strip above the textarea: per file a thumbnail (images: `blob:` URL of the local `File`; videos: `<video preload="metadata">` frame; others: an icon), name, size, a progress bar (XHR `upload.onprogress`, since `fetch` gives no upload progress in Safari), a cancel/remove button (aborts the XHR, or `DELETE`s a finished upload), and the error text when refused. Send is disabled while any upload runs; a failed one must be removed or retried.
- Uploads start as soon as a file is added (the composer passes `?sessionId`; the launch form stages). Attachments live in the component's memory only, per session (dropped on navigation away with a `DELETE` for each, best effort; the sweep catches the rest).
- The attach control is shown only where sending is possible (`steer.message` or continue); on a plugin-route session a one-line hint says PhpStorm may ask to allow reading the file.
- Chat: under a hub message with attachments, thumbnails (lazy, authed fetch → `blob:`) and chips; an expired one reads "файл видалено через 12 год" and is greyed, no thumbnail. Ukrainian strings via the i18n table.
- Phone (`/m/`): same components; the strip scrolls horizontally; files are checked against the limits before upload (a 200 MB+ video is refused at once with the limit in the message).

### D10 — The phone over the tunnel

- Same origin, same token, same route; Tailscale serve proxies HTTPS 47843 to the core, and no third party sees the bytes (WireGuard end to end).
- Big files on mobile data are slow, not blocked: progress plus cancel is the answer. No resumable upload protocol (tus) for MVP; a failed upload restarts. S0 measures a 100 MB upload from the phone over the tailnet to confirm the proxy has no body cap or timeout of its own.

## Spike S0 (before S2; small, sandbox project only)

On Claude Code 2.1.346 and SDK 0.3.333, in `sandbox/` with a test session (never a client project):
1. `Read` of a file under `~/.agent-hub/uploads/<id>/` in `default` mode: prompts? In `acceptEdits` and `auto`?
2. With `additionalDirectories: [that folder]`: no prompt; `Read` of a PNG shows the image to the model; `Read` of a PDF works.
3. An SDK user message with `[text, image(base64)]`: the turn sees the image; how the transcript stores it; the `UserPromptSubmit` hook's `prompt` equals the text block (so the AD-46 hash matches); the plugin route's text-only message matches too.
4. `applyFlagSettings({ permissions: { additionalDirectories } })` on a running session removes the prompt (decides the old-host fallback).
5. The `PermissionRequest` payload of such a `Read` offers an `addDirectories` suggestion (the card's "allow for this session").
6. A 100 MB upload from the phone over the tailnet: time, any proxy cap.
Write the results to `spikes/fb62-probe/README.md` and link it in `docs/index.md`.

## Stories

| # | Story | Size (changed lines, rough) | Depends on |
|---|---|---|---|
| S0 | Spike above | spike, ~1 h, no product code | — |
| S1 | Core upload store: route (`POST`/`DELETE`/`GET content`), streaming, sniffing, safe names, limits, quota and disk floor, `uploads` migration, retention, sweeper, config keys, contract (limits, error codes, upload schema) | M–L, ~600 incl. tests | — |
| S2 | Delivery: `attachments` on `sendMessage`/`continue`/`launch`, binding and checks, composed text, router per route (host images vs plugin text), host protocol (`additionalDirectories`, `MessageFrame.images`, version gate), launcher creates the session folder | M–L, ~500 incl. tests | S0, S1 |
| S3 | Read side: mapper folds the block and images into `attachments`, expired state, AD-80 CSP amendment (`blob:`), check `ArtifactPage` images under the new CSP | M, ~300 | S2 |
| S4 | Web: attach button, drag-and-drop, paste, strip with previews/progress/remove, launch form, chat thumbnails and chips, phone layout, i18n | L, ~700 incl. tests | S1 (upload API), S3 (chat) |
| S5 | E2e and docs: gate groups and `e2e:changed` mapping for the new paths, decisions (AD-18 and AD-80 amendments, FB-62 D1–D10), `docs/environment.md` (uploads folder, sweep) | S, ~200 | S1–S4 |

S1 and the S4 composer half can run in parallel once the contract piece of S1 lands first. Review per AGENTS.md: one pass per story.

## Tests

Unit (core): safe-name table (`../../etc/passwd`, `a\b`, NUL, RTL override, 300-byte names, emoji, empty, dotfiles); sniff table per kind with real magic bytes and a mismatched extension; stream cap aborts mid-body with 413 and no `.part` left; `Content-Length` missing 411, over cap refused before reading; quota and disk floor 507; non-UUID `sessionId` 400; symlinked session folder refused; delete after send 409; binding to another session 409; composed text and parse round trip (names with spaces, brackets, Unicode); mapper: hub-origin only, block stripped, images folded, expired by row/file/time; sweeper with a fake clock (boot, interval, orphans, `.part`, live-session folder kept); log test (no name, no content); router: host gets `images`, old host version text only, plugin route text only; launcher passes `additionalDirectories` for launch, continue and take-over.
Unit (session host): `message` with `images` builds `[text, image…]`, refuses a path outside the uploads folder, falls back to path-only above 3.75 MB.
Unit (web): strip state machine (adding, uploading, done, failed, removed), paste and drop handlers, send disabled while uploading, limit pre-checks, expired chip, phone layout snapshot.
E2e (core API, fake host): upload → send → the host frame carries the composed text and image paths; launch with staged uploads → spec has `additionalDirectories` and the first message carries them; sweep with `ttlHours` shortened.
E2e (real `claude`, sandbox project, gate group): launch in `default` mode with a text file and a PNG attached; the agent quotes a token from the file and names a colour in the image with no permission prompt raised; an upload through the E06 local TLS proxy (AD-81).
Manual acceptance (user): phone camera roll photo and video over the tailnet; PhpStorm-held session gets the paths and the read prompt.

## Open questions for the user (each with a recommendation)

1. **Which file types?** Recommendation: accept any type up to the size cap (the agent decides; the hub never runs or serves non-images). Alternative: images, videos, PDF and text only.
2. **Images straight to the model on the hub's own route?** Recommendation: yes, for images up to 3.75 MB, like pasting a screenshot into Claude Code. Trade-off: Claude Code keeps that image inside the client project's transcript permanently (the 12 h deletion covers only the hub's copy). Alternative: paths only everywhere, and the agent reads the file when it needs it.
3. **Size limits:** 200 MB per video, 50 MB per other file, 300 MB per message, 2 GB total. Recommendation: keep these; raise the video cap only if you record longer clips.
4. **Does the 12 h count from upload or from sending?** Recommendation: from upload (as the backlog says); the message states the exact deletion time.
5. **PhpStorm-held sessions:** Claude Code will ask once per session to read the uploads folder. Recommendation: accept the one approval (from the hub's card or PhpStorm); do not add a permanent read rule to your user settings, which would let every session read every upload.

## Out of scope

Resumable uploads; server-side thumbnails or transcoding; uploads into watch-only providers (FB-49 plugins get a `attachments` capability later); sending files from the agent to the user (that is artifacts, E02 story 6).

## Amendments after S0 (2026-12-14, `spikes/fb62-probe/README.md`) — these override the sections above

User answers (docs/decisions.md, 2026-12-14): every recommendation of this plan is taken.

1. **D4, running hosts:** add a host command that calls `query.applyFlagSettings({permissions: {additionalDirectories: [<session uploads dir>]}})` on a running SDK host (works before and after a turn), so hosts started before FB-62 and taken-over sessions need no permission card. This replaces "not worth more machinery". PhpStorm/terminal sessions cannot take it.
2. **D4 / Q5, PhpStorm-held sessions:** Claude Code's "allow for this session" suggestion for a Read outside the cwd is an `addRules` Read rule `//<folder>/**` with destination `session` (not `addDirectories`). The hub's approval card answers with `updatedPermissions` = the suggestions it received; that covers later reads of the same folder (Read tool only).
3. **D4, images:** Claude Code enforces no 3.75 MB cap (a 30 MB image passed; it re-encodes to ~1.4 MB in the transcript). Keep 3.75 MB as the host's own guard. The host sniffs magic bytes and sends the sniffed `media_type` (corrupt "images" fail silently). HEIC stays path-only. The 12 h rule does not remove the re-encoded image from the client transcript (the user accepted this).
4. **D1, timeouts:** drop the "30 min route socket timeout" item; Fastify 5's defaults (`requestTimeout: 0`) already allow slow uploads. S1 adds a test that a slow body is not cut.
5. **D1, size check:** the handler checks `Content-Length` against the per-file cap before opening the `.part` file (Fastify does not apply `bodyLimit` when the parser returns the stream); over the cap → 413 with `Connection: close`; missing length → 411; an aborted upload leaves no `.part`.
6. **D6:** unchanged; the hub-origin hash matches with image blocks (the prompt equals the text block).
