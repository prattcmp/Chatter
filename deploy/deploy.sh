#!/usr/bin/env bash
#
# Deploys the working folder to the VM over SSH. Runs on your computer:
#
#   pnpm deploy:vm                    scan, check, build, upload, release
#   pnpm deploy:vm --skip-tests       the same without the test suite
#   pnpm deploy:vm --skip-security    the same without the security scan
#
# SSH details come from DEPLOY_SSH_* in .env (or the shell, which wins).
set -euo pipefail
cd "$(dirname "$0")/.."

skip_tests=false
skip_security=false
for arg in "$@"; do
  case "$arg" in
    --skip-tests) skip_tests=true ;;
    --skip-security) skip_security=true ;;
    --) ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

# Parsed by Node, never sourced: .env values must not run as shell code.
setting() {
  node -e '
    const { readFileSync, existsSync } = require("node:fs")
    const file = existsSync(".env") ? require("node:util").parseEnv(readFileSync(".env", "utf8")) : {}
    const [key, fallback] = process.argv.slice(1)
    process.stdout.write(process.env[key] || file[key] || fallback)
  ' "$1" "$2"
}

host=$(setting DEPLOY_SSH_HOST '')
port=$(setting DEPLOY_SSH_PORT 22)
user=$(setting DEPLOY_SSH_USER chatter)
key=$(setting DEPLOY_SSH_KEY '')

if [ -z "$host" ]; then
  echo "Set DEPLOY_SSH_HOST in .env first (see .env.example)." >&2
  exit 1
fi

ssh_command=(ssh -p "$port" -l "$user" -o ConnectTimeout=10 -o ServerAliveInterval=15)
if [ -n "$key" ]; then
  case "$key" in "~/"*) key="$HOME/${key#"~/"}" ;; esac
  ssh_command+=(-i "$key")
fi
remote() { "${ssh_command[@]}" "$host" "$@"; }

echo "==> Checking the VM"
remote 'test -x /opt/chatter/node/bin/node || { echo "Run deploy/setup-vm.sh on the VM first." >&2; exit 1; }
        test -r /opt/chatter/.env || { echo "Create /opt/chatter/.env on the VM first." >&2; exit 1; }'

# First, because it may fix and commit code: everything below then covers that too.
if [ "$skip_security" = false ]; then
  echo "==> Security"
  pnpm security
fi

echo "==> Typecheck and lint"
pnpm typecheck
pnpm lint
if [ "$skip_tests" = false ]; then
  echo "==> Tests"
  pnpm test:all
fi

echo "==> Build"
node ace build
# `ace build` leaves these out, but the install on the VM needs them: the
# "catalog:" versions are defined in pnpm-workspace.yaml.
cp pnpm-workspace.yaml build/
mkdir -p build/mobile build/desktop build/deploy
cp mobile/package.json build/mobile/
cp desktop/package.json build/desktop/
cp deploy/release.sh build/deploy/
# For `sudo bash /opt/chatter/current/deploy/setup-vm.sh` on the VM, to run it again.
cp deploy/setup-vm.sh deploy/chatter.service deploy/update-bridge.sh build/deploy/

id=$(date -u +%Y%m%d-%H%M%S)
echo "==> Upload release $id"
# Unpacked under a hidden name, so a dropped upload never looks like a release.
COPYFILE_DISABLE=1 tar --no-xattrs -czf - -C build \
  --exclude './tests' --exclude './.env*' --exclude './tmp' --exclude './logs' \
  --exclude './node_modules' --exclude '.DS_Store' . |
  remote "set -e; cd /opt/chatter/releases; mkdir .incoming-$id; tar -xzf - -C .incoming-$id; mv .incoming-$id $id"

echo "==> Release (continues even if this connection drops)"
remote "bash /opt/chatter/releases/$id/deploy/release.sh deploy $id"
