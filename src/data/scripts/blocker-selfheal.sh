#!/usr/bin/env bash
# @@SZ_0@@/blocker-selfheal — periodic integrity verification (every 5 min)
set -uo pipefail

label_blocklist() {
    local p="$1"
    [[ -d /sys/fs/selinux ]] || return 0
    command -v chcon >/dev/null 2>&1 || return 0
    if grep -qsF '/var/lib/blocker-adulte/blocklists' /etc/selinux/*/contexts/files/file_contexts.local; then
        command -v restorecon >/dev/null 2>&1 && restorecon -F "${p}" >/dev/null 2>&1 || true
    else
        chcon -t dnsmasq_etc_t "${p}" >/dev/null 2>&1 || true
    fi
}

CONF="/etc/blocker-adulte/blocker.conf"
STATEDIR="/var/lib/blocker-adulte"
DEST="${STATEDIR}/blocklists"
BASEDIR="${STATEDIR}/baseline"
OPTOUT="/run/blocker-adulte/uninstall-in-progress"
UPGRADE_FLAG="/run/blocker-adulte/os-upgrade-in-progress"
AUTH_FLAG="/run/blocker-adulte/config-edit-authorized"
EVENTS_LOG="${STATEDIR}/events.log"

log_event() {
    local event="$1" detail="$2" ts
    ts="$(date -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || echo unknown)"
    install -d -m 0755 "${STATEDIR}" 2>/dev/null || true
    printf '%s [selfheal] %s: %s\n' "${ts}" "${event}" "${detail}" >> "${EVENTS_LOG}" 2>/dev/null || true
    chmod 0600 "${EVENTS_LOG}" 2>/dev/null || true
}

send_alert() {
    local event="$1" detail="$2" url="" host="linux"
    local alert_conf="${CONF}"
    [[ -r "${BASEDIR}/blocker.conf" ]] && alert_conf="${BASEDIR}/blocker.conf"
    if [[ -r "${alert_conf}" ]]; then
        url="$(awk -F= '$1 == "BLOCKER_ALERT_WEBHOOK_URL" { v=substr($0, index($0, "=")+1); gsub(/^"|"$/, "", v); print v; exit }' "${alert_conf}" 2>/dev/null || true)"
    fi
    [[ "${url}" == https://* ]] || return 0
    command -v curl >/dev/null 2>&1 || return 0
    host="$(hostname 2>/dev/null || echo linux)"
    curl -fsS --proto '=https' --max-time 4 -X POST \
        -H "Title: SafeZone [${host}] ${event}" \
        -d "${detail}" "${url}" >/dev/null 2>&1 || true
}

[[ -e "${OPTOUT}" ]] && { logger -t blocker-adulte "self-heal skipped: uninstall in progress"; exit 0; }

# 0. Enforce baseline integrity BEFORE sourcing blocker.conf (prevents tampered config disabling checks)
baseline_matches() {
    local base="$1" target="$2" hash="$3"
    local expected actual
    if [[ -f "${hash}" ]]; then
        expected="$(awk 'NR==1 {print $1}' "${hash}" 2>/dev/null)"
        actual="$(sha256sum "${target}" 2>/dev/null | awk '{print $1}')"
        [[ -n "${expected}" && "${expected}" == "${actual}" ]]
    else
        cmp -s "${base}" "${target}"
    fi
}
refresh_baseline_hash() {
    local target="$1" hash="$2"
    local tmp="${hash}.tmp.$$"
    if command -v chattr >/dev/null 2>&1 && [[ -e "${hash}" ]]; then
        chattr -i "${hash}" 2>/dev/null || true
    fi
    if sha256sum "${target}" > "${tmp}" 2>/dev/null && mv -f "${tmp}" "${hash}" 2>/dev/null; then
        command -v restorecon >/dev/null 2>&1 && restorecon -F "${hash}" >/dev/null 2>&1 || true
        return 0
    fi
    rm -f "${tmp}" 2>/dev/null || true
    return 1
}
if [[ ! -e "${AUTH_FLAG}" && ! -e "${UPGRADE_FLAG}" ]]; then
    if [[ -f "${BASEDIR}/blocker.conf" ]]; then
        if [[ ! -f "${CONF}" ]] || ! baseline_matches "${BASEDIR}/blocker.conf" "${CONF}" "${BASEDIR}/blocker.conf.sha256"; then
            logger -t blocker-adulte "REVERT: unauthorized change or deletion of ${CONF} detected; restoring baseline!"
            log_event "tamper-revert" "unauthorized change or deletion of ${CONF}; restoring baseline"
            send_alert "tamper-revert" "Unauthorized change or deletion of ${CONF} detected; baseline restored."
            install -d -m 0755 /etc/blocker-adulte
            [[ -e "${CONF}" ]] && command -v chattr >/dev/null 2>&1 && chattr -i "${CONF}" 2>/dev/null || true
            if install -m 0600 "${BASEDIR}/blocker.conf" "${CONF}"; then
                chown root:root "${CONF}" 2>/dev/null || true
                refresh_baseline_hash "${CONF}" "${BASEDIR}/blocker.conf.sha256" || logger -t blocker-adulte "WARN: failed to refresh blocker.conf.sha256" 2>/dev/null || true
            else
                logger -t blocker-adulte "ERROR: failed to restore ${CONF} from baseline" 2>/dev/null || true
            fi
            command -v restorecon >/dev/null 2>&1 && restorecon -F "${CONF}" >/dev/null 2>&1 || true
        elif [[ ! -f "${BASEDIR}/blocker.conf.sha256" ]]; then
            refresh_baseline_hash "${CONF}" "${BASEDIR}/blocker.conf.sha256" || true
        fi
    fi
    if [[ -f "${BASEDIR}/50-perso.conf" ]]; then
        if [[ ! -f "${DEST}/50-perso.conf" ]] || ! baseline_matches "${BASEDIR}/50-perso.conf" "${DEST}/50-perso.conf" "${BASEDIR}/50-perso.conf.sha256"; then
            logger -t blocker-adulte "REVERT: unauthorized change or deletion of 50-perso.conf detected; restoring baseline!"
            log_event "tamper-revert" "unauthorized change or deletion of 50-perso.conf; restoring baseline"
            send_alert "tamper-revert" "Unauthorized change or deletion of 50-perso.conf detected; baseline restored."
            install -d -m 0755 "${DEST}"
            [[ -e "${DEST}/50-perso.conf" ]] && command -v chattr >/dev/null 2>&1 && chattr -i "${DEST}/50-perso.conf" 2>/dev/null || true
            if install -m 0644 "${BASEDIR}/50-perso.conf" "${DEST}/50-perso.conf"; then
                refresh_baseline_hash "${DEST}/50-perso.conf" "${BASEDIR}/50-perso.conf.sha256" || logger -t blocker-adulte "WARN: failed to refresh 50-perso.conf.sha256" 2>/dev/null || true
            else
                logger -t blocker-adulte "ERROR: failed to restore ${DEST}/50-perso.conf from baseline" 2>/dev/null || true
            fi
            label_blocklist "${DEST}/50-perso.conf"
            systemctl restart blocker-resolver.service 2>/dev/null || true
        elif [[ ! -f "${BASEDIR}/50-perso.conf.sha256" ]]; then
            refresh_baseline_hash "${DEST}/50-perso.conf" "${BASEDIR}/50-perso.conf.sha256" || true
        fi
    fi
fi

# 0b. Quarantine unexpected *.conf files in the blocklists directory.
# dnsmasq loads every *.conf from conf-dir, so unknown files are an unmanaged
# side door (e.g. a hand-written 99-exceptions.conf bypassing blocker-edit).
BLOCKLIST_KNOWN=" @@SZ_MANAGED_BLOCKLIST_FILES@@ "
blocklist_restart=0
for bl_file in "${DEST}"/*.conf; do
    [[ -e "${bl_file}" ]] || continue
    bl_base="${bl_file##*/}"
    case "${BLOCKLIST_KNOWN}" in
        *" ${bl_base} "*) continue ;;
    esac
    command -v chattr >/dev/null 2>&1 && chattr -i "${bl_file}" 2>/dev/null || true
    if mv -f "${bl_file}" "${bl_file}.quarantine" 2>/dev/null; then
        logger -t blocker-adulte "QUARANTINE: unexpected blocklist file ${bl_base} quarantined; dnsmasq must not load unmanaged rules" 2>/dev/null || true
        log_event "blocklist-quarantine" "unexpected blocklist file ${bl_base} moved to ${bl_base}.quarantine"
        send_alert "blocklist-quarantine" "Unexpected blocklist file ${bl_base} quarantined by self-heal."
        blocklist_restart=1
    else
        logger -t blocker-adulte "ERROR: failed to quarantine unexpected blocklist file ${bl_base}" 2>/dev/null || true
    fi
