/**
 * The bytes of manifest.json. Fixed form that the installer scripts rely on (they read it with
 * sed, no jq): one key per line, and each entry of `files` on ONE line, compact, with its keys in
 * the order platform, name, size, sha256:
 *   {"platform":"linux-x64","name":"agent-hub-1.0.0-linux-x64.tar.gz","size":123,"sha256":"..."}
 */
export function manifestText(manifest) {
  const { files, ...rest } = manifest;
  const lines = Object.entries(rest).map(
    ([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`,
  );
  const entries = files.map(
    (f) =>
      `    ${JSON.stringify({ platform: f.platform, name: f.name, size: f.size, sha256: f.sha256 })}`,
  );
  return `{\n${lines.join("\n")}\n  "files": [\n${entries.join(",\n")}\n  ]\n}\n`;
}
