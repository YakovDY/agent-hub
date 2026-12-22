#!/bin/sh
# agent-hub installer for macOS (Apple silicon), Linux (x64, arm64) and WSL.
#   curl -fsSL https://github.com/YakovDY/agent-hub/releases/latest/download/install.sh | sh
#   sh install.sh [--version x.y.z] [--from <folder>] [--yes] [--no-open] [--help]
# Gets manifest.json and the archive for this platform, checks size and SHA-256, unpacks into
# <install root>/versions/<version> and runs that version's `agent-hub setup`, which does the rest.
# Everything is inside main(), called on the last line: a cut download runs nothing.

main() {
  set -eu
  REPO=${AGENT_HUB_REPO:-YakovDY/agent-hub}
  ROOT=${AGENT_HUB_INSTALL_ROOT:-$HOME/.local/share/agent-hub}
  VERSION_WANTED=""
  FROM=""
  PASS=""
  WORK=""
  MADE_ROOT=""
  YES=""

  while [ $# -gt 0 ]; do
    case $1 in
      --version) [ $# -ge 2 ] || die "--version needs a value"; VERSION_WANTED=${2#v}; shift ;;
      --from) [ $# -ge 2 ] || die "--from needs a folder"; FROM=$2; shift ;;
      --yes) YES=1; PASS="$PASS --yes" ;;
      --no-open) PASS="$PASS --no-open" ;;
      -h | --help) usage; return 0 ;;
      *) usage >&2; die "unknown option: $1" ;;
    esac
    shift
  done

  trap cleanup EXIT
  trap 'exit 1' INT TERM HUP

  platform_name
  [ -z "$FROM" ] || [ -d "$FROM" ] || die "--from: $FROM is not a folder"

  # A fresh root is removed again if the install fails before anything is kept.
  [ -d "$ROOT" ] || MADE_ROOT=1
  mkdir -p "$ROOT/versions"
  WORK=$(mktemp -d "$ROOT/versions/.install.XXXXXX")

  say "Getting the manifest"
  fetch manifest.json "$WORK/manifest.json"
  read_manifest "$WORK/manifest.json"
  say "agent-hub $VERSION for $PLATFORM"
  if grep -q '"unsigned": *true' "$WORK/manifest.json"; then
    say "Note: this build is unsigned (a test build)."
  fi

  TARGET=$ROOT/versions/$VERSION
  if [ -d "$TARGET" ] && version_ok "$TARGET"; then
    say "Version $VERSION is already unpacked; reusing it."
  else
    if [ -e "$TARGET" ]; then replace_half "$TARGET"; fi
    say "Getting $NAME"
    fetch "$NAME" "$WORK/$NAME"
    check_file "$WORK/$NAME"
    mkdir "$WORK/unpack"
    tar -xzf "$WORK/$NAME" -C "$WORK/unpack" || die "the archive cannot be unpacked; nothing was installed"
    [ -f "$WORK/unpack/$VERSION/bundle.json" ] || die "the archive has no $VERSION/ folder; nothing was installed"
    check_node "$WORK/unpack/$VERSION/node/bin/node"
    mv "$WORK/unpack/$VERSION" "$TARGET"
  fi
  MADE_ROOT=""
  check_node "$TARGET/node/bin/node"
  # The package the release leaves out, when it lies beside the release; setup checks its hash.
  if [ -n "$FROM" ]; then
    for file in "$FROM"/claude-agent-sdk-[0-9]*.tgz; do
      [ -f "$file" ] || continue
      mkdir -p "$ROOT/npm"
      cp "$file" "$ROOT/npm/"
    done
  fi

  NODE=$TARGET/node/bin/node
  CLI=$TARGET/node_modules/@agent-hub/cli/bin/agent-hub.mjs
  [ -x "$NODE" ] && [ -f "$CLI" ] || die "$TARGET is incomplete; remove it and run this again"

  # A pipe (`curl ... | sh`) is not a terminal: use the real one when there is one.
  if [ -t 0 ]; then
    TTY_IN=""
  elif ( : </dev/tty ) 2>/dev/null; then
    TTY_IN=/dev/tty
  elif [ -n "$YES" ]; then
    TTY_IN=/dev/null
  else
    cleanup
    die "no terminal to ask questions in. Run this from a terminal (download install.sh first, then: sh install.sh), or add --yes"
  fi

  cleanup
  trap - EXIT
  say "Running setup"
  # shellcheck disable=SC2086  # PASS holds only the fixed flags above
  if [ -n "$TTY_IN" ]; then
    exec "$NODE" "$CLI" setup $PASS <"$TTY_IN"
  fi
  # shellcheck disable=SC2086  # as above
  exec "$NODE" "$CLI" setup $PASS
}

