# FB-95 probe: sign-in errors and folder trust (2026-12-21, Claude Code 2.1.353)

Empty temporary profiles (`CLAUDE_CONFIG_DIR`) and a local fake API; no model request, the user's sign-in untouched. Run: `node spikes/fb95-probe/signed-out.mjs`, `node spikes/fb95-probe/errors-and-trust.mjs` (output of the second in `out-errors-and-trust.txt`).

- **The cause is named everywhere.** A signed-out turn gives the SDK assistant message `error: "authentication_failed"` and a `result` with `subtype: "success"`, `is_error: true`. The `StopFailure` hook carries the same code in `error`, so terminal and PhpStorm sessions are covered; the transcript row has it too.
- **Rejected sign-in in a session** (HTTP 401, OAuth token or API key): `authentication_failed`. 403 "not allowed for this organization": `oauth_org_not_allowed`. Low credit: `billing_error`.
- **Signed out without a turn:** `accountInfo()` answers `{tokenSource: "none", apiProvider: "firstParty"}` in about 0.1 s. An API key adds `apiKeySource`; an OAuth token in the environment sets `tokenSource`; a normal signed-in account has no `tokenSource` at all. An expired sign-in cannot be told from a valid one this way.
- **New folder:** started the hub's way, Claude Code runs the project's hooks and starts the `.mcp.json` servers with no trust record, and writes none.
- **Trust record:** `projects[<absolute path>].hasTrustDialogAccepted` in `.claude.json` (in `CLAUDE_CONFIG_DIR`, else the home folder). A trusted folder covers the ones below it (words in the 2.1.353 binary). The home folder's own trust is never recorded.
