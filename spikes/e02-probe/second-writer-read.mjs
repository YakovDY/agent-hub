// Spike e follow-up: what the transcript holds after two writers (types and short text only).
// Usage: node second-writer-read.mjs <sessionId>
import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk';

const msgs = await getSessionMessages(process.argv[2]);
const text = (m) => {
  const c = m.message?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => b.text ?? `[${b.type}]`).join(' ');
  return '';
};
for (const m of msgs) console.log(JSON.stringify({ type: m.type, uuid: m.uuid.slice(0, 8), text: text(m).slice(0, 60) }));
