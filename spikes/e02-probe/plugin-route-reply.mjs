// Spike d follow-up: read the last messages of the agent-hub plugin session through the SDK to
// see whether the test message arrived as a user turn and what the agent answered.
// Prints types and the first 80 chars of text only. Usage: node plugin-route-reply.mjs <sessionId>
import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk';

const id = process.argv[2];
const msgs = await getSessionMessages(id, { dir: new URL('../..', import.meta.url).pathname.replace(/\/$/, '') });
const text = (m) => {
  const c = m.message?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => b.text ?? `[${b.type}]`).join(' ');
  return '';
};
for (const m of msgs.slice(-6)) console.log(JSON.stringify({ type: m.type, text: text(m).slice(0, 80) }));
