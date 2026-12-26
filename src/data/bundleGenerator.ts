import type { BlockerConfig } from '../types';
import { renderScript } from './scriptRenderer';
import { OS_PROFILES, SAFESEARCH_ENTRIES } from './repoData';
import {
  buildAuditdRules,
  buildBaseBlocklistConf,
  buildBlockerConf,
  buildChromiumFamilyPolicy,
  buildDnsmasqConf,
  buildE2GuardianBannedUrls,
  buildFirefoxPolicy,
  buildNetworkManagerDispatcher,
  buildNftablesBoot,
  buildNftablesMain,
  buildNftablesTunnels,
  buildPersonalBlocklistConf,
  buildResolvedDropIn,
  buildSquidSslBumpConf,
  buildUpstreamConf,
  getOpenSnitchRuleFiles,
} from './generators';

// Self-contained, plain-text, auditable Linux scripts (SafeZone Hardened v3)
// Supports traditional mutable distros AND immutable/atomic distros (Fedora Silverblue 45 / rpm-ostree).

function getPaths(isAtomic: boolean) {
  return {
    libDir: isAtomic ? '/usr/local/lib/blocker-adulte' : '/usr/lib/blocker-adulte',
    shareDir: isAtomic ? '/usr/local/share/blocker-adulte' : '/usr/share/blocker-adulte',
    sbinDir: isAtomic ? '/usr/local/sbin' : '/usr/sbin',
  };
}

export function buildSafeSearchScript(isAtomic = false): string {
  const { libDir } = getPaths(isAtomic);
  const safeSearchMappings = SAFESEARCH_ENTRIES.map(
    (entry) => `    "${entry.strictHost}|${entry.domains.join(' ')}"`
  ).join('\n');
  return renderScript("blocker-safesearch.sh", [
    libDir,
    safeSearchMappings,
  ]);
}

export function buildListUpdateScript(isAtomic = false): string {
  const { libDir } = getPaths(isAtomic);
  return renderScript("blocker-list-update.sh", [
    libDir,
  ]);
}

export function buildGuardScript(isAtomic = false): string {
  const { libDir } = getPaths(isAtomic);
  return renderScript("blocker-guard.sh", [
    libDir,
  ]);
}

export function buildSelfHealScript(isAtomic = false): string {
  const { libDir } = getPaths(isAtomic);
  return renderScript("blocker-selfheal.sh", [
    libDir,
  ]);
}

export function buildBlockerEditScript(isAtomic = false): string {
  const { sbinDir } = getPaths(isAtomic);
  return renderScript("blocker-edit.sh", [
    sbinDir,
  ]);
}

export function buildApplyPoliciesScript(isAtomic = false): string {
  const { libDir, shareDir } = getPaths(isAtomic);
  return renderScript("blocker-apply-policies.sh", [
    libDir,
    shareDir,
  ]);
}

export function buildAtomicUpgradeWrapper(): string {
  return renderScript("blocker-os-upgrade.sh", []);
}

export function buildLockdownUserScript(isAtomic = false): string {
  const { sbinDir } = getPaths(isAtomic);
  return renderScript("blocker-lockdown-user.sh", [
    sbinDir,
  ]);
}

export function buildAuditScript(
  isAtomic = false,
  osFamily: BlockerConfig['osFamily'] = isAtomic ? 'atomic' : 'debian'
): string {
  const { sbinDir } = getPaths(isAtomic);
  const auditWatchCount = osFamily === 'rhel' || osFamily === 'atomic' ? 35 : 34;
  return renderScript("blocker-audit.sh", [
    sbinDir,
    auditWatchCount,
  ]);
}

