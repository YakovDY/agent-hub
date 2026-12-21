/** Release signing keys: two Ed25519 pairs, the private halves in a folder only the user can read. */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const KEY_FILES = ["key1.pem", "key2.pem"];
export const DEFAULT_KEYS_TS = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../packages/platform/src/release-keys.ts",
);

export const releaseHome = (env = process.env) =>
  env.AGENT_HUB_RELEASE_HOME || join(homedir(), ".agent-hub-release");

export const publicRaw = (privateKey) =>
  createPublicKey(privateKey)
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("base64");

/** Puts the public halves between the markers of `release-keys.ts`. */
export function writePublicKeys(keysFile, publics) {
  const source = readFileSync(keysFile, "utf8");
  if (!/\/\/ release-keys:begin\n[\s\S]*?\/\/ release-keys:end/.test(source)) {
    throw new Error(`${keysFile} has no release-keys markers`);
  }
  const list = `[\n${publics.map((k) => `  "${k}",`).join("\n")}\n]`;
  const next = source.replace(
    /(\/\/ release-keys:begin\n)[\s\S]*?(\/\/ release-keys:end)/,
    `$1export const RELEASE_PUBLIC_KEYS: readonly string[] = ${list};\n$2`,
  );
  writeFileSync(keysFile, next);
}

/** Makes both pairs (refuses when any key file exists) and returns the public halves. */
export function makeKeys({ home = releaseHome(), keysFile = DEFAULT_KEYS_TS } = {}) {
  const source = readFileSync(keysFile, "utf8");
  if (!/\/\/ release-keys:begin\n[\s\S]*?\/\/ release-keys:end/.test(source)) {
    throw new Error(`${keysFile} has no release-keys markers`);
  }
  accessSync(keysFile, constants.W_OK);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  for (const file of KEY_FILES) {
    if (existsSync(join(home, file)))
      throw new Error(`${join(home, file)} exists; keys are never overwritten`);
  }
  const publics = [];
  for (const file of KEY_FILES) {
    const { privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(join(home, file), privateKey.export({ format: "pem", type: "pkcs8" }), {
      mode: 0o600,
      flag: "wx",
    });
    publics.push(publicRaw(privateKey));
  }
  writePublicKeys(keysFile, publics);
  return publics;
}

/** The first key signs. Null when there is none. */
export function loadSigningKey(home = releaseHome()) {
  const path = join(home, KEY_FILES[0]);
  return existsSync(path) ? createPrivateKey(readFileSync(path)) : null;
}

export const signBytes = (bytes, privateKey) => sign(null, bytes, privateKey).toString("base64");
