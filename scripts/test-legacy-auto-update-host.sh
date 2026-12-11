#!/bin/sh
set -eu

[ "$(id -u)" -eq 0 ] && [ "${AWG_DISPOSABLE_HOST_TEST:-}" = 1 ] \
  && [ -f /var/tmp/ALLOW_AWG_LEGACY_UPDATE_TEST ] || exit 1
[ ! -e /etc/awg-easy-3-install-dir ] && [ ! -e /usr/local/sbin/awg-easy-3 ] || exit 1
for container in awg-easy-3 awg-easy-3-main-cell network-relay; do
  if docker container inspect "$container" >/dev/null 2>&1; then exit 1; fi
done

source_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
candidate_image=$1
candidate=$(git -c safe.directory="$source_dir" -C "$source_dir" rev-parse HEAD)
previous=$(git -c safe.directory="$source_dir" -C "$source_dir" rev-parse refs/tags/v0.1.6)
git -c safe.directory="$source_dir" -C "$source_dir" merge-base --is-ancestor "$previous" "$candidate"
version=$(sed -n '1p' "$source_dir/VERSION")
printf '%s\n' "$version" | grep -Eq '^[1-9][0-9]*\.[0-9]+\.[0-9]+$'

umask 077
lab=$(mktemp -d /var/tmp/awg-legacy-auto-update.XXXXXX)
mirror="$lab/repository.git"
project="$lab/installed"
real_docker=$(command -v docker)
cleanup() {
  result=$?
  if [ -f "$lab/blocked-main-interface" ]; then
    ip link delete awgmainb0 || result=1
  fi
  if [ -f /etc/awg-easy-3-install-dir ] && [ "$(cat /etc/awg-easy-3-install-dir)" = "$project" ]; then
    "$project/install.sh" --uninstall >"$lab/cleanup.log" 2>&1 || result=1
  fi
  if [ "$result" -ne 0 ]; then
    for file in "$lab/install.log" "$lab/update.log" "$lab/migration.log" "$lab/cleanup.log"; do
      [ ! -f "$file" ] || grep -E '^Error:' "$file" >&2 || true
    done
  fi
  exit "$result"
}
trap cleanup EXIT

git -c safe.directory="$source_dir" clone --quiet --bare --no-tags "$source_dir" "$mirror"
git -C "$mirror" update-ref refs/tags/v0.1.6 "$previous"
git -C "$mirror" update-ref "refs/tags/v$version" "$candidate"
git clone --quiet --branch v0.1.6 "$mirror" "$project"

old_image=ghcr.io/alexsemenovru/awg-easy-3:0.1.6
new_image="ghcr.io/alexsemenovru/awg-easy-3:$version"
docker pull "$old_image" >/dev/null
docker tag "$candidate_image" "$new_image"
AWG_IMAGE="$old_image" "$project/install.sh" --host legacy-upgrade.example.org >"$lab/install.log" 2>&1
/usr/local/sbin/awg-easy-3 auto-update enable >/dev/null
if grep -Fxq 'OnUnitActiveSec=1d' /etc/systemd/system/awg-easy-3-update.timer; then exit 1; fi

fingerprint() {
  node - "$project/data/state.json" <<'EOF'
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { auth, server, clients } = JSON.parse(fs.readFileSync(process.argv[2]));
const { privateKey, publicKey, endpointHost, listenPort, panelPort } = server;
const peers = clients.map(({ id, privateKey, publicKey, presharedKey, address4, address6 }) =>
  ({ id, privateKey, publicKey, presharedKey, address4, address6 }));
if (!peers.length) process.exit(1);
process.stdout.write(createHash('sha256').update(JSON.stringify({
  passwordHash: auth.passwordHash, privateKey, publicKey, endpointHost, listenPort, panelPort, peers,
})).digest('hex'));
EOF
}
before=$(fingerprint)

# Redirect only Git's release discovery and the unavailable registry download.
# The published v0.1.6 management script, Docker Compose, state and AWG run as shipped.
mkdir "$lab/bin"
cat > "$lab/bin/docker" <<'EOF'
#!/bin/sh
case "$*" in
  "compose --project-directory /tmp/awg-easy-3-update."*" pull awg-easy")
    exec "$AWG_TEST_DOCKER" image inspect "$AWG_TEST_UPGRADE_IMAGE" >/dev/null ;;
esac
exec "$AWG_TEST_DOCKER" "$@"
EOF
chmod 0755 "$lab/bin/docker"
export AWG_TEST_DOCKER="$real_docker" AWG_TEST_UPGRADE_IMAGE="$new_image" PATH="$lab/bin:$PATH"
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="url.file://$mirror.insteadOf"
export GIT_CONFIG_VALUE_0=https://github.com/alexsemenovru/awg-easy-3.git

/usr/local/sbin/awg-easy-3 auto-update run >"$lab/update.log" 2>&1
[ "$(git -C "$project" rev-parse HEAD)" = "$candidate" ]
[ "$(fingerprint)" = "$before" ]
printf 'PASS: v0.1.6 automatic updater installed v%s and preserved the tunnel and credentials.\n' "$version"

# Run through the actual boot-only service so the migration takes place while
# the updater's own systemd unit is active. A foreign interface blocks Main.
ip link add awgmainb0 type dummy
touch "$lab/blocked-main-interface"
if systemctl start awg-easy-3-update.service; then
  printf '%s\n' 'Main provisioning unexpectedly succeeded with an occupied interface.' >&2
  exit 1
fi
journalctl -u awg-easy-3-update.service -n 40 --no-pager -o cat >"$lab/migration.log"
grep -Fq 'Error: network interface awgmainb0 is already in use' "$lab/migration.log"
test -f "$project/.update/main-bootstrap"
test ! -S "$project/cell-status/control.sock"
grep -Fxq 'OnUnitActiveSec=1d' /etc/systemd/system/awg-easy-3-update.timer
systemctl show -p TimersMonotonic --value awg-easy-3-update.timer | grep -Fq 'OnUnitActiveUSec='
systemctl is-active --quiet awg-easy-3-update.timer
case "$(systemctl show -p NextElapseUSecMonotonic --value awg-easy-3-update.timer)" in
  ''|0|n/a|infinity) exit 1 ;;
esac
[ "$(fingerprint)" = "$before" ]
ip link delete awgmainb0
rm "$lab/blocked-main-interface"

if ! systemctl start awg-easy-3-update.service; then
  journalctl -u awg-easy-3-update.service -n 40 --no-pager >"$lab/migration.log"
  exit 1
fi
test -S "$project/cell-status/control.sock"
test ! -e "$project/.update/main-bootstrap"
[ "$(docker inspect -f '{{.State.Running}}' awg-easy-3-main-cell)" = true ]
[ "$(fingerprint)" = "$before" ]
grep -Fxq 'OnUnitActiveSec=1d' /etc/systemd/system/awg-easy-3-update.timer
printf '%s\n' 'PASS: the live timer switched to daily even when Main provisioning was blocked; the next check enabled Main and preserved the tunnel and credentials.'
