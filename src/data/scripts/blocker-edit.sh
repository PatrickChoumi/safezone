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
PARTNER_FAIL_FILE="${STATEDIR}/partner-auth-failures"
EVENTS_LOG="${STATEDIR}/events.log"
PENDING_DIR="${STATEDIR}/pending"
PENDING_CONF="${PENDING_DIR}/blocker.conf"
AUTH_FLAG="/run/blocker-adulte/config-edit-authorized"
LOCK_CONF="${CONF}"
[[ -r "${BASEDIR}/blocker.conf" ]] && LOCK_CONF="${BASEDIR}/blocker.conf"
# Lock settings are authoritative only from the protected baseline/config file.
# Never honor BLOCKER_COOLING_OFF_HOURS / BLOCKER_PARTNER_HASH / BLOCKER_ALERT_WEBHOOK_URL from the caller's environment.
unset BLOCKER_COOLING_OFF_HOURS BLOCKER_PARTNER_HASH BLOCKER_PARTNER_SHA256 BLOCKER_ALERT_WEBHOOK_URL
# shellcheck source=/dev/null
[[ -r "${LOCK_CONF}" ]] && source "${LOCK_CONF}"

COOLING_HOURS="${BLOCKER_COOLING_OFF_HOURS-72}"
[[ "${COOLING_HOURS}" =~ ^[0-9]+$ ]] || COOLING_HOURS=72
PARTNER_HASH="${BLOCKER_PARTNER_HASH-${BLOCKER_PARTNER_SHA256-}}"
ALERT_WEBHOOK_URL="${BLOCKER_ALERT_WEBHOOK_URL-}"
trap 'rm -f "${AUTH_FLAG}" 2>/dev/null || true' EXIT

verify_partner_passphrase() {
    local input="$1" stored="$2" normalized pass_hex actual="" iter salt expected
    normalized="$(printf '%s' "${input}" | tr -d '\r\n' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
    if [[ ! "${stored}" =~ ^pbkdf2-sha256:([0-9]+):([0-9a-f]{32}):([0-9a-f]{64})$ ]]; then
        echo "ERROR: Unsupported partner hash format (salted PBKDF2-SHA256 required; regenerate the passphrase lock)." >&2
        return 2
    fi
    iter="${BASH_REMATCH[1]}"
    salt="${BASH_REMATCH[2]}"
    expected="${BASH_REMATCH[3]}"
    if (( iter < 100000 || iter > 5000000 )); then
        echo "ERROR: Partner hash iteration count out of range (100000-5000000)." >&2
        return 2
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
        return 2
    fi
    [[ "${actual}" == "${expected}" ]]
}

log_event() {
    local event="$1" detail="$2" ts
    ts="$(date -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || echo unknown)"
    install -d -m 0755 "${STATEDIR}" 2>/dev/null || true
    printf '%s [edit] %s: %s\n' "${ts}" "${event}" "${detail}" >> "${EVENTS_LOG}" 2>/dev/null || true
    chmod 0600 "${EVENTS_LOG}" 2>/dev/null || true
}

