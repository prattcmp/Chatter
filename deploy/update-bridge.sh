#!/usr/bin/env bash
#
# Keeps Proton Mail Bridge at Proton's latest release. setup-vm.sh installs
# this as /usr/local/sbin/chatter-update-bridge, owned by root, and a daily
# timer (chatter-bridge-update.timer) that runs it. By hand:
#
#   sudo chatter-update-bridge
#
# It takes the .deb from Proton's own release on GitHub, installs it only if
# Proton signed it with the key below, and then restarts Chatter, which runs
# Bridge. With the newest version installed already, it does nothing.
set -euo pipefail

# Proton Technologies AG (ProtonMail Bridge developers) <bridge@protonmail.ch>:
# the key at proton.me/download/bridge/bridge_pubkey.gpg, the same in each
# release. A package signed with any other key is never installed.
KEY=D51E64D3E63EDC3EEF7864CEE2C75D68E6234B07
REPO=ProtonMail/proton-bridge
NODE=/opt/chatter/node/bin/node
PROGRAM=/usr/lib/protonmail/bridge/bridge

say() { echo "$*"; }
fail() { echo "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || fail "Run with sudo."
[ "$(dpkg --print-architecture)" = amd64 ] || fail "Proton makes Bridge's .deb for amd64 only."
[ -x "$NODE" ] || fail "No Node in /opt/chatter/node: run setup-vm.sh first."

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
get() { curl -fsSL --retry 3 --max-time 600 -o "$2" "$1"; }

# The latest release that's neither a draft nor a pre-release.
get "https://api.github.com/repos/$REPO/releases/latest" "$work/release.json"
latest=$("$NODE" -e '
  const release = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))
  const version = /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name ?? "")
  if (!version || release.draft || release.prerelease) process.exit(1)
  process.stdout.write(version[1])
' "$work/release.json") || fail "GitHub's answer has no release version in it."

installed=$(dpkg-query -W -f='${Version}' protonmail-bridge 2>/dev/null || true)
if [ -n "$installed" ] && dpkg --compare-versions "$installed" ge "$latest-1"; then
  say "Proton Mail Bridge $installed is the latest."
  exit 0
fi
say "Proton Mail Bridge: ${installed:-not installed} -> $latest"

deb="protonmail-bridge_${latest}-1_amd64.deb"
base="https://github.com/$REPO/releases/download/v$latest"
get "$base/$deb" "$work/$deb"
get "$base/$deb.sig" "$work/$deb.sig"
get "$base/bridge_pubkey.gpg" "$work/key.gpg"

# Checked against the fingerprint above, not whatever key came with the
# release: one key, and Proton's. gpgv needs no agent, keyring or trust.
keys=$(gpg --batch --show-keys --with-colons "$work/key.gpg" 2>/dev/null) || true
[ "$(grep -c '^pub:' <<<"$keys")" = 1 ] && grep -q "^fpr:::::::::$KEY:" <<<"$keys" ||
  fail "The release's key isn't Proton's Bridge key: nothing installed."
gpg --batch --dearmor <"$work/key.gpg" >"$work/keyring.gpg"
status=$(gpgv --keyring "$work/keyring.gpg" --status-fd 1 "$work/$deb.sig" "$work/$deb" 2>/dev/null) ||
  fail "$deb isn't signed by Proton: nothing installed."
# VALIDSIG: the signing key's fingerprint, 9 fields, then its primary key's.
grep -Eq "^\[GNUPG:\] VALIDSIG ([^ ]+ ){9}$KEY\$" <<<"$status" ||
  fail "$deb isn't signed by Proton's Bridge key: nothing installed."

chmod 755 "$work"
chmod 644 "$work/$deb"
DEBIAN_FRONTEND=noninteractive apt-get install -yq "$work/$deb"
[ -x "$PROGRAM" ] || fail "Bridge $latest isn't at $PROGRAM: set EMAIL_PROTON_BRIDGE in /opt/chatter/.env to where it is."

# Bridge runs inside Chatter: everyone's Proton mail waits a few seconds.
if systemctl is-active --quiet chatter; then
  systemctl restart chatter
  say "Restarted Chatter with Bridge $latest."
else
  say "Installed Bridge $latest. Chatter isn't running, so it'll use it at its next start."
fi
