# AWG-Easy 3

[English](README.md) | [Русский](README.ru.md) | [فارسی](README.fa.md) | [Español](README.es.md) | [简体中文](README.zh-CN.md)

## What is AWG-Easy 3?

An intentionally small Docker web panel for **AmneziaWG 3.x**. This is an independent, non-commercial fork of [JohnnyVBut/awg-easy](https://github.com/JohnnyVBut/awg-easy), rebuilt around clean AWG 3.x installations.

> Current release: **1.0.3**, with AWG engine **v3.1.20261116**. Existing profiles remain valid. See the [release notes](docs/releases/v1.0.3.md).

## At a glance

- Create and export VPN profiles in a browser; manage a panel accessible only inside the VPN.
- Build a private network with Home clients, or give Guest clients Internet-only access.
- Control IPv4/IPv6 per client, inspect live diagnostics, and install or update with a command.
- Use [Cells](#nodes-and-cells) as extra VPN entry points or Internet exits and manage profiles and routes from one Main Node.

[Desktop](assets/screenshot.png) · [Mobile](assets/screenshot-mobile.png) · [Cell removal](assets/screenshot-cells.png)

## Installation and first login

The server needs native Linux on an `amd64` VPS, `/dev/net/tun`, root access, a supported package manager and an available inbound UDP port. The installer uses Linux TUN, forwarding and nftables. FreeBSD, OpenBSD, NetBSD, macOS and WSL are unsupported. When needed, the installer provisions Docker Engine, Docker Compose v2, iproute2 and nftables from the distribution repositories. A separate rootless Podman installation option is planned for the next release.

```bash
git clone https://github.com/alexsemenovru/awg-easy-3.git
cd awg-easy-3
sudo ./install.sh --lang en
```

`--lang` selects the installer language and the initial panel language: `en`, `ru`, `fa`, `es` or `zh-cn`. Docker and system package-manager output may remain in those programs' own language.

In an interactive terminal, the installer offers the detected public IPv4 (recommended), another IPv4, or a DNS name. For unattended installation, use `--host PUBLIC_IP_OR_DOMAIN`; if public IP detection fails, an explicit host is required.

With two public IPv4 addresses, use `--host` for the address in client profiles and `--egress-ipv4` for the second address assigned to the VPS's external interface. VPN clients use that second address when reaching the Internet through this server.

We recommend **AmneziaWG 3.1** for Windows and Android. The installer prints the panel password, an SSH port-forwarding command and a one-time link. Run the command on your computer and open the link in your browser. Download `Home_Admin.conf` for import into AmneziaWG on Windows or Android, or scan the QR code in AmneziaWG on your phone. To issue a new link, run `sudo awg-easy-3 first-profile`.

For `vpn://` links, you can use **[AmneziaVPN 5.0.0.5 or later](https://github.com/amnezia-vpn/amnezia-client/releases)**. The Android app is also on [Google Play](https://play.google.com/store/apps/details?id=org.amnezia.vpn). Get the first profile's link with `sudo awg-easy-3 export-client "Home admin"`.

Allow the selected UDP port in your provider's firewall, connect with the Home profile, then open `http://10.8.0.1:51821` or the internal address printed by the installer.

### If you are installing a [Cell](#nodes-and-cells)

Select **Add [Cell](#nodes-and-cells)** on the Main Node panel and copy the one-time invitation. A regular installation enables the Main Node automatically.

Connect to the separate Linux VPS over SSH. If Git is missing, install it with the system package manager, then run the following commands.

```bash
git clone https://github.com/alexsemenovru/awg-easy-3.git
cd awg-easy-3
sudo ./install.sh --slave
```

Enter the invitation code at the hidden prompt. The installer downloads the image for you. Allow the ports it prints in your provider's firewall.

### Add the panel as an app

Connect a Home VPN profile, open the panel, then use the browser menu: **Install app**, **Add to home screen**, or **Create shortcut** (wording varies). The panel includes a web-app manifest and icons for a standalone window where supported. Installation does not install or start the VPN: a Home connection and panel authentication are still required. IPv4 and IPv6 addresses are different origins and can create separate app entries/sessions.

Automatic PWA installation prompts generally require **HTTPS**; the default private HTTP address does not meet that requirement. Some browsers can still add it as a site app or shortcut; availability and appearance depend on the browser/OS. No service worker, offline profile cache or new public port is added. See [browser installation requirements](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable).

## Update and management

```bash
sudo awg-easy-3 update
```

Update with `sudo awg-easy-3 update`, not `reinstall`: existing clients, keys, password and ports are retained, and disabled clients stay disabled. Manual downgrade may fully disable partially restricted clients to avoid reopening a forbidden family. See the [release notes](docs/releases/v0.1.3.md).

No profile re-import is required. Container replacement can briefly interrupt the VPN connection.

When run again in an interactive terminal, the installer detects its existing installation even when launched from a different fresh clone and offers to keep it, uninstall it, or reinstall it from scratch. The latter two actions require confirmation and permanently delete every AWG-Easy 3 client, key, password, and setting. Non-interactive automation can use `--uninstall` or `--reinstall`. Removal stops only this project's Compose services and deletes their data and sysctl files; Docker itself, foreign containers, images, networks, firewall rules, and the host's current forwarding values are left untouched. Before removing or reinstalling a Main Node, remove its connected [Cells](#nodes-and-cells) and let pending invitations expire.

After installation, run `sudo awg-easy-3` from any directory to open the same management menu. `sudo awg-easy-3 --uninstall` and `sudo awg-easy-3 --reinstall` are also available without locating the project directory.

On systemd and OpenRC installations, the installer enables a stable-release check five minutes after startup, then every 24 hours. systemd uses its timer; OpenRC uses a sleeping service worker. No cron job or extra container is installed. Prereleases are ignored; no replacement occurs when the version is current or the panel was deliberately stopped. A candidate image is downloaded and validated before replacement; clients, keys, password, ports and settings are retained. A download failure leaves the running version untouched, while a failed container health check restores the previous release. Unsupported init systems retain manual updates.

Common commands include `sudo awg-easy-3 start|stop|restart|status|settings|logs|diagnose|update`, plus `reset-password`, `export-client NAME`, `uninstall`, and `reinstall`. Manage the boot check with `sudo awg-easy-3 auto-update status|enable|disable|run`; in particular, `sudo awg-easy-3 auto-update disable` turns the default on-boot check off. Run `sudo awg-easy-3 help` for the complete built-in reference. [Cells](#nodes-and-cells) keep following the Main Node's version, including after a manual Main Node update. An offline Cell updates when it reconnects.

Under **Configuration backup**, you can download an encrypted archive and a separate recovery key file. To move to a new server, run `sudo ./install.sh --restore /path/to/configuration.awgbackup /path/to/recovery-key.txt` with absolute paths to both files. Restore recovers profiles, settings and control of the [Cells](#nodes-and-cells). To reconnect the [Cells](#nodes-and-cells), use the latest backup they acknowledged. See the [restore guide (Russian)](docs/INSTALLATION_RESTORE_20261106.ru.md).

## Technical features

- AWG 3.1 profiles as `.conf` files and QR codes for AmneziaWG, with `vpn://` links for AmneziaVPN.
- Per-client Home/Guest isolation with compact full-tunnel profiles.
- Independent IPv4/IPv6 permissions in Access settings, without re-importing profiles.
- Recent-handshake state, interval-average receive/transmit rates, handshake and endpoint diagnostics without traffic history.
- For each new profile, the panel uses `awg genpsk` to generate a separate random 256-bit `PresharedKey` (PSK). This adds a symmetric secret. Full post-quantum key agreement is not yet supported. Keep the `.conf` file, QR code and `vpn://` link private.
- Requested AdGuard IPv4/IPv6 DNS defaults.
- Automatic IPv6 ULA + scoped NAT66 when VPS IPv6 is usable.
- Home-only mDNS and UPnP/SSDP discovery. UPnP IGD, NAT-PMP, PCP and every form of automatic port opening are intentionally unsupported. Visibility depends on client applications supporting multicast on the VPN interface.
- VPN-only panel at `http://10.8.0.1:51821` and its internal IPv6 address when available. Optional authenticator-app codes support password-only (default), password + code, or code-only sign-in. Codes require a Home connection and use a local TOTP secret; `reset-password` over SSH disables them and ends all sessions. Code-only is not two-factor authentication by itself.
- Dedicated nftables table, narrowly tagged `awg0` rules in Docker's
  `DOCKER-USER` chain when required, and no public Web UI port.
- Pinned `linux/amd64` base images and official AWG source revisions.
- Updates from 0.1.2 retain existing clients. Migration from AWG-Easy 2.x and standard WireGuard are unsupported.

### Client access settings

Expand **Access settings** on a client card to allow IPv4 and IPv6 independently. Both off disables the client; the current mode remains visible when the section is closed. Home/Guest is independent. Changes apply in both directions inside the VPN, including existing connections; keys, profiles, addresses, DNS and routes remain unchanged. The panel protects the current administration path and the last permitted Home client. Internal IPv4/IPv6 panel links are listed under VPN traffic permissions.

**IPv6-only may lose DNS resolution:** AmneziaVPN may apply only its IPv4 DNS fields even when the profile contains IPv6 DNS. Direct IPv6 can still work; enabling IPv4 restores access to IPv4 DNS. For IPv6-only use, we recommend AmneziaWG, which uses the IPv6 DNS servers in the `.conf` file. No DNS bypass, NAT64, WARP or direct fallback is added. The panel cannot control traffic excluded by the client's split-tunnelling rules; disable those filters for baseline tests. Discovery relay uses IPv4 and does not include clients whose IPv4 is blocked.

### GeoIP filtering

Each client's Access settings can disable filtering, block selected countries or allow only those countries. Enter country names in the panel language or two-letter codes, separated by commas, then save. No VPN profile reimport is needed.

This is IP-range filtering, not domain filtering: nftables checks IPv4 and IPv6 in both VPN ↔ internet directions, including established connections. Home access to the panel and other Home clients is unchanged. Applications excluded from the VPN are outside its scope; there is no automatic direct fallback. If traffic needs a different route, keep it in the VPN and use the country-based exit settings to send it through a [Cell](#nodes-and-cells). An IP country does not guarantee a service's nationality, accuracy or protection from VPN detection. Requests to an external DNS resolver may also be blocked.

[DB-IP Country Lite](https://db-ip.com/db/download/ip-to-country-lite) is downloaded and updated automatically. Failed updates retain the previous database; without a usable database, an active filter denies internet access. The panel displays database status. See the [implementation and test report](docs/GEOIP_DATABASE.md).

**Downgrade:** first enabling GeoIP promotes saved state to v2, even if filters are later disabled. Version 0.1.5 cannot read it. Keep a protected data backup before enabling this feature; simply reverting the image is not supported afterward.

### Connection diagnostics

“Recent connection” means a handshake within the last 150 seconds, not a guarantee that the device is still connected. Rates are interval averages in bits/s: ↓ sent to the client, ↑ received from it. Server counters may include control traffic; sending does not prove delivery. The first sample shows “Measuring…”, and a failed or timed-out read shows “Data unavailable” instead of stale rates. Expand the diagnostic details to see the actual sampling interval.

## Nodes and Cells

### How do Nodes and Cells relate to Amnezia Cascade?

Amnezia Cascade gives you an additional address for connecting to an existing VPN server and preserves its exit IP. [How Cascade works](https://wiki.amnezia.host/cascade)

In AWG‑Easy 3, a Cell can accept VPN connections and serve as an internet exit. For example, two users can connect to the same Cell and reach the internet through different servers. In the Nodes and Cells system, which we began developing on 14 September 2026, the owner manages profiles and routes from one panel.

### Set up your own network

You can deploy the Main Node and Cells on Linux VPSs from providers of your choice. When creating a profile, you can choose separately **which server the user connects to** and **which server their traffic exits through**. You can change the exit for an existing profile in the panel.

If some traffic needs a different exit, you can add one GeoIP rule per profile. The rule can cover several countries with one selected exit. The rest of the traffic uses the profile's default exit.

### Cell access and ports in v1.0.3

Check that all Cells reach v1.0.3 while the Main Node still uses the existing ports. If contact is lost, a Cell can discover a newer version through a signed public DHT record. The public IPv4 address, UDP port, software version, transport type, public signing keys and validity period are visible. Commands and startup confirmation travel over AWG. Cells that miss this transition may need a manual update.

With no Cells or live invitations, the Main Node keeps the panel available without listening on Cell ports. Issuing an invitation starts the services. After the last invitation expires or is cancelled and all Cells have been removed, the listeners stop. Firewall permissions may remain. With Cells enabled, bootstrap, control and data use additional UDP ports. Discovery and relay use UDP and TCP. Check the actual ports selected during installation.

You can cancel an unused invitation. **Remove Cell** disables affected profiles and requests confirmation from the Cell. If its server is gone, **Revoke on Main Node** ends access without waiting for a reply. This cannot erase a remote container or its local profiles. Rejoining requires a new invitation.

## Installation options and conflicts

Without `--port` or `AWG_PORT`, a clean installation tries UDP port `443` first. If it is in use, the installer selects a free random UDP port in **20000–60000**, excluding `51820`. The installer checks host sockets and Docker-published ports, then prints the selected endpoint and includes it in client profiles. Allow that UDP port in the VPS/provider firewall. Normal updates preserve the saved port; a clean reinstall selects again unless given an explicit port. A random port is not a guarantee against VPN detection or IP blocking.

Optional `--port`, `--panel-port`, and `--lang en|ru|fa|es|zh-cn` arguments select the AWG UDP port, VPN-only panel TCP port, and interface language. If the default panel TCP port is occupied, an interactive run suggests the next free port and asks for confirmation; an explicitly supplied occupied port remains a strict error. English is the default; Persian uses an RTL layout. Russian, Spanish, and Simplified Chinese are also included.

Supported package managers are APT, DNF, YUM, Zypper, Pacman and APK. NixOS is detected separately: the installer prints a ready-to-use declarative module and low-memory-safe, single-job `nixos-rebuild` instructions instead of editing `configuration.nix`. The installer never removes a conflicting container, interface, route or nftables table; conflicts it cannot resolve safely are reported before host networking is changed.

## Compatibility and field testing

**Hosts with multiple public IP addresses.** The bundled `amneziawg-go` build
preserves the destination address of received UDP packets when splitting UDP GRO
batches, so replies can use the same source IP. If a client reaches the server
but its handshake never completes, compare incoming and outgoing UDP addresses.
An OS route with `src <endpoint-IP>` can be a temporary workaround, but changes
the preferred source for the whole host. Do not treat idle clients' missing
handshakes as a failed service or restart the container solely for that reason.

AWG 3.x profiles require an AWG 3.x-capable client; ordinary WireGuard and older AWG clients are not compatible. AWG-Easy 3 is independent of the client projects.

- **Windows:** [AmneziaWG 3.1.0 or later](https://github.com/amnezia-vpn/amneziawg-windows-client/releases). `.conf` import and IPv4/IPv6 connections were verified with a panel profile.
- **Android:** [AmneziaWG v3.1.20260814 or later](https://github.com/amnezia-vpn/amneziawg-android/releases). `.conf` import, connection and panel access over IPv4 and IPv6 were verified on an Honor 50.
- **Advanced candidate:** [Mihomo 1.19.30](https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.30) implements AWG 3.0/3.1. It needs a matching YAML configuration with `amnezia-wg-option.version: 3`; not every graphical client bundles this core.

Downloaded `.conf` names are transliterated to ASCII. For example, a profile named «Миша» downloads as `Misha.conf`.

**AmneziaVPN 5.0.2.1 on Android:** the Honor 50 comparison found an IPv6 panel timeout, while the same profile worked in the separate AmneziaWG app. Its [Android route processing](https://github.com/amnezia-vpn/amnezia-client/blob/5.0.2.1/client/android/protocolApi/src/main/kotlin/ProtocolConfig.kt) replaces `::/0` with `2000::/3`, excluding the panel's internal ULA address even in All sites mode. Use the IPv4 panel address or the tested Android alternative. This is not a claim about every AmneziaVPN version/platform. Internet access, DNS, Home peer services and discovery require their own tests; opening the panel alone does not certify them.

Earlier field testing, through **0.1.3**. Adds per-client IPv4/IPv6 permissions and collapsible Access settings. Alpine/OpenRC installation, migration and reboots have now been tested on a real VPS, alongside the earlier Ubuntu/systemd coverage. Final UI changes were browser-tested locally after the VPS was deleted. See the [release notes](docs/releases/v0.1.3.md) and [Alpine field report (Russian)](docs/VPS_TEST_2026-08-31.ru.md).

The pinned AWG 3.1 engine, Docker deployment, AmneziaVPN Android import, IPv4/IPv6 connectivity, Home/Guest isolation and profile revocation have been validated on a dedicated VPS. Server-side Home discovery fan-out and SSDP address rewriting have also been validated between two real peers; end-to-end visibility depends on whether the client application sends and receives multicast on the VPN interface.

## Design philosophy

**Protection Against Authoritarian Hypocrisy** — «Защита от чертей» in the Russian original — is the author's deliberately provocative, satirical name for the LGBTQ+/Pride theme. Its target is the hypocrisy of publicly backing an authoritarian regime and its internet censorship while privately seeking tools to get around those same restrictions.

The Pride colours and LGBTQ+ references express the developer's values and the project's cultural identity. The rainbow stays: authoritarian loyalists and anti-LGBTQ+ bigots can decide for themselves whether they want to use it. That discomfort and voluntary self-selection are intentional; this is more than decoration.

The software remains technically available to everyone. The theme does not authenticate users, inspect beliefs, filter traffic or control access. The signature Pride background shows through translucent panels inspired by Fluent and Aero.

## License and attribution

Work in progress and the roadmap are tracked in [DEVELOPMENT.ru.md](DEVELOPMENT.ru.md) (Russian); these changes are not part of the published release yet.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for design notes and [NOTICE](NOTICE) for attribution.