send_alert() {
    local event="$1" detail="$2" host="linux"
    [[ "${ALERT_WEBHOOK_URL}" == https://* ]] || return 0
    command -v curl >/dev/null 2>&1 || return 0
    host="$(hostname 2>/dev/null || echo linux)"
    curl -fsS --proto '=https' --max-time 4 -X POST \
        -H "Title: SafeZone [${host}] ${event}" \
        -d "${detail}" "${ALERT_WEBHOOK_URL}" >/dev/null 2>&1 || true
}

external_clock_epoch() {
    local ntp_sync="" hdr="" raw_date="" ext_epoch="" url
    if command -v timedatectl >/dev/null 2>&1; then
        ntp_sync="$(timedatectl show -p NTPSynchronized --value 2>/dev/null || true)"
        if [[ "${ntp_sync}" == "yes" ]]; then
            date +%s
            return 0
        fi
    fi
    command -v curl >/dev/null 2>&1 || return 1
    for url in https://www.cloudflare.com https://www.google.com; do
        hdr="$(curl -fsSI --proto '=https' --max-time 3 "${url}" 2>/dev/null || true)"
        raw_date="$(printf '%s\n' "${hdr}" | awk 'BEGIN{IGNORECASE=1} /^date:/ { sub(/^[^:]*:[[:space:]]*/, ""); sub(/\r$/, ""); print; exit }')"
        if [[ -n "${raw_date}" ]]; then
            ext_epoch="$(date -u -d "${raw_date}" +%s 2>/dev/null || true)"
            if [[ "${ext_epoch}" =~ ^[0-9]+$ && "${ext_epoch}" -gt 1700000000 ]]; then
                printf '%s' "${ext_epoch}"
                return 0
            fi
        fi
    done
    return 1
}

partner_backoff_check() {
    local now="$1" lock_until="" rem
    [[ -f "${PARTNER_FAIL_FILE}" ]] || return 0
    lock_until="$(unlock_field lock_until "${PARTNER_FAIL_FILE}")"
    [[ "${lock_until}" =~ ^[0-9]+$ ]] || return 0
    if [[ "${lock_until}" -gt $(( now + 7200 )) ]]; then
        lock_until=$(( now + 3600 ))
    fi
    if [[ "${lock_until}" -gt "${now}" ]]; then
        rem=$(( lock_until - now ))
        log_event "edit-partner-lockout" "blocked attempt (${rem}s remaining)"
        echo "ERROR: Too many failed passphrase attempts. Try again in ${rem}s." >&2
        exit 1
    fi
}

partner_backoff_record_failure() {
    local now="$1" count="0" delay=0 lock_until=0 tmp="${PARTNER_FAIL_FILE}.tmp.$$"
    if [[ -f "${PARTNER_FAIL_FILE}" ]]; then
        count="$(unlock_field count "${PARTNER_FAIL_FILE}")"
        [[ "${count}" =~ ^[0-9]+$ ]] || count=0
    fi
    count=$(( count + 1 ))
    if (( count == 3 )); then delay=30
    elif (( count == 4 )); then delay=120
    elif (( count == 5 )); then delay=600
    elif (( count == 6 )); then delay=1800
    elif (( count >= 7 )); then delay=3600
    fi
    if (( delay > 0 )); then
        lock_until=$(( now + delay ))
    fi
    install -d -m 0755 "${STATEDIR}" 2>/dev/null || true
    {
        printf 'count=%s\n' "${count}"
        printf 'last=%s\n' "${now}"
        printf 'lock_until=%s\n' "${lock_until}"
    } > "${tmp}"
    chmod 0600 "${tmp}" 2>/dev/null || true
    mv -f "${tmp}" "${PARTNER_FAIL_FILE}" 2>/dev/null || rm -f "${tmp}" 2>/dev/null || true
    local suffix=""
    if (( delay > 0 )); then
        suffix=" (cooldown ${delay}s)"
    fi
    log_event "edit-partner-fail" "failed passphrase attempt #${count}${suffix}"
    send_alert "edit-partner-fail" "Failed partner passphrase attempt #${count} on blocker-edit${suffix}."
}

partner_backoff_clear() {
    rm -f "${PARTNER_FAIL_FILE}" 2>/dev/null || true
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
    local op="${1:-}" target="${2:-}" extra="${3:-}" now
    now="$(date +%s)"
    if [[ -n "${PARTNER_HASH}" ]]; then
        local pw="" vrc=0
        partner_backoff_check "${now}"
        read -rsp "Partner passphrase required: " pw; echo
        if verify_partner_passphrase "${pw}" "${PARTNER_HASH}"; then
            partner_backoff_clear
        else
            vrc=$?
            if [[ "${vrc}" -eq 1 ]]; then
                partner_backoff_record_failure "${now}"
                echo "ERROR: Invalid partner passphrase." >&2
            fi
            exit 1
        fi
    fi
    if [[ "${COOLING_HOURS}" -gt 0 ]]; then
        local target_sec started rec_op rec_target rec_extra rec_boot rec_mono elapsed remaining
        local cur_boot cur_mono mono_elapsed drift ext_now=""
        target_sec=$(( COOLING_HOURS * 3600 ))
        if [[ ! -f "${UNLOCK_FILE}" ]]; then
            write_unlock_request "${op}" "${target}" "${extra}" "${now}"
            log_event "edit-unlock-start" "${op} ${target} (${COOLING_HOURS}h)"
            send_alert "edit-unlock-start" "Edit cooling-off started for ${op} ${target} (${COOLING_HOURS}h)."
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
            log_event "edit-clock-reset" "invalid/mismatched request for ${op} ${target} (${COOLING_HOURS}h)"
            send_alert "edit-clock-reset" "Invalid or mismatched edit cooling-off request reset for ${op} ${target}."
            echo "Invalid or mismatched cooling-off request reset (${COOLING_HOURS}h)." >&2
            exit 1
        fi
        elapsed=$(( now - started ))
        if [[ "${elapsed}" -lt 0 ]]; then
            write_unlock_request "${op}" "${target}" "${extra}" "${now}"
            log_event "edit-clock-jump" "clock moved backwards for ${op} ${target}; reset (${COOLING_HOURS}h)"
            send_alert "edit-clock-jump" "Clock moved backwards during edit cooling-off (${op} ${target}); timer reset."
            echo "Clock moved backwards; cooling-off request reset (${COOLING_HOURS}h)." >&2
            exit 1
        fi
        cur_boot="$(clock_boot_id)"
        cur_mono="$(clock_mono)"
        if [[ "${rec_boot}" == "${cur_boot}" ]]; then
            mono_elapsed=$(( cur_mono - rec_mono ))
            if [[ "${mono_elapsed}" -lt 0 ]]; then
                write_unlock_request "${op}" "${target}" "${extra}" "${now}"
                log_event "edit-clock-jump" "monotonic clock moved backwards for ${op} ${target}; reset (${COOLING_HOURS}h)"
                send_alert "edit-clock-jump" "Monotonic clock jump detected during edit cooling-off (${op} ${target}); timer reset."
                echo "Clock moved backwards; cooling-off request reset (${COOLING_HOURS}h)." >&2
                exit 1
            fi
            drift=$(( elapsed - mono_elapsed ))
            if [[ "${drift}" -gt 5 || "${drift}" -lt -5 ]]; then
                write_unlock_request "${op}" "${target}" "${extra}" "${now}"
                log_event "edit-clock-jump" "wall/monotonic drift=${drift}s for ${op} ${target}; reset (${COOLING_HOURS}h)"
                send_alert "edit-clock-jump" "Clock jump (${drift}s) detected during edit cooling-off (${op} ${target}); timer reset."
                echo "Clock jump detected; cooling-off request reset (${COOLING_HOURS}h)." >&2
                exit 1
            fi
        else
            if ext_now="$(external_clock_epoch)"; then
                if [[ $(( now - ext_now )) -gt 300 ]]; then
                    write_unlock_request "${op}" "${target}" "${extra}" "${ext_now}"
                    log_event "edit-clock-jump-reboot" "system clock ahead of network time by $((now - ext_now))s after reboot for ${op} ${target}; reset (${COOLING_HOURS}h)"
                    send_alert "edit-clock-jump-reboot" "System clock ahead of network time after reboot (${op} ${target}); cooling-off reset."
                    echo "Clock jump detected after reboot (system ahead of network time); cooling-off request reset (${COOLING_HOURS}h)." >&2
                    exit 1
                fi
            else
                write_unlock_request "${op}" "${target}" "${extra}" "${now}"
                log_event "edit-clock-unverified-reboot" "reboot detected without external clock reference for ${op} ${target}; reset (${COOLING_HOURS}h)"
                send_alert "edit-clock-unverified-reboot" "Reboot without verifiable time reference during edit cooling-off (${op} ${target}); timer reset (${COOLING_HOURS}h)."
                echo "Reboot detected without verifiable time reference (NTP/network unavailable); cooling-off request reset (${COOLING_HOURS}h)." >&2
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
            log_event "edit-unlock-expired" "24h window expired for ${op} ${target}; timer restarted (${COOLING_HOURS}h)"
            send_alert "edit-unlock-expired" "Edit cooling-off window expired (${op} ${target}); timer restarted (${COOLING_HOURS}h)."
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
    local d="$1"
    (( ${#d} <= 253 )) || return 1
    [[ "${d}" =~ ^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*\.(xn--[a-zA-Z0-9-]{0,58}[a-zA-Z0-9]|[a-zA-Z]{2,63})$ ]]
}

# Validate only the BLOCKER_* keys actually present in a candidate config,
# inside a clean bash process (no inherited environment overrides).
validate_config_semantics() {
    local candidate="$1"
    env -i PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
        bash --noprofile --norc -s -- "${candidate}" <<'__SZ_CFG_VALIDATOR__'
set -u
candidate="$1"
cfg_fail() {
    echo "ERROR: invalid config: $*" >&2
    exit 1
}
# shellcheck disable=SC1090
if ! source "${candidate}"; then
    cfg_fail "unable to load candidate"
fi

is_ipv4() {
    local ip="$1" o
    [[ "${ip}" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] || return 1
    for o in "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}" "${BASH_REMATCH[4]}"; do
        [[ "${#o}" -gt 1 && "${o}" == 0* ]] && return 1
        (( 10#${o} <= 255 )) || return 1
    done
    return 0
}

is_ipv6() {
    local ip="$1" left right g
    local -a lg=() rg=()
    [[ "${ip}" == *:* ]] || return 1
    [[ "${ip}" =~ ^[0-9a-fA-F:]+$ ]] || return 1
    [[ "${ip}" == *:::* ]] && return 1
    [[ "${ip}" == :* && "${ip}" != ::* ]] && return 1
    [[ "${ip}" == *: && "${ip}" != *:: ]] && return 1
    if [[ "${ip}" == *::* ]]; then
        left="${ip%%::*}"
        right="${ip#*::}"
        [[ "${right}" == *::* ]] && return 1
        [[ -n "${left}" ]] && IFS=: read -r -a lg <<< "${left}"
        [[ -n "${right}" ]] && IFS=: read -r -a rg <<< "${right}"
        (( ${#lg[@]} + ${#rg[@]} < 8 )) || return 1
    else
        IFS=: read -r -a lg <<< "${ip}"
        (( ${#lg[@]} == 8 )) || return 1
    fi
    for g in "${lg[@]}" "${rg[@]}"; do
        [[ "${g}" =~ ^[0-9a-fA-F]{1,4}$ ]] || return 1
    done
    return 0
}

is_ip_address() {
    if [[ "$1" == *:* ]]; then is_ipv6 "$1"; else is_ipv4 "$1"; fi
}

is_unspecified_ip() {
    [[ "$1" == "0.0.0.0" ]] && return 0
    [[ "$1" == *:* && -z "${1//[0:]/}" ]]
}

is_loopback_ip() {
    local ip="$1" g left right last
    local -a groups=()
    [[ "${ip}" == 127.* ]] && return 0
    [[ "${ip}" == *:* ]] || return 1
    if [[ "${ip}" == *::* ]]; then
        left="${ip%%::*}"
        right="${ip#*::}"
        if [[ -n "${left}" ]]; then
            IFS=: read -r -a groups <<< "${left}"
            for g in "${groups[@]}"; do
                [[ "${g}" =~ ^0+$ ]] || return 1
            done
        fi
        [[ -n "${right}" ]] || return 1
        groups=()
        IFS=: read -r -a groups <<< "${right}"
        last="${groups[${#groups[@]}-1]}"
        [[ "${last}" =~ ^0*1$ ]] || return 1
        for g in "${groups[@]:0:${#groups[@]}-1}"; do
            [[ "${g}" =~ ^0+$ ]] || return 1
        done
        return 0
    fi
    IFS=: read -r -a groups <<< "${ip}"
    (( ${#groups[@]} == 8 )) || return 1
    [[ "${groups[7]}" =~ ^0*1$ ]] || return 1
    for g in "${groups[@]:0:7}"; do
        [[ "${g}" =~ ^0+$ ]] || return 1
    done
    return 0
}

is_uint_ge() {
    local val="$1" min="$2" trimmed
    [[ "${val}" =~ ^[0-9]+$ ]] || return 1
    trimmed="${val#"${val%%[!0]*}"}"
    trimmed="${trimmed:-0}"
    if (( ${#trimmed} < ${#min} )); then return 1; fi
    if (( ${#trimmed} > ${#min} )); then return 0; fi
    [[ ! "${trimmed}" < "${min}" ]]
}

is_uint_le() {
    local val="$1" max="$2" trimmed
    [[ "${val}" =~ ^[0-9]+$ ]] || return 1
    trimmed="${val#"${val%%[!0]*}"}"
    trimmed="${trimmed:-0}"
    if (( ${#trimmed} < ${#max} )); then return 0; fi
    if (( ${#trimmed} > ${#max} )); then return 1; fi
    [[ ! "${trimmed}" > "${max}" ]]
}

for key in \
    BLOCKER_ATOMIC_OS BLOCKER_MKINITCPIO_HOOK BLOCKER_SAFESEARCH \
    BLOCKER_BLOCK_NO_SAFESEARCH_ENGINES BLOCKER_BLOCK_TUNNELS \
    BLOCKER_BLOCK_WEBRTC BLOCKER_BLOCK_PROXY_PORTS BLOCKER_BLOCK_GRE_ESP \
    BLOCKER_BLOCK_TAILSCALE_PORT BLOCKER_BLOCK_IPV6_DNS_STRICT \
    BLOCKER_BLOCK_ECH_SVCB BLOCKER_BLOCK_QUIC_GLOBAL BLOCKER_DISABLE_DEVTOOLS; do
    if [[ -v "${key}" ]]; then
        case "${!key}" in
            oui|non) ;;
            *) cfg_fail "${key} must be 'oui' or 'non' (got '${!key}')" ;;
        esac
    fi
done

if [[ -v BLOCKER_PROFILE ]]; then
    case "${BLOCKER_PROFILE}" in
        standard|strict|maximum) ;;
        *) cfg_fail "BLOCKER_PROFILE must be standard, strict or maximum" ;;
    esac
fi
if [[ -v BLOCKER_LOCK_HOSTS ]]; then
    case "${BLOCKER_LOCK_HOSTS}" in
        auto|oui|non) ;;
        *) cfg_fail "BLOCKER_LOCK_HOSTS must be auto, oui or non" ;;
    esac
fi
if [[ -v BLOCKER_UPSTREAM_1 ]]; then
    if [[ -z "${BLOCKER_UPSTREAM_1}" ]] || ! is_ip_address "${BLOCKER_UPSTREAM_1}"; then
        cfg_fail "BLOCKER_UPSTREAM_1 must be a valid IPv4 or IPv6 address"
    fi
    if is_unspecified_ip "${BLOCKER_UPSTREAM_1}"; then
        cfg_fail "BLOCKER_UPSTREAM_1 must not be an unspecified address (0.0.0.0 or ::)"
    fi
    if is_loopback_ip "${BLOCKER_UPSTREAM_1}"; then
        cfg_fail "BLOCKER_UPSTREAM_1 must not be a loopback address (127.0.0.0/8 or ::1)"
    fi
fi
if [[ -v BLOCKER_UPSTREAM_2 ]]; then
    if [[ -n "${BLOCKER_UPSTREAM_2}" ]]; then
        if ! is_ip_address "${BLOCKER_UPSTREAM_2}"; then
            cfg_fail "BLOCKER_UPSTREAM_2 must be empty or a valid IPv4 or IPv6 address"
        fi
        if is_unspecified_ip "${BLOCKER_UPSTREAM_2}"; then
            cfg_fail "BLOCKER_UPSTREAM_2 must not be an unspecified address (0.0.0.0 or ::)"
        fi
        if is_loopback_ip "${BLOCKER_UPSTREAM_2}"; then
            cfg_fail "BLOCKER_UPSTREAM_2 must not be a loopback address (127.0.0.0/8 or ::1)"
        fi
    fi
fi
if [[ -v BLOCKER_GUARD_INTERVAL ]] && ! is_uint_ge "${BLOCKER_GUARD_INTERVAL}" 5; then
    cfg_fail "BLOCKER_GUARD_INTERVAL must be an integer >= 5"
fi
if [[ -v BLOCKER_COOLING_OFF_HOURS ]]; then
    [[ "${BLOCKER_COOLING_OFF_HOURS}" =~ ^[0-9]+$ ]] || \
        cfg_fail "BLOCKER_COOLING_OFF_HOURS must be numeric"
    is_uint_le "${BLOCKER_COOLING_OFF_HOURS}" 168 || \
        cfg_fail "BLOCKER_COOLING_OFF_HOURS must be between 0 and 168"
fi
if [[ -v BLOCKER_UNINSTALL_PHASE_GAP_MIN ]]; then
    [[ "${BLOCKER_UNINSTALL_PHASE_GAP_MIN}" =~ ^[0-9]+$ ]] || \
        cfg_fail "BLOCKER_UNINSTALL_PHASE_GAP_MIN must be numeric"
    is_uint_le "${BLOCKER_UNINSTALL_PHASE_GAP_MIN}" 1440 || \
        cfg_fail "BLOCKER_UNINSTALL_PHASE_GAP_MIN must be between 0 and 1440"
fi
for key in BLOCKER_PARTNER_HASH BLOCKER_PARTNER_SHA256; do
    if [[ -v "${key}" ]]; then
        val="${!key}"
        if [[ -n "${val}" ]]; then
            if [[ ! "${val}" =~ ^pbkdf2-sha256:([0-9]+):([0-9a-f]{32}):([0-9a-f]{64})$ ]]; then
                cfg_fail "${key} must be empty or pbkdf2-sha256:<iter>:<32hex>:<64hex>"
            fi
            iter="${BASH_REMATCH[1]}"
            if [[ ! "${iter}" =~ ^[1-9][0-9]{5,6}$ ]] || (( 10#${iter} < 100000 || 10#${iter} > 5000000 )); then
                cfg_fail "${key} iteration count must be between 100000 and 5000000"
            fi
        fi
    fi
done
if [[ -v BLOCKER_LIST_SOURCES ]]; then
    while IFS= read -r line; do
        line="${line%$'\r'}"
        [[ -z "${line}" ]] && continue
        if [[ ! "${line}" =~ ^(hosts|adblock|domainswild2|dnsmasq|auto)\|https://[^[:space:]]+$ ]]; then
            cfg_fail "BLOCKER_LIST_SOURCES lines must be fmt|https://... (got '${line}')"
        fi
    done <<< "${BLOCKER_LIST_SOURCES}"
fi
if [[ -v BLOCKER_BROWSERS ]]; then
    val="${BLOCKER_BROWSERS}"
    if [[ -n "${val}" ]]; then
        if [[ ! "${val}" =~ ^(firefox|chrome|chromium|brave|edge)(,(firefox|chrome|chromium|brave|edge))*$ ]]; then
            cfg_fail "BLOCKER_BROWSERS must be a comma-separated subset of firefox,chrome,chromium,brave,edge"
        fi
        seen_browsers=","
        IFS=',' read -r -a browser_list <<< "${val}"
        for browser in "${browser_list[@]}"; do
            if [[ "${seen_browsers}" == *",${browser},"* ]]; then
                cfg_fail "BLOCKER_BROWSERS must not contain duplicates (got '${val}')"
            fi
            seen_browsers="${seen_browsers}${browser},"
        done
    fi
fi
if [[ -v BLOCKER_ALERT_WEBHOOK_URL ]]; then
    val="${BLOCKER_ALERT_WEBHOOK_URL}"
    if [[ -n "${val}" && ! "${val}" =~ ^https://[^[:space:]]+$ ]]; then
        cfg_fail "BLOCKER_ALERT_WEBHOOK_URL must be empty or an https:// URL"
    fi
fi
if [[ -v BLOCKER_LIST_MAX_BYTES ]] && ! is_uint_ge "${BLOCKER_LIST_MAX_BYTES}" 1024; then
    cfg_fail "BLOCKER_LIST_MAX_BYTES must be an integer >= 1024"
fi
if [[ -v BLOCKER_LIST_TIMEOUT ]] && ! is_uint_ge "${BLOCKER_LIST_TIMEOUT}" 5; then
    cfg_fail "BLOCKER_LIST_TIMEOUT must be an integer >= 5"
fi
exit 0
__SZ_CFG_VALIDATOR__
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
            if ! validate_config_semantics "${candidate}"; then
                echo "ERROR: candidate config '${candidate}' failed semantic validation. Nothing staged." >&2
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
        if ! validate_config_semantics "${PENDING_CONF}"; then
            echo "ERROR: pending configuration failed semantic validation. Baseline unchanged." >&2
            exit 1
        fi
        pending_hash="$(sha256sum "${PENDING_CONF}" | awk '{print $1}')"
        require_locks "commit-config" "blocker.conf" "${pending_hash}"
        install -d -m 0755 "${STATEDIR}" "$(dirname "${AUTH_FLAG}")"
        touch "${AUTH_FLAG}"
        backup_conf="$(mktemp)"
        has_backup=0
        if [[ -f "${CONF}" ]]; then
            cp -a "${CONF}" "${backup_conf}"
            has_backup=1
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
            if [[ "${has_backup}" -eq 1 ]]; then
                install -m 0600 "${backup_conf}" "${CONF}" 2>/dev/null || true
                refresh_all_baseline >/dev/null 2>&1 || true
            else
                rm -f "${CONF}" 2>/dev/null || true
                if command -v chattr >/dev/null 2>&1; then
                    [[ -e "${BASEDIR}/blocker.conf" ]] && chattr -i "${BASEDIR}/blocker.conf" 2>/dev/null || true
                    [[ -e "${BASEDIR}/blocker.conf.sha256" ]] && chattr -i "${BASEDIR}/blocker.conf.sha256" 2>/dev/null || true
                fi
                rm -f "${BASEDIR}/blocker.conf" "${BASEDIR}/blocker.conf.sha256" 2>/dev/null || true
            fi
            if [[ "${BLOCKER_ATOMIC_OS:-non}" != "oui" ]] && command -v chattr >/dev/null 2>&1 && [[ -e "${CONF}" ]]; then
                chattr +i "${CONF}" 2>/dev/null || true
            fi
            rm -f "${backup_conf}" "${AUTH_FLAG}"
            if [[ "${has_backup}" -eq 1 ]]; then
                echo "ERROR: failed to refresh baseline; previous configuration restored." >&2
            else
                echo "ERROR: failed to refresh baseline; failed configuration removed." >&2
            fi
            exit 1
        fi
        if [[ "${BLOCKER_ATOMIC_OS:-non}" != "oui" ]] && command -v chattr >/dev/null 2>&1 && [[ -e "${CONF}" ]]; then
            chattr +i "${CONF}" 2>/dev/null || true
        fi
        if ! systemctl restart blocker-resolver.service blocker-guard.service 2>/dev/null; then
            echo "ERROR: service restart failed after commit-config; rolling back previous configuration." >&2
            if command -v chattr >/dev/null 2>&1 && [[ -e "${CONF}" ]]; then
                chattr -i "${CONF}" 2>/dev/null || true
            fi
            if [[ "${has_backup}" -eq 1 ]]; then
                if ! install -m 0600 "${backup_conf}" "${CONF}"; then
                    echo "ERROR: failed to restore previous blocker.conf during rollback." >&2
                fi
            else
                rm -f "${CONF}" 2>/dev/null || true
            fi
            chown root:root "${CONF}" 2>/dev/null || true
            if ! refresh_all_baseline; then
                echo "ERROR: failed to restore baseline during rollback." >&2
            fi
            if [[ "${BLOCKER_ATOMIC_OS:-non}" != "oui" ]] && command -v chattr >/dev/null 2>&1 && [[ -e "${CONF}" ]]; then
                chattr +i "${CONF}" 2>/dev/null || true
            fi
            systemctl restart blocker-resolver.service blocker-guard.service 2>/dev/null || true
            rm -f "${backup_conf}" 2>/dev/null || true
            echo "ERROR: previous configuration restored; pending candidate and cooling-off request kept for retry." >&2
            exit 1
        fi
        rm -f "${backup_conf}" "${UNLOCK_FILE}" "${PENDING_CONF}" "${AUTH_FLAG}"
        rmdir "${PENDING_DIR}" 2>/dev/null || true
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
