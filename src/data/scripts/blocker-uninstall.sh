#!/usr/bin/env bash
# @@SZ_0@@/blocker-uninstall — hardened 4-phase uninstall with cooling-off & PBKDF2-SHA256 partner lock
set -euo pipefail

[[ "$(id -u)" -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }
CONF="/etc/blocker-adulte/blocker.conf"
BASEDIR="/var/lib/blocker-adulte/baseline"
LOCK_CONF="${CONF}"
[[ -r "${BASEDIR}/blocker.conf" ]] && LOCK_CONF="${BASEDIR}/blocker.conf"
# Lock settings are authoritative only from the protected baseline/config file.
# Never honor BLOCKER_COOLING_OFF_HOURS / BLOCKER_PARTNER_HASH from the caller's environment.
unset BLOCKER_COOLING_OFF_HOURS BLOCKER_PARTNER_HASH BLOCKER_PARTNER_SHA256
# shellcheck source=/dev/null
[[ -r "${LOCK_CONF}" ]] && source "${LOCK_CONF}"

COOLING_HOURS="${BLOCKER_COOLING_OFF_HOURS-@@SZ_1@@}"
[[ "${COOLING_HOURS}" =~ ^[0-9]+$ ]] || COOLING_HOURS=@@SZ_2@@
PARTNER_HASH="${BLOCKER_PARTNER_HASH-${BLOCKER_PARTNER_SHA256-@@SZ_3@@}}"
UNLOCK_FILE="/var/lib/blocker-adulte/unlock-request"
RUNDIR="/run/blocker-adulte"
OPTOUT="${RUNDIR}/uninstall-in-progress"
PHASE2_FLAG="${RUNDIR}/phase2-done"
TOKDIR="${RUNDIR}/tokens"
BACKUPDIR="/var/lib/blocker-adulte/backups"
UNINSTALL_RC=0

unlock_field() {
    local key="$1" file="$2"
    awk -F= -v k="${key}" '$1 == k { print substr($0, index($0, "=") + 1); exit }' "${file}" 2>/dev/null
}

clock_boot_id() {
    cat /proc/sys/kernel/random/boot_id 2>/dev/null || echo unknown
}

clock_mono() {
    awk '{print int($1)}' /proc/uptime 2>/dev/null || echo 0
}

write_unlock_request() {
    local now="$1"
    local tmp="${UNLOCK_FILE}.tmp.$$"
    install -d -m 0755 /var/lib/blocker-adulte
    {
        printf 'started=%s\n' "${now}"
        printf 'boot_id=%s\n' "$(clock_boot_id)"
        printf 'mono=%s\n' "$(clock_mono)"
        printf 'op=uninstall\n'
    } > "${tmp}"
    chmod 0600 "${tmp}" 2>/dev/null || true
    mv -f "${tmp}" "${UNLOCK_FILE}"
}

verify_partner_passphrase() {
    local input="$1" stored="$2" normalized pass_hex actual="" iter salt expected
    normalized="$(printf '%s' "${input}" | tr -d '\r\n' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
    if [[ ! "${stored}" =~ ^pbkdf2-sha256:([0-9]+):([0-9a-f]{32}):([0-9a-f]{64})$ ]]; then
        echo "ERROR: Unsupported partner hash format (salted PBKDF2-SHA256 required; regenerate the passphrase lock)." >&2
        return 1
    fi
    iter="${BASH_REMATCH[1]}"
    salt="${BASH_REMATCH[2]}"
    expected="${BASH_REMATCH[3]}"
    if (( iter < 100000 || iter > 5000000 )); then
        echo "ERROR: Partner hash iteration count out of range (100000-5000000)." >&2
        return 1
    fi
    pass_hex="$(printf '%s' "${normalized}" | od -An -tx1 | tr -d ' \n')"
    if command -v openssl >/dev/null 2>&1; then
        actual="$(openssl kdf -keylen 32 -kdfopt digest:SHA256 -kdfopt "hexpass:${pass_hex}" -kdfopt "hexsalt:${salt}" -kdfopt "iter:${iter}" PBKDF2 2>/dev/null | tr -d ':\n' | tr 'A-F' 'a-f' || true)"
    fi
    if [[ ! "${actual}" =~ ^[0-9a-f]{64}$ ]] && command -v python3 >/dev/null 2>&1; then
        actual="$(python3 -c 'import hashlib,sys; print(hashlib.pbkdf2_hmac("sha256", bytes.fromhex(sys.argv[1]), bytes.fromhex(sys.argv[2]), int(sys.argv[3]), 32).hex())' "${pass_hex}" "${salt}" "${iter}" 2>/dev/null || true)"
    fi
    if [[ ! "${actual}" =~ ^[0-9a-f]{64}$ ]]; then
        echo "ERROR: Neither openssl kdf nor python3 available to verify the partner passphrase." >&2
        return 1
    fi
    [[ "${actual}" == "${expected}" ]]
}

check_locks() {
    if [[ -n "${PARTNER_HASH}" ]]; then
        read -rsp "Partner passphrase required: " pw; echo
        if ! verify_partner_passphrase "${pw}" "${PARTNER_HASH}"; then
            echo "ERROR: Invalid partner passphrase." >&2
            exit 1
        fi
    fi

    if [[ "${COOLING_HOURS}" -gt 0 ]]; then
        local now target_sec started rec_op rec_boot rec_mono elapsed remaining
        local cur_boot cur_mono mono_elapsed drift
        now="$(date +%s)"
        target_sec=$(( COOLING_HOURS * 3600 ))
        if [[ ! -f "${UNLOCK_FILE}" ]]; then
            write_unlock_request "${now}"
            echo "Cooling-off timer started (${COOLING_HOURS}h)."
            local when
            when="$(date -d "@$((now + target_sec))" '+%Y-%m-%d %H:%M' 2>/dev/null || echo "epoch $((now + target_sec))")"
            echo "Re-run after ${when}."
            exit 1
        fi
        started="$(unlock_field started "${UNLOCK_FILE}")"
        rec_op="$(unlock_field op "${UNLOCK_FILE}")"
        rec_boot="$(unlock_field boot_id "${UNLOCK_FILE}")"
        rec_mono="$(unlock_field mono "${UNLOCK_FILE}")"
        if [[ ! "${started}" =~ ^[0-9]+$ ]] || [[ ! "${rec_mono}" =~ ^[0-9]+$ ]] || [[ -z "${rec_boot}" ]] || [[ "${rec_op}" != "uninstall" ]]; then
            write_unlock_request "${now}"
            echo "Invalid cooling-off request reset (${COOLING_HOURS}h)." >&2
            exit 1
        fi
        elapsed=$(( now - started ))
        if [[ "${elapsed}" -lt 0 ]]; then
            write_unlock_request "${now}"
            echo "Clock moved backwards; cooling-off request reset (${COOLING_HOURS}h)." >&2
            exit 1
        fi
        cur_boot="$(clock_boot_id)"
        cur_mono="$(clock_mono)"
        if [[ "${rec_boot}" == "${cur_boot}" ]]; then
            mono_elapsed=$(( cur_mono - rec_mono ))
            if [[ "${mono_elapsed}" -lt 0 ]]; then
                write_unlock_request "${now}"
                echo "Clock moved backwards; cooling-off request reset (${COOLING_HOURS}h)." >&2
                exit 1
            fi
            drift=$(( elapsed - mono_elapsed ))
            if [[ "${drift}" -gt 5 || "${drift}" -lt -5 ]]; then
                write_unlock_request "${now}"
                echo "Clock jump detected; cooling-off request reset (${COOLING_HOURS}h)." >&2
                exit 1
            fi
        fi
        if [[ "${elapsed}" -lt "${target_sec}" ]]; then
            remaining=$(( (target_sec - elapsed + 59) / 60 ))
            echo "Cooling-off timer active: ${remaining} minute(s) remaining."
            exit 1
        fi
        if [[ "${elapsed}" -gt $(( target_sec + 86400 )) ]]; then
            write_unlock_request "${now}"
            echo "Cooling-off request expired (24h window); timer restarted (${COOLING_HOURS}h)." >&2
            exit 1
        fi
    fi
}

gen_token() {
    install -d -m 0700 "${TOKDIR}"
    local tok
    tok="$(tr -dc 'A-HJ-NP-Z2-9' </dev/urandom | head -c 6)"
    printf '%s' "${tok}" > "${TOKDIR}/phase$1"
    printf '%s' "${tok}"
}

restore_saved_service() {
    local unit="$1" state_file="$2" en="" ac=""
    [[ -f "${state_file}" ]] || return 0
    en="$(awk -F= '$1 == "enabled" { print $2 }' "${state_file}" 2>/dev/null | tail -n 1 || true)"
    ac="$(awk -F= '$1 == "active" { print $2 }' "${state_file}" 2>/dev/null | tail -n 1 || true)"
    if [[ "${en}" == "1" ]]; then
        systemctl enable "${unit}" >/dev/null 2>&1 || true
    elif [[ "${en}" == "0" ]]; then
        systemctl disable "${unit}" >/dev/null 2>&1 || true
    fi
    if [[ "${ac}" == "1" ]]; then
        systemctl start "${unit}" >/dev/null 2>&1 || true
    elif [[ "${ac}" == "0" ]]; then
        systemctl stop "${unit}" >/dev/null 2>&1 || true
    fi
    echo "Restored ${unit} pre-install state (enabled=${en:-?}, active=${ac:-?})."
}

phase="${1:-}"
token="${2:-}"
case "${phase}" in
    1|2|3|4) ;;
    *)
        echo "Usage: sudo blocker-uninstall <1|2|3|4> [TOKEN]" >&2
        exit 1
        ;;
