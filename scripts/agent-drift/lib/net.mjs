// Plain HTTPS GETs with a neutral User-Agent and a time limit; nothing about the user is sent.
import https from "node:https";

const LIMIT_MS = 10_000;
const MAX_BYTES = 8 * 1024 * 1024;

export function fetchText(url, limitMs = LIMIT_MS) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { "user-agent": "agent-drift-probe" } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`${url}: HTTP ${res.statusCode}`));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_BYTES) req.destroy(new Error(`${url}: too large`));
        else chunks.push(chunk);
      });
      res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });
    req.setTimeout(limitMs, () => req.destroy(new Error(`${url}: timed out`)));
    req.on("error", reject);
  });
}

/** `{latest, next, ...}` of an npm package's dist-tags. */
export async function distTags(name, get = fetchText) {
  const text = await get(
    `https://registry.npmjs.org/-/package/${name.replace("/", "%2f")}/dist-tags`,
  );
  const tags = JSON.parse(text);
  return Object.fromEntries(Object.entries(tags).filter(([, v]) => typeof v === "string"));
}

export const CHANGELOG_URL =
  "https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md";
