# Changelog

## v1.0.3

- Prepare registered Cells for a future change of AWG transport. The Main Node signs short-lived version and endpoint announcements. After repeated control failures, a Cell can discover a newer release through an outbound-only DHT client.
- Check the pinned controller and current restore authority, expiry and sequence before handing a local update request to the existing host supervisor. The supervisor still requires the latest stable version and a verified signed image. Version confirmation uses AWG.
- Keep the v1.0.2 transport, port assignments and existing client profiles. Allow connected Cells to install this patch before upgrading the Main Node to the single-port release.

## v1.0.2

- Start Cell networking on demand. A Main Node with no Cells or active invitations keeps the panel running without listening on Cell service ports. Existing firewall rules may remain.
- Separate invitation cancellation, signed removal and local revocation. An administrator can revoke access on the Main Node if a Cell cannot acknowledge removal. Keep affected profiles disabled during synchronization and after restarts.
- Allow standalone Main Node backups before first enrollment and after the last revocation.
- Apply login throttling per source and deny browser access to the camera, microphone and geolocation. Reject missing, malformed or all-zero AWG preshared keys.
- Pass the selected installer language to Cell setup in all five languages, with or without an invitation argument.
- Report startup and synchronization failures by phase, distinguish recovery from failure and flush pending diagnostics on shutdown.
- Update installation instructions and screenshots in all five READMEs.

## v1.0.1

- Refresh an enabled legacy systemd update timer while the updater is running. Daily checks start even if the Main Node needs another attempt to start.
- Keep disabled automatic updates disabled. Preserve existing profiles and settings when enabling Main Node support for Cells.

## v1.0.0 — Nodes and Cells

### Networking and recovery

- Manage VPN entry, Internet exit and profile settings from one Main Node. Add Cells with one-time AWG invitations and choose a country-based exit per profile. Cells retain their last applied settings if the Main Node becomes unreachable.
- Use signed BitTorrent DHT locators and authenticated technical relay when direct management connectivity fails. User VPN traffic stays on its configured AWG routes.
- Back up profiles, settings and Cell recovery grants in an encrypted archive with a separate recovery key. Recover on a new server with `install.sh --restore`.
- Use numbered Home groups, a stable internal IPv6 panel address and separate public IPv4 addresses for the client entry point and Internet exit.

### Installation and updates

- Start the Main Node on a standard installation. Install a Cell with `install.sh --slave` and a one-time invitation. Cells follow the Main Node's stable version through authenticated maintenance.
- Prefer UDP port 443 on clean installs. When it is in use, select a free random UDP port in 20000–60000, excluding 51820. Explicit ports and saved endpoints take precedence.
- Check for stable updates after boot and daily on systemd and OpenRC. Preserve profiles, passwords and endpoint settings. An upgrade from a stock `v0.1.6` installation finishes Main Node setup when its boot update hook next runs. That check also installs the daily schedule.
- Localize the installer in five languages, offer the detected public IPv4 and deliver the first profile as a QR code or `.conf` through a one-time local page over SSH.
- Update the AWG engine to `v3.1.20261116`.

### Panel and diagnostics

- Add optional authenticator codes with password-only, password-plus-code and code-only sign-in. SSH password reset restores password sign-in and closes active sessions.
- Introduce translucent Fluent- and Aero-inspired panels over the Pride background. Add tooltips, clearer route controls, profile renaming and ASCII transliteration for downloaded file names.
- Queue bounded anonymous bug reports and deliver summaries through the collector. Keep profile keys, client IPs and raw traffic out of reports.

See the [release notes](docs/releases/v1.0.0.md) for user-facing highlights.

## v0.1.6 — 2026-09-12

