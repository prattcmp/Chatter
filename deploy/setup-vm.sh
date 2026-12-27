#!/usr/bin/env bash
#
# One-time setup of the Ubuntu VM: sudo ./setup-vm.sh
# Safe to run again, for example after changing a version below or
# chatter.service. Never touches the database or .env.
set -euo pipefail

NODE_VERSION=v26.13.1 # keep in step with .nvmrc
PNPM_VERSION=12.23.0  # keep in step with "packageManager" in package.json
ROOT=/opt/chatter

[ "$(id -u)" -eq 0 ] || { echo "Run with sudo." >&2; exit 1; }
cd "$(dirname "$0")"

echo "==> Packages (gnupg and pass: for Proton Mail Bridge, and checking its packages)"
apt-get update -q
DEBIAN_FRONTEND=noninteractive apt-get install -yq ca-certificates curl cron gnupg libatomic1 pass sudo

echo "==> User and folders"
id chatter >/dev/null 2>&1 || useradd --create-home --shell /bin/bash chatter
install -d -o chatter -g chatter -m 750 "$ROOT"
install -d -o chatter -g chatter -m 700 "$ROOT"/{releases,data,backups,logs}

# Let whoever ran sudo deploy as "chatter" with the same SSH keys.
install -d -o chatter -g chatter -m 700 /home/chatter/.ssh
keys=/home/chatter/.ssh/authorized_keys
if [ ! -s "$keys" ]; then
  source_keys="$(getent passwd "${SUDO_USER:-root}" | cut -d: -f6)/.ssh/authorized_keys"
  if [ -s "$source_keys" ]; then
    install -o chatter -g chatter -m 600 "$source_keys" "$keys"
  else
    echo "NOTE: no SSH keys found to copy. Add your public key to $keys (owner chatter, mode 600)."
  fi
fi

echo "==> Node $NODE_VERSION and pnpm $PNPM_VERSION (only for Chatter, in $ROOT/node)"
case "$(uname -m)" in
  x86_64) arch=x64 ;;
  aarch64) arch=arm64 ;;
  *) echo "Unsupported CPU: $(uname -m)" >&2; exit 1 ;;
esac
if [ "$("$ROOT/node/bin/node" -v 2>/dev/null || true)" != "$NODE_VERSION" ]; then
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  name="node-$NODE_VERSION-linux-$arch"
  curl -fsSL --output-dir "$work" -O "https://nodejs.org/dist/$NODE_VERSION/$name.tar.gz" \
    -O "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt"
  (cd "$work" && grep " $name.tar.gz\$" SHASUMS256.txt | sha256sum -c -)
  tar -xzf "$work/$name.tar.gz" -C "$work" --no-same-owner
  rm -rf "$ROOT/node"
  mv "$work/$name" "$ROOT/node"
fi
PATH="$ROOT/node/bin:$PATH" npm install --global --no-fund --no-audit "pnpm@$PNPM_VERSION"

echo "==> Service"
install -m 644 chatter.service /etc/systemd/system/chatter.service
systemctl daemon-reload
systemctl enable chatter

# The only things "chatter" may do as root.
sudoers=$(mktemp)
echo 'chatter ALL=(root) NOPASSWD: /usr/bin/systemctl start chatter, /usr/bin/systemctl stop chatter' >"$sudoers"
visudo -cqf "$sudoers"
install -m 440 "$sudoers" /etc/sudoers.d/chatter
rm -f "$sudoers"

# Daily database backup and expired sign-in link cleanup, once deployed.
cat >/etc/cron.d/chatter <<'CRON'
SHELL=/bin/bash
PATH=/usr/local/bin:/usr/bin:/bin
15 3 * * * chatter [ ! -e /opt/chatter/current ] || bash /opt/chatter/current/deploy/release.sh maintenance 2>&1 | logger -t chatter-maintenance
CRON
chmod 644 /etc/cron.d/chatter

echo "==> Proton Mail Bridge: installed, and kept at Proton's latest release"
# Owned by root, outside the releases "chatter" can write to.
install -m 755 update-bridge.sh /usr/local/sbin/chatter-update-bridge
cat >/etc/systemd/system/chatter-bridge-update.service <<'UNIT'
[Unit]
Description=Update Proton Mail Bridge for Chatter
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/chatter-update-bridge
UNIT
cat >/etc/systemd/system/chatter-bridge-update.timer <<'UNIT'
[Unit]
Description=Update Proton Mail Bridge for Chatter, daily at night

[Timer]
OnCalendar=*-*-* 04:30
RandomizedDelaySec=30min
Persistent=true

[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now chatter-bridge-update.timer
# Now too. If GitHub can't be reached, the rest of the setup still counts.
/usr/local/sbin/chatter-update-bridge || echo "NOTE: Bridge wasn't updated now; the timer tries again tonight."

echo
echo "Done."
[ -f "$ROOT/.env" ] || echo "Next: create $ROOT/.env (owner chatter, mode 600). See README.md, Deploying."
