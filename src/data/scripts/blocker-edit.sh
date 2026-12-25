#!/usr/bin/env bash
# @@SZ_0@@/blocker-edit — Asymmetric delay-enforced rule editor (Plucky model)
#   Tightening (add-domain) is INSTANT.
#   Weakening (remove-domain / commit-config) requires partner PBKDF2-SHA256 + cooling-off timer.
set -euo pipefail

[[ "$(id -u)" -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }
CONF="/etc/blocker-adulte/blocker.conf"
STATEDIR="/var/lib/blocker-adulte"
BASEDIR="${STATEDIR}/baseline"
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

PERSO="${STATEDIR}/blocklists/50-perso.conf"
UNLOCK_FILE="${STATEDIR}/edit-unlock-request"
PENDING_DIR="${STATEDIR}/pending"
PENDING_CONF="${PENDING_DIR}/blocker.conf"
AUTH_FLAG="/run/blocker-adulte/config-edit-authorized"
LOCK_CONF="${CONF}"
[[ -r "${BASEDIR}/blocker.conf" ]] && LOCK_CONF="${BASEDIR}/blocker.conf"
# Lock settings are authoritative only from the protected baseline/config file.
# Never honor BLOCKER_COOLING_OFF_HOURS / BLOCKER_PARTNER_HASH from the caller's environment.
unset BLOCKER_COOLING_OFF_HOURS BLOCKER_PARTNER_HASH BLOCKER_PARTNER_SHA256
# shellcheck source=/dev/null
[[ -r "${LOCK_CONF}" ]] && source "${LOCK_CONF}"

COOLING_HOURS="${BLOCKER_COOLING_OFF_HOURS-72}"
[[ "${COOLING_HOURS}" =~ ^[0-9]+$ ]] || COOLING_HOURS=72
PARTNER_HASH="${BLOCKER_PARTNER_HASH-${BLOCKER_PARTNER_SHA256-}}"
trap 'rm -f "${AUTH_FLAG}" 2>/dev/null || true' EXIT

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
    local op="$1" target="$2" extra="$3" now="$4"
    local tmp="${UNLOCK_FILE}.tmp.$$"
    install -d -m 0700 "${STATEDIR}"
    {
        printf 'started=%s\n' "${now}"
        printf 'boot_id=%s\n' "$(clock_boot_id)"
        printf 'mono=%s\n' "$(clock_mono)"
        printf 'op=%s\n' "${op}"
        printf 'target=%s\n' "${target}"
        printf 'extra=%s\n' "${extra}"
    } > "${tmp}"
    chmod 0600 "${tmp}" 2>/dev/null || true
    mv -f "${tmp}" "${UNLOCK_FILE}"
}

