---
title: 'Agents share artifacts for review'
type: feature
ticket: '6'
created: '2026-12-02'
status: built
baseline_revision: 'fbbbec254242a86bf772ab67ff79283493dfea73'
route: full
route_source: auto
risk: high
review: quick
review_source: pinned
lenses_ran: [quick]
review_loop_iteration: 0
followup_review_recommended: false
context:
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/tickets/story-agents-share-artifacts-for-review.md'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml'
  - '{project-root}/_bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md'
warnings: [oversized]
deferred: []
---

<intent-contract>

## Intent

**Problem:** Agents have no way to hand a finished file to the user for review in the hub, and the installer does not register the share tool, so E02's R6/R7 are unmet.

**Approach:** Add the stdio MCP server `packages/mcp-share` (tool `share_artifact`, validate-only); let the hook ingress keep the share fields of its `PostToolUse`; a new `domain/artifacts` records a confined index row (`artifacts` table, migration `0005`) and emits `artifact.shared`/`artifact.updated`; serve bytes on demand through three confined routes; show count, panel and viewer in the web client; extend `agent-hub install|uninstall` with `claude mcp add|remove --scope user agent-hub` and the allow rule `mcp__agent-hub__share_artifact`.

## Boundaries & Constraints

**Always:**
- The tool never contacts the core or the network; the `PostToolUse` hook is the only recording path (C4, AD-45). Core resolves `tool_input.path` (absolute, or relative to the session record's `cwd`), takes its realpath, and accepts it only when it is a regular file under the session's own project `rootPath` (reuse `isUnder` from `domain/membership.ts`) and ≤ `artifactMaxBytes`. Refusals log `artifact_refused {code, sessionId, toolUseId}` with `code` in `path_outside_project|not_found|not_regular|too_large`; never the path, title, note or bytes.
- Ingress keeps `tool_input.path` (≤4096), `title` (≤200), `note` (≤2000) and `tool_use_id` only when `hook_event_name = PostToolUse` and `tool_name = mcp__agent-hub__share_artifact`; every other tool's input and every `tool_response` stay out (C9). Record mode (`redactPayload`) keeps the same fields for that tool only.
- Store holds index rows only, never file bytes (AD-18). Insert is idempotent on `tool_use_id` (`INSERT … ON CONFLICT DO NOTHING`); only an actual insert emits `artifact.shared` and a `session.updated` carrying the new `artifactCount`.
- Every content read re-realpaths and re-checks confinement. Response headers on every 200: `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`, `Cache-Control: no-store`; artifacts also `X-Agent-Hub-Changed: 0|1`. Errors keep the E01 JSON envelope.
- Installer: MCP server only through `claude mcp get|add|remove --scope user agent-hub` run with `ctx.env` (so `HOME` is the test's); the allow rule is added inside the same `editAtomically` callback as the hook block; never write `~/.claude.json` directly; flags carry over on a re-install like `preSha256` does.
- All routes need a paired-device token. Every test uses a temp HOME; port-using tests run inside `AGENT_HUB_TEST_PORT_OFFSETS=2300-2399` or ephemeral ports.

**Never:**
- No listing of changed files, no sharing between sessions (C5), no copies of files, no write into any client project.
- No change to the hook block format, the plist (story 3 owns `AbandonProcessGroup`) or the byte-exact restore rule.
- No doctor checks for the MCP registration or allow rule and no `run.ts`/`npm run e2e` E02 wiring (story 2.7). No `hub_messages` (story 2.7). No `sessions.continue` (story 2.4).
- No touching the real `~/.claude/settings.json`, `~/.claude.json`, `~/.agent-hub`, ports 47800/47801, and no real `claude mcp add` outside a temp HOME.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Tool happy path | `share_artifact {path:"out.md", title}` with `CLAUDE_PROJECT_DIR` set | text result `Shared "<title>" with the hub.` | — |
| Tool refusals | directory / missing / >20 MiB / non-regular | `isError: true` text naming the reason | no throw, no network |
| Share recorded | PostToolUse for share tool, file in project | row + `artifact.shared {artifact}` with realpath `path`, `relativePath`, `title`, `note`, `size`, `sha256`, `mime`, `toolUseId`, `state: ok` | — |
| Repeated hook | same `tool_use_id` again | no second row, no event | — |
| Outside paths | `/etc/hosts`, `../other/file`, symlink in project → outside, symlinked parent dir → outside, file in another registered project | nothing recorded | log `artifact_refused {code: path_outside_project}` |
| Unregistered session | hook cwd outside every root | dropped by existing ingress | — |
| Changed file | size/mtime differ and sha differs | list: `state: changed`, one `artifact.updated`; open: `X-Agent-Hub-Changed: 1` | — |
| Missing file | deleted after share | list: `state: missing`, one `artifact.updated`; open: 404 `artifact_missing` | — |
| Moved out | realpath now outside root (path replaced by symlink out) | open: 403 `path_outside_project` | — |
| Types | `.md` → `text/markdown`; `.png`/`.pdf` own type; `.html` → `text/plain`; `.svg`/unknown → `application/octet-stream` + `Content-Disposition: attachment` | headers as listed | `?download=1` forces attachment |
| Too large on read | file grew over cap | 413 `artifact_too_large` | — |
| Mentioned file | `/sessions/{id}/file?path=` inside project | 200, same headers, no index row | outside → 403 `path_outside_project`; missing or a directory → 404 `file_not_found`; unknown session → 404 `session_not_found` |
| Install | temp HOME, foreign settings with `permissions.allow` | one `mcp get` + one `mcp add --scope user agent-hub -- <node> <repo>/packages/mcp-share/dist/main.js`; rule appended once; manifest `mcpServerAdded: true`, `allowRuleAdded: true` | `mcp get` shows a foreign `agent-hub` → preflight fails, nothing changed; `mcp add` fails → exit 1 naming the step |
| Re-install | second `install --yes` | no `mcp add`, settings bytes identical, flags still true | — |
| Rule pre-existing | foreign settings already allow the rule | not added twice, `allowRuleAdded: false`, uninstall keeps it | — |
| Uninstall | after install | `claude mcp remove --scope user agent-hub` only when `mcpServerAdded`; settings restored byte for byte (exact path) or rule stripped only when `allowRuleAdded` (semantic path) | `mcp remove` failure printed, uninstall continues |

</intent-contract>

## Code Map

- `packages/mcp-share/` (new) -- template: `packages/session-host/{package.json,tsconfig.json}`; deps `@modelcontextprotocol/sdk` `1.32.2` (already in the lockfile) and `zod` `4.6.7`; `exports` with a `development` condition like `packages/core/package.json`; bin `agent-hub-mcp-share` → `dist/main.js`. Spike reference: `spikes/e02-probe/mcp-share.mjs` (McpServer + StdioServerTransport + registerTool).
- `package.json` (root) -- add the workspace and `packages/mcp-share` to `build` and `typecheck`; `vitest.config.ts` picks up `packages/*` already.
- `packages/core/src/adapters/hook-ingress/meta.ts` -- `HOOK_META_LIMITS` L32-49, `parseHookMeta` L63-75 (top-level strings only), `redactPayload` L95-117.
- `packages/core/src/adapters/hook-ingress/ingress.ts` -- handler L104-123 builds `HookSignal`; extract share fields here while `body` is in scope.
- `packages/core/src/domain/signals.ts` L70-77 -- `HookSignal`; add optional `share {toolUseId, path, title, note}`.
- `packages/core/src/main.ts` L291-305 `onHook` (call artifacts after an admitted hook; still check `roster.entry(sessionId)` exists, since `hookSeen` can be pushed without an entry, roster.ts L974-978); wiring pattern: attention at L326-338 (`setAttentionCounter`); `buildApi` L529.
- `packages/core/src/domain/roster.ts` -- `wire()` L340-347, `setAttentionCounter` L332-334, `wireIfInRoster` L353-358; `packages/core/src/store/sessions.ts` L114-118 `StoredWireSession` Omit list.
- `packages/core/src/domain/membership.ts` L25-29 `isUnder`; `packages/core/src/store/projects.ts` `getProject(db,id).rootPath` (stored as realpath).
- `packages/core/src/domain/attention/domain.ts` -- model for a domain with `{db, bus, log, roster, newId}`, publish after `inTransaction` commit (L468), `countChanged` L522-526.
- `packages/core/src/store/hosts.ts`, `store/attention.ts` -- repository pattern (camel/raw rows, `fromRaw`); `packages/core/migrations/0003-e03-attention.sql` -- header comment and STRICT style; `src/store/migrate.test.ts` L68 and L162 pin the highest migration (4 → 5).
- `packages/core/src/config.ts` L16-48 `ConfigFile` -- add `artifactMaxBytes` (default 20971520) and dev-only `devMcpServers` (record, optional).
- `packages/core/src/actuators/launcher.ts` L99-118 `LauncherOptions`, L228-243 spec build -- pass `devMcpServers` only when `coreDev`. Host side already honours it: `packages/session-host/src/host.ts` L184-186, `packages/contract/src/host/v1.ts` L76.
- `packages/core/src/api/server.ts` L40-74 `ApiContext`, L137-151 registration; `api/conversation-routes.ts` (route + `toApiError` model); `api/errors.ts` `ApiError`; `api/request-auth.ts` `requireToken`. `domain/conversation.ts` L150-165 `ConversationService.locate` gives `{projectId, dir}` for `/file`.
- `packages/core/test/support/api.ts` (`createTestApi`, `pairedDevice`, `TestApi` L44-79, `buildApi` L237) -- `injectHttp` JSON-parses bodies, so binary route tests call `api.app.inject` directly; `test/support/sandbox.ts` `createSandbox`; `test/api/conversation.test.ts` as model; `test/support/hook-replay.ts`.
- `packages/contract/src/v1/` -- `errors.ts` L7-50, `events.ts` L19-33 + data schemas, `sessions.ts` L45-83 (`attentionCount` precedent), `common.ts` id/time helpers, `index.ts` exports + `v1Schemas`; regenerate `packages/contract/schema/v1.json` with `npm run contract:check`.
- `packages/web/src/` -- `router.ts` (route regex + builder + parser), `App.tsx` L84-117 dispatch, `components/SessionRow.tsx` `session-meta` L161-180, `pages/ConversationPage.tsx` `ConversationPanel` L348-424 and file paths L87-104, `components/Markdown.tsx` (the only renderer), `api/client.ts` `requestJson` (JSON only), `api/conversation.ts`, `auth/session.ts` `authed` L220-234, `app-state.ts` `events.onEvent`, `styles.css`. Tests use `renderToStaticMarkup` and stubbed fetch; no jsdom.
- `packages/cli/src/commands/install.ts` -- `installSettings` L227-286 (editAtomically callback, manifest carry-over L276-283), `installCommand` L288-382; `commands/uninstall.ts` `restoreSettings` L171 (`no-block` rule), order L275-315; `install/context.ts` `InstallContext` L15, `defaultInstallContext` L47, `readInstallConfig` (claudeBin); `install/manifest.ts` `readManifest` L30 (rebuilds fields explicitly); `install/settings-block.ts` `settingsShapeProblem` L98; `install/preflight.ts`; `install/launchd.ts` L14 (runner pattern to copy).
- `packages/cli/test/install-support.ts` -- `createTempHome` L51 (stub `claude` handles only `--version`/`agents`), `FOREIGN_SETTINGS` L204 (has `permissions.allow`), `freeInstallOffset` L193; `install.test.ts` L223-474 (manifest match L276, call log L320, round trips L449-474).
- `e2e/src/launch.e2e.test.ts` L122-148 -- real-CLI pattern: `e2eDir`, `/tmp/ah-e2e-` home, `hookSettings`, `startDevCore`, `HubClient`, teardown that stops the host; L502-507 `AGENT_HUB_RECORD=1` fixture rewrite; `AGENT_HUB_HOOK_RECORD_DIR` record mode (main.ts L264-268).

## Tasks & Acceptance

**Execution:**
- [x] `packages/mcp-share/{package.json,tsconfig.json,src/server.ts,src/main.ts}`, root `package.json`, `package-lock.json` -- new workspace; `createShareServer({projectDir, cwd, maxBytes})` registers `share_artifact {path ≤4096, title 1..200, note? ≤2000}` with a description telling the agent to share only finished results for the user's review; resolve, `stat` (follows symlinks), refuse missing/directory/non-regular/over 20 MiB with `isError`; `main.ts` wires env `CLAUDE_PROJECT_DIR` + `process.cwd()` to stdio. Run `npm install` to update the lock -- R6 tool.
- [x] `packages/mcp-share/test/share.test.ts` -- MCP client SDK `Client` + `StdioClientTransport` spawning `node --conditions=development src/main.ts` with a sandbox `CLAUDE_PROJECT_DIR`: tools list, relative file success, directory, missing, sparse 20 MiB+1 file; a preload (`--import`) that records any `net`/`tls`/`dgram`/`http(s)` connect or `fetch` and the test asserts none -- criterion 1.
- [x] `packages/contract/src/v1/artifacts.ts`, `errors.ts`, `events.ts`, `sessions.ts`, `index.ts`, `schema/v1.json` -- `ArtifactId` (`^art_<ULID>$`), `ArtifactState` (`ok|changed|missing`), `Artifact`, `ArtifactList {items}`, `ArtifactEventData {artifact}`; `EventTypes.artifactShared/artifactUpdated`; error codes `artifact_not_found`, `artifact_missing`, `artifact_too_large`, `file_not_found`, `path_outside_project`; `Session.artifactCount` int ≥0 (like `attentionCount`); export and add to `v1Schemas`; regenerate schema; fix `Session` literals in existing tests -- contract.
- [x] `packages/core/migrations/0005-e02-artifacts.sql`, `packages/core/src/store/artifacts.ts`, `src/store/migrate.test.ts` -- table and index exactly as the arch-epic schema (STRICT, `tool_use_id UNIQUE`, `(session_id, shared_at DESC)`); insert-or-ignore returning inserted, list by session newest first, get by id, count by session, update state/size/mtime/sha; bump the pinned highest migration to 5; confirm session removal cascades (FKs are on) -- store.
- [x] `packages/core/src/adapters/hook-ingress/{meta.ts,ingress.ts}`, `src/domain/signals.ts`, `packages/hook-shim/events.json` (no change unless the shim tests require it) -- `shareFieldsOf(body)` for the share tool's PostToolUse only (`tool_input` strings within limits, else none); `HookSignal.share`; `redactPayload` keeps the same fields for that tool -- ingress.
- [x] `packages/core/src/domain/artifacts.ts` -- `ArtifactService {onHook(signal), list(sessionId), open(artifactId), openFile(sessionId, path), count(sessionId)}`; confinement, regular-file and size checks, streaming sha256, mime table (below), `art_${ulid()}`, publish after commit; re-check on list/open (stat; re-hash only when size or mtime changed; persist and emit `artifact.updated` once per state transition); `openFile` uses `ConversationService.locate` for `cwd` and project -- domain.
- [x] `packages/core/src/domain/roster.ts`, `src/store/sessions.ts`, `src/main.ts`, `test/support/api.ts` -- `setArtifactCounter` + `artifactCount` in `wire()`; wire `ArtifactService` into `onHook`, `ApiContext` and the test factory (expose a way to post hooks or call `onHook` in tests) -- wiring.
- [x] `packages/core/src/config.ts`, `src/actuators/launcher.ts` -- `artifactMaxBytes`; `devMcpServers` copied into the host spec only when `coreDev` -- config and dev MCP path.
- [x] `packages/core/src/api/artifact-routes.ts`, `api/server.ts` -- `GET /api/v1/sessions/:sessionId/artifacts`, `GET /api/v1/artifacts/:artifactId/content?download`, `GET /api/v1/sessions/:sessionId/file?path&download`; `requireToken`; send a Buffer with the headers; `Content-Disposition: attachment; filename*=UTF-8''<encoded basename>` for octet-stream and `download=1` -- routes.
- [x] `packages/core/test/artifacts.test.ts` (domain + ingress, replaying `fixtures/claude-2.1.333/share-hooks.json` with substituted `tool_input.path`), `test/api/artifacts.test.ts` (routes via `app.inject`), extend `adapters/hook-ingress/ingress.test.ts` no-leak test with a share hook carrying a `tool_response` marker and a non-share tool's `tool_input` marker -- criteria 2, 3, 4, 5, 6, 7 (store holds no bytes: marker string absent from `hub.db` file bytes).
- [x] `packages/web/src/api/artifacts.ts`, `router.ts`, `App.tsx`, `components/SessionRow.tsx`, `pages/ConversationPage.tsx`, `pages/ArtifactPage.tsx`, `styles.css` + tests -- `listArtifacts`, `fetchContent` (Bearer fetch → `Blob`, error envelope mapped like `requestJson`); sidebar badge from `session.artifactCount`; artifacts panel in `ConversationPanel` (newest first: title, note as text, state badge; refetch on `artifact.shared|updated` for that session via `events.onEvent`); `/artifacts/:artifactId` viewer: Markdown via the shared `Markdown` component, text in `<pre>`, images inline from an object URL, PDF in `<iframe sandbox="">` of the object URL, others download only; title, note, path, shared time, badge, Download action; tool-call `filePaths` link to `/sessions/:sessionId/file?path=…` rendered by the same viewer -- criterion 9.
- [x] `packages/cli/src/install/{context.ts,manifest.ts,settings-block.ts,preflight.ts,mcp.ts}`, `commands/{install.ts,uninstall.ts}` -- `ctx.mcpShareMain` (`<repo>/packages/mcp-share/dist/main.js`); `mcp.ts` runner (`execFile(claudeBin, args, {env: ctx.env, timeout})` capturing stdout); preflight: mcp-share dist exists, `claude mcp get agent-hub` absent or its output contains `ctx.mcpShareMain` (else fail, nothing changed); `applyAllowRule`/`stripAllowRule` (append to `permissions.allow`, create the containers when missing; uninstall drops containers it emptied) inside the existing callback; manifest gains `mcpServerAdded`, `allowRuleAdded`, `claudeBin` (lenient readers for old manifests, carried over on re-install); install order: settings+manifest → `mcp add` when absent → manifest rewrite; uninstall: `mcp remove --scope user agent-hub` only when `mcpServerAdded` (using manifest `claudeBin`), semantic restore strips the rule when `allowRuleAdded` and counts it toward `no-block`; plan text mentions both -- criterion 8.
- [x] `packages/cli/test/install-support.ts`, `install.test.ts`, `settings-block.test.ts` -- stub `claude` appends `mcp …` calls to a log and keeps `mcp get` state in a file (absent → exit 1; after `add` → prints the recorded command line, exit 0; `remove` clears); `freeInstallOffset` honours `AGENT_HUB_TEST_PORT_OFFSETS` when set; assertions: one add with the exact argv, rule once, manifest flags, repeat unchanged (no second add, identical bytes), uninstall removes and restores `FOREIGN_SETTINGS` byte for byte, rule-preexisting case, foreign `agent-hub` server refused, `~/.claude.json` never exists in the temp HOME -- criterion 8.
- [x] `e2e/src/share.e2e.test.ts` (gated `AGENT_HUB_E2E=1`), `packages/core/fixtures/claude-2.1.333/share-hooks.json` -- dev core with config `devMcpServers: {"agent-hub": {type:"stdio", command: process.execPath, args:["--conditions=development", "<repo>/packages/mcp-share/src/main.ts"]}}`, `sandbox/e2e/proj-share` (own git repo, CLAUDE.md, `settings.local.json` with the dev shim hooks and the allow rule), haiku; launch with a prompt to write `out.md` holding a marker and share it with a title, then to share `/etc/hosts`; assert `artifact.shared` ≤5 s after the share's PostToolUse, fields, content opens with headers, no row for `/etc/hosts`, `hub.db` bytes lack the marker, `git status --porcelain` lists only `out.md`; stop the session and its host. With `AGENT_HUB_RECORD=1` it also writes `share-hooks.json` from record mode (`$SANDBOX` paths) -- criteria 2 and 7 live.

**Acceptance Criteria:**
- Given the story's criteria 1–9, when the tests in Verification run, then each criterion has a passing test named after it.
- Given a hub-launched sandbox agent with the dev MCP server, when it shares `out.md`, then the hub shows it within 5 s, it opens with the safe headers, and a share of `/etc/hosts` leaves no row.
- Given an HTML artifact containing `<script>`, when the viewer opens it, then it is shown as text in `<pre>` and served `text/plain` with `CSP: sandbox`.

## Implementation Notes

- **Real-CLI run** (`e2e/src/share.e2e.test.ts`, Claude Code 2.1.333, haiku, `sandbox/e2e/proj-share`, dev core with `devMcpServers` pointing at the share server's source): recorded once with `AGENT_HUB_RECORD=1` (wrote `packages/core/fixtures/claude-2.1.333/share-hooks.json`: ToolSearch, Write, two share calls, Stop; `tool_input` kept only for the share tool), then passed again without it. `artifact.shared` arrived within 5 s of the share's `PostToolUse`, `/etc/hosts` was refused (`path_outside_project`), `hub.db` held no marker, `git status --porcelain` showed only `?? out.md`. No `agent-hub-host` of this worktree was left (one other worktree's test host was running at the time).
- **Criteria → tests:** 1 `packages/mcp-share/test/share.test.ts`; 2, 3, 5, 7 `packages/core/test/artifacts.test.ts` (recorded fixture through the real ingress) and the e2e; 4, 5, 6 `packages/core/test/api/artifacts.test.ts`; 8 `packages/cli/test/install.test.ts` ("criterion 8: …") and `settings-block.test.ts`; 9 `packages/web/src/pages/ArtifactPage.test.tsx`. Ingress no-leak: `src/adapters/hook-ingress/ingress.test.ts`, `meta.test.ts`.
- **Deviations / additions:** `launchSpecOf` extracted from the launcher (unit-tested `devMcpServers` copy); `TestApi.hook()` applies a hook like the core's ingress; `toApiError` exported from the web client; `useSearch`/`parseViewerPath` in the router; the viewer reads artifact metadata through `?session=` and the session's list (no single-artifact route in the contract); artifact ids are monotonic ULIDs. Installer: preflight checks `mcpShare` (built server) and `mcpServer` (`claude mcp get`), run once; uninstall's semantic message now says "agent-hub entries removed". Build-time calls recorded in `docs/decisions.md` (2026-12-02, E02 story 6).
- **Existing tests touched:** Session literals gained `artifactCount`; `boot.test.ts`, `migrate.test.ts`, `retention.test.ts` pin migration 5; the doctor test's fake `claude` answers `mcp get` with exit 1; the installer's "ports" preflight case re-picks its offset when another test of the run took the port (seen once with `AGENT_HUB_TEST_PORT_OFFSETS`).
- **Not done here:** OQ-E02-2 (the user-scope server inside plugin and terminal sessions) and the real install are story 7's manual acceptance.
- **Review patch (allow-rule carry-over, corrects the Design Notes rule):** `allowRuleAdded` also stays true on a re-install when the previous manifest says true and the pre-edit settings still hold our hook block and the rule (`ourRuleInPlace`), not only when the manifest is carried; otherwise a hand edit between two installs made uninstall leave the rule behind. Test: "criterion 8: a re-install after a foreign edit keeps the rule ours; uninstall strips it". The no-network preload now calls `syncBuiltinESMExports()`.
- **Verification fix (coordinator):** with `AGENT_HUB_TEST_PORT_OFFSETS` set, `freeInstallOffset` (installer tests) now takes the top fifth of the range and `freeOffset` in `packages/core/test/support/core-process.ts` the rest, so installer cores and other spawned cores never pick the same offset in one run (full runs had failed with core exit 75 after the installer tests joined the range). Rare exit-75 flakes between spawned cores remain (2 of 8 full parallel runs, different files each time, every failing file passes alone and in a 6× repeat of the trio): random offsets inside a 50-offset range that lies in macOS's ephemeral port band.
- **Migration number:** `0005-e02-artifacts.sql`; renumber at merge if story 2.4 lands its migration first.
- **Note for story 2.7** (added with `tickets.py note`): wire `e2e/src/share.e2e.test.ts` into the E02 e2e step 5, and use the manifest fields `mcpServerAdded`/`allowRuleAdded`/`claudeBin` for doctor's share-tool check.

## Plan Change Log

## Review Triage Log

### 2026-12-02 — Review pass
- verdicts: 5 findings — high 0, medium 1, low 4, false 0, maybe-false 0
- findings:
  - `[medium]` `[patch]` `allowRuleAdded` lost on re-install after a foreign settings edit, so uninstall's semantic restore leaves the rule (install.ts carry-over) — confirmed: `carried` is false after any foreign edit and the rule is already present so `ruleAdded` is false; fixed by keeping the flag when the previous manifest says true and our hook block and rule are still in place; new installer test passes.
  - `[low]` `[reject]` the share tool's size cap ignores a configured `artifactMaxBytes` (mcp-share main.ts) — real only when the user lowers or raises the cap from its 20 MiB default (no one does in everyday use); the fix needs the tool to find and parse the core's config file, which is more than a direct correction.
  - `[low]` `[reject]` a bare `/artifacts/:artifactId` URL shows no title, note or time without `?session=` (ArtifactPage.tsx) — every in-app link carries `?session=`; the fix needs a single-artifact metadata route the contract does not have (new public surface); recorded in decisions.md.
  - `[low]` `[reject]` the list and `/file` routes can answer 503 `transcript_unavailable`, which the contract does not list for them (artifact-routes.ts) — only when a history read fails for a session outside the roster; the code is the contract's own error code for that failure and error lists are open on the wire; no better mapping exists without inventing one.
  - `[low]` `[patch]` the no-network preload misses ESM named imports of patched builtins (no-network.mjs) — confirmed (no `syncBuiltinESMExports()`); fixed with one call after the patches, checked by hand with `dgram.createSocket`.

## Design Notes

**Mime table (one function, shared by both routes):** `.md`/`.markdown` → `text/markdown; charset=utf-8`; `.txt .log .csv .json .yaml .yml .toml .xml .html .htm` → `text/plain; charset=utf-8`; `.png .jpg/.jpeg .gif .webp` → image type; `.pdf` → `application/pdf`; anything else (SVG included) → `application/octet-stream` + attachment. The stored `mime` is the bare type (`text/markdown`).

**Changed vs. state:** `state` is persisted; on list/open, `stat` the stored realpath: gone → `missing`; size or mtime differ → re-hash, `changed` when sha differs from the share-time sha (keep `ok` and update `mtime_ms` when it does not). Emit `artifact.updated` only when the persisted state changes. A file that reappears unchanged goes back to `ok`. The content route reads the bytes once (≤ cap) and sets `X-Agent-Hub-Changed` from their sha.

**Path resolution in the core:** `resolve(record.cwd, tool_input.path)` (the session record's realpathed first cwd equals `CLAUDE_PROJECT_DIR` for sessions started at the project root), then `realpath`, then `isUnder(projectRoot)`. `..` and symlinked parents are handled by realpath before the check.

**Installer flag carry-over:** `allowRuleAdded = previousCarried?.allowRuleAdded || ruleWasAbsentBeforeThisEdit`; `mcpServerAdded = previousCarried?.mcpServerAdded || thisRunAdded`. Carry only when `previous.postSha256 === preSha256`, as for the existing fields; for `mcpServerAdded`, also carry when the server `get` shows ours.

**Repetition:** the three file-serving paths share one `serveFile(reply, realpath, {download, changed?})` helper; do not repeat header code.

## Verification

**Commands:**
- `npm run build && npm run typecheck && npm run lint` -- expected: success (mcp-share `dist/main.js` exists).
- `npm run contract:check` -- expected: additive, `schema/v1.json` unchanged after regeneration.
- `AGENT_HUB_TEST_PORT_OFFSETS=2300-2399 npx vitest run packages/mcp-share packages/contract packages/core packages/cli packages/web packages/hook-shim` -- expected: all pass.
- `AGENT_HUB_TEST_PORT_OFFSETS=2300-2399 npx vitest run` -- expected: full suite passes.
- `AGENT_HUB_E2E=1 AGENT_HUB_RECORD=1 AGENT_HUB_TEST_PORT_OFFSETS=2300-2399 npx vitest run --no-file-parallelism e2e/src/share.e2e.test.ts` (once, to record), then the same without `AGENT_HUB_RECORD=1` -- expected: passes; no `agent-hub-host` process left (`pgrep -fl agent-hub-host` empty for this worktree).

**Manual checks (if no CLI):**
- High-risk extras: a share through a symlinked parent directory and a path with `..` are refused (unit tests); open the HTML artifact in the viewer: shown as text, no script runs.

## Auto Run Result

Status: built

**Summary.** Agents share files for review: the stdio MCP server `packages/mcp-share` (`share_artifact`, validate-only, no network), the ingress keeps only the share tool's `path`/`title`/`note`/`tool_use_id`, `domain/artifacts` records a confined index row (migration `0005-e02-artifacts.sql`, idempotent on `tool_use_id`) and emits `artifact.shared`/`artifact.updated`, three token-guarded routes serve bytes on demand with `nosniff`, sandbox CSP and `no-store`, the web client shows a count, a panel and a viewer, and `agent-hub install|uninstall` add and remove the user-scope MCP server and the allow rule. A dev core can hand `devMcpServers` to its hosts.

**Files changed.**
- `packages/mcp-share/*` (new): the share server, its stdio test and no-network preload.
- `packages/contract/src/v1/{artifacts,errors,events,index,sessions}.ts`, `schema/v1.json`: Artifact schemas, events, error codes, `Session.artifactCount`.
- `packages/core/migrations/0005-e02-artifacts.sql`, `src/store/artifacts.ts`: the index table and queries.
- `packages/core/src/adapters/hook-ingress/{meta,ingress,record}.ts`, `src/domain/signals.ts`: share fields for the share tool only.
- `packages/core/src/domain/artifacts.ts`: confinement, hashing, mime table, re-checks.
- `packages/core/src/api/{artifact-routes,server}.ts`: list, content and mentioned-file routes.
- `packages/core/src/{main,config}.ts`, `domain/roster.ts`, `store/sessions.ts`, `actuators/launcher.ts`: wiring, `artifactMaxBytes`, dev-only `devMcpServers`.
- `packages/web/src/{App.tsx,router.ts,api/artifacts.ts,api/client.ts,components/SessionRow.tsx,pages/ArtifactPage.tsx,pages/ConversationPage.tsx,styles.css}`: count, panel, viewer, file links.
- `packages/cli/src/install/{mcp,context,manifest,preflight,settings-block}.ts`, `commands/{install,uninstall}.ts`: MCP server and allow rule.
- Tests: core, cli, contract, web, mcp-share; `e2e/src/share.e2e.test.ts` (gated) and `packages/core/fixtures/claude-2.1.333/share-hooks.json` (recorded with `AGENT_HUB_RECORD=1`); test port pools in `packages/cli/test/install-support.ts` and `packages/core/test/support/core-process.ts`.
- `docs/decisions.md`, root `package.json`, `package-lock.json`.

**Review findings.** Quick lens, 5 findings: 2 patches applied (1 medium: allow-rule ownership lost on re-install after a foreign edit; 1 low: no-network preload missed ESM named imports). 0 deferred. 3 rejected (low): tool cap ignores a configured `artifactMaxBytes` (default-only in practice; fix needs config parsing in the tool); bare `/artifacts/:id` without `?session=` shows no metadata (all in-app links carry it; fix needs a new route); 503 `transcript_unavailable` not listed for the list and `/file` routes (rare history-read failure; contract code, open on the wire).

**Follow-up review recommendation:** false. Patched this pass: high 0, medium 1, low 1.

**Verification.** `npm run build`, `typecheck`, `lint`, `contract:check` (schema unchanged): pass. Full suite `AGENT_HUB_TEST_PORT_OFFSETS=2300-2399 npx vitest run`: 112 files / 1066 tests pass in clean runs (also with `--maxWorkers=4`). Gated real-CLI `e2e/src/share.e2e.test.ts` (haiku, `sandbox/e2e/proj-share`): passed after recording and again on its own; no session host left. Matrix audit: every I/O row has a passing test.

**Residual risks.**
- Rare core exit-75 flakes in full parallel runs (random offsets inside the mandated 50-offset range in macOS's ephemeral band); failing files pass alone and on repeat.
- OQ-E02-2 (user-scope server inside plugin and terminal sessions) and the real `agent-hub install` remain story 7's manual acceptance.
- PDF preview inside `<iframe sandbox="">` may not render in some browsers; Download works.
- A failing `claude mcp add` leaves the settings changed; re-running install completes it.
