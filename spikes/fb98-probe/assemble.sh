#!/bin/sh
# FB-98 D0 probe: assemble a runnable folder as the bundle will look, from a built checkout.
# Usage: sh spikes/fb98-probe/assemble.sh <checkout> <install dir> <version>
set -eu
SRC=$1; ROOT=$2; V=$3; OUT="$ROOT/versions/$V"
mkdir -p "$OUT/node/bin"
cp "$(node -p process.execPath)" "$OUT/node/bin/node"
cp "$SRC/package.json" "$SRC/package-lock.json" "$OUT/"
for p in platform contract core cli provider-claude session-host mcp-share hook-shim web; do
  mkdir -p "$OUT/packages/$p"; cp "$SRC/packages/$p/package.json" "$OUT/packages/$p/"
  [ -d "$SRC/packages/$p/dist" ] && cp -R "$SRC/packages/$p/dist" "$OUT/packages/$p/dist"
done
mkdir -p "$OUT/e2e" "$OUT/examples/provider-reference"
cp "$SRC/e2e/package.json" "$OUT/e2e/"; cp "$SRC/examples/provider-reference/package.json" "$OUT/examples/provider-reference/"
cp -R "$SRC/packages/cli/bin" "$OUT/packages/cli/"; cp -R "$SRC/packages/core/migrations" "$SRC/packages/core/fixtures" "$OUT/packages/core/"
cp "$SRC"/packages/hook-shim/agent-hub-hook* "$SRC/packages/hook-shim/events.json" "$OUT/packages/hook-shim/"
mkdir -p "$OUT/packages/provider-claude/src"; cp "$SRC/packages/provider-claude/src/supported-versions.json" "$OUT/packages/provider-claude/src/"
(cd "$OUT" && npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund >/dev/null 2>&1)
rm -rf "$OUT/e2e" "$OUT/examples"
find "$OUT/packages" "$OUT/node_modules" \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -name '*.tsbuildinfo' \) -type f -delete
ln -sfn "versions/$V" "$ROOT/current.new" && mv -fh "$ROOT/current.new" "$ROOT/current"
du -sh "$OUT" "$OUT/node" "$OUT/node_modules" "$OUT/packages"
