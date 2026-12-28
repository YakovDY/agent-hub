# FB-116 probe: one core carrying another core's API (2026-12-28)

`node --expose-gc relay.mjs` on Node 26.13.0, loopback, everything in one process: a target with its own token check, a relay under `/api/v1/via/<core>/`, a client. Output: `out.txt`.

- The relay checks its own token in a separate header and passes `authorization` on untouched: a request without the far token is refused by the target, not by the relay.
- `host`, `origin` and the gate header do not reach the target as the client sent them.
- A 200 MB upload arrives byte for byte in 0.36 s; memory of the whole process grew by at most 108 MB.
- Node's own `WebSocket` takes `headers` as an option, so the gate header works for the event socket. Close code and reason (4403) come through; 0.16 ms median for a 2 KB echo.
- Without the gate header the socket is refused (1006); with the target gone the relay answers 502.

Not tried: `tailscale serve` between the client and the relay, and a real core on either side.
