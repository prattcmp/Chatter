#!/usr/bin/env bash
# First-run setup for macOS and Linux. Installs what's missing (Node through
# fnm, and pnpm), asking first, then installs the dependencies and runs
# scripts/setup.mjs (.env, APP_KEY, database). Safe to run again.
#
#   ./scripts/setup.sh         ask before installing anything
#   ./scripts/setup.sh --yes   don't ask
set -euo pipefail

cd "$(dirname "$0")/.."

ASSUME_YES=false
for arg in "$@"; do
  case "$arg" in
    -y | --yes) ASSUME_YES=true ;;
    -h | --help)
      sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

MIN_NODE_MAJOR=24
NODE_VERSION="$(tr -d '[:space:]' < .nvmrc)"
# "pnpm@12.23.0" → "12.23.0"
PNPM_VERSION="$(sed -n 's/.*"packageManager": *"pnpm@\([^"]*\)".*/\1/p' package.json)"

say() { printf '%s\n' "$*"; }
fail() {
  printf '✗ %s\n' "$*" >&2
  exit 1
}

confirm() {
  if [ "$ASSUME_YES" = true ]; then return 0; fi
  if [ ! -t 0 ]; then fail "$1 Run with --yes to allow it without asking."; fi
  local reply
  # End of input (Ctrl-D, closed stdin) means no, never the default yes.
  read -r -p "$1 [Y/n] " reply || {
    echo
    return 1
  }
  case "$reply" in
    "" | [Yy]*) return 0 ;;
    *) return 1 ;;
  esac
}

node_major() {
  command -v node > /dev/null 2>&1 || return 1
  node -p 'process.versions.node.split(".")[0]' 2> /dev/null
}

node_ok() {
  local major
  major="$(node_major)" || return 1
  [ "$major" -ge "$MIN_NODE_MAJOR" ]
}

# fnm might be installed but not on this shell's PATH yet (for example, right
# after its installer ran). These are the places its installer uses.
find_fnm() {
  if command -v fnm > /dev/null 2>&1; then
    command -v fnm
    return 0
  fi
  local dir
  for dir in \
    "$HOME/.fnm" \
    "${XDG_DATA_HOME:-$HOME/.local/share}/fnm" \
    "$HOME/Library/Application Support/fnm" \
    /opt/homebrew/bin \
    /usr/local/bin; do
    if [ -x "$dir/fnm" ]; then
      printf '%s\n' "$dir/fnm"
      return 0
    fi
  done
  return 1
}

install_fnm() {
  command -v curl > /dev/null 2>&1 || fail "curl is needed to install fnm. Install curl and run this again."
  local args=()
  if [ "$(uname -s)" = Darwin ]; then
    # fnm's installer uses Homebrew on macOS, so skip it when there's no Homebrew.
    command -v brew > /dev/null 2>&1 || args+=(--force-no-brew)
  else
    command -v unzip > /dev/null 2>&1 \
      || fail "unzip is needed to install fnm (for example: sudo apt install unzip). Install it and run this again."
  fi
  # The installer also adds fnm to your shell's startup file, so new terminals have Node.
  curl -fsSL https://fnm.vercel.app/install | bash -s -- ${args[@]+"${args[@]}"}
}

# 1. Node
if node_ok; then
  say "✓ Node $(node -v)"
else
  if command -v node > /dev/null 2>&1; then
    say "Chatter needs Node $MIN_NODE_MAJOR or newer; this computer has $(node -v)."
  else
    say "Chatter needs Node.js, which isn't installed."
  fi

  if ! FNM="$(find_fnm)"; then
    confirm "Install fnm (a Node version manager) and Node $NODE_VERSION with it?" \
      || fail "Install Node $MIN_NODE_MAJOR or newer from https://nodejs.org and run this again."
    install_fnm
    FNM="$(find_fnm)" || fail "fnm was installed but can't be found. Open a new terminal and run this again."
  else
    confirm "Install Node $NODE_VERSION with fnm?" \
      || fail "Install Node $MIN_NODE_MAJOR or newer and run this again."
  fi

  PATH="$(dirname "$FNM"):$PATH"
  eval "$("$FNM" env --shell bash)"
  "$FNM" install "$NODE_VERSION"
  "$FNM" use "$NODE_VERSION"
  # New terminals start with this version.
  "$FNM" default "$NODE_VERSION"
  node_ok || fail "Node $NODE_VERSION was installed but isn't the active version. Open a new terminal and run this again."
  say "✓ Node $(node -v)"
fi

# 2. pnpm (any recent pnpm switches itself to the version package.json asks for)
if command -v pnpm > /dev/null 2>&1; then
  say "✓ pnpm $(pnpm -v)"
else
  confirm "Install pnpm $PNPM_VERSION (the package manager Chatter uses)?" \
    || fail "Install pnpm (https://pnpm.io/installation) and run this again."
  if ! npm install -g "pnpm@$PNPM_VERSION"; then
    # A Node from the system's package manager needs root for global installs.
    # pnpm's own installer puts it in your home folder instead.
    say "npm couldn't install pnpm globally; using pnpm's installer instead."
    curl -fsSL https://get.pnpm.io/install.sh | env PNPM_VERSION="$PNPM_VERSION" sh -
    if [ -z "${PNPM_HOME:-}" ]; then
      if [ "$(uname -s)" = Darwin ]; then
        PNPM_HOME="$HOME/Library/pnpm"
      else
        PNPM_HOME="${XDG_DATA_HOME:-$HOME/.local/share}/pnpm"
      fi
    fi
    export PNPM_HOME
    PATH="$PNPM_HOME:$PATH"
  fi
  command -v pnpm > /dev/null 2>&1 || fail "pnpm was installed but can't be found. Open a new terminal and run this again."
  say "✓ pnpm $(pnpm -v)"
fi

# 3. Dependencies, .env, APP_KEY, database
say "… Installing dependencies"
pnpm install
node scripts/setup.mjs

if [ -n "${FNM:-}" ]; then
  say ""
  say "Node was just installed. If 'pnpm dev' says a command isn't found, open a new terminal first."
fi
