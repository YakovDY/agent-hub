# Digest Q5: UI client technology and private-access stack (run r1-1)

Accessed 2026-12-01. Primary sources only; anecdotal items labelled.

## Sources

1 | https://www.npmjs.com/package/electron (via `npm view electron version time.modified`) | npm registry | modified 2026-11-30 | accessed 2026-12-01
2 | https://www.npmjs.com/package/@tauri-apps/cli (via `npm view`) + https://api.github.com/repos/tauri-apps/tauri/releases | npm registry / GitHub | modified 2026-11-28 | accessed 2026-12-01
3 | https://v2.tauri.app/start/ | Tauri Contributors | updated 2026-11-05 | accessed 2026-12-01
4 | https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable | MDN | modified 2026-10-06 | accessed 2026-12-01
5 | https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/ | WebKit (Apple) | 2023-02-16 | accessed 2026-12-01
6 | https://webkit.org/blog/16535/meet-declarative-web-push/ | WebKit (Apple), Brady Eidson | 2025-03-27 | accessed 2026-12-01
7 | https://www.rfc-editor.org/rfc/rfc8030.html | IETF RFC 8030 (Standards Track) | 2016-12 | accessed 2026-12-01
8 | https://www.rfc-editor.org/rfc/rfc8291.html | IETF RFC 8291 (Standards Track) | 2017-11 | accessed 2026-12-01
9 | https://www.rfc-editor.org/rfc/rfc8292.html | IETF RFC 8292 (Standards Track) | 2017-11 | accessed 2026-12-01
10 | https://github.com/nesquena/hermes-webui/pull/8101 | GitHub PR (third-party developer; anecdotal) | 2026-10-08, updated 2026-11-18 | accessed 2026-12-01
11 | https://github.com/BlaineHeffron/cadre/pull/9 | GitHub PR (third-party; anecdotal) | 2026-09-28 | accessed 2026-12-01
12 | https://tailscale.com/kb/1065/macos-variants | Tailscale | validated 2026-01-05 | accessed 2026-12-01
13 | https://tailscale.com/kb/1312/serve | Tailscale | validated 2026-01-20 | accessed 2026-12-01
14 | https://tailscale.com/kb/1153/enabling-https | Tailscale | validated 2025-12-10 | accessed 2026-12-01
15 | https://tailscale.com/blog/how-tailscale-works | Tailscale (Avery Pennarun) | 2020-03-20 | accessed 2026-12-01
16 | https://tailscale.com/kb/1232/derp-servers | Tailscale | validated 2026-01-21 | accessed 2026-12-01
17 | https://www.wireguard.com/protocol/ | WireGuard (J. Donenfeld) | undated (c 2015-2022) | accessed 2026-12-01
18 | https://github.com/juanfont/headscale (releases API) + raw docs: docs/about/features.md, docs/about/clients.md, docs/ref/dns.md, docs/usage/connect/apple.md (main branch) | Headscale authors | v0.29.8 released 2026-11-26 | accessed 2026-12-01

## Claims

### Q5a — thin desktop client
- [Q5a] Electron latest on npm is 45.5.0 (registry modified 2026-11-30) — src 1 — high — version — stated
- [Q5a] @tauri-apps/cli latest on npm is 2.13.0 (modified 2026-11-28); GitHub release tauri-v2.13.0 published 2026-11-28; a 3.0.0-alpha.6 pre-release exists (2026-11-06) — src 2 — high — version — stated
- [Q5a] Tauri: "a minimal Tauri app can be less than 600KB in size"; it uses "the web view already available on every user's system" and does not bundle a browser engine — src 3 — medium (vendor claim, no measurement method) — footprint — stated
- [Q5a] Tauri's official app-size page (v2.tauri.app/concept/size, updated 2026-11-30) gives no figures and no Electron comparison — src 3 (sibling page) — high — footprint — stated (absence)
- [Q5a] No official Electron or Tauri memory figures, and no benchmark with numbers, were retrieved this run; any "Electron ~100MB+ bundle" figure is an unverified belief — n/a — low — footprint — not evidenced
- [Q5a] "Chromium browsers support installing PWAs that have a manifest file on all supported desktop operating systems" (so Chrome/Edge on Windows and macOS) — src 4 — high — behavior — stated (Windows/macOS by inference from "all supported desktop OSes")
- [Q5a] Safari supports File > Add to Dock on macOS Sonoma (Safari 17) and later, for any web app with or without a manifest — src 4 — high — behavior — stated
- [Q5a] Firefox does not support installing PWAs from a manifest — src 4 — high — behavior — stated
- [Q5a] Chromium installability needs a manifest with name/short_name, 192px and 512px icons, start_url, display/display_override, prefer_related_applications false/absent; the app must be served over https (or localhost) — stricter than secure context — src 4 — high — config — stated
- [Q5a] A PWA served by the core over a Tailscale `*.ts.net` HTTPS origin would satisfy the HTTPS install requirement on Chromium and Safari — src 4 + 13/14 — medium — config — inferred