require_locks() {
    local op="${1:-}" target="${2:-}" extra="${3:-}"
    if [[ -n "${PARTNER_HASH}" ]]; then
        read -rsp "Partner passphrase required: " pw; echo
        if ! verify_partner_passphrase "${pw}" "${PARTNER_HASH}"; then
            echo "ERROR: Invalid partner passphrase." >&2
            exit 1
        fi
    fi
    if [[ "${COOLING_HOURS}" -gt 0 ]]; then
        local now target_sec started rec_op rec_target rec_extra rec_boot rec_mono elapsed remaining
        local cur_boot cur_mono mono_elapsed drift
        now="$(date +%s)"
        target_sec=$(( COOLING_HOURS * 3600 ))
        if [[ ! -f "${UNLOCK_FILE}" ]]; then
            write_unlock_request "${op}" "${target}" "${extra}" "${now}"
            echo "Edit cooling-off started (${COOLING_HOURS}h). Re-run after delay elapses."
            exit 1
        fi
        started="$(unlock_field started "${UNLOCK_FILE}")"
        rec_op="$(unlock_field op "${UNLOCK_FILE}")"
        rec_target="$(unlock_field target "${UNLOCK_FILE}")"
        rec_extra="$(unlock_field extra "${UNLOCK_FILE}")"
        rec_boot="$(unlock_field boot_id "${UNLOCK_FILE}")"
        rec_mono="$(unlock_field mono "${UNLOCK_FILE}")"
        if [[ ! "${started}" =~ ^[0-9]+$ ]] || [[ ! "${rec_mono}" =~ ^[0-9]+$ ]] || [[ -z "${rec_boot}" ]] || [[ "${rec_op}" != "${op}" || "${rec_target}" != "${target}" || "${rec_extra}" != "${extra}" ]]; then
            write_unlock_request "${op}" "${target}" "${extra}" "${now}"
            echo "Invalid or mismatched cooling-off request reset (${COOLING_HOURS}h)." >&2
            exit 1
        fi
        elapsed=$(( now - started ))
        if [[ "${elapsed}" -lt 0 ]]; then
            write_unlock_request "${op}" "${target}" "${extra}" "${now}"
            echo "Clock moved backwards; cooling-off request reset (${COOLING_HOURS}h)." >&2
            exit 1
        fi
        cur_boot="$(clock_boot_id)"
        cur_mono="$(clock_mono)"
        if [[ "${rec_boot}" == "${cur_boot}" ]]; then
            mono_elapsed=$(( cur_mono - rec_mono ))
            if [[ "${mono_elapsed}" -lt 0 ]]; then
                write_unlock_request "${op}" "${target}" "${extra}" "${now}"
                echo "Clock moved backwards; cooling-off request reset (${COOLING_HOURS}h)." >&2
                exit 1
            fi
            drift=$(( elapsed - mono_elapsed ))
            if [[ "${drift}" -gt 5 || "${drift}" -lt -5 ]]; then
                write_unlock_request "${op}" "${target}" "${extra}" "${now}"
                echo "Clock jump detected; cooling-off request reset (${COOLING_HOURS}h)." >&2
                exit 1
            fi
        fi
        if [[ "${elapsed}" -lt "${target_sec}" ]]; then
            remaining=$(( (target_sec - elapsed + 59) / 60 ))
            echo "Edit cooling-off active: ${remaining} minute(s) remaining."
            exit 1
        fi
        if [[ "${elapsed}" -gt $(( target_sec + 86400 )) ]]; then
            write_unlock_request "${op}" "${target}" "${extra}" "${now}"
            echo "Cooling-off request expired (24h window); timer restarted (${COOLING_HOURS}h)." >&2
            exit 1
        fi
    fi
}

write_baseline_copy() {
    local src="$1" name="$2"
    local dst="${BASEDIR}/${name}"
    local tmp="${dst}.tmp.$$"
    local htmp="${dst}.sha256.tmp.$$"
    install -d -m 0700 "${BASEDIR}" || return 1
    if command -v chattr >/dev/null 2>&1; then
        [[ -e "${dst}" ]] && chattr -i "${dst}" 2>/dev/null || true
        [[ -e "${dst}.sha256" ]] && chattr -i "${dst}.sha256" 2>/dev/null || true
    fi
    if ! cp -a "${src}" "${tmp}"; then
        rm -f "${tmp}" 2>/dev/null || true
        return 1
    fi
    sync "${tmp}" 2>/dev/null || sync 2>/dev/null || true
    if ! mv -f "${tmp}" "${dst}"; then
        rm -f "${tmp}" 2>/dev/null || true
        return 1
    fi
    if ! sha256sum "${src}" > "${htmp}"; then
        rm -f "${htmp}" 2>/dev/null || true
        return 1
    fi
    sync "${htmp}" 2>/dev/null || sync 2>/dev/null || true
    if ! mv -f "${htmp}" "${dst}.sha256"; then
        rm -f "${htmp}" 2>/dev/null || true
        return 1
    fi
    command -v restorecon >/dev/null 2>&1 && restorecon -F "${dst}" "${dst}.sha256" >/dev/null 2>&1 || true
    if [[ "${BLOCKER_ATOMIC_OS:-non}" != "oui" ]] && command -v chattr >/dev/null 2>&1; then
        chattr +i "${dst}" 2>/dev/null || true
        chattr +i "${dst}.sha256" 2>/dev/null || true
    fi
    return 0
}

