---
type: epic
title: "Remote interfaces & mobile app"
parent: initiative-agent-hub-mvp
covers: [R6]
sources:
  - _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
  - docs/decisions.md
companions:
  - _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md
  - _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/contract.yaml
after: []
refined: true
risk: high
---

# Remote interfaces & mobile app

## Description

E06, the last epic: the hub's interface on another device (e.g. a Windows PC) and on the user's Android phone as an installable web app, both clients of the Mac's core over the private Tailscale tunnel (INV-3). Remote interfaces watch, answer agents and grant permissions. Scope comes from the [PRD epic map](../../prd-agent-hub-mvp/prd-agent-hub-mvp.md#e06--remote-interfaces--mobile-app) and the [architecture spine](../../arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md#capability-map) (AD-12, 13, 19, 21); the [E06 arch-epic](arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md) and its [contract](arch-epic-remote-interfaces-and-mobile-app/contract.yaml) settle the spine's deferred push-path and tunnel-setup rows from the [e06-probe spike](../../../../spikes/e06-probe/README.md) and bind every story.

## Outcome

Away from the desk the user keeps control of running agents and is alerted when one needs attention (moves OKR-1 and OKR-2 away from the desk).

## Requirements

- R1 (parent R6; PRD E06 saved notes; AD-12, AD-13, AD-21): Remote desktop interface — the hub's interface opens in a browser on another device (e.g. a Windows PC) through the private tunnel's HTTPS name, after that device is paired by key from an already-paired interface, and can do everything the Mac interface does (watch, message, interrupt, answer, approve, launch); the core still listens on 127.0.0.1 only. Met when a second browser reaching the core only through a TLS-terminating local proxy pairs, sees the roster and approves a permission, and with the user's tunnel the same works from the other device.
- R2 (parent R6; PRD E06 done-when; AD-21; UQ-2): Phone app — on the Android phone the hub installs from Chrome as a separate Home Screen app with its own phone layout: all sessions with status and attention, a session's conversation, answering a question, approving or denying a permission, sending a message and interrupting. Met when the phone layout passes these actions in a phone viewport and the user installs it on the phone and approves a permission over mobile data.
- R3 (parent R6; AD-19; UQ-7; E03 OQ-E03-2): Content-free phone alerts — a paired device that turned alerts on gets a Web Push when an agent starts waiting for the user, also while the app is closed; the payload holds only an opaque id and a generic title, is encrypted end to end, and opening it fetches the request from the core over the tunnel; a resolved request's alert is cleared by any open page of the app, and an alert tapped after the request was answered says so (no push is sent on resolve: Chrome shows every push). Met when a push captured at the push-service boundary holds no session content, decrypts to the id and title only, and on the phone an alert arrives with the app closed.
- R4 (parent R6; INV-3; AD-12, AD-13): Remote access stays private — reachable from other devices only through the tailnet with `tailscale serve`, never Funnel or a public port; every remote request needs a paired-device token; requests for host names the user did not configure are refused; revoking a device (e.g. a lost phone) from any paired interface closes its sessions and stops its alerts at once. Met when an unpaired request and one with an unknown Host are refused, and a revoked phone loses its live stream and push within 5 s.
- R5 (decisions.md 2026-12-01 stale-link rule; AD-11): Unreliable links — over a mobile link that drops or a Mac that sleeps, the remote interface shows the hub as unreachable or stale rather than old statuses as live, reconnects and resumes on its own, and a repeated tap on approve or answer never acts twice. Met when a dropped link shows stale within 70 s and recovers, and a replayed approve command is accepted once.
- R6 (spine deferred tunnel setup; E01 AD-35 doctor): Tunnel setup and checks — the hub tells the user how to set up the tunnel and checks it: doctor reports whether `tailscale serve` proxies the tailnet HTTPS name to the interface port, that Funnel is off and the core binds loopback; the hub never turns on Funnel or opens a port itself. Met when doctor passes on the user's setup and reports Funnel on, a missing serve mapping or a non-loopback bind as failures.
- R7 (OKR-1, OKR-2; AD-22): Away-from-desk measures — answers, approvals and messages given from a remote device or the phone count toward OKR-1 as in-hub actions and record the device kind; the weekly read shows OKR-2 wait time split by desk and remote. Met when the weekly read after a scripted run shows a phone approval counted and the split wait times.

## Constraints

