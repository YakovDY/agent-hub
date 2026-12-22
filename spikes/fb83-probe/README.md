# FB-83/FB-99 probe: two hubs through a real `tailscale serve` (2026-12-22)

`node --conditions=development spikes/fb83-probe/two-cores.ts` starts two temporary cores on this Mac (own homes and ports, a stub `claude`), pairs them through a real tailnet address and turns the address off again. It never touches the hub on 47800 or its mapping on 47843.

Measured on the joined code (R1 to R3):

- `remote.enable` answers in 0.2 s and takes the first free port (47844 beside the user's 47843); `remote.disable` leaves `tailscale serve status --json` byte for byte as it was.
- Both sides show the same six digits; from the start of the cores to a link that is online: 3.3 s.
- The address turned off: A says `offline` after 30 s (the grace of a short loss). Turned on again with "connect again": online in 0.1 s.
- `machines.remove` on A revokes A's device on B.
- Discovery finds hubs on the same Mac too, and lists the user's Windows PC as a computer without a reachable hub until "Доступ з інших комп'ютерів" is on there.

`browser-look.ts` drives the real pages of two temporary cores in a headless browser (a small CDP client, no dependency; `CHROME` names a headless shell): pairs from the pages, reads a conversation live, gets a permission request, stops the other hub (the card stays, not answerable, badge 0), starts it again (back by itself in about 17 s) and answers. A picture per step goes to `OUT`.

Before the build (same day): Node's global `WebSocket` works through `tailscale serve` on the main thread and in a worker (a refusal arrives as 4401, no `Origin` needed); a frozen peer closes nothing, so the link needs its own ping; a dead core is close 1006 or HTTP 502.

Not provable on this Mac: `tailscale serve` under Windows and WSL.
