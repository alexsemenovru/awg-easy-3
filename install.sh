#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
[ -r "$SCRIPT_DIR/lib/installer-i18n.sh" ] || {
  printf 'Error: installer language support is missing; download the complete project.\n' >&2
  exit 1
}
# shellcheck disable=SC1091
. "$SCRIPT_DIR/lib/installer-i18n.sh"
# Select the language before parsing other options (including help and errors).
AWG_LANG_VALUE=${AWG_LANG:-en}
installer_language() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --lang) if [ "$#" -ge 2 ]; then AWG_LANG_VALUE=${2#-}; shift 2; else shift; fi ;;
      --host|--egress-ipv4|--port|--panel-port) if [ "$#" -ge 2 ]; then shift 2; else shift; fi ;;
      --restore) if [ "$#" -ge 3 ]; then shift 3; else break; fi ;;
      --slave) case "${2:-}" in ''|--*) shift ;; *) shift 2 ;; esac ;;
      *) shift ;;
    esac
  done
}
installer_language "$@"

die() { message 'Error: ' >&2; message "$@" >&2; printf '\n' >&2; exit 1; }
info() { printf '\n==> '; message "$@"; printf '\n'; }
valid_port() {
  case "$1" in ''|*[!0-9]*) return 1 ;; esac
  [ "$1" -ge 1 ] && [ "$1" -le 65535 ]
}
# Port selection runs inside command substitution, where stdout is captured and
# is therefore not a TTY. Stdin remains the authoritative interaction signal.
is_interactive() { [ -t 0 ]; }
has_command() { command -v "$1" >/dev/null 2>&1; }
AWG_HOST_VALUE=${AWG_HOST:-}
AWG_EGRESS_IPV4_VALUE=${AWG_EGRESS_IPV4:-}

is_public_ipv4() {
  printf '%s\n' "$1" | awk -F. '
    NF != 4 { exit 1 }
    { for (i = 1; i <= 4; i++) if ($i !~ /^[0-9]+$/ || $i > 255) exit 1 }
    $1 == 0 || $1 == 10 || $1 == 127 || $1 >= 224 { exit 1 }
    $1 == 100 && $2 >= 64 && $2 <= 127 { exit 1 }
    $1 == 169 && $2 == 254 { exit 1 }
    $1 == 172 && $2 >= 16 && $2 <= 31 { exit 1 }
    $1 == 192 && ($2 == 168 || ($2 == 0 && $3 == 0)) { exit 1 }
    $1 == 198 && ($2 == 18 || $2 == 19) { exit 1 }
    { exit 0 }
  '
}

valid_endpoint_host() {
  [ -n "$1" ] && [ "${#1}" -le 253 ] || return 1
  case "$1" in *[!A-Za-z0-9.-]*|.*|*.|*..*) return 1 ;; esac
  # IPv4 literals must be complete and usable; DNS labels cannot start/end with a hyphen.
  case "$1" in
    *[!0-9.]* )
      old_ifs=$IFS; IFS=.; set -- $1; IFS=$old_ifs
      for label do case "$label" in ''|-*|*-) return 1 ;; esac; done
      return 0 ;;
    *) is_public_ipv4 "$1" ;;
  esac
}

choose_endpoint_host() {
  if [ -n "$AWG_HOST_VALUE" ]; then
    valid_endpoint_host "$AWG_HOST_VALUE" || die "invalid --host/AWG_HOST; supply a public IPv4 address or DNS name"
    return 0
  fi
  detected=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{ for (i=1;i<=NF;i++) if ($i=="src") { print $(i+1); exit } }')
  if ! is_public_ipv4 "$detected"; then detected=''; fi
  if ! is_interactive; then
    [ -n "$detected" ] || die "unable to detect a public IPv4 address; use --host PUBLIC_IP_OR_DOMAIN"
    AWG_HOST_VALUE=$detected
    return 0
  fi
  if [ -n "$detected" ]; then
    message 'Detected public IPv4: %s\n' "$detected" >&2
    message '  1) Use detected IP (recommended)\n  2) Enter another public IPv4\n  3) Enter a DNS name\n' >&2
    message 'Choose endpoint [1]: ' >&2
  else
    message 'Could not detect a public IPv4 on the default route.\n' >&2
    message '  2) Enter a public IPv4\n  3) Enter a DNS name\n' >&2
    message 'Choose endpoint [2]: ' >&2
  fi
  read -r choice || die "endpoint selection was cancelled"
  case "$choice" in
    ''|1) [ -n "$detected" ] || die "no public IP was detected"; AWG_HOST_VALUE=$detected; return 0 ;;
    2) message 'Public IPv4 address: ' >&2; read -r AWG_HOST_VALUE || die "endpoint input was cancelled"
       is_public_ipv4 "$AWG_HOST_VALUE" || die "invalid public IPv4 address" ;;
    3) message 'DNS name: ' >&2; read -r AWG_HOST_VALUE || die "endpoint input was cancelled"
       valid_endpoint_host "$AWG_HOST_VALUE" || die "invalid DNS name"
       case "$AWG_HOST_VALUE" in *[!0-9.]*) ;; *) die "enter a DNS name, not an IPv4 address" ;; esac ;;
    *) die "invalid endpoint choice" ;;
  esac
}