say() { printf '%s\n' "$*"; }
die() { printf 'agent-hub install: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'USAGE'
Usage: install.sh [--version x.y.z] [--from <folder>] [--yes] [--no-open] [--help]

  --version x.y.z  install this release instead of the latest
  --from <folder>  use manifest.json and the archive from this folder. One package
                   (the Agent SDK) still comes from npm, unless its .tgz is in the folder
  --yes            do not ask; apply the plan
  --no-open        do not open the browser
  --help           this text

Supported: macOS on Apple silicon, Linux x64 and arm64, WSL (Windows x64 has install.ps1).
USAGE
}

cleanup() {
  if [ -n "${WORK:-}" ] && [ -d "$WORK" ]; then rm -rf "$WORK"; fi
  WORK=""
  if [ -n "${MADE_ROOT:-}" ]; then
    rmdir "$ROOT/versions" 2>/dev/null || true
    rmdir "$ROOT" 2>/dev/null || true
    MADE_ROOT=""
  fi
}

platform_name() {
  os=$(uname -s) || os=""
  cpu=$(uname -m) || cpu=""
  case "$os/$cpu" in
    Darwin/arm64) PLATFORM=darwin-arm64 ;;
    Linux/x86_64 | Linux/amd64) PLATFORM=linux-x64 ;;
    Linux/aarch64 | Linux/arm64) PLATFORM=linux-arm64 ;;
    *) die "$os $cpu is not supported. Supported: macOS on Apple silicon, Linux x64 and arm64, WSL (x64), and Windows x64 through install.ps1." ;;
  esac
  if [ "$os" = Linux ] && { [ -e /etc/alpine-release ] || (ldd --version 2>&1 | grep -qi musl); }; then
    die "this Linux uses musl (Alpine); the official Node binaries need glibc. Use a glibc distribution."
  fi
}

# One file by name, from --from, or over HTTPS (a test may point AGENT_HUB_RELEASE_URL elsewhere).
fetch() {
  if [ -n "$FROM" ]; then
    [ -f "$FROM/$1" ] || die "$FROM/$1 is missing"
    cp "$FROM/$1" "$2"
    return
  fi
  if [ -n "${AGENT_HUB_RELEASE_URL:-}" ]; then
    base=$AGENT_HUB_RELEASE_URL
  elif [ -n "$VERSION_WANTED" ]; then
    base=https://github.com/$REPO/releases/download/v$VERSION_WANTED
  else
    base=https://github.com/$REPO/releases/latest/download
  fi
  url=$base/$1
  if command -v curl >/dev/null 2>&1; then
    case $url in https://*) proto="--proto =https --proto-redir =https" ;; *) proto="" ;; esac
    # shellcheck disable=SC2086
    curl -fsSL $proto --retry 2 -o "$2" "$url" || {
      code=$?
      [ "$code" = 22 ] && missing "$url"
      die "download failed ($url, curl exit $code)"
    }
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$2" "$url" || missing "$url"
  else
    die "neither curl nor wget is installed"
  fi
}

missing() {
  die "no public release found at $1. If the repository has no release yet or is private, download the files by hand and run: sh install.sh --from <folder>"
}

