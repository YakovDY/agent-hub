// FB-62 probe helpers. Real claude only inside <repo>/sandbox/fb62-spike, model haiku. Metadata only is printed.
import { query } from '@anthropic-ai/claude-agent-sdk';
import { mkdirSync, writeFileSync, existsSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import zlib from 'node:zlib';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, '..', '..');
export const SB = join(ROOT, 'sandbox', 'fb62-spike');
export const PROJ = join(SB, 'proj'); // the session's cwd
export const UP = join(SB, 'uploads-sim'); // stands in for ~/.agent-hub/uploads (outside cwd)
export const OUT = join(HERE, 'out');
export const CLAUDE = join(homedir(), '.local', 'bin', 'claude');
for (const d of [PROJ, UP, OUT]) mkdirSync(d, { recursive: true });
export const folder = (name) => { const d = join(UP, name); mkdirSync(d, { recursive: true, mode: 0o700 }); return d; };

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
/** PNG w x h. fill 'red' = solid red; 'noise' = random bytes stored uncompressed (incompressible, size ~ w*h*3). */
export function png(w, h, fill = 'red') {
  const row = 1 + w * 3; const raw = Buffer.alloc(row * h);
  if (fill === 'noise') randomBytes(raw.length).copy(raw);
  for (let y = 0; y < h; y++) { raw[y * row] = 0; if (fill === 'red') for (let x = 0; x < w; x++) { raw[y * row + 1 + x * 3] = 255; } }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const z = zlib.deflateSync(raw, { level: fill === 'noise' ? 0 : 6 });
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', z), chunk('IEND', Buffer.alloc(0))]);
}
/** Minimal one-page PDF whose text is `text`. */
export function pdf(text) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>', null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const stream = `BT /F1 18 Tf 10 50 Td (${text}) Tj ET`;
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n'; const off = [];
  objs.forEach((o, i) => { off.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length; out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out);
}

export const t0 = Date.now();
export const ms = () => Date.now() - t0;
export const sleep = (n) => new Promise((r) => setTimeout(r, n));
export function logger(file) {
  const p = join(OUT, file); writeFileSync(p, '');
  return (obj) => { const r = { t_ms: ms(), ...obj }; appendFileSync(p, `${JSON.stringify(r)}\n`); console.log(JSON.stringify(r).slice(0, 700)); return r; };
}

export class Inbox {
  q = []; waiter = null; closed = false;
  push(content) { this.q.push({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }); this.waiter?.(); }
  close() { this.closed = true; this.waiter?.(); }
  async *[Symbol.asyncIterator]() { for (;;) { if (this.q.length) { yield this.q.shift(); continue; } if (this.closed) return; await new Promise((r) => (this.waiter = r)); this.waiter = null; } }
}

/** Starts a session. canUse(toolName, input, opts) decides; default allows and logs. Returns { q, inbox, log, results, turn(content) }. */
export function start({ name, mode = 'default', options = {}, canUse, log }) {
  const inbox = new Inbox();
  const L = log ?? logger(`${name}.jsonl`);
  const results = []; const texts = []; let waiter = null;
  const q = query({
    prompt: inbox,
    options: {
      cwd: PROJ, model: 'haiku', permissionMode: mode, settingSources: [], pathToClaudeCodeExecutable: CLAUDE,
      env: { ...process.env, ANTHROPIC_MODEL: 'haiku', CLAUDECODE: undefined, CLAUDE_CODE_ENTRYPOINT: undefined },
      canUseTool: async (tool, input, o) => {
        L({ ev: 'can_use_tool', tool, input: JSON.stringify(input).slice(0, 200), optionKeys: Object.keys(o).sort(), blockedPath: o.blockedPath, suggestions: o.suggestions, displayName: o.displayName, description: o.description, title: o.title, decisionReason: o.decisionReason, decisionReasonType: o.decisionReasonType, defaultToNo: o.defaultToNo });
        return canUse ? canUse(tool, input, o, L) : { behavior: 'allow', updatedInput: input };
      },
      ...options,
    },
  });
  (async () => {
    for await (const m of q) {
      if (m.type === 'system' && m.subtype === 'init') L({ ev: 'init', permissionMode: m.permissionMode, session_id: m.session_id });
      else if (m.type === 'assistant') { for (const b of m.message.content) { if (b.type === 'text') texts.push(b.text); if (b.type === 'tool_use') L({ ev: 'tool_use', name: b.name, input: JSON.stringify(b.input).slice(0, 160) }); } }
      else if (m.type === 'user' && Array.isArray(m.message?.content)) { for (const b of m.message.content) if (b.type === 'tool_result') L({ ev: 'tool_result', is_error: b.is_error, content: JSON.stringify(b.content).slice(0, 300) }); }
      else if (m.type === 'result') { results.push(m); L({ ev: 'result', subtype: m.subtype, is_error: m.is_error, result: String(m.result ?? '').slice(0, 300), cost: m.total_cost_usd, session_id: m.session_id }); waiter?.(); }
    }
  })().catch((e) => L({ ev: 'loop_error', e: String(e).slice(0, 300) }));
  const turn = async (content) => { const n = results.length; inbox.push(content); while (results.length === n) await new Promise((r) => { waiter = r; setTimeout(r, 1000); }); return results.at(-1); };
  return { q, inbox, log: L, results, texts, turn, end: () => inbox.close() };
}
