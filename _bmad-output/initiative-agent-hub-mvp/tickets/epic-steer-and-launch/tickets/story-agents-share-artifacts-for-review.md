---
id: 6
type: story
title: "Agents share artifacts for review"
parent: epic-steer-and-launch
covers: [R6, R7]
after: [2, 3, '1.6']
refined: true
hitl: false
risk: high
---

# Agents share artifacts for review

## Description

An agent shares a file through the hub's share tool, the hub lists it on the session and the user opens it safely, files outside the session's project are refused, and the installer adds and removes the tool and its allow rule.

It delivers the `mcp-share` package, the ingress share fields, the `artifacts` table and its migration, the artifact and mentioned-file routes, `artifact.shared`/`artifact.updated`, the artifact list and viewer, and the installer's MCP server, allow rule and manifest flags. Its sandbox checks pass the dev MCP server to story 2's host through the dev-only `devMcpServers` spec entry. The user's real install is story 7's manual acceptance.

## Requirements

1. **The tool validates and answers** (R6; AD-45)
   **Given** the `agent-hub` MCP server started over stdio by the MCP client SDK in a test, with `CLAUDE_PROJECT_DIR` set to a sandbox folder
   **When** `share_artifact` is called with a relative existing file, a directory, a missing file, and a file over 20 MiB
   **Then** the first returns a success text and the others return error results naming the reason; the server opens no network connection.

2. **A share is recorded from the hook** (R6; AD-45)
   **Given** a hub-launched sandbox agent with the dev MCP server passed through the host's `mcpServers` option and the dev shim's `PostToolUse` hook
   **When** it is asked to write `out.md` and share it with a title
   **Then** `artifact.shared` reaches the client within 5 s with `path` (realpath), `relativePath`, `title`, `size`, `sha256`, `mime: text/markdown` and the `toolUseId`; a repeated hook with the same `tool_use_id` creates no second row.

3. **Confinement** (R6; AD-45, C4)
   **Given** shares of `/etc/hosts`, `../other-project/file`, a symlink inside the project pointing outside it, and a file in another registered project
   **When** their `PostToolUse` hooks arrive
   **Then** nothing is recorded and the core logs `path_outside_project` without the path's content; a session outside every registered root is dropped as any hook is.

4. **Open safely** (R6; AD-45, AD-48)
   **Given** shared Markdown, PNG, PDF, HTML and SVG files
   **When** the client fetches `GET /api/v1/artifacts/{artifactId}/content`
   **Then** Markdown, PNG and PDF are served with their types, HTML as `text/plain`, SVG as an `application/octet-stream` attachment, every response carries `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'` and `Cache-Control: no-store`, and the viewer renders Markdown without raw HTML.

5. **Changed and missing files** (AD-45)
   **Given** a shared file that is then edited, and one that is deleted
   **When** the session's artifacts are listed or opened
   **Then** the first has `state: changed` and `X-Agent-Hub-Changed: 1`, the second `state: missing` and 404 `artifact_missing`, each with one `artifact.updated` event; a file moved outside the project since the share gets 403 `path_outside_project`.

6. **Mentioned files** (R6; spine AD-14)
   **Given** a conversation `tool_call` naming a file path inside the project and one outside
   **When** the user opens each through `GET /api/v1/sessions/{id}/file?path=`
   **Then** the inside file opens with the same headers and nothing is added to the index; the outside one gets 403.

7. **Nothing copied, nothing written** (C9; AD-18, INV-5)
   **Given** shares and opens in sandbox proj-a
   **When** they complete
   **Then** `hub.db` holds index rows only (no file bytes), and `git status --porcelain` of proj-a shows only the agent's own file.

8. **Install and uninstall the tool** (R7; AD-47)
   **Given** a temp `HOME` with a settings file holding foreign hooks and allow rules, and a stubbed `claude` binary recording `mcp add|get|remove` calls
   **When** `agent-hub install --yes` runs, runs again, and `agent-hub uninstall --yes` runs
   **Then** install calls `claude mcp add --scope user agent-hub -- <node> <repo>/packages/mcp-share/dist/main.js` once, adds `mcp__agent-hub__share_artifact` to `permissions.allow` once inside the backed-up atomic write, records `mcpServerAdded` and `allowRuleAdded` in the manifest; the repeat changes nothing; uninstall calls `mcp remove` and restores `settings.json` byte for byte
   **And** `~/.claude.json` is never written by the installer itself.

9. **The interface** (R6; arch-epic Web client additions)
   **Given** a session with artifacts
   **When** the user opens it
   **Then** the sidebar row shows the artifact count, the panel lists artifacts newest first with title, note and state badge, and `/artifacts/:artifactId` shows the viewer with a download action.

10. **Verification**
    MCP tests cover criterion 1; ingress and domain tests cover 2, 3 and 5 with recorded hook fixtures from agent-hub's own sandbox; route tests cover 4 and 6; installer tests cover 8; one sandbox run with the real CLI covers 2 and 7.

## Constraints

- The tool never contacts the core; the hook is the only recording path (C4, AD-45).
- Only the share fields of `mcp__agent-hub__share_artifact` pass the ingress whitelist; other tools' inputs stay out (C9).
- Tests never touch the real `~/.claude/settings.json` or `~/.claude.json`.

## Boundaries

- Must not add: listing changed files (epic Boundaries); artifact sharing between sessions (C5).
- Must not change: E01 installer behaviour for the hook block, the plist (story 3 owns `AbandonProcessGroup`) and the byte-exact restore.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/epic-steer-and-launch.md, section Requirements (R6, R7), Constraints (C4, C7, C9, C12)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md, sections Artifacts (AD-45), Hook and ingress additions, Data schema and migrations (`artifacts`), Install and uninstall additions (AD-47), Web client additions, AI and probabilistic boundaries; AD-45, AD-47, AD-48
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml, paths `/api/v1/sessions/{sessionId}/artifacts`, `/api/v1/artifacts/{artifactId}/content`, `/api/v1/sessions/{sessionId}/file`; schemas `Artifact`, `EventTypesE02`
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, section Installer and uninstaller (AD-28)
- spike — spikes/e02-probe/README.md (MCP server env, PostToolUse fields for the share tool)

## Notes

- Open question: OQ-E02-2 — the user-scope server inside plugin and terminal sessions is proven only in story 7's manual acceptance.
- High risk: beyond the criteria, a reviewer tries a share through a symlinked parent directory and a path with `..` after realpath, and opens an HTML artifact in the browser to confirm no script runs.
