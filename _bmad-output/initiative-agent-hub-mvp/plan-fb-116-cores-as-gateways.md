---
title: 'FB-116 plan: cores as gateways, and an interface that is not tied to one core'
status: built 2026-12-28, awaiting the user's look
created: '2026-12-28'
backlog: 'docs/backlog.md FB-116; builds on FB-83, FB-99, FB-104'
decides: 'AD-126 to AD-130; amends AD-125'
---

# FB-116: cores as gateways, and an interface that is not tied to one core

**What the user asked.** The page opened from the Mac shows Mac, Windows and WSL; opened from Windows it shows Windows and WSL; opened from WSL only WSL. A core should not care how another one is connected: the Mac linked to Windows alone, and Windows to WSL, must show all three. And the interface should be able to move to the core of another computer; today it is one address of one core.

## 1. Findings

| Question | Answer |
|---|---|
| What stops the Mac from seeing WSL through Windows today? | On purpose, "depth one" (AD-125): `core/src/api/depth.ts` on the sender's side and `provider-remote-core/src/mirror.ts` on the reader's. It prevents circles |
| Why does the page from WSL show only WSL? | Links go one way (AD-120): only the core that added the other one dials. WSL has added nobody |
| Can a core pass another core's API through as it is? | Yes (`spikes/fb116-probe/`): HTTP, a 200 MB upload, the event socket with its close codes, end-to-end sign-in; 0.16 ms per socket round trip on loopback |
| Does the link plugin need changes for it? | Few: it builds every address as `origin + path` (`link.ts`, `bytes.ts`), so a path prefix is enough, plus one header |
| Is one address for all cores possible (Tailscale Services)? | Not for us: hosts of a service must be tagged nodes, which takes them from the user's own identity (our discovery relies on it), and a device key and token belong to one core anyway |

## 2. Two ways to build a gateway

**(a) Pass the data on.** Lift depth one; Windows shows WSL's sessions to the Mac as its own. Then ids nest (`pc:p.wsl.<id>`), a session reached two ways is two sessions, circles must be recognised in the data, every op, file and approval is translated twice, and the state the user gave a session (name, colour, seen) is lost when the way changes.

**(b) Pass the connection on.** Windows only carries requests: `<windows>/api/v1/via/<coreId of WSL>/...`. The Mac has an ordinary link to WSL with its own key; only the road goes through Windows.

**Decision: (b).** It is what the user described: the core does not care how the other one is connected. A core is known by its `coreId`, so changing the road changes nothing in the interface. No circles in the data, because each core still tells only about its own sessions (depth one stays). WSL itself decides about the Mac and can revoke it. The plugin's logic stays as tested.

## 3. Decisions

- **AD-126 Road and computer are two things.** A linked computer is its `coreId`; it has one or more roads: `direct` (an address) or `via` (another linked computer). The link uses the direct road when it answers, else a `via` road, and tries the direct one again on each reconnect. A road never contains the same `coreId` twice and has at most 3 steps.
- **AD-127 The gateway only carries.** `ANY /api/v1/via/:coreId/*` (HTTP and the event socket) goes to a computer this core is linked to, never to a free address. It needs the caller's own token for the gateway in `x-agent-hub-gate`; `authorization` belongs to the far core and is not read, logged or stored. Hop headers, `origin` and forwarded headers are dropped; bodies are streamed, never kept; redirects are not followed. Limits per caller: open requests and sockets. The gateway does see what it carries, as TLS ends there; it already may read and control that computer, or it could not be linked to it.
- **AD-128 One right, `gateway`.** The user of the gateway grants it to a linked hub: it may ask which computers this core is linked to (`GET /api/v1/links`: `coreId`, label, link state; no address) and use the road through it. Asked at pairing and later like `projects` (FB-104). Off for links that exist today.
- **AD-129 Links stay one-way** (AD-120 stands; the user's decision, 2026-12-28). A switch "show this computer there too" was proposed and turned down: two-way links are more trouble than use. Whoever wants every computer opens the Mac's page; when the Mac is off, the Windows page with WSL behind it is enough. So no other computer holds a key of the Mac.
- **AD-130 The interface moves by address, not by a second connection.** The page stays with the core that served it. Every page remembers, on the device, the addresses of the linked computers that have one. A menu "Комп'ютери" opens the same place (session, project) on another core; when the own core does not answer, the page (its shell is cached) offers the others. The first visit pairs the browser with a code that the present core asks for over the link (right `gateway`), so the user presses one button instead of carrying a code.

**Rejected: one page that calls other cores directly** (CORS). It would need the CSP and the origin guard opened for other addresses, one web version working against older and newer cores, and push would still belong to one of them. Moving is needed mostly when the core behind the page is down.

## 4. What the user sees

- **Налаштування → Комп'ютери:** a computer that is reached through another one says "через ПК". Under a linked computer, those known through it can be added with one button; the far computer still asks its user once (six digits, FB-99).
- The right `gateway` of a linked hub: shown in its row, taken back in the row's menu.
- **Menu "Комп'ютери"** in the header (desktop) and in the phone's menu: each computer with its state; a click opens the hub there at the same session.
- **Offline page:** "Mac не відповідає. Відкрити на: ПК, ПК · WSL".

## 5. Stories

| # | Story | Proof |
|---|---|---|
| G1 | The road: right `gateway`, `GET /api/v1/links`, `/api/v1/via/`, feature `core-gateway-1`; access tables | unit: no gate token, no right, unknown core, self, redirect, limits, revoke closes open sockets, nothing of the far token in logs; 200 MB with flat memory |
| G2 | Roads in the machine record (`version: 2`, older cores skip it), choice and fallback in the link, adding a computer found through another one | three real cores A-B-C: A sees and controls C through B; B stops, A says so; a direct road takes over with the same session ids |
| G3 | Dropped (AD-129) | |
| G4 | Settings and menu in the web client, desktop and phone; remembered addresses; the offline page; pairing by one button | render tests, Chrome with two cores: open there, own core killed |
| G5 | Docs, doctor rows, one e2e file with three cores, check list for the PC | `machines-gateway.e2e.test.ts` |

Order: G1, G2, G4, G5. All additive to API v1; an older hub in the chain keeps working as today and only offers no road.

## 6. Limits that stay

- A road through a computer works only while that computer is awake.
- Names, colours, removed and seen marks belong to the core whose page is open (AD-122); they do not travel.
- Push comes from the core where the phone allowed it. A phone that allowed it on two linked cores gets an alert of the second one twice.
- An installed app is bound to one address: another core opens in the browser, or is installed as an app of its own.

## 7. Check list for the user's PC

The Mac and both PC hubs need 0.12.0.

1. On Windows and in WSL run `agent-hub update`, then `agent-hub doctor`.
2. On the Mac: Налаштування → Комп'ютери, in the menu of Windows choose "Попросити дозвіл на шлях" (not there if it was allowed at pairing). On Windows press "Дозволити".
3. On the Mac add WSL from the list of computers known through Windows ("Додати" in its menu). Compare the six digits and allow in WSL. WSL shows "через <Windows>".
4. On the Mac's start page open the menu "Комп'ютери" and choose Windows: its hub opens; press "Спарити" once.
5. Stop the hub on the Mac with its page open: after about 10 seconds the page offers Windows.
6. `agent-hub doctor` on the Mac says the road for each computer.