- C1 (INV-3; spine AD-13; AGENTS.md policy): The core binds 127.0.0.1 only; remote access only through `tailscale serve` on the tailnet (or another key-authenticated private tunnel meeting AD-13), never Funnel, a public port, a third-party relay or Anthropic Remote Control.
- C2 (spine AD-12): Every remote device pairs by key from an already-paired interface or `agent-hub pair`; no tunnel identity header replaces the device token; loopback gets no exemption.
- C3 (spine AD-19, AD-18): A push payload holds an opaque id and a generic title only; push subscriptions are stored per device and deleted on revoke; no session content in the store, logs or push.
- C4 (spine AD-21, AD-11): One web client for every device; the phone layout is another entry point of the same app on API v1, which grows only additively.
- C5 (spine AD-20, INV-4): Every remote read stays scoped to one session; no command crosses sessions.
- C6 (E01 AD-24…AD-36, E02 AD-37…AD-49, E03 AD-50…AD-60, E04 AD-61…AD-70 and their contracts): bind E06, which extends them additively; parent C1–C7 bind.
- C7 (E06 arch-epic AD-71…, contract.yaml): the remote origin, pairing, push and phone layout rules bind every story.

## Done when

- From the phone, outside the home network (mobile data), the user sees all sessions and approves a permission (PRD E06).
- The interface API is reachable only through the tailnet with `tailscale serve`, never Funnel or a public port, and every remote device is paired by key (AD-12, AD-13); doctor passes on the user's setup.
- Phone alerts carry no session content (AD-19): a scripted check decrypts a captured push and finds only the id and generic title; on the phone an alert arrives while the app is closed.
- A revoked device loses access and alerts at once.
- The checks above that need no tunnel pass as a scripted end-to-end run on this Mac (a local TLS proxy stands in for `tailscale serve`, a fake push service for FCM), and the user's one-time manual acceptance on the phone and the other device through the real tailnet passes.

## Boundaries

- Belongs to E01: API v1, device pairing, the host guard and the web client; E06 adds the remote origin, the phone layout and PWA install on that origin.
- Belongs to E03: attention requests, approval commands and the in-page desktop notifications; E06 adds Web Push.
- Belongs to the user: installing Tailscale on the Mac, phone and PC, choosing the machine name, turning on HTTPS for the tailnet and running `tailscale serve` (the hub prints the command, never runs Funnel).
- Out: a native mobile app (UQ-2); iPhone support (UQ-2: Android); any third-party relay of session content, Anthropic Remote Control included; Tailscale Funnel or any public port; a self-hosted WireGuard or Headscale setup (UQ-1 chose Tailscale; AD-13 keeps the core tunnel-neutral).
- Out: translating the interface (FB-1 is its own sweep story); the phone layout uses the same strings as the desktop.

## References