- Add per-client GeoIP off/block/allow policies for IPv4 and IPv6 internet traffic, including established connections in both directions, without changing VPN profiles or Home access. Country names and errors are localized in all five panel languages. This is IP filtering, not domain filtering or direct routing.
- Download DB-IP Country Lite automatically, cache validated snapshots atomically and retain the last usable database on update failure. Show database status and attribution in the panel. Active filters fail closed when no usable database is available.
- First enabling GeoIP promotes persistent state to v2. It stays v2 when filters are disabled; v0.1.5 refuses that state rather than silently dropping restrictions. Back up data before enabling GeoIP; an image-only downgrade is not supported afterward.
- Add a startup/retry screen explaining that the panel needs a Home VPN connection. This does not add HTTPS, a service worker or guaranteed offline availability.
- Extend regression coverage with isolated Linux packet checks in CI. Field results and remaining release gates are recorded in docs/GEOIP_DATABASE.md and docs/GEOIP_CHECKPOINT.ru.md; a published release is still pending.

## v0.1.3 — 2026-08-31

- Replace the client enable switch with independent IPv4/IPv6 permissions. Both off removes the peer; profiles, keys, addresses, DNS and routes remain unchanged. Home/Guest stays independent.
- Put the IPv4/IPv6 switches in a collapsed-by-default Access settings section, separate from read-only Diagnostics. Keep the permission mode and Home/Guest group visible, retain open sections and control focus after updates, and translate the new section into all five languages.
- Enforce permissions in both directions in the owned nftables table, including existing connections and local server traffic. Do not change foreign interfaces/rules or create direct fallback, WARP, NAT64 or DNS bypass exceptions.
- Bind the panel to its internal IPv6 address as well as IPv4. Protect the current administration path and the last permitted Home client; translate controls, errors and DNS caveats into all five languages.
- Read legacy clients without regenerating profiles or enabling disabled peers. Persist conservative legacy `enabled` values so manual downgrade cannot silently reopen a blocked family.
- Make installation work on minimal Alpine hosts: apply only the owned sysctl file with BusyBox-compatible options, create the management-command directory, and persist TUN loading across OS boots. Uninstall removes only the owned modules-load file and does not unload modules used by other services.
- Finish the OpenRC one-shot worker without leaving a false crashed-service status; preserve its exit result and avoid clearing a replacement worker's state.
- Add regression and field coverage: 203 local tests, complete Dockerfile build, legacy migration, real AWG family/peer isolation tests and native OpenRC reboot checks on Alpine. User tests confirmed IPv6 blocking/restoration and direct IPv6 with IPv4 blocked; DNS then failed and recovered when IPv4 was restored. This does not establish universal AmneziaVPN DNS compatibility. Final UI changes were tested locally after the test VPS was deleted. See the [release notes](docs/releases/v0.1.3.md), [field report](docs/VPS_TEST_2026-08-31.ru.md) and [implementation/test plan](docs/IP_FAMILIES.ru.md).

## v0.1.2 — 2026-08-30

Includes the diagnostics, installer, boot-time stable updates, credits and original Pride branding from rc.1, and the VPS-tested IPv6 Home forwarding fix from rc.2. Existing ports, profiles and state format are preserved on update. Per-client IPv4/IPv6 switches are not part of this release.

- Hide rates from the main client status line when there is no recent handshake. Preserve measured server send/receive rates in Diagnostics, with an explicit unconfirmed-delivery warning. Disabled peers and unavailable samples do not retain stale rates or invented zero measurements.
- Clarify manual profile-link copying in all five languages while keeping the button labelled “Show link”. Refresh the changed asset URLs to avoid stale browser caches.
- Add regression coverage and synthetic browser previews for residual sending, missing samples, disabled clients and API failures. This is a presentation change; AWG counters and the 150-second recent-handshake criterion are unchanged.
- Replace the invalid Dependabot template with weekly GitHub Actions and Docker base-image PRs. No automatic merging. pnpm 11 dependency updates remain manual pending upstream support; the application image in Compose continues to follow release metadata.
- Publish stable release notes only after the tagged image build succeeds, as already done for RC notes.

Real VPS validation covered Ubuntu/systemd; OpenRC boot integration still needs a real-host field test. The final display-only changes were tested locally in browsers on synthetic data, not redeployed to the destroyed VPS. See the [field report](docs/VPS_TEST_2026-08-30.ru.md) and [release notes](docs/releases/v0.1.2.md).

