#!/bin/sh
# FB-44 probe: every measured variant, one JSON line each into $OUT (default ./results.jsonl).
# Needs: the hub core on 127.0.0.1:47800, `node --conditions=development spikes/fb44-probe/serve-meadow.ts`
# on 127.0.0.1:47890, Chrome and Safari not running, HubShell.app built (webview-shell/build.sh).
cd "$(dirname "$0")"
OUT=${OUT:-$(pwd)/results.jsonl}
PROF=${PROF:-$(mktemp -d)/chrome-prof}
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
CFLAGS="--user-data-dir=$PROF --no-first-run --no-default-browser-check --window-size=1600,1000"
SHELL_APP=webview-shell/HubShell.app/Contents/MacOS/HubShell
HUB=http://127.0.0.1:47800/
MEADOW="http://127.0.0.1:47890/?n=30"
S=${SETTLE:-30}

m() { python3 measure.py "$@" >> "$OUT"; sleep 3; }

m chrome-tab-blank "$S" "Google Chrome" -- "$CHROME" $CFLAGS about:blank
m chrome-tab-hub "$S" "Google Chrome" -- "$CHROME" $CFLAGS "$HUB"
m chrome-tab-hub-m "$S" "Google Chrome" -- "$CHROME" $CFLAGS "${HUB}m/"
m chrome-tab-meadow30 "$S" "Google Chrome" -- "$CHROME" $CFLAGS "$MEADOW"
m chrome-app-hub "$S" "Google Chrome" -- "$CHROME" $CFLAGS "--app=$HUB"
m chrome-app-meadow30 "$S" "Google Chrome" -- "$CHROME" $CFLAGS "--app=$MEADOW"

m wkwebview-blank "$S" "HubShell|com.apple.WebKit" -- "$SHELL_APP" about:blank 1600 1000
m wkwebview-hub "$S" "HubShell|com.apple.WebKit" -- "$SHELL_APP" "$HUB" 1600 1000
m wkwebview-hub-m "$S" "HubShell|com.apple.WebKit" -- "$SHELL_APP" "${HUB}m/" 420 900
m wkwebview-meadow30 "$S" "HubShell|com.apple.WebKit" -- "$SHELL_APP" "$MEADOW" 1600 1000

# Typical hub size (4 projects, as in FB-32's estimate): n=4 gives 4 colours.
M4="http://127.0.0.1:47890/?n=4"
m chrome-tab-meadow4 "$S" "Google Chrome" -- "$CHROME" $CFLAGS "$M4"
m chrome-app-meadow4 "$S" "Google Chrome" -- "$CHROME" $CFLAGS "--app=$M4"
m wkwebview-meadow4 "$S" "HubShell|com.apple.WebKit" -- "$SHELL_APP" "$M4" 1600 1000

# Safari (must not be running; `open` returns at once, the diff finds Safari's processes).
m safari-hub "$S" "Safari|com.apple.WebKit" -- open -a Safari "$HUB"
m safari-meadow4 "$S" "Safari|com.apple.WebKit" -- open -a Safari "$M4"