refresh_perso_baseline() {
    if [[ -f "${PERSO}" ]]; then
        if ! write_baseline_copy "${PERSO}" "50-perso.conf"; then
            echo "ERROR: failed to refresh 50-perso.conf baseline." >&2
            return 1
        fi
    fi
}

refresh_all_baseline() {
    if [[ -f "${CONF}" ]]; then
        if ! write_baseline_copy "${CONF}" "blocker.conf"; then
            echo "ERROR: failed to refresh blocker.conf baseline." >&2
            return 1
        fi
    fi
    refresh_perso_baseline
}

valid_domain() {
    [[ "$1" =~ ^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)*\.(xn--[a-zA-Z0-9-]+|[a-zA-Z]{2,})$ ]]
}

cmd="${1:-}"
arg="${2:-}"
case "${cmd}" in
    add-domain)
        d="$(printf '%s' "${arg}" | tr 'A-Z' 'a-z' | sed -E 's|^https?://||; s|/.*$||; s|:[0-9]+$||; s|\.+$||; s|^www\.||')"
        if [[ -z "${d}" ]] || ! valid_domain "${d}"; then
            echo "ERROR: invalid domain '${arg}'." >&2
            exit 1
        fi
        install -d -m 0755 "${STATEDIR}/blocklists"
        if command -v chattr >/dev/null 2>&1 && [[ -e "${PERSO}" ]]; then
            chattr -i "${PERSO}" 2>/dev/null || true
        fi
        touch "${PERSO}"
        chmod 0644 "${PERSO}"
        if ! grep -qxF "address=/${d}/#" "${PERSO}"; then
            printf 'address=/%s/#\n' "${d}" >> "${PERSO}"
        fi
        label_blocklist "${PERSO}"
        refresh_perso_baseline
        if [[ "${BLOCKER_ATOMIC_OS:-non}" != "oui" ]] && command -v chattr >/dev/null 2>&1 && [[ -e "${PERSO}" ]]; then
            chattr +i "${PERSO}" 2>/dev/null || true
        fi
        if ! systemctl restart blocker-resolver.service 2>/dev/null; then
            echo "WARN: blocker-resolver.service restart failed; restart it manually." >&2
        fi
        echo "OK: blocked ${d} immediately and updated 50-perso.conf baseline."
        ;;
    remove-domain)
        d="$(printf '%s' "${arg}" | tr 'A-Z' 'a-z' | sed -E 's|^https?://||; s|/.*$||; s|:[0-9]+$||; s|\.+$||; s|^www\.||')"
        if [[ -z "${d}" ]] || ! valid_domain "${d}"; then
            echo "ERROR: invalid domain '${arg}'." >&2
            exit 1
        fi
        require_locks "remove-domain" "${d}" ""
        escaped="${d//./\\.}"
        if command -v chattr >/dev/null 2>&1 && [[ -e "${PERSO}" ]]; then
            chattr -i "${PERSO}" 2>/dev/null || true
        fi
        [[ -f "${PERSO}" ]] && sed -i "\|^address=/${escaped}/#$|d" "${PERSO}"
        [[ -e "${PERSO}" ]] && label_blocklist "${PERSO}"
        rm -f "${UNLOCK_FILE}"
        refresh_perso_baseline
        if [[ "${BLOCKER_ATOMIC_OS:-non}" != "oui" ]] && command -v chattr >/dev/null 2>&1 && [[ -e "${PERSO}" ]]; then
            chattr +i "${PERSO}" 2>/dev/null || true
        fi
        if ! systemctl restart blocker-resolver.service 2>/dev/null; then
            echo "WARN: blocker-resolver.service restart failed; restart it manually." >&2
        fi
        echo "OK: removed ${d} after delay/lock verification."
        ;;
    commit-config)
        candidate="${2:-}"
        if [[ -n "${candidate}" ]]; then
            if [[ ! -f "${candidate}" || ! -s "${candidate}" ]]; then
                echo "ERROR: candidate config '${candidate}' is missing or empty." >&2
                exit 1
            fi
            if ! bash -n "${candidate}" 2>/dev/null; then
                echo "ERROR: candidate config '${candidate}' has invalid shell syntax. Nothing staged." >&2
                exit 1
            fi
            install -d -m 0700 "${PENDING_DIR}"
            tmp_pending="${PENDING_CONF}.tmp.$$"
            install -m 0600 "${candidate}" "${tmp_pending}"
            mv -f "${tmp_pending}" "${PENDING_CONF}"
            echo "Staged candidate configuration at ${PENDING_CONF}."
        fi
        if [[ ! -f "${PENDING_CONF}" ]]; then
            echo "ERROR: no pending configuration. Run: sudo blocker-edit commit-config <candidate-file>" >&2
            exit 1
        fi
        if ! bash -n "${PENDING_CONF}" 2>/dev/null; then
            echo "ERROR: pending configuration has invalid shell syntax. Baseline unchanged." >&2
            exit 1
        fi
        pending_hash="$(sha256sum "${PENDING_CONF}" | awk '{print $1}')"
        require_locks "commit-config" "blocker.conf" "${pending_hash}"
        install -d -m 0755 "${STATEDIR}" "$(dirname "${AUTH_FLAG}")"
        touch "${AUTH_FLAG}"
        backup_conf="$(mktemp)"
        if [[ -f "${CONF}" ]]; then
            cp -a "${CONF}" "${backup_conf}"
        else
            rm -f "${backup_conf}" 2>/dev/null || true
        fi
        if command -v chattr >/dev/null 2>&1 && [[ -e "${CONF}" ]]; then
            chattr -i "${CONF}" 2>/dev/null || true
        fi
        if ! install -m 0600 "${PENDING_CONF}" "${CONF}"; then
            echo "ERROR: failed to install new blocker.conf; baseline unchanged." >&2
            rm -f "${backup_conf}" "${AUTH_FLAG}"
            exit 1
        fi
        chown root:root "${CONF}" 2>/dev/null || true
        if ! refresh_all_baseline; then
            if [[ -s "${backup_conf}" ]]; then
                install -m 0600 "${backup_conf}" "${CONF}" 2>/dev/null || true
                refresh_all_baseline >/dev/null 2>&1 || true
            fi
            rm -f "${backup_conf}" "${AUTH_FLAG}"
            echo "ERROR: failed to refresh baseline; previous configuration restored." >&2
            exit 1
        fi
        rm -f "${backup_conf}" "${UNLOCK_FILE}" "${PENDING_CONF}" "${AUTH_FLAG}"
        rmdir "${PENDING_DIR}" 2>/dev/null || true
        if [[ "${BLOCKER_ATOMIC_OS:-non}" != "oui" ]] && command -v chattr >/dev/null 2>&1 && [[ -e "${CONF}" ]]; then
            chattr +i "${CONF}" 2>/dev/null || true
        fi
        if ! systemctl restart blocker-resolver.service blocker-guard.service 2>/dev/null; then
            echo "WARN: service restart failed after commit-config; restart manually." >&2
        fi
        echo "OK: pending blocker.conf validated and applied as new baseline; services restarted."
        ;;
    *)
        echo "Usage:"
        echo "  sudo blocker-edit add-domain <domain>       # instant (tightening)"
        echo "  sudo blocker-edit remove-domain <domain>    # requires partner lock + cooling-off"
        echo "  sudo blocker-edit commit-config [file]      # stage candidate config; apply after delay"
        exit 1
        ;;
esac