export function buildHardenedUninstallScript(config: BlockerConfig): string {
  const profile = OS_PROFILES[config.osFamily];
  const isAtomic = config.osFamily === 'atomic';
  const { libDir, shareDir, sbinDir } = getPaths(isAtomic);
  const initramfsTool = profile.initramfsRebuild.split(' ')[0];
  const initramfsRemoval =
    config.osFamily === 'arch'
      ? `if [[ -f /etc/mkinitcpio.conf ]]; then
            if grep -qE '^HOOKS=\\(([^)]*[[:space:]])?blocker-adulte([[:space:]]|\\))' /etc/mkinitcpio.conf; then
                command -v chattr >/dev/null 2>&1 && chattr -i /etc/mkinitcpio.conf 2>/dev/null || true
                if ! sed -i -E '/^HOOKS=\\(/{
                    :a
                    s/^(HOOKS=\\()blocker-adulte([[:space:]]+|\\))/\\1\\2/
                    ta
                    s/^([^)]*[[:space:]])blocker-adulte([[:space:]]+|\\))/\\1\\2/
                    ta
                    s/^(HOOKS=\\()[[:space:]]+/\\1/
                    :b
                    s/^([^)]*)[[:space:]]{2,}([^)]*\\).*)$/\\1 \\2/
                    tb
                    s/^([^)]*[^[:space:]])[[:space:]]+\\)/\\1)/
                }' /etc/mkinitcpio.conf; then
                    echo "[uninstall] ERROR: failed to remove blocker-adulte hook from /etc/mkinitcpio.conf" >&2
                    UNINSTALL_RC=1
                fi
            fi
        fi
        rm -f /etc/mkinitcpio.conf.avant-blocker-adulte
        if [[ -f /etc/mkinitcpio.conf ]] && grep -qE '^HOOKS=\\(([^)]*[[:space:]])?blocker-adulte([[:space:]]|\\))' /etc/mkinitcpio.conf; then
            echo "[uninstall] ERROR: blocker-adulte hook still present in /etc/mkinitcpio.conf" >&2
            UNINSTALL_RC=1
        elif command -v mkinitcpio >/dev/null 2>&1; then
            if mkinitcpio -P; then
                echo "[uninstall] mkinitcpio -P rebuilt initramfs without blocker-adulte hook."
            else
                echo "[uninstall] ERROR: mkinitcpio -P failed after removing blocker-adulte hook" >&2
                UNINSTALL_RC=1
            fi
        fi`
      : isAtomic
      ? '# On atomic OS, leave initramfs rebuild manual (rpm-ostree initramfs --disable if enabled)'
      : config.osFamily === 'alpine'
      ? '# Alpine has no dracut/initramfs generator; nothing to rebuild.'
      : `if command -v ${initramfsTool} >/dev/null 2>&1; then
            if ! ${profile.initramfsRebuild}; then
                echo "[uninstall] ERROR: initramfs rebuild (${profile.initramfsRebuild}) failed" >&2
                UNINSTALL_RC=1
            fi
        else
            echo "[uninstall] WARN: ${initramfsTool} not found; skipping initramfs rebuild" >&2
        fi`;
  return renderScript("blocker-uninstall.sh", [
    sbinDir,
    config.coolingOffHours,
    Math.max(0, config.coolingOffHours),
    config.partnerPasswordHash,
    libDir,
    shareDir,
    profile.nftPersistFile,
    initramfsRemoval,
    profile.userdelCommand,
  ]);
}

