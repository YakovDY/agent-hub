#!/usr/bin/env node
// npm run release:keys: makes the two release signing keys once and writes the public halves into the source.
import { makeKeys, releaseHome } from "./lib/keys.mjs";

try {
  const publics = makeKeys();
  console.log(
    `Private keys: ${releaseHome()} (folder 0700, files 0600). Back them up off this Mac.`,
  );
  console.log("Public keys, written into packages/platform/src/release-keys.ts:");
  for (const key of publics) console.log(`  ${key}`);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