AWG_PORT_VALUE=${AWG_PORT-}
AWG_PANEL_PORT_VALUE=${AWG_PANEL_PORT:-51821}
AWG_PORT_EXPLICIT=0
AWG_PANEL_PORT_EXPLICIT=0
INSTALL_ACTION=install
CELL_INVITATION=
RESTORE_ARCHIVE=
RESTORE_KEY_FILE=
[ "${AWG_PORT+x}" = x ] && AWG_PORT_EXPLICIT=1
[ "${AWG_PANEL_PORT+x}" = x ] && AWG_PANEL_PORT_EXPLICIT=1

while [ "$#" -gt 0 ]; do
  case "$1" in
    --host) [ "$#" -ge 2 ] || die "--host requires an IPv4 address or DNS name"; AWG_HOST_VALUE=$2; shift 2 ;;
    --egress-ipv4) [ "$#" -ge 2 ] || die "--egress-ipv4 requires a local IPv4 address"; AWG_EGRESS_IPV4_VALUE=$2; shift 2 ;;
    --port) [ "$#" -ge 2 ] || die "--port requires a UDP port"; AWG_PORT_VALUE=$2; AWG_PORT_EXPLICIT=1; shift 2 ;;
    --panel-port) [ "$#" -ge 2 ] || die "--panel-port requires a TCP port"; AWG_PANEL_PORT_VALUE=$2; AWG_PANEL_PORT_EXPLICIT=1; shift 2 ;;
    --lang) [ "$#" -ge 2 ] || die "--lang requires en, ru, fa, es or zh-cn"; AWG_LANG_VALUE=${2#-}; shift 2 ;;
    --uninstall) [ "$INSTALL_ACTION" = install ] || die "--uninstall and --reinstall cannot be used together"; INSTALL_ACTION=uninstall; shift ;;
    --reinstall) [ "$INSTALL_ACTION" = install ] || die "--uninstall and --reinstall cannot be used together"; INSTALL_ACTION=reinstall; shift ;;
    --slave)
      [ "$INSTALL_ACTION" = install ] || die 'Choose one installation action.'
      INSTALL_ACTION=cell
      case "${2:-}" in ''|--*) shift ;; *) CELL_INVITATION=$2; shift 2 ;; esac
      ;;
    --restore)
      [ "$INSTALL_ACTION" = install ] || die 'Choose one installation action.'
      [ "$#" -ge 3 ] || die 'Use --restore ARCHIVE KEY_FILE with absolute paths.'
      INSTALL_ACTION=restore
      RESTORE_ARCHIVE=$2 RESTORE_KEY_FILE=$3
      shift 3
      ;;
    --help)
      message 'Usage: sudo ./install.sh [--host HOST] [--port UDP_PORT] [--panel-port TCP_PORT] [--lang en|ru|fa|es|zh-cn]\n'
      message '       sudo ./install.sh --uninstall\n'
      message '       sudo ./install.sh --reinstall [installation options]\n'
      message '       sudo ./install.sh --slave [INVITATION] [--lang en|ru|fa|es|zh-cn]\n'
      message '       sudo ./install.sh --restore ARCHIVE KEY_FILE [installation options]\n'
      message '\nMissing runtime packages are installed with the system package manager.\n'
      message 'Without --port or AWG_PORT, UDP port 443 is tried before a random free UDP port from 20000 to 60000.\n'
      message 'Use --egress-ipv4 LOCAL_IP to select a separate outgoing VPN IPv4.\n'
      message 'Without --host, interactive installation offers the detected public IPv4 or a custom IP/domain.\n'
      message 'When the default panel TCP port is occupied, an interactive terminal suggests a free alternative.\n'
      message 'Uninstall and reinstall permanently delete every AWG-Easy 3 client and setting.\n'
      exit 0
      ;;
    *) die "unknown argument: %s" "$1" ;;
  esac
done

if [ "$AWG_PORT_EXPLICIT" -eq 1 ]; then
  valid_port "$AWG_PORT_VALUE" || die "--port must be an integer between 1 and 65535"
fi
valid_port "$AWG_PANEL_PORT_VALUE" || die "--panel-port must be an integer between 1 and 65535"
case "$AWG_LANG_VALUE" in en|ru|fa|es|zh-cn) ;; *) die "--lang must be en, ru, fa, es or zh-cn" ;; esac
if [ "$INSTALL_ACTION" = cell ]; then
  [ "$AWG_PORT_EXPLICIT" -eq 0 ] && [ "$AWG_PANEL_PORT_EXPLICIT" -eq 0 ] \
    || die 'Cell installation selects its own ports.'
  case "$CELL_INVITATION" in *[!A-Za-z0-9_-]*) die 'Invalid Cell invitation code.' ;; esac
  [ "${#CELL_INVITATION}" -le 8192 ] || die 'Invalid Cell invitation code.'