function buildInitramfsInstallSnippet(config: BlockerConfig): string {
  if (config.osFamily === 'debian') {
    return `echo "[initramfs] Installing initramfs-tools early-boot DNS/DoT guard (skuid-free)..."
install -d -m 0755 /etc/initramfs-tools/hooks /etc/initramfs-tools/scripts/init-bottom
cat <<'__SZ_EOF__' > /etc/initramfs-tools/hooks/blocker-adulte
#!/bin/sh
PREREQ=""
prereqs() { echo "$PREREQ"; }
case "\${1:-}" in prereqs) prereqs; exit 0 ;; esac
. /usr/share/initramfs-tools/hook-functions
command -v nft >/dev/null 2>&1 && copy_exec "$(command -v nft)" /sbin
for mod in nf_tables nf_nat nft_chain_nat nft_reject nft_reject_inet nf_reject_ipv4 nf_reject_ipv6 nft_compat; do
    manual_add_modules "$mod" 2>/dev/null || true
done
[ -f /etc/nftables/blocker-adulte-boot.nft ] && copy_file config /etc/nftables/blocker-adulte-boot.nft /etc/nftables/blocker-adulte-boot.nft
__SZ_EOF__
cat <<'__SZ_EOF__' > /etc/initramfs-tools/scripts/init-bottom/blocker-adulte
#!/bin/sh
PREREQ=""
prereqs() { echo "$PREREQ"; }
case "\${1:-}" in prereqs) prereqs; exit 0 ;; esac
if [ -x /sbin/nft ] && [ -f /etc/nftables/blocker-adulte-boot.nft ]; then
    /sbin/nft -f /etc/nftables/blocker-adulte-boot.nft 2>/dev/null || true
fi
__SZ_EOF__
chmod 0755 /etc/initramfs-tools/hooks/blocker-adulte /etc/initramfs-tools/scripts/init-bottom/blocker-adulte
command -v update-initramfs >/dev/null 2>&1 && update-initramfs -u || true`;
  }

  if (config.osFamily === 'atomic') {
    return `echo "[initramfs] Atomic OS detected — staging dracut drop-in (do NOT run dracut --force)."
install -d -m 0755 /etc/dracut.conf.d
cat <<'__SZ_EOF__' > /etc/dracut.conf.d/99-blocker-adulte.conf
# SafeZone early-boot skuid-free nftables ruleset for Fedora Silverblue / Atomic.
# NOTE: install_items alone stages the rules file; loading it pre-pivot also requires
# the nft binary and a pre-pivot dracut hook baked via rpm-ostree initramfs --enable.
install_items+=" /etc/nftables/blocker-adulte-boot.nft "
__SZ_EOF__
echo "  NOTE: install_items alone does NOT execute nft in initramfs on Silverblue."
echo "        For early-boot enforcement before pivot_root, package a dracut pre-pivot module"
echo "        including nft + /etc/nftables/blocker-adulte-boot.nft, then enable rpm-ostree initramfs."`;
  }

  if (config.osFamily === 'rhel' || config.osFamily === 'suse') {
    return `echo "[initramfs] Installing dracut early-boot module (skuid-free)..."
install -d -m 0755 /usr/lib/dracut/modules.d/99blocker-adulte
cat <<'__SZ_EOF__' > /usr/lib/dracut/modules.d/99blocker-adulte/module-setup.sh
#!/bin/bash
check() { return 0; }
depends() { return 0; }
install() {
    command -v nft >/dev/null 2>&1 && inst_binary "$(command -v nft)"
    [[ -f /etc/nftables/blocker-adulte-boot.nft ]] && inst_simple /etc/nftables/blocker-adulte-boot.nft
    # shellcheck disable=SC2154
    inst_hook pre-pivot 99 "$moddir/blocker-adulte-prepivot.sh"
}
__SZ_EOF__
cat <<'__SZ_EOF__' > /usr/lib/dracut/modules.d/99blocker-adulte/blocker-adulte-prepivot.sh
#!/bin/sh
if command -v nft >/dev/null 2>&1 && [ -f /etc/nftables/blocker-adulte-boot.nft ]; then
    nft -f /etc/nftables/blocker-adulte-boot.nft 2>/dev/null || true
fi
__SZ_EOF__
chmod 0755 /usr/lib/dracut/modules.d/99blocker-adulte/*.sh
command -v dracut >/dev/null 2>&1 && dracut --force --regenerate-all || true`;
  }

  if (config.osFamily === 'arch') {
    return `echo "[initramfs] Installing mkinitcpio hook files (skuid-free)..."
install -d -m 0755 /etc/initcpio/install /etc/initcpio/hooks
cat <<'__SZ_EOF__' > /etc/initcpio/install/blocker-adulte
#!/bin/bash
build() {
    add_module nf_tables
    add_module nft_reject_inet
    add_module nf_reject_ipv4
    add_module nf_reject_ipv6
    command -v nft >/dev/null 2>&1 && add_binary "$(command -v nft)"
    [[ -f /etc/nftables/blocker-adulte-boot.nft ]] && add_file /etc/nftables/blocker-adulte-boot.nft
    add_runscript
}
help() { echo "Loads SafeZone early-boot nftables rules before user login."; }
__SZ_EOF__
cat <<'__SZ_EOF__' > /etc/initcpio/hooks/blocker-adulte
#!/bin/sh
run_latehook() {
    if command -v nft >/dev/null 2>&1 && [ -f /etc/nftables/blocker-adulte-boot.nft ]; then
        nft -f /etc/nftables/blocker-adulte-boot.nft 2>/dev/null || true
    fi
}
__SZ_EOF__
${config.mkinitcpioHook ? `if [[ -f /etc/mkinitcpio.conf ]]; then
    MKINITCPIO_CHANGED=0
    if ! grep -qE '^HOOKS=\\(([^)]*[[:space:]])?blocker-adulte([[:space:]]|\\))' /etc/mkinitcpio.conf; then
        cp -a /etc/mkinitcpio.conf "\${TX_STAGE}/mkinitcpio.conf.orig"
        sed -i -E 's/^(HOOKS=\\([^)]*)\\)/\\1 blocker-adulte)/' /etc/mkinitcpio.conf
        MKINITCPIO_CHANGED=1
    fi
    if command -v mkinitcpio >/dev/null 2>&1; then
        if ! mkinitcpio -P; then
            echo "[initramfs] ERROR: mkinitcpio -P failed; restoring /etc/mkinitcpio.conf." >&2
            if [[ "\${MKINITCPIO_CHANGED}" -eq 1 && -f "\${TX_STAGE}/mkinitcpio.conf.orig" ]]; then
                cp -a "\${TX_STAGE}/mkinitcpio.conf.orig" /etc/mkinitcpio.conf || true
            fi
            exit 1
        fi
    fi
fi` : '# BLOCKER_MKINITCPIO_HOOK="non" — add blocker-adulte to HOOKS in /etc/mkinitcpio.conf and run mkinitcpio -P.'}`;
  }

  return '# No initramfs generator on Alpine';
}