# The manifest is written one file per line (scripts/release/lib/manifest-text.mjs): no jq needed.
read_manifest() {
  VERSION=$(sed -n 's/^  "version": "\([^"]*\)",$/\1/p' "$1" | head -n 1)
  line=$(grep "\"platform\":\"$PLATFORM\"" "$1" | head -n 1) || line=""
  [ -n "$line" ] || die "this release has no bundle for $PLATFORM"
  NAME=$(printf '%s' "$line" | sed -n 's/.*"name":"\([^"]*\)".*/\1/p')
  SIZE=$(printf '%s' "$line" | sed -n 's/.*"size":\([0-9]*\).*/\1/p')
  SHA=$(printf '%s' "$line" | sed -n 's/.*"sha256":"\([0-9a-f]*\)".*/\1/p')
  printf '%s' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.+-]*)?$' || die "the manifest has no valid version"
  printf '%s' "$NAME" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._+-]*$' || die "the manifest has an unsafe file name"
  printf '%s' "$SIZE" | grep -Eq '^[0-9]+$' || die "the manifest has no size for $PLATFORM"
  printf '%s' "$SHA" | grep -Eq '^[0-9a-f]{64}$' || die "the manifest has no SHA-256 for $PLATFORM"
  if [ -n "$VERSION_WANTED" ] && [ "$VERSION_WANTED" != "$VERSION" ]; then
    die "asked for $VERSION_WANTED but the manifest is for $VERSION"
  fi
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d ' ' -f 1
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d ' ' -f 1
  else die "neither sha256sum nor shasum is installed"
  fi
}

check_file() {
  got=$(wc -c <"$1" | tr -d ' ')
  [ "$got" = "$SIZE" ] || die "$NAME has $got bytes, the manifest says $SIZE (cut or damaged); nothing was installed"
  got=$(sha256_of "$1")
  [ "$got" = "$SHA" ] || die "$NAME does not match the manifest's SHA-256; nothing was installed"
}

# Valid: the folder holds this version's bundle.json, a node that runs and the CLI.
version_ok() {
  grep -q "\"version\": *\"$VERSION\"" "$1/bundle.json" 2>/dev/null &&
    [ -f "$1/node_modules/@agent-hub/cli/bin/agent-hub.mjs" ] &&
    "$1/node/bin/node" --version >/dev/null 2>&1
}

# A half-made version is replaced only when it is not `current` and nothing runs from it.
replace_half() {
  cur=$(readlink "$ROOT/current" 2>/dev/null || true)
  case $cur in
    */versions/"$VERSION" | versions/"$VERSION")
      die "$1 is damaged but it is the current version; run its own 'agent-hub setup' or remove the folder after stopping the hub" ;;
  esac
  # A fixed string, not a pattern (a path may hold regex characters); it goes in through the
  # environment so that the checking process's own command line does not hold it.
  if HUB_FOLDER="$1/" ps -A -o args= 2>/dev/null |
    HUB_FOLDER="$1/" awk 'index($0, ENVIRON["HUB_FOLDER"]) { found = 1 } END { exit !found }'; then
    die "something runs from $1; stop it, then run this again"
  fi
  say "Replacing the incomplete $1"
  rm -rf "$1"
}

# The bundled Node must start; on Linux the usual miss is libatomic.
check_node() {
  if err=$("$1" --version 2>&1); then return 0; fi
  case $err in
    *libatomic*)
      say "This computer lacks libatomic, which Node needs. Install it, then run this again:" >&2
      printf '  %s\n' "$(atomic_command)" >&2
      exit 1 ;;
  esac
  die "the bundled Node does not start here: $err"
}

atomic_command() {
  ids=""
  # shellcheck disable=SC1090,SC1091
  if [ -r "${AGENT_HUB_OS_RELEASE:-/etc/os-release}" ]; then
    ids=$(. "${AGENT_HUB_OS_RELEASE:-/etc/os-release}" && printf '%s %s' "${ID:-}" "${ID_LIKE:-}")
  fi
  case " $ids " in
    *" debian "* | *" ubuntu "*) echo "sudo apt-get install -y libatomic1" ;;
    *" fedora "* | *" rhel "* | *" centos "*) echo "sudo dnf install -y libatomic" ;;
    *" suse "* | *" opensuse"*) echo "sudo zypper install -y libatomic1" ;;
    *" arch "*) echo "sudo pacman -S --needed gcc-libs" ;;
    *) echo "install your distribution's libatomic package (libatomic.so.1)" ;;
  esac
}

main "$@"