esac

# Enforce strict phase order 1 -> 2 -> 3 -> 4
case "${phase}" in
    2)
        if [[ ! -e "${OPTOUT}" ]]; then
            echo "ERROR: Run phase 1 before phase 2." >&2
            exit 1
        fi
        ;;
    3)
        if [[ ! -e "${PHASE2_FLAG}" ]]; then
            echo "ERROR: Run phase 2 before phase 3." >&2
            exit 1
        fi
        ;;
    4)
        if [[ -d @@SZ_4@@ || -d /etc/blocker-adulte ]]; then
            echo "ERROR: Run phase 3 before phase 4." >&2
            exit 1
        fi
        ;;
esac

check_locks

if [[ -z "${token}" ]]; then
    tok="$(gen_token "${phase}")"
    echo "Phase ${phase} token: ${tok}"
    echo "Run: sudo blocker-uninstall ${phase} ${tok}"
    exit 0
fi

expected="$(cat "${TOKDIR}/phase${phase}" 2>/dev/null || true)"
if [[ -z "${expected}" || "${token}" != "${expected}" ]]; then
    echo "Invalid or expired token." >&2
    exit 1
fi
rm -f "${TOKDIR}/phase${phase}"

case "${phase}" in
    1)
        install -d -m 0755 "${RUNDIR}"
        date -Is > "${OPTOUT}"
        systemctl disable --now blocker-guard.service blocker-resolver.service blocker-selfheal.timer blocker-list-update.timer blocker-policies.path || true
        echo "Phase 1 done (watchdogs & timers stopped)."
        ;;
    2)
        # shellcheck disable=SC2043 # rendered with all managed files
        for f in @@SZ_MANAGED_IMMUTABLE_FILES_WITH_HOSTS@@; do
            [[ -e "${f}" ]] && chattr -i "${f}" 2>/dev/null || true
        done
        install -d -m 0755 "${RUNDIR}"
        date -Is > "${PHASE2_FLAG}"
        echo "Phase 2 done (immutability lifted)."
        ;;
    3)
        if [[ -f "${BACKUPDIR}/firefox-policies.json" ]]; then
            install -d -m 0755 /etc/firefox/policies
            command -v chattr >/dev/null 2>&1 && [[ -e /etc/firefox/policies/policies.json ]] && chattr -i /etc/firefox/policies/policies.json 2>/dev/null || true
            install -m 0644 "${BACKUPDIR}/firefox-policies.json" /etc/firefox/policies/policies.json
            echo "Restored original Firefox policies.json from durable backup."
        else
            rm -f /etc/firefox/policies/policies.json
        fi
        # shellcheck disable=SC2043 # rendered with all managed policy files
        for p in @@SZ_MANAGED_POLICY_FILES@@; do
            [[ "${p}" == /etc/firefox/policies/policies.json ]] && continue
            rm -f "${p}"
        done
        if command -v flatpak >/dev/null 2>&1; then
            flatpak override --system --nofilesystem=/etc/firefox/policies org.mozilla.firefox 2>/dev/null || true
            flatpak override --system --nofilesystem=/etc/opt/chrome/policies com.google.Chrome 2>/dev/null || true
            flatpak override --system --nofilesystem=/etc/chromium/policies org.chromium.Chromium 2>/dev/null || true
            flatpak override --system --nofilesystem=/etc/chromium-browser/policies org.chromium.Chromium 2>/dev/null || true
            flatpak override --system --nofilesystem=/etc/brave/policies com.brave.Browser 2>/dev/null || true
            flatpak override --system --nofilesystem=/etc/opt/edge/policies com.microsoft.Edge 2>/dev/null || true
        fi
        # Clean up any legacy per-user Flatpak policy copies created by older versions
        for home in /home/*; do
            [[ -d "${home}" ]] || continue
            rm -f "${home}/.var/app/org.mozilla.firefox/.mozilla/firefox/policies.json"                   "${home}/.var/app/com.google.Chrome/config/google-chrome/policies/managed/blocker-adulte.json"                   "${home}/.var/app/org.chromium.Chromium/config/chromium/policies/managed/blocker-adulte.json"                   "${home}/.var/app/com.brave.Browser/config/brave/policies/managed/blocker-adulte.json"                   "${home}/.var/app/com.microsoft.Edge/config/microsoft-edge/policies/managed/blocker-adulte.json"
        done
        rm -rf @@SZ_4@@ @@SZ_5@@ @@SZ_MANAGED_TOP_LEVEL_PATHS@@
        rm -f @@SZ_MANAGED_OPENSNITCH_FILES@@
        rm -f /etc/sudoers.d/zz-blocker-deny-* /etc/polkit-1/rules.d/49-blocker-deny-*.rules
        rm -f /etc/systemd/system/blocker-*.service /etc/systemd/system/blocker-*.timer /etc/systemd/system/blocker-*.path
        rm -f /etc/systemd/system/*.target.wants/blocker-*
        for aa_profile in /etc/apparmor.d/usr.sbin.dnsmasq /etc/apparmor.d/usr.bin.dnsmasq; do
            [[ -f "${aa_profile}" ]] || continue
            aa_local="/etc/apparmor.d/local/${aa_profile##*/}"
            if [[ -f "${aa_local}" ]] && grep -q '# >>> SafeZone blocker-adulte >>>' "${aa_local}"; then
                sed -i '/# >>> SafeZone blocker-adulte >>>/,/# <<< SafeZone blocker-adulte <<</d' "${aa_local}"
                command -v apparmor_parser >/dev/null 2>&1 && apparmor_parser -r "${aa_profile}" >/dev/null 2>&1 || true
            fi
        done
        systemctl daemon-reload || true
        echo "Phase 3 done (files, policies, units removed)."
        ;;
    4)
        NFT_PERSIST_RECORDED=""
        [[ -f "${BACKUPDIR}/nftables-persist.path" ]] && NFT_PERSIST_RECORDED="$(head -n 1 "${BACKUPDIR}/nftables-persist.path" 2>/dev/null || true)"
        for nf in @@SZ_6@@ "${NFT_PERSIST_RECORDED}"; do
            [[ -n "${nf}" && -f "${nf}" ]] || continue
            sed -i '/blocker-adulte/d' "${nf}" 2>/dev/null || true
        done
        if [[ -f "${BACKUPDIR}/nftables-persist.state" ]] && grep -q '^nftables_persist=absent$' "${BACKUPDIR}/nftables-persist.state"; then
            for nf in @@SZ_6@@ "${NFT_PERSIST_RECORDED}"; do
                [[ -n "${nf}" && -f "${nf}" ]] || continue
                if ! grep -qE '^[[:space:]]*[^#[:space:]]' "${nf}"; then
                    rm -f "${nf}" || true
                fi
            done
        elif [[ -n "${NFT_PERSIST_RECORDED}" && ! -e "${NFT_PERSIST_RECORDED}" && -f "${BACKUPDIR}/nftables-persist.conf" ]]; then
            install -d -m 0755 "$(dirname "${NFT_PERSIST_RECORDED}")" || true
            install -m 0644 "${BACKUPDIR}/nftables-persist.conf" "${NFT_PERSIST_RECORDED}" || true
        fi
        for t in "ip blocker_adulte_nat" "inet blocker_adulte" "inet blocker_adulte_boot"                  "inet blocker_adulte_tunnels" "ip blocker_adulte_base_nat" "inet blocker_adulte_base"; do
            # shellcheck disable=SC2086
            nft delete table ${t} 2>/dev/null || true
        done
        rm -f /etc/audit/rules.d/blocker-adulte.rules /etc/dracut.conf.d/99-blocker-adulte.conf
        rm -rf /etc/initramfs-tools/hooks/blocker-adulte /etc/initramfs-tools/scripts/init-bottom/blocker-adulte                /usr/lib/dracut/modules.d/99blocker-adulte                /etc/initcpio/install/blocker-adulte /etc/initcpio/hooks/blocker-adulte
        @@SZ_7@@
        command -v augenrules >/dev/null 2>&1 && augenrules --load || true
        restore_saved_service dnsmasq.service "${BACKUPDIR}/dnsmasq.state"
        restore_saved_service nftables.service "${BACKUPDIR}/nftables.state"
        rm -rf /var/lib/blocker-adulte "${RUNDIR}" @@SZ_0@@/blocker-audit @@SZ_0@@/blocker-edit @@SZ_0@@/blocker-os-upgrade @@SZ_0@@/blocker-lockdown-user
        command -v semanage >/dev/null 2>&1 && semanage fcontext -d '/var/lib/blocker-adulte/blocklists(/.*)?' >/dev/null 2>&1 || true
        @@SZ_8@@ 2>/dev/null || true
        systemctl restart systemd-resolved 2>/dev/null || true
        if [[ "${UNINSTALL_RC}" -ne 0 ]]; then
            echo "Phase 4 finished with errors — rerun phase 4 or repair manually." >&2
            exit 1
        fi
        rm -f @@SZ_0@@/blocker-uninstall
        echo "Phase 4 done — SafeZone fully removed."
        ;;
esac