- parent — _bmad-output/initiative-agent-hub-mvp/initiative-agent-hub-mvp.md, section Requirements (R6)
- prd — _bmad-output/initiative-agent-hub-mvp/prd-agent-hub-mvp/prd-agent-hub-mvp.md, sections Epic map (E06 — Remote interfaces & mobile app, incl. Saved for this epic), OKRs (OKR-1, OKR-2), Invariants (INV-3)
- architecture — _bmad-output/initiative-agent-hub-mvp/arch-spine-agent-hub-mvp/arch-spine-agent-hub-mvp.md, sections Capability map (E06 row: AD-12, 13, 19, 21), Explicitly deferred decisions (push path, tunnel setup), Open questions (UQ-1, UQ-2, UQ-7)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-session-roster/arch-epic-session-roster/arch-epic-session-roster.md (pairing, host guard, doctor)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-attention-and-approvals/arch-epic-attention-and-approvals/arch-epic-attention-and-approvals.md (AD-57 desktop notifications)
- architecture — _bmad-output/initiative-agent-hub-mvp/tickets/epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app/arch-epic-remote-interfaces-and-mobile-app.md (AD-71…), contract.yaml (API v1 E06 additions)
- spike — spikes/e06-probe/README.md (remote origin, PWA, Web Push, what still needs the user's Tailscale install)
- research — _bmad-output/research-agent-hub-architecture-facts/research-agent-hub-architecture-facts.md, section Q5 (PWA, Web Push, Tailscale)
- backlog — docs/backlog.md (FB-1 Ukrainian interface, FB-3/FB-4 conversation rendering shared by the phone layout)

## Notes

- Waits on epic-session-roster because: it needs the web client, API v1, the host guard and device pairing.
- Waits on epic-steer-and-launch because: remote interfaces answer agents through E02's conversation, messaging and artifact views.
- Waits on epic-attention-and-approvals because: approving from the phone uses E03's attention requests and approval commands.
- Decision: 2026-12-01 — Tailscale with `tailscale serve` and a neutral machine name, never Funnel (UQ-1); Android phone with the PWA installed from Chrome (UQ-2); content-free Web Push through Google's service accepted (UQ-7).
- Decision: 2026-12-02 — refined headless from the parent R6, the PRD E06 section and its saved notes, INV-3, spine AD-12/13/19/21 and the UQ answers; personal stakes, so no prd-epic and no ux-epic: the phone layout reuses the E01–E03 panels in one column.
- Decision: 2026-12-02 — the PRD's "static IP" note is superseded by UQ-1 (Tailscale needs no inbound port); AGENTS.md still allows self-hosted WireGuard, which AD-13 keeps possible without core changes, but E06 builds and checks only the Tailscale setup.
- Decision: 2026-12-02 — stories adopt the arch-epic's suggested slicing S1–S4 verbatim (headless); 1 → 2 → 3 → 4 form one serial lane (host guard, client entry and service worker are shared). The initiative's E06 `after` gains E04 so the E06 gate runs on the full e2e suite. Each story adds its own `NNNN-e06-*.sql` migration, numbered at merge.
- Decision: 2026-12-02 — `plan_checkpoint` on story 1 (first change that lets anything other than loopback reach the core: host guard and forwarded host) and story 3 (new dependency, the hub's VAPID private key, first data sent off the Mac); story 4 is `hitl`: it is the first and only story that needs the user to install Tailscale and act on the phone and the other device. Stories 1–3 build and pass their checks with a local TLS proxy and a fake push service, so the user's install is needed only before story 4.
- Decision: 2026-12-02 — the spike's open fact U2 (does `tailscale serve` keep `Host`) is designed for both answers (AD-71) instead of blocking story 1 on the user's install.
- Decision: 2026-12-03 — architecture review (headless): host-guard order fixed so a forwarded host is evaluated before the loopback match, `Origin` checked on every request, pairing codes bound to their target origin, push endpoints limited to the browser push services, `no-store` on the API and the artifact sandbox CSP kept; R3 reworded (no push on resolve). Details in the arch-epic's Review notes.
- Decision: 2026-12-03 — story 1 split (user-approved with the plan): story 1 keeps its id, retitled "Remote origin, guard, pairing and headers" (requirements 1–6, covers R1/R4; `remote set-origin` stays here because requirement 1 tests it), and new story 5 "Tunnel setup and doctor" (old requirement 7, covers R6, after 1) builds `remote setup` and doctor's `remote` section. Story 2 still follows story 1; story 4 now also waits on 5. Reason: the plan was oversized and doctor has no code dependency on the guard beyond the `remoteOrigin` config key. Also decided: `trustForwardedHost` defaults to true until story 4 observes U2; `set-origin` takes effect on the next core restart.
- Decision: 2026-12-06 — story 4's manual acceptance passed (user). Doctor passes on the real setup (Tailscale 1.106.4 Standalone, neutral machine name, HTTPS on, `funnel` node attribute removed from the tailnet policy); the phone paired by QR, installed the `/m/` app, saw all sessions and approved a sandbox permission over mobile data; an alert arrived with the app closed and opened the request; the Windows PC paired and approved with no CSP violation; revoking the phone stopped its access and alerts. U1–U6 are recorded in `spikes/e06-probe/README.md`: Serve keeps `Host`, so the user's config has `trustForwardedHost: false`. Phone approvals made after the 6.4 deploy are recorded with `device_kind phone`; the Windows approval came before the deploy and carries no kind (step 8 of `run-e06.ts` covers `remote`). Feedback from the acceptance: FB-19 (one "Pair another device" button).
- Assumption: the Windows PC uses a Chromium browser (Chrome or Edge) and joins the same tailnet; Firefox works as a tab but installs no PWA.
- Assumption: Web Push on Android Chrome goes through Google's push service (FCM) under VAPID; the hub holds its own VAPID keys and sends straight to the browser's endpoint, no third-party push SaaS.
- Open question: OQ-E06-1 — neutral machine name: the `*.ts.net` name appears in public certificate logs; which name? Recommendation: a neutral name such as `desk` (no person, client or project names), set before the first `tailscale serve`.
- Open question: OQ-E06-2 — Mac Tailscale variant: Standalone/App Store app (runs after login) or open-source `tailscaled` (before login)? Recommendation: the Standalone app; the core is a LaunchAgent that runs after login anyway.
- Open question: OQ-E06-3 — Mac alerts with every hub window closed (E03 OQ-E03-2 revisited): subscribe the Mac's Chrome PWA to Web Push too? Recommendation: yes, the same per-device opt-in as the phone.
