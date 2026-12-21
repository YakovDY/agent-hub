# FB-98 probe (D0): running the hub from an assembled folder and switching versions

2026-12-21, macOS arm64, Node 26.13.0, Claude Code 2.1.353.

- `assemble.sh` builds the folder (official Node, compiled packages, `npm ci --omit=dev --omit=optional`). 253 MB on disk, 71 MB as gzip, with the web client's own dependencies (not needed at run time) still in it.
- `live-switch.ts` (real `claude`, haiku, 2 turns; output in `out-live-switch.txt`): the core started through `current` answers in 0.3 to 1.7 s, serves the web client and hosts a real session. While the session was live, `current` moved to another version and the core was started again: it found the host (`host_relinked`), a second message was delivered and answered. The host kept running from `versions/1.0.0`, the new core from `versions/1.0.1`: Node resolves both `execPath` and the main module through the symlink.
- `windows-switch.mjs`: the same question for junctions, `node.exe`'s signature and Smart App Control. **Waits for the user's PC.**