### Q5b — iOS Home Screen Web Push and push-service visibility
- [Q5b] Web Push for Home Screen web apps arrived in iOS/iPadOS 16.4; the app must be added to the Home Screen, its manifest display must be standalone or fullscreen, and the permission request must come from direct user interaction — src 5 — high — behavior — stated
- [Q5b] iOS Web Push uses the Apple Push Notification service; servers that restrict egress should allow `*.push.apple.com`; no Apple Developer Program membership needed — src 5 — high — config — stated
- [Q5b] Badging API is supported for Home Screen web apps from 16.4 — src 5 — high — behavior — stated
- [Q5b] Declarative Web Push: push message with top-level `"web_push": 8030` plus a `notification` object (non-empty `title`, `navigate` URL required) is displayed without running a service worker; a service worker is optional (can modify the notification); testable on iOS/iPadOS 18.4 and macOS 15.5 beta per the post — src 6 — high — behavior/version — stated
- [Q5b] Declarative Web Push is backward compatible: non-supporting browsers handle the same message imperatively in JS; removing the service worker registration (e.g. by ITP) does not remove the push subscription; silent pushes remain impossible — src 6 — high — behavior — stated
- [Q5b] Anecdotal: one developer reports on a real iPad (iPadOS version not stated), with the PWA installed from the Home Screen over Tailscale Serve HTTPS (`https://<host>.<tailnet>.ts.net`), a test push arrived with the app closed and tapping it opened the app; PR still open/unmerged, a later comment in the same PR contradicts ("Not yet shown: receipt on an installed iOS ... PWA") — src 10 — low — behavior — stated by third party, unreconciled
- [Q5b] Anecdotal: another project recommends Tailscale Serve `*.ts.net` as the trusted-HTTPS origin for phone push but explicitly lists APNs/iOS Home Screen behaviour as untested — src 11 — low — behavior — stated
- [Q5b] Inference: since Tailscale Serve certs are public Let's Encrypt certs (src 14), iOS should treat `*.ts.net` as a normal trusted HTTPS origin; delivery to the phone travels via APNs, not the tailnet — src 5+14 — medium — behavior — inferred, not device-verified
- [Q5b] RFC 8291 provides "confidentiality and integrity for messages sent from an application server to a user agent" (ECDH P-256, 16-octet auth secret, aes128gcm per RFC 8188); designed so messages "can be secured against inspection, modification, and forgery by a push service" — src 8 — high — security — stated
- [Q5b] RFC 8291: "The timing and length of communication cannot be hidden from the push service"; length leaks unless padding is used; no HTTP header fields are protected by the content encoding — src 8 — high — security — stated
- [Q5b] RFC 8030: TLS "does not protect content from the push service" (hence end-to-end encryption is required); push message confidentiality does not hide who communicates and when; traffic analysis can correlate subscriptions; the Topic header "is neither encrypted nor authenticated" and may aid traffic analysis; TTL (seconds retained) and Urgency are sent in clear to the push service — src 7 — high — security — stated
- [Q5b] So the push service (APNs for iOS/Safari, FCM for Chrome, etc.) sees: the push resource/endpoint (subscription), sender server, timing, message size, TTL, Urgency, Topic, and VAPID headers — but not the decrypted payload — src 7/8/9 — high — security — partly inferred from header design
- [Q5b] RFC 8292 VAPID: the application server's P-256 public key ("k") is a stable identifier of the server; JWT carries aud (push service origin), exp (≤24h), optional sub contact URI (mailto: or https:) — all visible to the push service; push service MUST NOT forward JWT/key to the user agent — src 9 — high — security — stated (exposure of header to push service is inferred)
- [Q5b] Design implication (inferred): to keep session content off APNs, send content-free pings ("something needs attention") and fetch details over the tailnet; even encrypted payloads leak size/timing — src 7/8 — medium — security — inferred

