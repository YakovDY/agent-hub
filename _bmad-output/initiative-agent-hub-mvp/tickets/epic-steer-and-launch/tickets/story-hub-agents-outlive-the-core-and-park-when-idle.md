---
id: 3
type: story
title: "Hub agents outlive the core and park when idle"
parent: epic-steer-and-launch
covers: [R4]
after: [2, '1.6', '1.7']
refined: true
hitl: false
risk: high
---

# Hub agents outlive the core and park when idle

## Description

A hub-launched agent keeps working while the core is stopped, killed or restarted, the core reconnects to it and restores its state and pending requests within 5 s, and an idle host stops on its own after the configured time.

It delivers the host-link reconnect (directory watch and rescan), the reconcile step for hosts, pending-request replay, row HL5, the idle stop, the host's signal handling, `AbandonProcessGroup` in the LaunchAgent plist, `agent-hub uninstall --stop-hosts` and the `hosts` retention. It closes R4's "keeps running when the core stops" and INV-6 for hub-launched agents.

## Requirements

1. **The turn finishes without the core** (R4; INV-6, AD-39)
   **Given** a hub-launched sandbox session working on a 20-second task
   **When** the dev core is killed with `kill -9` 3 s into the turn
   **Then** the turn completes and its result is in the transcript, the host and its CLI keep running, and the host keeps any pending permission request open.

2. **Reconnect within 5 s** (R4; AD-44, spine AD-17)
   **Given** that host still running
   **When** the core restarts
   **Then** the reconcile connects to every socket under `hosts/`, the session shows `live`, `holder: host` and its real state within 5 s of `/api/meta` answering, a pending request shows as `waiting`, and the core sent only `hello` to the host (no message, no interrupt, no resume).

3. **Hosts are not in the core's job** (AD-39, AD-47)
   **Given** the core running from the LaunchAgent plist written by the installer (temp `HOME`, `launchctl` stubbed in tests; real in manual acceptance)
   **When** the plist is generated
   **Then** it holds `AbandonProcessGroup: true`, and a host's process group differs from the core's.

4. **Socket loss without host loss** (AD-43 row HL5)
   **Given** a connected host
   **When** the connection drops but the host process is alive
   **Then** only `steer.reason` becomes `host_unreachable` until the core reconnects (retry every 1 s); state and holder do not change.

5. **Stale sockets** (AD-44)
   **Given** a socket file whose host is gone
   **When** the core scans `hosts/`
   **Then** it unlinks the file after two refused connections and no live `agent-hub-host` process for that session, and the session becomes asleep by row HL4.

6. **Idle stop** (AD-39; config `hostIdleStopMin`)
   **Given** `hostIdleStopMin: 1` and an idle hub-launched session
   **When** one minute passes with no turn and no pending request
   **Then** the host exits with `exiting {idle_stop}`, its CLI is gone, the session shows `asleep` with `steer.continue: true`
   **And** a host with a pending permission request or a running turn does not stop, and `hostIdleStopMin: 0` never stops.

7. **Signals** (AD-39)
   **Given** a running host
   **When** it receives SIGTERM, SIGINT or SIGHUP
   **Then** SIGTERM and SIGINT end its input, its CLI is gone within 10 s and the socket is removed; SIGHUP is ignored.

8. **Wake** (spine AD-17)
   **Given** a connected host
   **When** the core runs `reconcile(wake)` through `debug/clock-jump`
   **Then** host states are re-read and clients get `resync` with correct states within 5 s.

9. **Uninstall and live hosts** (AD-47)
   **Given** live hosts and a temp `HOME` install
   **When** `agent-hub uninstall --yes` runs, and again with `--stop-hosts`
   **Then** without `--stop-hosts` the hosts keep running and are printed; with it each gets `stop {interrupt: true}` and SIGTERM after 10 s if still alive.

10. **Retention** (AD-32 extended)
   **Given** `hosts` rows ended more than 90 days ago
   **When** the daily retention runs
   **Then** they are deleted and newer rows stay.

11. **Verification**
    Host tests with the fake CLI cover criteria 6 and 7; host-link tests with fake hosts cover 2, 4 and 5; a sandbox run with the real CLI and a dev core killed with `kill -9` covers 1 and 2; installer tests cover 3 and 9.

## Constraints

- A reconcile never launches, resumes or messages (C10, INV-6).
- The core never kills a host except through `sessions.stop` or uninstall `--stop-hosts` (AD-47).

## Boundaries

- Must not change: launch, message and interrupt behaviour of story 2.
- Must not add: continue from history (story 4).

## References

- parent — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/epic-steer-and-launch.md, section Requirements (R4), Constraints (C1, C10)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/arch-epic-steer-and-launch.md, sections Host lifecycle (AD-39), Reconnect and recovery (AD-44, spine AD-17), Reducer additions (rows HL4, HL5), Install and uninstall additions (AD-47), Data schema and migrations (`hosts`, retention); AD-39, AD-44, AD-47
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-steer-and-launch/arch-epic-steer-and-launch/contract.yaml, `x-session-host-protocol` (`ready.pending`, `exiting`)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md, sections Startup, reconcile and sleep detection, Installer and uninstaller (AD-28)

## Notes

- Assumption: launchd does not kill a detached child in another process group; `AbandonProcessGroup` is belt and braces, proven by the manual `kickstart -k` step in story 7.
- Assumption: hosts idle for 60 min stop by default (arch-epic Assumptions).
- High risk: beyond the criteria, a reviewer stops the real LaunchAgent core with `launchctl kickstart -k` while a sandbox host works and confirms the host survives.