done
if [[ "${blocklist_restart}" -eq 1 ]]; then
    systemctl restart blocker-resolver.service 2>/dev/null || true
fi

# shellcheck source=/dev/null
[[ -r "${CONF}" ]] && source "${CONF}"

# 1. Restore browser policies if deleted or emptied
if ! @@SZ_0@@/blocker-apply-policies; then
    logger -t blocker-adulte "ERROR: blocker-apply-policies failed during self-heal" 2>/dev/null || true
fi

# 2. Reload nftables if missing or flushed
nft_table_has_rules() {
    local family="$1" name="$2" out=""
    out="$(nft list table "${family}" "${name}" 2>/dev/null)" || return 1
    case "${family}:${name}" in
        ip:blocker_adulte_nat) grep -qE 'redirect to :53' <<< "${out}" ;;
        inet:blocker_adulte) grep -qE '(reject|drop)' <<< "${out}" ;;
        inet:blocker_adulte_tunnels) grep -qE '(reject|drop)' <<< "${out}" ;;
        *) [[ -n "${out}" ]] ;;
    esac
}
if ! nft_table_has_rules ip blocker_adulte_nat || ! nft_table_has_rules inet blocker_adulte; then
    logger -t blocker-adulte "REPAIR: reloading nftables DNS/DoH rules"
    if ! nft -f /etc/nftables/blocker-adulte.nft 2>/dev/null; then
        logger -t blocker-adulte "ERROR: failed to reload /etc/nftables/blocker-adulte.nft" 2>/dev/null || true
    fi