### Q5c — Tailscale on macOS, certs, trust model, WireGuard, Headscale
- [Q5c] macOS variants: App Store (sandboxed), Standalone (Developer ID, Sparkle auto-update), open-source `tailscaled` (no GUI, CLI only, no auto-update); only `tailscaled` runs before login ("Run before login": App Store "no; sandboxed", Standalone "no", tailscaled "yes") — src 12 — high — behavior — stated
- [Q5c] Tailscale recommends `tailscaled` on macOS only "for unattended installs managed by experienced macOS system administrators" — src 12 — high — config — stated
- [Q5c] CLI is available in all three macOS variants; Tailscale SSH server not in App Store variant; Funnel "no" for App Store and Standalone, "yes" for tailscaled (irrelevant: Funnel is forbidden by policy) — src 12 — high — behavior — stated
- [Q5c] Serve shares a local service only "within your tailnet"; Funnel is the public variant; the last command on a port decides serve vs funnel; Serve adds Tailscale identity headers to proxied requests — src 13 — high — behavior/security — stated
- [Q5c] Serve requires HTTPS enabled in the tailnet to auto-provision TLS certs; forwarding a port needs no root; serving files/directories on macOS works only in the open-source variant (sandbox) — src 13 — high — config — stated
- [Q5c] `tailscale serve --bg` persistence across reboots is not covered on the Serve KB page — src 13 — high — config — stated (absence)
- [Q5c] `tailscale cert` gets a Let's Encrypt cert via DNS-01 (Tailscale writes the `*.ts.net` TXT record); private keys are generated and kept locally, "Tailscale never sees them" — src 14 — high — security — stated
- [Q5c] All public certs go to Certificate Transparency logs, including device FQDNs (machine name + tailnet name); "Do not enable the HTTPS feature if any of your machine names contain sensitive information"; only devices that request certs appear — src 14 — high — security — stated
- [Q5c] Files from `tailscale cert` must be renewed by the user (90-day LE certs); avoid frequent requests (LE rate limits) — src 14 — high — config — stated
- [Q5c] Coordination server is "a shared drop box for public keys" plus each node's endpoint/domain info, and stores the ACL policy; it is not in the data path; private keys "never, ever" leave the node — src 15 (2020, conceptual) — medium-high — security — stated
- [Q5c] DERP servers "blindly forward already-encrypted traffic"; "impossible for a DERP server to decrypt your traffic"; the KB does not state what metadata DERP sees — src 16 — high — security — stated
- [Q5c] WireGuard: "the server does not even respond at all to an unauthorized client; it is silent and invisible"; under load it may answer a valid first message with a cookie reply (IP-ownership proof, 2-minute cookies) — src 17 — high — security — stated
- [Q5c] Inference: a self-hosted WireGuard UDP port is internet-reachable but gives no response to unauthenticated probes, unlike a TCP/HTTP listener; whether that counts as a "public port" under the project policy is a policy call, not a fact — src 17 — medium — security — inferred
- [Q5c] Headscale latest release v0.29.8 (2026-11-26); scope is a single tailnet for personal/small-org use — src 18 — high — version — stated
- [Q5c] Official Tailscale clients on iOS ("Use custom coordination server"), macOS (`tailscale login --login-server <url>` or GUI "Custom Login Server"), Windows, Android, tvOS work with Headscale; Headscale aims to support the last 10 Tailscale client releases — src 18 — high — behavior — stated
- [Q5c] Headscale features: MagicDNS, Taildrop, Taildrive, ACLs/grants, embedded DERP, peer relays, Tailscale SSH, Serve — supported; Funnel and network flow logs — not supported; OIDC groups not usable in ACLs — src 18 — high — behavior — stated
- [Q5c] Headscale node certs (`tailscale cert`, required for `tailscale serve` with HTTPS) need `dns.certificates.enabled` plus an ACME DNS-01 provider you configure (e.g. acme-dns, your own domain) — i.e. no free `*.ts.net` names; certs would be public CA certs for your own domain and so (inferred) also land in CT logs — src 18 — high (stated) / medium (CT inference) — config — stated + inferred

## Not documented / not found
- Electron and Tauri memory/bundle figures from official docs or a numeric benchmark: searched Tauri start and concept/size pages; no Electron docs or benchmark fetched within budget. Not evidenced.
- Desktop PWA notifications (Chrome/Edge on Windows/macOS, Safari Add-to-Dock apps): not retrieved this run.
- Changes to iOS Web Push in iOS 26 (or Safari 26): not searched within budget; the only iOS 18 change evidenced is Declarative Web Push (18.4).
- Whether Declarative Web Push shipped in a final macOS release: src 6 only mentions macOS 15.5 beta.
- First-party (Apple/Tailscale) evidence of Web Push from a `*.ts.net` origin: none found; only anecdotal GitHub PRs (src 10, 11), one claiming success on iPad with an internal contradiction, one untested.
- Precise metadata visible to DERP relays (IPs, timing, node keys): not stated in src 16.
- Current Tailscale privacy/security page on coordination-server data retention: not fetched (src 15 is a 2020 blog).
- `tailscale serve --bg` persistence and App Store/Standalone variants' behaviour for `tailscale cert` file paths: not documented on src 12/13/14.
- "Silence is a virtue" wording on wireguard.com: not found on the protocol page; equivalent statement found in DoS Mitigation section.

## Leads
- tailscale.com/kb/1080/cli (serve reference, `--bg`) and tailscale.com/security / privacy policy for coordination-server data.
- webkit.org Safari 26 / iOS 26 release notes for Web Push and Web App changes; MDN Notification/Push browser-compat data for iOS (notificationclick, actions).
- Electron docs on performance; Tauri vs Electron benchmark repos with numbers (treat as anecdotal).
- Spike: install hub PWA from `https://<mac>.<tailnet>.ts.net` on the iPhone, subscribe, send a content-free push; verify receipt and tap-to-open.
- Headscale + own domain: check acme-dns setup cost vs Tailscale SaaS `*.ts.net` (CT log exposure of machine names in both cases).
- Tailscale Standalone vs tailscaled for a headless hub that must survive reboot without login.
