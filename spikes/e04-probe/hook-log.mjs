#!/usr/bin/env node
// E04 spike hook: appends hook METADATA only (no tool input/output) to $E04_HOOK_LOG.
// Installed only through the sandbox's .claude/settings.local.json, never ~/.claude/settings.json.
import { appendFileSync, readFileSync, statSync } from 'node:fs';

const ev = process.argv[2];
let raw = '';
try { raw = readFileSync(0, 'utf8'); } catch {}
let p = {};
try { p = JSON.parse(raw); } catch {}
const size = (f) => { try { return statSync(f).size; } catch { return null; } };
const rec = {
  t: Date.now(), ev, keys: Object.keys(p).sort(), session_id: p.session_id, agent_id: p.agent_id, agent_type: p.agent_type,
  tool_name: p.tool_name, tool_use_id: p.tool_use_id, prompt_id: p.prompt_id, duration_ms: p.duration_ms,
  transcript_path: p.transcript_path, agent_transcript_path: p.agent_transcript_path,
  agentTranscriptSize: p.agent_transcript_path ? size(p.agent_transcript_path) : undefined,
  bg: p.tool_input?.run_in_background, subagent_type: p.tool_input?.subagent_type,
  background_tasks: p.background_tasks, stop_hook_active: p.stop_hook_active, source: p.source, reason: p.reason,
  notification_type: p.notification_type, hook_pid: process.pid, hook_ppid: process.ppid,
};
appendFileSync(process.env.E04_HOOK_LOG || '/dev/null', `${JSON.stringify(rec)}\n`);
process.exit(0);