fi
if [[ "${BLOCKER_BLOCK_TUNNELS:-oui}" = "oui" ]] && ! nft_table_has_rules inet blocker_adulte_tunnels; then
    logger -t blocker-adulte "REPAIR: reloading nftables Tor/VPN tunnel rules"
    if ! nft -f /etc/nftables/blocker-adulte-tunnels.nft 2>/dev/null; then
        logger -t blocker-adulte "ERROR: failed to reload /etc/nftables/blocker-adulte-tunnels.nft" 2>/dev/null || true
    fi
fi

# 3. Ensure services are enabled and running; only the uninstall opt-out (handled above)
# is an authorized removal. Manual disable/mask is repaired.
for u in blocker-resolver.service blocker-guard.service blocker-list-update.timer blocker-policies.path; do
    u_state="$(systemctl is-enabled "${u}" 2>/dev/null || true)"
    case "${u_state}" in
        enabled|enabled-runtime|static|indirect) ;;
        *)
            logger -t blocker-adulte "REPAIR: re-enabling ${u} (state: ${u_state:-absent})"
            systemctl unmask "${u}" 2>/dev/null || true
            systemctl enable "${u}" 2>/dev/null || true
            ;;
    esac
    if ! systemctl is-active --quiet "${u}" 2>/dev/null; then
        logger -t blocker-adulte "REPAIR: restarting ${u}"
        if ! systemctl start "${u}" 2>/dev/null; then
            logger -t blocker-adulte "ERROR: failed to start ${u}" 2>/dev/null || true
        fi
    fi
done

# 4. Re-apply chattr +i (skip during rpm-ostree upgrades on atomic systems!)
if [[ -e "${UPGRADE_FLAG}" ]]; then
    logger -t blocker-adulte "self-heal: skipping chattr +i during atomic OS upgrade"
    exit 0
fi

# On atomic systems (Fedora Silverblue), avoid locking /etc/hosts unless explicitly requested
# so rpm-ostree three-way /etc merges do not fail.
hosts_lockable=1
if [[ "${BLOCKER_LOCK_HOSTS:-auto}" = "non" ]]; then
    hosts_lockable=0
elif [[ "${BLOCKER_ATOMIC_OS:-non}" = "oui" && "${BLOCKER_LOCK_HOSTS:-auto}" = "auto" ]]; then
    hosts_lockable=0
elif [[ "${BLOCKER_LOCK_HOSTS:-auto}" = "auto" ]]; then
    for cmd in docker podman lxc vagrant cloud-init; do
        command -v "${cmd}" >/dev/null 2>&1 && hosts_lockable=0 && break
    done
fi

if command -v chattr >/dev/null 2>&1 && [[ "${BLOCKER_ATOMIC_OS:-non}" != "oui" ]]; then
    # shellcheck disable=SC2043 # rendered with all managed immutable files
    for f in @@SZ_MANAGED_IMMUTABLE_FILES@@; do
        [[ -e "${f}" ]] && chattr +i "${f}" 2>/dev/null || true
    done
    if [[ "${hosts_lockable}" -eq 1 ]] && [[ -e /etc/hosts ]]; then
        chattr +i /etc/hosts 2>/dev/null || true
    fi
fi
