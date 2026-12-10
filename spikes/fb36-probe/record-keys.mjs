// FB-36 probe hook: reads a hook payload on stdin and appends ONLY its key structure
// (key names, value types, booleans and numbers) to the file in FB36_OUT. No string content.
import { appendFileSync } from "node:fs";

const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));

function shape(v, depth) {
  if (v === null) return "null";
  if (Array.isArray(v)) return `array(${v.length})`;
  if (typeof v === "object") {
    if (depth >= 3) return "object";
    const o = {};
    for (const k of Object.keys(v)) o[k] = shape(v[k], depth + 1);
    return o;
  }
  if (typeof v === "boolean" || typeof v === "number") return v;
  return typeof v;
}

const out = {
  event: body.hook_event_name,
  tool: body.tool_name ?? null,
  keys: Object.fromEntries(
    Object.keys(body)
      .filter((k) => !["session_id", "transcript_path", "cwd"].includes(k))
      .map((k) => [k, shape(body[k], 0)]),
  ),
};
appendFileSync(process.env.FB36_OUT, `${JSON.stringify(out)}\n`);