export function buildVmPreflightScript(isAtomic = false): string {
  const { sbinDir } = getPaths(isAtomic);
  return renderScript("vm-preflight-test.sh", [
    sbinDir,
  ]);
}

export function buildSelfContainedInstaller(
  config: BlockerConfig,
  personalDomains: string[]
): string {
  const profile = OS_PROFILES[config.osFamily];
  const isAtomic = config.osFamily === 'atomic';
  const { libDir, shareDir, sbinDir } = getPaths(isAtomic);

  const blockerConf = buildBlockerConf(config);
  const upstreamConf = buildUpstreamConf(config);
  const dnsmasqConf = buildDnsmasqConf(config);
  const resolvedConf = buildResolvedDropIn();
  const baseBlocklist = buildBaseBlocklistConf(config);
  const personalBlocklist = buildPersonalBlocklistConf(personalDomains, 'en');
  const nftMain = buildNftablesMain(config);
  const nftBoot = buildNftablesBoot(config);
  const nftTunnels = buildNftablesTunnels(config);
  const firefoxPolicy = buildFirefoxPolicy(config);
  const chromePolicy = buildChromiumFamilyPolicy(config, 'chrome');
  const chromiumPolicy = buildChromiumFamilyPolicy(config, 'chromium');
  const bravePolicy = buildChromiumFamilyPolicy(config, 'brave');
  const edgePolicy = buildChromiumFamilyPolicy(config, 'edge');
  const auditRules = buildAuditdRules(isAtomic, config.osFamily);
  const openSnitchFiles = getOpenSnitchRuleFiles();
  const nmDispatcher = buildNetworkManagerDispatcher();
  const squidConf = buildSquidSslBumpConf();
  const e2Urls = buildE2GuardianBannedUrls();
  const initramfsRebuildCmd = profile.initramfsRebuild.replace(/#.*$/, '').trim();
  const initramfsTouchedMark =
    config.osFamily === 'debian'
      ? 'if command -v update-initramfs >/dev/null 2>&1; then TX_INITRAMFS_TOUCHED=1; fi'
      : config.osFamily === 'rhel' || config.osFamily === 'suse'
      ? 'if command -v dracut >/dev/null 2>&1; then TX_INITRAMFS_TOUCHED=1; fi'
      : config.osFamily === 'arch' && config.mkinitcpioHook
      ? 'if [[ -f /etc/mkinitcpio.conf ]] && command -v mkinitcpio >/dev/null 2>&1; then TX_INITRAMFS_TOUCHED=1; fi'
      : '';

  const installPkgCmd =
    config.osFamily === 'debian'
      ? 'env DEBIAN_FRONTEND=noninteractive apt-get update && env DEBIAN_FRONTEND=noninteractive apt-get install -y -o Dpkg::Options::="--force-confdef" -o Dpkg::Options::="--force-confold" dnsmasq-base nftables auditd bind9-dnsutils e2fsprogs diffutils curl openssl </dev/null'
      : config.osFamily === 'rhel'
      ? 'dnf install -y dnsmasq nftables audit bind-utils e2fsprogs diffutils curl openssl'
      : config.osFamily === 'atomic'
      ? `MISSING_PKGS=""
for pair in "dnsmasq:dnsmasq" "nft:nftables" "dig:bind-utils" "cmp:diffutils" "curl:curl" "chattr:e2fsprogs" "auditctl:audit" "openssl:openssl"; do
    cmd="\${pair%%:*}"; pkg="\${pair#*:}"
    command -v "\${cmd}" >/dev/null 2>&1 || MISSING_PKGS="\${MISSING_PKGS} \${pkg}"
done
if [[ -n "\${MISSING_PKGS// /}" ]]; then
    echo "Layering missing packages via rpm-ostree:\${MISSING_PKGS}"
    # No SafeZone files have been written yet: disable rollback so a clean
    # layering exit (or rpm-ostree failure) never reports a false rollback.
    TX_STARTED=0
    rpm-ostree install --idempotent --allow-inactive \${MISSING_PKGS}
    echo "IMPORTANT: Reboot your Fedora Silverblue system, then re-run this script to finish activating dnsmasq/nftables."
    exit 0
fi`
      : config.osFamily === 'arch'
      ? 'pacman -Sy --noconfirm && pacman -S --needed --noconfirm dnsmasq nftables audit bind e2fsprogs diffutils curl openssl'
      : config.osFamily === 'suse'
      ? 'zypper --non-interactive install dnsmasq nftables audit bind-utils e2fsprogs diffutils curl openssl'
      : 'apk add dnsmasq nftables audit bind-tools e2fsprogs diffutils curl openssl';

  return renderScript("install-safezone-hardened.sh", [
    profile.name,
    config.profile,
    libDir,
    sbinDir,
    config.osFamily === 'alpine' ? `if ! command -v systemctl >/dev/null 2>&1 || [[ ! -d /run/systemd/system ]]; then
    echo "ERROR: Alpine/OpenRC without systemd detected. SafeZone currently requires systemd; aborting cleanly with zero changes." >&2
    exit 1
fi` : '',
    isAtomic ? '# On atomic OS, initramfs is not rebuilt automatically during install.' : 'TX_INITRAMFS_TOUCHED=0',
    profile.nftPersistFile,
    profile.userdelCommand,
    isAtomic ? '# On atomic OS, dracut drop-in already removed; initramfs was not rebuilt.' : `if [[ "\${TX_INITRAMFS_TOUCHED}" -eq 1 ]]; then
        if ! ${initramfsRebuildCmd} >/dev/null 2>&1; then
            echo "[ROLLBACK] ERROR: failed to rebuild initramfs" >&2
            RB_FAIL=1
        fi
    fi`,
    shareDir,
    profile.pkgMgr,
    installPkgCmd,
    blockerConf,
    upstreamConf,
    baseBlocklist,
    personalBlocklist,
    dnsmasqConf,
    resolvedConf,
    nmDispatcher,
    nftMain,
    nftBoot,
    nftTunnels,
    config.blockTunnels ? 'nft -c -f /etc/nftables/blocker-adulte-tunnels.nft' : '# Tunnels rules disabled',
    config.blockTunnels ? 'nft -f /etc/nftables/blocker-adulte-tunnels.nft' : '',
    config.blockTunnels ? `grep -qF '/etc/nftables/blocker-adulte-tunnels.nft' "\${NFT_MAIN}" || echo 'include "/etc/nftables/blocker-adulte-tunnels.nft"' >> "\${NFT_MAIN}"` : '',
    buildInitramfsInstallSnippet(config),
    initramfsTouchedMark,
    firefoxPolicy,
    chromePolicy,
    chromiumPolicy,
    bravePolicy,
    edgePolicy,
    openSnitchFiles
  .map(
    (f) => `cat <<'__SZ_EOF__' > ${shareDir}/extras/${f.filename}
${f.content}
__SZ_EOF__`
  )
  .join('\n'),
    config.deployOpenSnitchRules || config.profile === 'maximum'
      ? `install -d -m 0755 /etc/opensnitchd/rules
install -m 0644 ${shareDir}/extras/sz-deny-tor-stack.json ${shareDir}/extras/sz-deny-vpn-binaries.json ${shareDir}/extras/sz-deny-proxies.json /etc/opensnitchd/rules/
install -m 0644 ${shareDir}/extras/sz-deny-unmanaged-browsers.json /etc/opensnitchd/rules/`
      : `# Optional unmanaged-browser block saved at ${shareDir}/extras/sz-deny-unmanaged-browsers.json`,
    squidConf,
    e2Urls,
    buildVmPreflightScript(isAtomic),
    auditRules,
    buildSafeSearchScript(isAtomic),
    buildListUpdateScript(isAtomic),
    buildGuardScript(isAtomic),
    buildSelfHealScript(isAtomic),
    buildApplyPoliciesScript(isAtomic),
    buildAuditScript(isAtomic, config.osFamily),
    buildBlockerEditScript(isAtomic),
    buildHardenedUninstallScript(config),
    buildLockdownUserScript(isAtomic),
    isAtomic ? `cat <<'__SZ_EOF__' > /usr/local/sbin/blocker-os-upgrade
${buildAtomicUpgradeWrapper()}
__SZ_EOF__
chmod 0755 /usr/local/sbin/blocker-os-upgrade` : '# blocker-os-upgrade only needed on atomic/rpm-ostree distros',
    Math.max(60, config.guardInterval * 3),
    isAtomic ? `echo "  sudo /usr/local/sbin/blocker-os-upgrade                    # safe rpm-ostree upgrade wrapper"` : '',
  ]);
}
