# blocker-adulte — SafeZone Hardened v3

Interactive web console (React / TypeScript / Vite) that configures and
generates a **plain-text, fully auditable standalone Bash installer**
(`install-safezone-hardened.sh`) for personal Linux machines. No server, no
opaque binary: the console runs in the browser, keeps its configuration in
`localStorage`, and every exported script can be reviewed before running.

Target distributions: Debian/Ubuntu/Mint, Fedora/RHEL/Rocky/Alma,
Silverblue/Atomic (`rpm-ostree`), Arch/Manjaro, openSUSE/SLES, and Alpine.
**systemd** and **nftables** are required in all cases.

> **Testing status.** The automated suite covers the generators, the exported
> scripts, and sandboxed Bash scenarios (`tests/verify_all.mjs`). Only the
> Debian/Ubuntu profile has been verified on real hardware (Ubuntu 26.04); the
> other families are covered by sandbox tests and CI syntax/config checks
> (ShellCheck, `nft -c -f`, `dnsmasq --test`). A QEMU/KVM harness (`tests/vm/`)
> and the `.github/workflows/vm-tests.yml` workflow are provided to replay the
> real scenarios on official cloud images; `alpine` and `atomic` remain
> **experimental** there (known harness limitations, non-blocking jobs, no
> result presented as validated). See [Tests and CI](#tests-and-ci).

---

## Contents

- [Quick start](#quick-start)
- [Language](#language)
- [Supported distributions](#supported-distributions)
- [The nine components](#the-nine-components)
- [Account separation (recommended)](#account-separation-recommended)
- [Blocklists and SafeSearch](#blocklists-and-safesearch)
- [Installation and transactional rollback](#installation-and-transactional-rollback)
- [Installed locations](#installed-locations)
- [Commands on the machine](#commands-on-the-machine)
- [Uninstalling](#uninstalling)
- [Tests and CI](#tests-and-ci)
- [Known limits](#known-limits)
- [Troubleshooting](#troubleshooting)
- [Licence](#licence)

---

## Quick start

```bash
git clone https://github.com/PatrickChoumi/safezone.git
cd safezone
npm ci
npm run dev        # console on http://localhost:3000
```

Other npm scripts: `npm run build` (production bundle in `dist/`),
`npm run preview`, `npm run lint` (`tsc --noEmit`), `npm test`
(`node tests/verify_all.mjs`), `npm run check` (lint + tests + build),
`npm run sync:scripts` (regenerates `src/data/scriptTemplates.ts` from
`src/data/scripts/*.sh`), and `npm run check:scripts` (verifies both stay in
sync).

1. Open the **Linux Bundle & Audit** tab, choose the target distribution,
   profile (`standard`, `strict`, `maximum`), browsers, and blocklists.
2. Download `install-safezone-hardened.sh`, review it, then run it as root:

```bash
chmod +x install-safezone-hardened.sh
sudo bash install-safezone-hardened.sh
```

The installer is **transactional**: it snapshots the existing state, installs
and validates each layer, and triggers a full rollback on failure. Distribution
packages installed in step 1 are not removed by the rollback (package-manager
transactions cannot be safely reversed automatically); this is stated in the
script header.

The console also exports individual artifacts: `blocker-audit`,
`blocker-uninstall`, `blocker-edit`, `blocker-list-update`,
`blocker-safesearch`, `blocker-lockdown-user`, `blocker-os-upgrade` (Atomic),
the nftables rulesets, the NetworkManager dispatcher, the OpenSnitch rules,
`squid-ssl-bump.conf`, `e2guardian-bannedurllist`, and `vm-preflight-test.sh`.

---

## Language

The console UI and the **manual uninstall procedure** generated from the
*Uninstall* tab are available in **French and English** (FR/EN switch at the
top right).

The generated Bash scripts (`install-safezone-hardened.sh`, `blocker-audit`,
`blocker-uninstall`, `logger` journal entries) print their messages in English.
`blocker.conf` has no `BLOCKER_LANG` setting: the console language only drives
the UI and is not propagated to the scripts.

---

## Supported distributions

| Family | Package manager | Initramfs | Testing status |
|---|---|---|---|
| Debian / Ubuntu / Mint | `apt` | initramfs-tools | **Verified on real hardware (Ubuntu 26.04)** + QEMU/KVM VM harness |
| Fedora / RHEL / Rocky / Alma | `dnf` / `yum` | dracut | Sandbox tests (`verify_all.mjs`) + QEMU/KVM VM harness |
| Silverblue 45 / Atomic | `rpm-ostree` | dracut (drop-in only) | Sandbox tests (incl. `rpm-ostree` layering) + **experimental** VM harness (known GRUB/boot failure of the harness, non-blocking) |
| Arch / Manjaro | `pacman` | mkinitcpio | Sandbox tests (`verify_all.mjs`) + QEMU/KVM VM harness |
| openSUSE / SLES | `zypper` | dracut | Sandbox tests (`verify_all.mjs`) + QEMU/KVM VM harness |
| Alpine | `apk` | none | Sandbox tests + **experimental** VM harness (known cloud image boot/SSH failure of the harness; clean OpenRC abort covered by sandbox tests, non-blocking) |

Two requirements are mandatory:

- **systemd**: services, timers, and the `path` unit depend on it. On Alpine
  without systemd (OpenRC), the installer exits cleanly **before any change**
  with an explicit message.
- **nftables**: component 2 is an nftables ruleset (port 53 DNAT, DoT/DoQ/DoH
  rejection, QUIC/Tor/VPN blocking).

Distribution specifics:

- **Arch**: the mkinitcpio hook is added to `HOOKS` only when
  `BLOCKER_MKINITCPIO_HOOK="oui"` is enabled in the console. The original file
  is kept in the transaction directory; if `mkinitcpio -P` fails, it is restored
  and the installer triggers the rollback.
- **Silverblue / Atomic**: binaries and shared data live under
  `/usr/local/{lib,share,sbin}` (persistent via `/var/usrlocal`), missing
  packages are layered with `rpm-ostree install`, Flatpak overrides are
  applied, `restorecon` runs, and `blocker-os-upgrade` provides a safe
  `rpm-ostree upgrade` wrapper. The dracut drop-in is only staged: the
  pre-pivot hook executed in the initramfs requires a custom dracut module and
  `rpm-ostree initramfs --enable` (so component 4 is reported degraded).
- **Alpine**: no initramfs generator (component 4 degraded).
- **openSUSE**: the DNS stub is provided by `systemd-network`.

---

## The nine components

| # | Component | Role |
|---|---|---|
| 1 | **Local DNS resolver** | `dnsmasq` on `127.0.0.1:53` running as user `blocker-adulte`, local + remote blocklists, SafeSearch, RR 64/65 suppression |
| 2 | **DNS & DoH firewall (v4+v6)** | nftables DNAT of port 53 and alternate ports, DoT 853 / DoQ 784, 8853 rejection, DoH/QUIC blocking, `systemd-resolved` drop-in, NetworkManager dispatcher |
| 2b | **Tor and VPN blocking** | Tor authorities (incl. IPv6), WireGuard 51820, OpenVPN 1194, IPsec 500/4500, L2TP, PPTP, optional Tailscale port; private networks exempted |
| 3 | **Browser policies** | One independent JSON file per browser (Firefox, Chrome, Chromium, Brave, Edge), Flatpak overrides, SafeSites, VPN/proxy permissions blocked, `TorDisabled`/`BraveVPNDisabled` on Brave |
| 4 | **Initramfs hook** | Base nftables rules loaded before the root filesystem is mounted (initramfs-tools, dracut, or mkinitcpio depending on the distribution) |
| 5 | **Reaction to reinstallation** | systemd `path` unit `blocker-policies.path` watching the policy directories (+ 5-minute self-heal, Flatpak overrides) |
| 6 | **Resolver watchdog** | `blocker-guard.service` watches `blocker-resolver.service` and nftables; `systemd` restarts both services on failure |
| 7 | **Self-heal timer** | Full pass every 5 min: baseline integrity, policies, nftables, services, `chattr +i` |
| 8 | **auditd logging** | 34 watches (35 on RHEL/Atomic) on protected files, rules, and binaries; records without blocking |

Key points:

- **Tamper-evident baseline (not tamper-proof).** `blocker.conf` and
  `50-perso.conf` are copied to `/var/lib/blocker-adulte/baseline/` with their
  SHA-256 hashes. `blocker-audit` and `blocker-selfheal` verify integrity before
  loading the configuration (falling back to `cmp` if the hash is missing) and
  restore the baseline after an unauthorized change. Root (or anyone with
  `CAP_DAC_OVERRIDE`/`CAP_LINUX_IMMUTABLE`) can always modify or delete both the
  configuration and the baseline: these checks make tampering visible and
  repairable, they are not a cryptographic guarantee against root.
- **Self-heal.** It re-applies `chattr +i` on protected files and the baseline,
  restores policies when needed, quarantines any unmanaged `*.conf` in
  `blocklists/`, reloads nftables, and restarts inactive units (except units
  explicitly `disabled`/`masked`). It respects the removal flag
  `/run/blocker-adulte/uninstall-in-progress` and the Atomic upgrade flag
  (`/run/blocker-adulte/os-upgrade-in-progress`).
- **`/etc/hosts`.** Its contents are never modified; only `chattr +i` is
  applied when `BLOCKER_LOCK_HOSTS` allows it (`auto` by default: skipped on
  Atomic in `auto` mode and when Docker/podman/LXC/Vagrant/cloud-init is
  detected).
- **auditd.** Rules live in `/etc/audit/rules.d/blocker-adulte.rules`. If the
  kernel audit subsystem starts disabled, `auditctl -l` lists the rules without
  collecting events: add `audit=1` to the kernel command line (outside this
  tool’s scope) and check with `auditctl -s`.
- **Default upstream resolvers (AdGuard DNS Family).** The default
  configuration sends locally unblocked queries to `94.140.14.15` and
  `94.140.15.16` (AdGuard DNS Family). It is a **second provider-side layer**
  (family filter, server-side SafeSearch), but **every DNS query not blocked
  locally is sent to these servers**: they see visited domains and the machine’s
  IP address, and may unexpectedly block legitimate sites. For privacy, pick
  another upstream resolver in the configuration tab (or reinstall after
  changing it, or use `blocker-edit commit-config`).

---

## Account separation (recommended)

SafeZone does not remove the root account: it is the recovery path (console,
Live USB, troubleshooting), and a local filter cannot resist root access
anyway. Root **stays available**, but the recommended posture is never to use
it day to day:

- **administrator account** (`<admin>`): member of `sudo`/`wheel`, reserved
  for installation, updates, and legitimate changes;
- **daily account** (`<daily>`): no `sudo`, `wheel`, `docker`, or `lxd`,
  locked against escalation (sudoers deny drop-in + polkit deny rule);
- **root password locked** (`passwd -l root`): root remains reachable through
  recovery procedures when needed, but no longer via a plain `sudo` from the
  daily account.

`blocker-lockdown-user <admin> <daily>` applies this split: removes the daily
account from privileged groups, refuses explicit sudoers rules, locks the root
password, installs a `zz-blocker-deny-<daily>` sudoers drop-in validated by
`visudo` and a polkit deny rule, and records state in
`/var/lib/blocker-adulte/lockdown-state`. The installer offers it in
interactive mode and `blocker-audit` checks the resulting state (groups,
explicit sudoers rules, root lock).

Without this separation, a simple `sudo` on the daily account is enough to
disable SafeZone: anti-impulse locks and blocklists lose most of their effect.

---

## Blocklists and SafeSearch

Configurable remote sources in the console:

- **StevenBlack porn-only** (hosts format);
- **HaGeZi NSFW** (adblock format);
- **OISD NSFW (domainswild2)**;
- **HaGeZi DoH/VPN/Proxy Bypass** (dnsmasq format);
- custom HTTPS URLs (format auto-detected).

`blocker-list-update` downloads and converts the sources into
`20-combined.conf`, deduplicates, rejects a list with fewer than 500 rules or a
drop of more than 50% compared with the previous list, validates with
`dnsmasq --test`, installs atomically, and restarts the resolver. If the restart
fails, the previous list and previous SafeSearch file are restored. The
`blocker-list-update.timer` runs every 12 h and 2 min after boot.

Each feed download is bounded by `BLOCKER_LIST_MAX_BYTES` (50 MiB by default,
minimum 1024 bytes) and `BLOCKER_LIST_TIMEOUT` (60 s by default, minimum 5 s),
using `curl --proto '=https' --max-filesize ... --retry 2`. A failed source or
oversized file is reported (`source lost`) without aborting the other sources;
if at least one source is missing, the update is applied in degraded mode
(`ok-degraded`) and the loss is logged. If the resulting list has fewer than
500 rules, shrinks by more than 50%, or fails `dnsmasq --test`, the previous
list is kept (`rejected-*`).

The outcome of the last attempt is written to
`/var/lib/blocker-adulte/list-update-status` (`LAST_ATTEMPT`, `LAST_SUCCESS`,
`LAST_RESULT`, `LAST_DETAIL`, `LAST_SOURCES_TOTAL`, `LAST_SOURCES_FAILED`,
`LAST_FAILED_URLS`, `LAST_RULES`). `blocker-audit` displays the last success
date (`last success: ...`) and warns about a lost source or a failed update,
without turning a warning into an audit failure.

While installing and restarting the list, `blocker-list-update` creates the
lock `/var/lib/blocker-adulte/list-update-in-progress` (removed by an exit
trap). `blocker-guard` does not restart `dnsmasq` while this lock is fresh,
even if the resolver does not answer yet while loading hundreds of thousands of
rules; a lock older than 15 min (crashed updater) is ignored so the guard can
repair the resolver.

**SafeSearch.** `blocker-safesearch` resolves the official strict hosts
(Google, YouTube, Bing incl. `www2`/`www3`, DuckDuckGo) and writes
`05-safesearch.conf` with the resulting IPv4/IPv6 addresses. Yandex and Brave
Search are excluded (no guaranteed universal DNS VIP) and can be blocked via
`BLOCKER_BLOCK_NO_SAFESEARCH_ENGINES="oui"`. If resolution partially fails,
resolved engines are kept; if no engine resolves, the existing file is kept (or
the script fails if none exists). Disabling `BLOCKER_SAFESEARCH` removes
`05-safesearch.conf` and reloads the resolver.

The personal blocklist lives in
`/var/lib/blocker-adulte/blocklists/50-perso.conf` and is never overwritten by
list updates or self-heal.

Only the five managed files `{00-base,01-upstream,05-safesearch,20-combined,50-perso}.conf`
are accepted in `/var/lib/blocker-adulte/blocklists/` (central registry
`managedFiles.ts`). dnsmasq loads every `*.conf` in that directory: any other
file (for example a hand-written `99-exceptions.conf`) would be an unmanaged
side door. `blocker-selfheal` moves it to `.quarantine`, logs
`blocklist-quarantine` in `events.log`, alerts the webhook when configured, and
restarts the resolver; `blocker-audit` reports a failure while it is present.

### Network, browser and lock options

The configuration tab makes side-effecting choices explicit and shows their
consequence:

- **WebRTC** (`blockWebRtc`, blocked by default): disables
  `media.peerconnection.enabled` in Firefox; unchecking allows in-browser video
  calls at the cost of a possible IP leak outside DNS filtering.
- **Public proxy ports 3128/8080** (`blockPublicProxyPorts`, blocked by
  default): unchecking opens these two ports for local development or a
  corporate proxy; ports 1080/8118/9040 stay closed.
- **GRE/ESP and IKE UDP 500/4500** (`blockGreEsp`, blocked by default):
  unchecking allows professional IPsec VPNs and GRE tunnels; WireGuard,
  OpenVPN, L2TP, and PPTP remain blocked.
- The personal list is **empty by default**; `reddit.com`, `x.com`, etc. are no
  longer added implicitly.

**Anti-impulse locks.** The partner passphrase is derived locally with
PBKDF2-SHA256 (600,000 iterations, random 16-byte salt, minimum 12 characters)
and stored as `pbkdf2-sha256:<iterations>:<salt>:<digest>`; the plaintext
passphrase is never kept. `blocker.conf` and its baseline are written root-only
(`0600`). `blocker-uninstall` and `blocker-edit` ignore any
`BLOCKER_COOLING_OFF_HOURS`, `BLOCKER_PARTNER_HASH`, or
`BLOCKER_PARTNER_SHA256` environment variables and only read these values from
the protected configuration. `blocker-lockdown-user <admin> <daily>` verifies
that an active administrator exists, removes the daily account from `sudo`,
`wheel`, `docker`, and `lxd`, refuses explicit sudoers rules granting it
access, locks the root password, adds a `zz-blocker-deny-<daily>` sudoers
drop-in validated by `visudo`, and a polkit deny rule; the installer offers
this account split in interactive mode and `blocker-audit` checks it.

After a reboot during a cooling-off period, the clock must be checked against
an external reference (synchronized NTP or HTTPS `Date` header): if no
reference is available, the request is reset and the action refused
(fail-closed). The same rule applies to the pause between uninstall Phase 1
and Phase 3.

---

## Installation and transactional rollback

The `install-safezone-hardened.sh` installer:

1. checks root, systemd (Alpine), and takes a `flock` lock;
2. **snapshots** existing files, directories, systemd links, and
   `dnsmasq.service`/`nftables.service` states; if the snapshot fails, it aborts
   **before any mutation**;
3. installs missing dependencies with the distribution package manager;
4. creates the `blocker-adulte` system user (if absent) and directories;
5. writes `blocker.conf`, the baseline and hashes, base and personal lists,
   dnsmasq/resolved configuration, the NetworkManager dispatcher, the three
   nftables rulesets, and includes them in the persistence file
   (`/etc/nftables.conf`, or `/etc/sysconfig/nftables.conf` on RHEL/Atomic);
6. installs initramfs hooks, policy templates, extras, auditd rules, and all
   scripts;
7. writes systemd units, validates dnsmasq, applies policies, enables units,
   and restarts `systemd-resolved`;
8. **commit point**: once the core layers succeed, the transaction is committed
   and the initial blocklist sync runs (non-fatal when offline).

If anything fails before the commit point, the exit trap runs the rollback:
stops/disables units, lifts immutable attributes, deletes nftables tables,
removes paths that did not exist before, restores pre-existing files
byte-for-byte, restores immutable flags and `dnsmasq.service`/`nftables.service`
states, removes the created user, rebuilds the initramfs if it was touched, then
runs `augenrules --load`, `daemon-reload`, and restarts `systemd-resolved`. The
script prints `[ROLLBACK] Complete` or `[ROLLBACK] INCOMPLETE` (in which case the
snapshot is kept for manual inspection).

### systemd unit hardening

The five generated units (`blocker-resolver.service`, `blocker-guard.service`,
`blocker-list-update.service`, `blocker-selfheal.service`,
`blocker-policies.service`) apply `NoNewPrivileges=yes`, `PrivateTmp=yes`,
`ProtectHome=yes`, `ProtectKernelTunables=yes`, `ProtectKernelModules=yes`,
`ProtectControlGroups=yes`, `RestrictSUIDSGID=yes`, `LockPersonality=yes`, and
`RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK`.
`ProtectSystem=full` is added to the read-only services (`blocker-resolver`,
`blocker-guard`, `blocker-list-update`) but intentionally omitted from
`blocker-selfheal` and `blocker-policies.service`, which must write to `/etc`.

### First pass on Silverblue/Atomic

On an `rpm-ostree` system where `dnsmasq`, `nft`, `dig`, `curl`, `chattr`, or
`auditctl` is missing, the first run only layers the packages with
`rpm-ostree install --idempotent --allow-inactive`, then exits cleanly and asks
for a reboot. Since no SafeZone file has been written yet, `TX_STARTED` is reset
to `0` right before the call so the exit trap does not emit a bogus `[ROLLBACK]`.
After rebooting, re-run the same installer to finish installation.

---

## Installed locations

On classic distributions:

```text
/usr/lib/blocker-adulte/            blocker-safesearch, blocker-list-update,
                                    blocker-guard, blocker-selfheal,
                                    blocker-apply-policies
/usr/share/blocker-adulte/          policies/, extras/
/usr/sbin/                          blocker-audit, blocker-edit,
                                    blocker-uninstall, blocker-lockdown-user
/etc/blocker-adulte/blocker.conf
/etc/dnsmasq.d/blocker-adulte.conf
/etc/systemd/resolved.conf.d/blocker-adulte.conf
/etc/NetworkManager/dispatcher.d/90-blocker-adulte
/etc/nftables/blocker-adulte{,-boot,-tunnels}.nft
/etc/audit/rules.d/blocker-adulte.rules
/etc/systemd/system/blocker-*.service
/etc/systemd/system/blocker-*.timer
/etc/systemd/system/blocker-policies.path
/etc/firefox/policies/policies.json
/etc/opt/chrome/policies/managed/blocker-adulte.json
/etc/chromium/policies/managed/blocker-adulte.json
/etc/opt/chromium/policies/managed/blocker-adulte.json
/etc/brave/policies/managed/blocker-adulte.json
/etc/opt/edge/policies/managed/blocker-adulte.json
/var/lib/blocker-adulte/blocklists/{00-base,01-upstream,05-safesearch,20-combined,50-perso}.conf
/var/lib/blocker-adulte/baseline/{blocker.conf,blocker.conf.sha256,50-perso.conf,50-perso.conf.sha256}
/var/lib/blocker-adulte/unlock-request
/var/lib/blocker-adulte/edit-unlock-request
/run/blocker-adulte/
```

Initramfs hooks by distribution:

```text
Debian/Ubuntu   /etc/initramfs-tools/hooks/blocker-adulte
                /etc/initramfs-tools/scripts/init-bottom/blocker-adulte
Fedora/openSUSE /usr/lib/dracut/modules.d/99blocker-adulte/{module-setup.sh,blocker-adulte-prepivot.sh}
Arch            /etc/initcpio/install/blocker-adulte
                /etc/initcpio/hooks/blocker-adulte
                /etc/mkinitcpio.conf (hook added to HOOKS when enabled)
Atomic          /etc/dracut.conf.d/99-blocker-adulte.conf
Alpine          (none)
```

On **Silverblue/Atomic**, replace `/usr/lib` with `/usr/local/lib`, `/usr/share`
with `/usr/local/share`, `/usr/sbin` with `/usr/local/sbin`, and add
`/usr/local/sbin/blocker-os-upgrade`.

Extras in `extras/`: individual OpenSnitch rules
`sz-deny-{tor-stack,vpn-binaries,proxies}.json` (plus
`sz-deny-unmanaged-browsers.json` in the `maximum` profile),
`squid-ssl-bump.conf`, `e2guardian-bannedurllist`, and `vm-preflight-test.sh`.
OpenSnitch rules are deployed to `/etc/opensnitchd/rules/` when that directory
exists.

Third-party files modified: one `include` line in the nftables persistence
file, and — on Arch only, with explicit opt-in — the `blocker-adulte` hook in
`/etc/mkinitcpio.conf`. `/etc/hosts` is never rewritten.

---

## Commands on the machine

```bash
sudo /usr/sbin/blocker-audit                     # full active audit
sudo /usr/sbin/blocker-edit add-domain <domain>  # instant block
sudo /usr/sbin/blocker-edit remove-domain <domain>  # partner lock + delay
sudo /usr/sbin/blocker-edit commit-config        # new locked baseline
sudo /usr/lib/blocker-adulte/blocker-list-update # refresh blocklists
sudo /usr/sbin/blocker-lockdown-user <admin> <daily>
sudo /usr/local/sbin/blocker-os-upgrade         # Atomic only
sudo /usr/sbin/blocker-uninstall <1|2|3|4> [TOKEN]
```

- **`blocker-audit`** checks baseline integrity, systemd units, DNS responses
  (blocks, SafeSearch, RR 64/65, `systemd-resolved` stub, `@8.8.8.8` DNAT),
  nftables tables, DoT/DoH/Tor ports, policies and Flatpak overrides, unmanaged
  browsers, the NetworkManager dispatcher, privilege separation, auditd,
  `20-combined.conf` freshness, the last blocklist success date (`last
  success`), lost sources or failed updates, and any unmanaged `*.conf` file in
  `blocklists/`. Exit code `0` only when no `FAIL` is reported.
- **`blocker-edit`**: adding a domain is instant and atomically refreshes the
  `50-perso.conf` baseline. Removing a domain and `commit-config` require the
  partner passphrase (if configured) and the cooling-off delay, then refresh the
  corresponding baseline.
- **`blocker-lockdown-user`** verifies that an active administrator account
  exists in `sudo`/`wheel`, removes the daily account from `sudo`/`wheel`/`docker`/`lxd`,
  refuses explicit sudoers rules, locks the root password and installs the
  sudoers (`zz-blocker-deny-*`) and polkit deny rules.
- **`blocker-os-upgrade`** (Atomic) sets a flag during the upgrade so self-heal
  does not re-apply `chattr +i`, runs `rpm-ostree upgrade`, reloads/restarts the
  units, and clears the flag.

---

## Uninstalling

`blocker-uninstall` takes a phase number and a token:

```bash
sudo /usr/sbin/blocker-uninstall 1          # prints a token, executes nothing
sudo /usr/sbin/blocker-uninstall 1 A7K2M9   # executes phase 1
```

Phases are strictly ordered (`1 → 2 → 3 → 4`) and the token is randomly drawn on
each request then invalidated after use. If a cooling-off delay is configured,
the first command writes `/var/lib/blocker-adulte/unlock-request` and blocks all
phases until it expires: after a reboot, if the clock cannot be checked against
an external reference (NTP or HTTPS), the request is reset and the phase is
refused (fail-closed). If a PBKDF2-SHA256 partner passphrase lock is configured,
the passphrase is requested before each phase.

| Phase | Effect |
|---|---|
| 1 | Sets `/run/blocker-adulte/uninstall-in-progress`, disables and stops `blocker-guard`, `blocker-resolver`, the timers, and `blocker-policies.path`. DNS is broken until phase 4. |
| 2 | `chattr -i` on protected files, `blocker.conf`, `50-perso.conf`, and baseline copies/hashes. |
| 3 | Removes browser policies, Flatpak overrides, OpenSnitch rules, binaries, systemd units, and enablement links. |
| 4 | Removes the nftables include and the 6 tables, auditd rules, initramfs hooks (on Arch, strips only the `blocker-adulte` token from `HOOKS` without restoring a stale backup), rebuilds the initramfs, removes `/var/lib/blocker-adulte`, the `blocker-adulte` user, then restarts `systemd-resolved`. |

The **equivalent manual procedure** (without `blocker-uninstall`) is generated
by the console’s *Uninstall* tab (“View manual procedure”): it covers all four
phases with paths and commands matching the selected distribution. The
`blocker-uninstall` script itself does not accept a `--manual` option.

---

## Tests and CI

```bash
npm ci
npm run check:scripts    # verify src/data/scripts/*.sh <-> scriptTemplates.ts
npm test                 # node tests/verify_all.mjs
npm run lint             # tsc --noEmit
npm run build            # vite build
npm run check            # lint + tests + build
node tests/verify_all.mjs --export-dir /tmp/safezone-ci
node tests/verify_all.mjs --export-vm-dir /tmp/safezone-vm-installers
```

`tests/verify_all.mjs` generates the real scripts from the TypeScript modules
and runs:

- validation of all 6 OS profiles × 3 hardening profiles: `bash -n`, `sh -n`
  (initramfs hooks), browser/OpenSnitch JSON, nftables rules, systemd units
  (including hardening and the `/etc` write exception), auditd rules, heredoc
  extraction;
- sandboxed Bash functional tests with mocks: installer and rollback (nft,
  dnsmasq, apply-policies, mkinitcpio, snapshot failures, restoration), Atomic
  `rpm-ostree` first pass (`atomic-layering`), blocklist parsers, SafeSearch,
  guard (including the `list-update-in-progress` lock), self-heal,
  `blocker-list-update` (source loss, maximum size, status and last success),
  `blocker-edit`, `blocker-apply-policies`, `blocker-audit`,
  `blocker-uninstall`, `blocker-lockdown-user`, `blocker-os-upgrade`,
  NetworkManager dispatcher, `vm-preflight-test.sh`;
- unit tests for evaluators and validators (domains, IPs, URLs, probes,
  components, manual procedure);
- structural checks for scripts (`src/data/scripts/*.sh` directly analyzable,
  `scriptTemplates.ts` in sync, `managedFiles.ts` as the single registry of
  managed files), `LICENSE`, the npm lockfile, the VM harness, and the
  workflows (`tests/vm/`, `.github/workflows/vm-tests.yml`,
  `.github/workflows/vm-container-tests.yml`).

`--export-vm-dir` exports the 21 `install-<family>-<profile>.sh` installers
(7 VM families × 3 profiles; the `ubuntu` VM family reuses the `debian`
installer profile) used by the VM harness.

GitHub Actions CI (`.github/workflows/ci.yml`) runs on Node 22: `npm ci`
(dependencies pinned by `package-lock.json`), `npm run check:scripts`,
`npm run lint`, `node tests/verify_all.mjs --export-dir /tmp/safezone-ci`,
`npm run build`, then on an Ubuntu runner with real tools: `shellcheck -S
warning` on the `src/data/scripts/*.sh` templates and on the generated scripts,
`nft -c -f` on all three nftables rulesets, `dnsmasq --test` on the generated
configuration, and JSON + regex validation of the OpenSnitch rules.

### Real VM tests (QEMU/KVM)

The `.github/workflows/vm-tests.yml` workflow runs every Sunday at 03:17 UTC
(`schedule`) and remains manually dispatchable (`workflow_dispatch` with
`family` and `profile` filters). It exports the 21 installers and then runs one
job per family. The `.github/workflows/vm-container-tests.yml` workflow
(Docker/libvirt) is scheduled every Sunday at 04:43 UTC. Each VM boots an
official cloud image (QEMU/KVM when `/dev/kvm` is available, otherwise the
documented TCG fallback):

| Family | Image | Provisioning |
|---|---|---|
| `ubuntu` | Ubuntu 26.04 LTS cloudimg amd64 | cloud-init NoCloud |
| `debian` | Debian 13 genericcloud amd64 | cloud-init NoCloud |
| `rhel` | Fedora Cloud Base 43 | cloud-init NoCloud |
| `arch` | Arch Linux cloudimg | cloud-init NoCloud |
| `suse` | openSUSE Tumbleweed Minimal VM Cloud | cloud-init NoCloud |
| `alpine` | Alpine 3.25 cloudinit | cloud-init NoCloud |
| `atomic` | Fedora Silverblue 45 QCOW2 | Ignition via `-fw_cfg opt/com.coreos/config` |

`tests/vm/run-vm-test.sh` downloads the image, verifies its SHA-256 or SHA-512
checksum, creates a `qcow2` overlay and an ephemeral SSH key, forwards SSH via a
local port, and collects serial/QEMU/guest logs as artifacts.
`tests/vm/guest-test.sh` runs, for each profile:

- `alpine` (intended scenario, **not validated in VM**: the cloud image fails
  at boot/SSH in the harness): verifies that the installer aborts cleanly
  without systemd (`Alpine/OpenRC without systemd detected`) and makes no
  changes;
- `atomic` (intended scenario, **not validated in VM**: the harness fails at
  GRUB boot): first-pass `rpm-ostree install` without a bogus rollback, VM
  reboot, second pass after reboot;
- systemd families: injected rollback (an `nft` wrapper failing once on
  `nft -f`), byte-for-byte restoration check of the persistence file and
  no-leftover checks, real installation, `vm-preflight-test.sh --post`,
  `blocker-audit`, behavioural guard test with `kill -STOP` on `dnsmasq` (fresh
  `list-update-in-progress` lock ignored, lock older than 15 min repaired),
  injected list status checked through `blocker-audit` (`last success` date,
  lost source and failed update reported without failing the audit),
  quarantine of an unmanaged `99-exceptions.conf` by `blocker-selfheal`,
  idempotent re-install, second audit, then 4-phase uninstall with tokens and
  `BLOCKER_COOLING_OFF_HOURS=0`, and finally a zero-residue check.

The `alpine` and `atomic` families are marked experimental
(`continue-on-error`); the essential families (`ubuntu`, `debian`, `rhel`,
`arch`, `suse`) are blocking. A failure of the `alpine`/`atomic` jobs does not
indicate a SafeZone regression: these are known harness limitations (Alpine
cloud image boot/SSH, GRUB on Silverblue) and those families are **not**
presented as validated in VM. These VM tests require a runner with QEMU/KVM and
network access; without `/dev/kvm`, the TCG fallback is much slower.

---

## Known limits

Permanent limits, displayed by the console:

- root access, a Live USB, or another OS physically bypasses any local filter;
- direct access by IP address escapes DNS filtering;
- a private DoH endpoint on an unknown IP would get through;
- an encrypted VPN or proxy on TCP port 443 is indistinguishable from normal
  HTTPS;
- Tor via manually entered obfs4/Snowflake bridges bypasses public authorities;
- another device (phone, 4G hotspot) is out of reach;
- adult content hosted on general-purpose platforms (Reddit, X, Tumblr,
  Discord…) cannot be filtered by DNS: use the personal list
  (`blocker-edit add-domain`).

Technical limits:

- `chattr +i` requires a compatible filesystem (ext4, xfs, btrfs); on others,
  immutability is skipped without disabling the other components.
- Snap/Flatpak browsers may ignore policies depending on their version (check
  `about:policies` / `chrome://policy`).
- Silverblue/Atomic: component 4 stays degraded until a custom pre-pivot dracut
  module is packaged and enabled via `rpm-ostree initramfs --enable`.
- Alpine: no initramfs hook (component 4 degraded), and OpenRC is not
  supported.
- Plaintext IPv6 DNS is dropped (forcing IPv4 to `127.0.0.1:53`) rather than
  redirected.
- auditd may require `audit=1` on the kernel command line to actually collect
  events.
- VM tests rely on official cloud images; they do not cover every hardware
  variant or corporate firewall, and the `alpine` and `atomic` families are
  marked experimental (TCG fallback may be used when KVM is unavailable) with
  known harness failures: Alpine cloud image boot/SSH and GRUB on Silverblue.

---

## Troubleshooting

| Symptom | Check |
|---|---|
| No DNS resolution at all | `systemctl status blocker-resolver`, `journalctl -u blocker-resolver -n 50`, `dnsmasq --test --conf-file=/etc/dnsmasq.d/blocker-adulte.conf`, `nft list table ip blocker_adulte_nat` |
| A protected file cannot be removed | `sudo chattr -i <file>` or use `blocker-uninstall` (phase 2) |
| A legitimate site is blocked | If it comes from the personal list: `sudo /usr/sbin/blocker-edit remove-domain <domain>` (subject to the partner passphrase and delay). No exception file is accepted in `blocklists/`: an unknown `*.conf` there is quarantined by self-heal and reported as a failure by `blocker-audit`. A single domain from an aggregate list cannot be removed (by design): adjust the sources via `blocker-edit commit-config` |
| A browser ignores its policy | `about:policies` (Firefox) or `chrome://policy` (Chromium); re-run `blocker-apply-policies` |
| Component 4 degraded on Arch | Enable `BLOCKER_MKINITCPIO_HOOK` in the console, re-export and reinstall, or add `blocker-adulte` to `HOOKS` and run `mkinitcpio -P` |
| auditd installed but no events | Check `auditctl -s`; add `audit=1` to the kernel command line |
| Check that everything is clean | `sudo /usr/sbin/blocker-audit`, then after uninstall: `find / -xdev -name '*blocker-adulte*'`, `systemctl list-units --all 'blocker-*'`, `nft list ruleset \| grep blocker` |

---

## Licence

Public domain / CC0 1.0 Universal — see the [`LICENSE`](LICENSE) file. Personal tool, provided without warranty.
