// Small pure helpers shared by the guard's modules. `node:*` only.
import { randomBytes } from "node:crypto";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A command id the hub accepts: `cmd_` + a 26-character ULID. */
export function commandId(nowMs = Date.now()) {
  let time = "";
  let t = Math.floor(nowMs);
  for (let i = 0; i < 10; i += 1) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const random = randomBytes(16);
  let tail = "";
  for (let i = 0; i < 16; i += 1) tail += CROCKFORD[random[i] % 32];
  return `cmd_${time}${tail}`;
}

/** "40%" or "0.4" to a fraction in (0, 1]. A bare integer is refused as ambiguous. */
export function parseFraction(text, flag) {
  const value = String(text).trim();
  let fraction = Number.NaN;
  if (/^\d+(\.\d+)?%$/.test(value)) fraction = Number(value.slice(0, -1)) / 100;
  else if (/^0?\.\d+$|^1(\.0+)?$/.test(value)) fraction = Number(value);
  if (!(fraction > 0 && fraction <= 1)) {
    throw new Error(`${flag}: expected a percentage such as 40% (got "${text}")`);
  }
  return fraction;
}

/** "YYYY-MM-DD HH:MM" in local time to epoch ms; a rolled-over date (02-30) is an error. */
export function parseLocalTime(text, flag) {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(String(text).trim());
  if (!match) throw new Error(`${flag}: expected "YYYY-MM-DD HH:MM" local time (got "${text}")`);
  const [y, mo, d, h, mi] = match.slice(1).map(Number);
  const date = new Date(y, mo - 1, d, h, mi, 0, 0);
  if (date.getMonth() !== mo - 1 || date.getDate() !== d || h > 23 || mi > 59) {
    throw new Error(`${flag}: "${text}" is not a real date and time`);
  }
  return date.getTime();
}

const pad = (n) => String(n).padStart(2, "0");

/** Local "YYYY-MM-DD HH:MM" (or with seconds). */
export function formatLocal(ms, seconds = false) {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return "?";
  const d = new Date(ms);
  const base = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return seconds ? `${base}:${pad(d.getSeconds())}` : base;
}

export function formatPercent(fraction) {
  return `${Math.round(fraction * 100)}%`;
}

export function base64url(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

export const MINUTE = 60_000;