## v0.1.2-rc.2 — 2026-08-30

Test candidate; field validation continues.

- Fixed a firewall rule-ordering defect found with two actual AWG tunnels on the test VPS: the shared inter-peer drop shadowed the IPv6 Home permit. Both IPv4 and IPv6 Home permits now precede the common isolation rule; Guest traffic remains blocked in both families.
- Added a regression test for permit/drop ordering. The fix does not add the planned per-client IPv4/IPv6 switches.
- Includes the diagnostics, installer, branding and boot-update changes from rc.1. Stable `0.1.1` and `latest` are unchanged.

## v0.1.2-rc.1 — 2026-08-30

Test candidate, not a stable release. VPS validation is still required.

- Clarified recent-handshake status: it is not proof that a device is connected now.
- Serialized diagnostic samples, monotonic rate timing, and reset handling for stale, failed or reset-counter samples.
- Added first-sample and unavailable states, sample intervals and explanations in all five languages. Hidden tabs stop polling; late responses cannot repaint stale data.
- Clean installs select a free random UDP port in 20000-60000, excluding 51820. Explicit and saved ports stay unchanged. Checks include Docker-published ports without a listening proxy.
- The settings command reads saved non-secret parameters instead of stale container environment values, without starting the VPN.
- Added a discreet GitHub credit link for alexsemenovru, without external resources or referrer disclosure.
- Added a default-on stable update check after each OS boot on systemd and OpenRC, with explicit `auto-update enable|disable|status|run` controls. Updates stage and validate the complete release, preserve state, skip deliberately stopped panels, serialize against removal/reinstall, and roll back after a failed health check.
- Hardened updater interruption handling, immutable-image rollback, release validation and lock ownership. Existing locks are never stolen; an orphaned `/run` lock is cleared by reboot. An explicitly installed RC can later move to its matching or newer stable release, but never downgrades to an older stable release.
- **Protection Against Authoritarian Hypocrisy** («Защита от чертей» / «Protección contra la hipocresía autoritaria» / «مقابله با ریاکاری اقتدارگرایانه» / «抵制威权主义的虚伪»): added the approved original SVG mark and static Pride-colour background. The deliberately provocative LGBTQ+/Pride identity needles those who publicly back authoritarian censorship while privately seeking a VPN, and challenges anti-LGBTQ+ intolerance. The software remains technically available to everyone; any self-selection is voluntary. This is the developer's satirical visual and ideological statement, not authentication, traffic filtering or access control. The header mark is inline SVG; favicon and platform icons use standards-compatible files. See [Design philosophy](README.md#design-philosophy). The localized wording corrects the earlier literal translation; the release's implementation and scope are unchanged.

The candidate pins `0.1.2-rc.1` consistently in the installer checkout, package and image. Tag publishing runs tests first and never moves `latest` for an RC. Stable `0.1.1` remains unchanged. See the [VPS test checklist](docs/RELEASE_TEST.ru.md).

## v0.1.1 — 2026-08-25

- Replaced inherited Amnezia artwork with an original AWG-Easy 3 emblem.
- Updated the panel header, favicon, Apple touch icon, web manifest and project screenshot.
- Renamed the installed web application in the manifest from AmneziaWG to AWG-Easy 3.

## v0.1.0 — 2026-08-25

Initial public release of AWG-Easy 3:

- Pinned AmneziaWG 3.1 engine and `linux/amd64` Docker image.
- Clean installer with dependency provisioning, port conflict handling, uninstall and clean reinstall.
- Global `awg-easy-3` management command.
- VPN-only multilingual panel in English, Russian, Persian, Spanish and Simplified Chinese.
- Home/Guest client isolation, profile revocation and live connection diagnostics.
- IPv4 plus automatic IPv6 ULA/NAT66 when the VPS supports IPv6.
- AdGuard DNS defaults and Home-only mDNS/SSDP discovery relay.
- AmneziaVPN `vpn://` profile display and `.conf` download.

Known limitation: multicast discovery visibility depends on the client application using the VPN interface. GeoIP selective routing remains deferred until a safe server-side design is available.
