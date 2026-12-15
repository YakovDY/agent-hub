// (4) Read-only: asks each live Swttch backend for `capabilities` (never prints the token). Does NOT call set_model:
// the only live entry is the orchestrator's own PhpStorm session, and a switch would change its model.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
const dir = join(homedir(), '.claude-code-gui', 'cli-registry');
for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
  const e = JSON.parse(readFileSync(join(dir, f), 'utf8'));
  const res = await fetch(`http://127.0.0.1:${e.control.port}/internal/session-control`, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', 'x-ccg-token': e.control.token }, body: JSON.stringify({ sessionId: e.sessionId, action: 'capabilities' }) });
  console.log(f, res.status, JSON.stringify(await res.json()), e.owner.argv1.match(/claude-code-gui\/([\d.]+)\//)?.[1]);
}