elif [ "$INSTALL_ACTION" = restore ]; then
  case "$RESTORE_ARCHIVE:$RESTORE_KEY_FILE" in /*:/*) ;; *) die 'Use --restore ARCHIVE KEY_FILE with absolute paths.' ;; esac
  [ -f "$RESTORE_ARCHIVE" ] && [ ! -L "$RESTORE_ARCHIVE" ] \
    && [ -f "$RESTORE_KEY_FILE" ] && [ ! -L "$RESTORE_KEY_FILE" ] \
    || die 'Restore requires a regular archive file and a separate recovery key file.'
fi

[ "$(id -u)" -eq 0 ] || die "run this installer as root: sudo ./install.sh"
case "$(uname -s)" in
  Linux) ;;
  FreeBSD|OpenBSD|NetBSD|Darwin)
    die "AWG-Easy 3 currently supports Linux/amd64 only; %s is unsupported because this release requires Docker Engine, Linux TUN networking and nftables" "$(uname -s)"
    ;;
  *) die "AWG-Easy 3 currently supports Linux/amd64 only; unsupported kernel: %s" "$(uname -s)" ;;
esac
if grep -qiE '(microsoft|wsl)' /proc/sys/kernel/osrelease /proc/version 2>/dev/null; then
  die "WSL is unsupported; install AWG-Easy 3 on a real Linux VPS with native TUN, forwarding and nftables"
fi
case "$(uname -m)" in x86_64|amd64) ;; *) die "only linux/amd64 is supported in this release" ;; esac

cd "$SCRIPT_DIR"
[ -r "$SCRIPT_DIR/lib/auto-update.sh" ] || die "installer auto-update support is missing"
# shellcheck disable=SC1091
. "$SCRIPT_DIR/lib/auto-update.sh"
EXISTING_INSTALL_DIR=""

detect_existing_installation() {
  if [ -e "$SCRIPT_DIR/data/state.json" ]; then
    EXISTING_INSTALL_DIR=$SCRIPT_DIR
    return 0
  fi
  has_command docker || return 0
  docker container inspect awg-easy-3 >/dev/null 2>&1 || return 0
  service=$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.service" }}' awg-easy-3 2>/dev/null || true)
  project_dir=$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' awg-easy-3 2>/dev/null || true)
  [ "$service" = awg-easy ] || return 0
  case "$project_dir" in /*) ;; *) return 0 ;; esac
  [ -f "$project_dir/docker-compose.yml" ] || return 0
  [ -e "$project_dir/data/state.json" ] || return 0
  EXISTING_INSTALL_DIR=$project_dir
}

choose_existing_install_action() {
  detect_existing_installation
  if [ -z "$EXISTING_INSTALL_DIR" ]; then
    if [ "$INSTALL_ACTION" = uninstall ]; then
      message 'AWG-Easy 3 is not installed in %s. Nothing to remove.\n' "$SCRIPT_DIR"
      exit 0
    fi
    return 0
  fi
  case "$INSTALL_ACTION" in
    cell) die 'Install the Cell on a server without an existing AWG-Easy 3 panel.' ;;
    restore) die 'Use --restore on a new server, or run awg-easy-3 restore on a standalone panel.' ;;
  esac
  if [ "$INSTALL_ACTION" = reinstall ] || [ "$INSTALL_ACTION" = uninstall ]; then
    return 0
  fi
  if ! is_interactive; then
    die "AWG-Easy 3 is already installed; rerun interactively, with --uninstall, or with --reinstall"
  fi
  message '\nAWG-Easy 3 is already installed in %s.\n' "$EXISTING_INSTALL_DIR"
  message '  1) Keep the current installation and exit\n'
  message '  2) Uninstall and permanently delete all clients and settings\n'
  message '  3) Reinstall from scratch and permanently delete all clients and settings\n'
  message 'Choose an action [1]: '
  read -r answer
  case "$answer" in
    ''|1) message 'The existing installation was left unchanged.\n'; exit 0 ;;
    2) INSTALL_ACTION=uninstall ;;
    3) INSTALL_ACTION=reinstall ;;
    *) die "invalid choice; the existing installation was left unchanged" ;;
  esac
}

confirm_data_removal() {
  if ! is_interactive; then
    return 0
  fi
  while :; do
    message 'This permanently deletes every AWG-Easy 3 client, key, password and setting. Continue? [y/N]: '
    if ! read -r answer; then
      message 'Confirmation input was closed; nothing was removed.\n' >&2
      return 1
    fi
    case "$answer" in
      y|Y|yes|YES|Yes|д|Д|да|ДА|Да|s|S|si|SI|Si|sí|SÍ|Sí|بله|是) return 0 ;;
      ''|n|N|no|NO|No|н|Н|нет|НЕТ|Нет|خیر|否) return 1 ;;
      *) message 'Please answer y/yes (or д/да) to continue, or n/no (or н/нет) to cancel.\n' >&2 ;;
    esac
  done
}

choose_existing_install_action

detect_package_manager() {
  for manager in apt-get dnf yum zypper pacman apk; do
    if has_command "$manager"; then
      printf '%s\n' "$manager"
      return 0
    fi
  done
  return 1
}

is_nixos() {
  [ -r /etc/os-release ] || return 1
  # os-release is a system-owned file containing simple key/value metadata.
  # shellcheck disable=SC1091
  . /etc/os-release
  [ "${ID:-}" = nixos ]
}

show_nixos_runtime_instructions() {
  message 'Error: ' >&2
  message 'NixOS detected. Runtime services must be enabled declaratively.\n' >&2
  message '\nCreate /etc/nixos/awg-easy-3-runtime.nix with:\n' >&2
  cat >&2 <<'EOF'

  { pkgs, ... }:
  {
    virtualisation.docker.enable = true;
    environment.systemPackages = with pkgs; [
      docker-compose
      iproute2
      nftables
    ];
    boot.kernelModules = [ "tun" ];
  }

EOF
  message '\nThen add this line inside the imports list in /etc/nixos/configuration.nix:\n' >&2
  printf '\n    ./awg-easy-3-runtime.nix\n' >&2
  message '\nApply the configuration and rerun this installer:\n' >&2
  cat >&2 <<'EOF'

  sudo nixos-rebuild switch --option max-jobs 1 --option cores 1
  cd /opt/awg-easy-3
EOF
  printf '  sudo ./install.sh --host PUBLIC_IP_OR_DOMAIN --lang %s\n' "$AWG_LANG_VALUE" >&2
  message '\nThe installer intentionally does not edit configuration.nix automatically.\nThe single-job rebuild is intentional for low-memory VPS instances.\n' >&2
}

confirm_dependency_install() {
  if ! is_interactive; then
    return 0
  fi
  message 'Required system packages are missing: %s\n' "$1"
  message 'Install them now? [Y/n]: '
  read -r answer
  case "$answer" in n|N|no|NO|No|н|Н|нет|НЕТ|Нет|خیر|否) return 1 ;; *) return 0 ;; esac
}

apt_compose_package() {
  for package in docker-compose-v2 docker-compose-plugin; do
    if apt-cache show "$package" >/dev/null 2>&1; then
      printf '%s\n' "$package"
      return 0
    fi
  done
  # Debian 13 packages Compose v2 under the historic docker-compose name.
  # Inspect the actual candidate, not any available/installed old version.
  if LC_ALL=C apt-cache policy docker-compose 2>/dev/null | awk '
    $1 == "Candidate:" { version=$2; sub(/^[0-9]+:/, "", version); found=(version ~ /^2\./) }
    END { exit !found }
  '; then
    printf '%s\n' docker-compose
    return 0
  fi
  return 1
}

install_runtime_dependencies() {
  need_docker=0
  need_compose=0
  need_iproute=0
  need_nft=0
  has_command docker || need_docker=1
  has_command ip && has_command ss || need_iproute=1
  has_command nft || need_nft=1
  if [ "$need_docker" -eq 0 ]; then
    docker compose version >/dev/null 2>&1 || need_compose=1
  else
    need_compose=1
  fi

  if [ "$need_docker" -eq 0 ] && [ "$need_compose" -eq 0 ] && [ "$need_iproute" -eq 0 ] && [ "$need_nft" -eq 0 ]; then
    return 0
  fi

  if is_nixos; then
    show_nixos_runtime_instructions
    exit 1
  fi
  manager=$(detect_package_manager) || die "no supported package manager found; install Docker Engine, Docker Compose v2, iproute2 and nftables manually"
  missing=""
  [ "$need_docker" -eq 1 ] && missing="${missing} Docker"
  [ "$need_compose" -eq 1 ] && missing="${missing} Docker-Compose-v2"
  [ "$need_iproute" -eq 1 ] && missing="${missing} iproute2"
  [ "$need_nft" -eq 1 ] && missing="${missing} nftables"
  confirm_dependency_install "$missing" || die "required package installation was declined"

  info "Installing missing runtime packages with %s" "$manager"
  case "$manager" in
    apt-get)
      apt-get update
      packages=""
      [ "$need_docker" -eq 1 ] && packages="$packages docker.io"
      [ "$need_iproute" -eq 1 ] && packages="$packages iproute2"
      [ "$need_nft" -eq 1 ] && packages="$packages nftables"
      if [ "$need_compose" -eq 1 ]; then
        compose_package=$(apt_compose_package) || die "Docker Compose v2 package is unavailable in the configured APT repositories"
        packages="$packages $compose_package"
      fi
      # Package names above are fixed by this script; intentional word splitting.
      DEBIAN_FRONTEND=noninteractive apt-get install -y $packages
      ;;
    dnf|yum)
      packages=""
      [ "$need_docker" -eq 1 ] && packages="$packages docker"
      [ "$need_compose" -eq 1 ] && packages="$packages docker-compose-plugin"
      [ "$need_iproute" -eq 1 ] && packages="$packages iproute"
      [ "$need_nft" -eq 1 ] && packages="$packages nftables"
      "$manager" install -y $packages
      ;;
    zypper)
      packages=""
      [ "$need_docker" -eq 1 ] && packages="$packages docker"
      [ "$need_compose" -eq 1 ] && packages="$packages docker-compose"
      [ "$need_iproute" -eq 1 ] && packages="$packages iproute2"
      [ "$need_nft" -eq 1 ] && packages="$packages nftables"
      zypper --non-interactive install $packages
      ;;
    pacman)
      packages=""
      [ "$need_docker" -eq 1 ] && packages="$packages docker"
      [ "$need_compose" -eq 1 ] && packages="$packages docker-compose"
      [ "$need_iproute" -eq 1 ] && packages="$packages iproute2"
      [ "$need_nft" -eq 1 ] && packages="$packages nftables"
      pacman --noconfirm -Sy --needed $packages
      ;;
    apk)
      packages=""
      [ "$need_docker" -eq 1 ] && packages="$packages docker"
      [ "$need_compose" -eq 1 ] && packages="$packages docker-cli-compose"
      [ "$need_iproute" -eq 1 ] && packages="$packages iproute2"
      [ "$need_nft" -eq 1 ] && packages="$packages nftables"
      apk add $packages
      ;;
  esac
}

start_docker_daemon() {
  if docker info >/dev/null 2>&1; then
    return 0
  fi
  info "Starting Docker Engine"
  if has_command systemctl; then
    systemctl enable --now docker
  elif has_command rc-service; then
    rc-update add docker default >/dev/null 2>&1 || true
    rc-service docker start
  elif has_command service; then
    service docker start
  else
    die "Docker Engine is installed but its daemon is not running; start it and rerun the installer"
  fi
  docker info >/dev/null 2>&1 || die "Docker daemon did not become available"
}

install_runtime_dependencies
has_command docker || die "Docker Engine installation did not provide the docker command"
start_docker_daemon
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 installation did not provide 'docker compose'"
has_command ip || die "iproute2 installation did not provide the ip command"
has_command ss || die "iproute2 installation did not provide the ss command"
has_command nft || die "nftables installation did not provide the nft command"

ensure_tun() {
  if [ ! -c /dev/net/tun ]; then
    has_command modprobe && modprobe tun >/dev/null 2>&1 || true
  fi
  [ -c /dev/net/tun ] || die "/dev/net/tun is unavailable on this VPS"
}

if [ "$INSTALL_ACTION" = cell ]; then
  ensure_tun
  if [ -n "$AWG_HOST_VALUE" ]; then
    valid_endpoint_host "$AWG_HOST_VALUE" || die "invalid --host/AWG_HOST; supply a public IPv4 address or DNS name"
    export AWG_CELL_ENDPOINT="$AWG_HOST_VALUE"
  fi
  if [ -n "$AWG_EGRESS_IPV4_VALUE" ]; then
    export AWG_CELL_EGRESS_IPV4="$AWG_EGRESS_IPV4_VALUE"
  fi
  export AWG_LANG="$AWG_LANG_VALUE"
  if [ -n "$CELL_INVITATION" ]; then
    printf '%s\n' "$CELL_INVITATION" | "$SCRIPT_DIR/install-cell.sh"
    exit
  fi
  exec "$SCRIPT_DIR/install-cell.sh"
fi
[ ! -e .env.cells-cell ] && [ ! -L .env.cells-cell ] \
  && ! docker container inspect network-relay >/dev/null 2>&1 \
  || die 'An AWG-Easy 3 Cell is already installed on this server.'

installed_main_compose() {
  docker compose --project-directory "$EXISTING_INSTALL_DIR" --env-file "$main_record" \
    -f "$EXISTING_INSTALL_DIR/docker-compose.yml" \
    -f "$EXISTING_INSTALL_DIR/docker-compose.cells-main.yml" --profile cells-main "$@"
}

main_has_no_active_cells() {
  docker run --rm --network none --read-only --entrypoint node \
    -v "$EXISTING_INSTALL_DIR/cell-data:/cell-data:ro,z" "$main_image" -e '
      const { CellAwgBootstrapStore } = require("/app/lib/CellAwgBootstrapStore");
      new CellAwgBootstrapStore("/cell-data/bootstrap.json").read().then(({ invitations }) => {
        process.exitCode = Number(invitations.some(row => row.status === "consumed" ||
          (row.status === "pending" && row.expiresAt > Date.now())));
      }).catch(() => { process.exitCode = 2; });' >/dev/null
}

remove_owned_main_policies() {
  docker run --rm --network host --cap-add NET_ADMIN --read-only \
    --tmpfs /tmp:mode=0700,size=32m --entrypoint node \
    -v "$EXISTING_INSTALL_DIR/cell-data:/cell-data:ro,z" "$main_image" -e '
      const { CellNftTransaction } = require("/app/lib/CellNftTransaction");
      const { CellRoutingGuard } = require("/app/lib/CellRoutingGuard");
      const { runNftBatch } = require("/app/lib/NftBatchRunner");
      const { runProcess } = require("/app/lib/ProcessRunner");
      async function remove() {
        const policies = [
          ["bootstrap", "firewall.json", "awg_easy_3_bootstrap", "awg_easy_3_bootstrap_guard"],
          ["permanent", "firewall.json", "awg_easy_3_control", "awg_easy_3_control_guard"],
          ["routing-runtime", "policy.json", "awg_easy_3_routes", "awg_easy_3_routing_guard"],
        ];
        const objects = policies.flatMap(([directory, filename, table, guardTable]) => [
          new CellNftTransaction({ journalPath: `/cell-data/${directory}/${filename}`, table, activateGuard: () => {} }),
          new CellRoutingGuard({ journalPath: `/cell-data/${directory}/guard.json`, table: guardTable }),
        ]);
        const plans = await Promise.all(objects.map(async object => object.plan(object.candidates(await object.load()), null)));
        const nftables = plans.flatMap(plan => plan.batch.nftables);
        if (nftables.length) await runNftBatch(runProcess, JSON.stringify({ nftables }), "/tmp");
        if ((await Promise.all(objects.map(object => object.current()))).some(Boolean)) throw new Error("Main policies still active");
      }
      remove().catch(() => { process.exitCode = 1; });'
}

remove_existing_installation() {
  main_record="$EXISTING_INSTALL_DIR/.env.cells-main"
  remove_main=false
  if [ -e "$main_record" ] || [ -L "$main_record" ]; then
    [ -f "$main_record" ] && [ ! -L "$main_record" ] \
      && [ "$(stat -c '%u:%a:%h' "$main_record")" = '0:600:1' ] \
      && [ -d "$EXISTING_INSTALL_DIR/cell-data" ] && [ ! -L "$EXISTING_INSTALL_DIR/cell-data" ] \
      && [ -d "$EXISTING_INSTALL_DIR/cell-status" ] && [ ! -L "$EXISTING_INSTALL_DIR/cell-status" ] \
      || die 'Cannot verify the Main Node installation record.'
    main_image=$(sed -n 's/^AWG_IMAGE=//p' "$main_record")
    printf '%s\n' "$main_image" | grep -Eq '^sha256:[a-f0-9]{64}$' \
      || die 'Cannot verify the Main Node installation record.'
    remove_main=true
  elif docker container inspect awg-easy-3-main-cell >/dev/null 2>&1; then
    die 'Cannot verify the Main Node installation record.'
  fi
  confirm_data_removal || die "removal cancelled; the existing installation was left unchanged"
  if ! awg_easy_acquire_update_lock; then
    die "an AWG-Easy 3 update is running; wait for it to finish before removing the installation"
  fi
  AWG_EASY_UPDATE_STAGE=
  trap awg_easy_update_cleanup 0
  trap 'awg_easy_update_cleanup; exit 1' HUP INT TERM
  if [ "$remove_main" = true ]; then
    main_has_no_active_cells || die 'Remove connected Cells and let pending invitations expire before removing the Main Node.'
    main_was_running=$(docker inspect -f '{{.State.Running}}' awg-easy-3-main-cell 2>/dev/null || true)
    installed_main_compose stop main-cell
    if ! main_has_no_active_cells; then
      if [ "$main_was_running" = true ]; then installed_main_compose start main-cell; fi
      die 'Remove connected Cells and let pending invitations expire before removing the Main Node.'
    fi
  fi
  info "Disabling the AWG-Easy 3 automatic update hook"
  awg_easy_auto_update_disable
  info "Stopping only the AWG-Easy 3 Compose service"
  if [ "$remove_main" = true ]; then
    installed_main_compose down --remove-orphans
    remove_owned_main_policies || die 'Cannot remove Main Node network policies safely. Installation records were kept.'
  else
    docker compose --project-directory "$EXISTING_INSTALL_DIR" -f "$EXISTING_INSTALL_DIR/docker-compose.yml" down --remove-orphans
  fi
  if ip link show dev awg0 >/dev/null 2>&1; then
    info "Removing the residual owned AWG interface"
    ip link delete dev awg0 || die "failed to remove the owned AWG interface; settings were preserved"
  fi
  if nft list table inet awg_easy_3 >/dev/null 2>&1; then
    info "Removing the residual owned nftables table"
    nft delete table inet awg_easy_3 || die "failed to remove the owned nftables table; settings were preserved"
  fi
  for family in ip ip6; do
    chain=$(nft -a list chain "$family" filter DOCKER-USER 2>/dev/null || true)
    for marker in awg_easy_3_forward_v4 awg_easy_3_return_v4 awg_easy_3_forward_v6 awg_easy_3_return_v6; do
      handles=$(printf '%s\n' "$chain" | awk -v marker="$marker" '
        index($0, "comment \"" marker "\"") {
          for (field = 1; field <= NF; field += 1) if ($field == "handle") print $(field + 1)
        }
      ')
      for handle in $handles; do
        nft delete rule "$family" filter DOCKER-USER handle "$handle" \
          || die "failed to remove an owned Docker compatibility rule; settings were preserved"
      done
    done
  done
  if ip link show dev awg0 >/dev/null 2>&1; then
    die "AWG interface awg0 is still active; settings were preserved so it can be inspected safely"
  fi
  if nft list table inet awg_easy_3 >/dev/null 2>&1; then
    die "owned nftables table inet awg_easy_3 is still active; settings were preserved so it can be inspected safely"
  fi
  case "$EXISTING_INSTALL_DIR" in /|'' ) die "refusing to remove data from an unsafe project path" ;; esac
  rm -rf -- "$EXISTING_INSTALL_DIR/data"
  if [ "$remove_main" = true ]; then
    rm -rf -- "$EXISTING_INSTALL_DIR/cell-data" "$EXISTING_INSTALL_DIR/cell-status"
    rm -f -- "$main_record" /etc/sysctl.d/99-awg-easy-3-main.conf /etc/sysctl.d/99-awg-easy-3-user.conf
  fi
  rm -f -- /etc/sysctl.d/99-awg-easy-3.conf
  rm -f -- /etc/modules-load.d/awg-easy-3.conf
  rm -f -- /usr/local/sbin/awg-easy-3 /etc/awg-easy-3-install-dir
  info "AWG-Easy 3 clients, settings and service were removed"
  message 'Host forwarding values were left unchanged to avoid disrupting other VPS services.\n'
}

install_management_command() {
  printf '%s\n' "$SCRIPT_DIR" > /etc/awg-easy-3-install-dir
  chmod 0644 /etc/awg-easy-3-install-dir
  install -d -m 0755 /usr/local/sbin
  install -m 0755 "$SCRIPT_DIR/awg-easy-3" /usr/local/sbin/awg-easy-3
}

if [ -n "$EXISTING_INSTALL_DIR" ] && { [ "$INSTALL_ACTION" = uninstall ] || [ "$INSTALL_ACTION" = reinstall ]; }; then
  remove_existing_installation
  if [ "$INSTALL_ACTION" = uninstall ]; then
    message 'Uninstallation complete. The project files remain in %s so the installer can be run again.\n' "$EXISTING_INSTALL_DIR"
    exit 0
  fi
fi

ensure_tun

[ ! -e data/state.json ] || die "AWG-Easy 3 is already initialized in %s/data" "$SCRIPT_DIR"
choose_endpoint_host
. "$SCRIPT_DIR/lib/egress-ipv4.sh"
awg_choose_egress_ipv4 || die "outgoing IPv4 must be assigned to the WAN interface and have a usable route"

port_in_use() {
  protocol=$1
  port=$2
  case "$protocol" in
    udp) listeners=$(ss -H -uan "sport = :$port") || die "unable to inspect UDP sockets" ;;
    tcp) listeners=$(ss -H -ltn "sport = :$port") || die "unable to inspect TCP sockets" ;;
    *) die "unsupported port protocol" ;;
  esac
  [ -z "$listeners" ] || return 0
  # Docker can publish a DNAT port without a docker-proxy listening socket.
  container_ids=$(docker ps -q) || die "unable to inspect Docker port ownership"
  if [ -n "$container_ids" ]; then
    # Docker supplies whitespace-separated hexadecimal IDs, not shell code.
    # shellcheck disable=SC2086
    published_ports=$(docker inspect --format '{{range $port, $bindings := .NetworkSettings.Ports}}{{range $bindings}}{{printf "%s %s\n" $port .HostPort}}{{end}}{{end}}' $container_ids) \
      || die "unable to inspect Docker published ports"
    if printf '%s\n' "$published_ports" | awk -v port="$port" -v protocol="$protocol" '
      $1 ~ ("/" protocol "$") && $2 == port { found = 1 }
      END { exit !found }
    '; then
      return 0
    else
      inspect_status=$?
      [ "$inspect_status" -eq 1 ] || die "unable to parse Docker published ports"
    fi
  fi
  return 1
}

random_port_candidate() {
  # Rejection sampling avoids modulo bias: 0..40000 maps to 20000..60000.
  # /dev/urandom and od are supplied by Linux/coreutils or BusyBox, no daemon.
  entropy_attempt=0
  while [ "$entropy_attempt" -lt 32 ]; do
    entropy_attempt=$((entropy_attempt + 1))
    random_value=$(od -An -N2 -tu2 /dev/urandom) || die "unable to read random port data; use --port UDP_PORT"
    # Word splitting trims od's padding. Validate before arithmetic.
    # shellcheck disable=SC2086
    set -- $random_value
    [ "$#" -eq 1 ] || die "invalid random port data; use --port UDP_PORT"
    case "$1" in ''|*[!0-9]*) die "invalid random port data; use --port UDP_PORT" ;; esac
    [ "$1" -le 65535 ] || die "invalid random port data; use --port UDP_PORT"
    if [ "$1" -le 40000 ]; then
      printf '%s\n' "$((20000 + $1))"
      return 0
    fi
  done
  die "unable to choose a random port; use --port UDP_PORT"
}

choose_default_udp_port() {
  if ! port_in_use udp 443; then
    printf '%s\n' 443
    return 0
  fi

  random_attempt=0
  while [ "$random_attempt" -lt 128 ]; do
    random_attempt=$((random_attempt + 1))
    random_candidate=$(random_port_candidate) || return 1
    # Avoid accidentally selecting the well-known old default.
    [ "$random_candidate" -ne 51820 ] || continue
    if ! port_in_use udp "$random_candidate"; then
      printf '%s\n' "$random_candidate"
      return 0
    fi
  done
  die "could not find a free random UDP port after 128 attempts; use --port UDP_PORT"
}

next_free_port() {
  protocol=$1
  candidate=$2
  while [ "$candidate" -le 65535 ]; do
    if ! port_in_use "$protocol" "$candidate"; then
      printf '%s\n' "$candidate"
      return 0
    fi
    candidate=$((candidate + 1))
  done
  candidate=1024
  while [ "$candidate" -lt "$2" ]; do
    if ! port_in_use "$protocol" "$candidate"; then
      printf '%s\n' "$candidate"
      return 0
    fi
    candidate=$((candidate + 1))
  done
  return 1
}

choose_available_port() {
  protocol=$1
  current=$2
  explicit=$3
  label=$4
  if ! port_in_use "$protocol" "$current"; then
    printf '%s\n' "$current"
    return 0
  fi
  suggestion=$(next_free_port "$protocol" "$((current + 1))") || die "no free %s port could be found" "$protocol"
  if [ "$explicit" -eq 1 ]; then
    die "%s port %s is already in use; choose another value (for example %s)" "$label" "$current" "$suggestion"
  fi
  if ! is_interactive; then
    if [ "$protocol" = udp ]; then option=port; else option=panel-port; fi
    die "%s port %s is already in use; rerun with --%s %s" "$label" "$current" "$option" "$suggestion"
  fi
  while :; do
    message '%s port %s is already in use. Enter another port [%s]: ' "$label" "$current" "$suggestion" >&2
    read -r selected
    [ -n "$selected" ] || selected=$suggestion
    if ! valid_port "$selected"; then
      message 'Port must be an integer between 1 and 65535.\n' >&2
      continue
    fi
    if port_in_use "$protocol" "$selected"; then
      message '%s port %s is also in use.\n' "$label" "$selected" >&2
      continue
    fi
    printf '%s\n' "$selected"
    return 0
  done
}

info "Checking interface, subnet, ports and owned object names"
if ip link show dev awg0 >/dev/null 2>&1; then
  die "network interface awg0 already exists; remove or rename the conflicting VPN interface before installation"
fi
if ip -4 route show exact 10.8.0.0/24 | grep -q .; then
  die "VPN subnet 10.8.0.0/24 conflicts with an existing route"
fi
if docker container inspect awg-easy-3 >/dev/null 2>&1; then
  die "Docker container name awg-easy-3 is already in use; the installer will not remove an existing container"
fi
if nft list table inet awg_easy_3 >/dev/null 2>&1; then
  die "nftables table inet awg_easy_3 already exists; the installer will not overwrite an unowned or stale table"
fi

if [ "$AWG_PORT_EXPLICIT" -eq 0 ]; then
  AWG_PORT_VALUE=$(choose_default_udp_port)
  info "Selected AWG UDP port: %s" "$AWG_PORT_VALUE"
else
  AWG_PORT_VALUE=$(choose_available_port udp "$AWG_PORT_VALUE" "$AWG_PORT_EXPLICIT" "$(message 'AWG UDP')")
fi
AWG_PANEL_PORT_VALUE=$(choose_available_port tcp "$AWG_PANEL_PORT_VALUE" "$AWG_PANEL_PORT_EXPLICIT" "$(message 'Panel TCP')")

export AWG_HOST="$AWG_HOST_VALUE"
export AWG_EGRESS_IPV4="$AWG_EGRESS_IPV4_VALUE"
export AWG_PORT="$AWG_PORT_VALUE"
export AWG_PANEL_PORT="$AWG_PANEL_PORT_VALUE"
export AWG_LANG="$AWG_LANG_VALUE"

if [ -n "${AWG_IMAGE:-}" ]; then
  info "Using the explicitly selected local linux/amd64 image"
  docker image inspect "$AWG_IMAGE" >/dev/null 2>&1 \
    || die "AWG_IMAGE does not exist locally; build or load it before installation"
else
  info "Pulling the pinned linux/amd64 image"
  docker compose pull awg-easy
fi

info "Enabling IPv4/IPv6 forwarding"
umask 077
cat > /etc/sysctl.d/99-awg-easy-3.conf <<'EOF'
net.ipv4.ip_forward=1
net.ipv6.conf.all.forwarding=1
EOF
chmod 0644 /etc/sysctl.d/99-awg-easy-3.conf
# BusyBox (Alpine) has no --system option. Apply only our own settings instead
# of reloading unrelated services' sysctl configuration on this VPS.
sysctl -p /etc/sysctl.d/99-awg-easy-3.conf >/dev/null

# Loading TUN once is not enough on minimal hosts: Docker needs the device again
# after reboot. Both systemd and OpenRC read this owned modules-load.d file.
install -d -m 0755 /etc/modules-load.d
printf 'tun\n' > /etc/modules-load.d/awg-easy-3.conf
chmod 0644 /etc/modules-load.d/awg-easy-3.conf

install -d -m 0700 data

info "Creating the first Home profile"
[ -r "$SCRIPT_DIR/lib/selinux-socket-watch.sh" ] || die "SELinux compatibility helper is missing"
. "$SCRIPT_DIR/lib/selinux-socket-watch.sh"
awg_easy_install_selinux_socket_watch || die "unable to install the AWG UAPI SELinux permission"
[ -r "$SCRIPT_DIR/lib/firewalld.sh" ] || die "firewalld compatibility helper is missing"
. "$SCRIPT_DIR/lib/firewalld.sh"
awg_install_wan=$(ip -4 route get 1.1.1.1 | awk '{ for (i=1;i<=NF;i++) if ($i=="dev") { print $(i+1); exit } }')
awg_easy_configure_firewalld "$awg_install_wan" "$AWG_PORT_VALUE" awg0 \
  || die "unable to configure firewalld for AWG"
initialize_panel() {
  docker compose run --rm --no-deps \
    -e AWG_HOST="$AWG_HOST_VALUE" \
    -e AWG_EGRESS_IPV4="$AWG_EGRESS_IPV4_VALUE" \
    -e AWG_PORT="$AWG_PORT_VALUE" \
    -e AWG_PANEL_PORT="$AWG_PANEL_PORT_VALUE" \
    -e AWG_LANG="$AWG_LANG_VALUE" \
    awg-easy init
}
if [ "$INSTALL_ACTION" = restore ]; then
  initialize_panel >/dev/null
else
  initialize_panel
fi

info "Starting AWG-Easy 3"
docker compose up -d awg-easy
awg_easy_wait_healthy || die "AWG-Easy 3 did not become healthy; automatic updates were not enabled"
install_management_command

if [ "$INSTALL_ACTION" = restore ]; then
  "$SCRIPT_DIR/restore.sh" "$RESTORE_ARCHIVE" "$RESTORE_KEY_FILE" \
    || die 'Restore failed. Use awg-easy-3 restore to continue on this server.'
else
  "$SCRIPT_DIR/enable-main-node.sh" && awg_easy_wait_healthy \
    || die 'Main Node startup failed. Use sudo awg-easy-3 enable-main-node to retry.'
fi

if [ -n "${AWG_IMAGE:-}" ]; then
  info "Custom image selected; automatic stable updates are not enabled"
else
  info "Enabling the stable update check after OS boot"
  if awg_easy_auto_update_enable; then
    :
  else
    auto_update_status=$?
    if [ "$auto_update_status" -eq 2 ]; then
      message 'The panel is installed, but this init system has no supported automatic-update hook.\n' >&2
    else
      die "the panel is installed, but its automatic-update hook could not be enabled"
    fi
  fi
fi

message '\nInstallation complete.\n'
message 'AWG endpoint: %s:%s/udp\n' "$AWG_HOST_VALUE" "$AWG_PORT_VALUE"
message 'Panel language: %s\n' "$AWG_LANG_VALUE"
message 'The panel has no public TCP listener. Connect the first Home profile, then open http://10.8.0.1:%s\n' "$AWG_PANEL_PORT_VALUE"
message 'If your provider has a cloud firewall, allow inbound UDP %s manually.\n' "$AWG_PORT_VALUE"
message 'Run sudo awg-easy-3 from any directory to manage, uninstall or reinstall the panel.\n'
if [ "$INSTALL_ACTION" != restore ] && ! "$SCRIPT_DIR/awg-easy-3" first-profile; then
  message 'First profile link unavailable. To retry, run sudo awg-easy-3 first-profile.\n' >&2
fi
if [ -z "${AWG_IMAGE:-}" ]; then
  message 'Automatic stable update checks are enabled when systemd or OpenRC is available.\n'
  message 'Disable them with: sudo awg-easy-3 auto-update disable\n'
fi
