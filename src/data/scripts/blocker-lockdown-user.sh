#!/usr/bin/env bash
# @@SZ_0@@/blocker-lockdown-user — Two-account privilege split helper (Tech Lockdown model)
# Removes daily-user escalation paths ONLY after verifying a separate admin account exists:
# sudo/wheel/docker/lxd groups, explicit sudoers/sudoers.d rules, root password, polkit admin auth.
set -euo pipefail

[[ "$(id -u)" -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }

ADMIN_USER="${1:-}"
DAILY_USER="${2:-}"

ETC_DIR="/etc"
SUDOERS_FILE="${ETC_DIR}/sudoers"
SUDOERS_DIR="${ETC_DIR}/sudoers.d"
POLKIT_RULES_DIR="${ETC_DIR}/polkit-1/rules.d"
STATE_DIR="/var/lib/blocker-adulte"
LOCKDOWN_STATE="${STATE_DIR}/lockdown-state"

if [[ -z "${ADMIN_USER}" || -z "${DAILY_USER}" ]]; then
    echo "Usage: sudo blocker-lockdown-user <admin_account> <daily_user>"
    echo "Example: sudo blocker-lockdown-user guardian alice"
    echo "  1. Verifies <admin_account> exists and holds sudo/wheel."
    echo "  2. Removes <daily_user> from sudo, wheel, docker & lxd (root-equivalent groups)."
    echo "  3. Refuses explicit sudoers / sudoers.d rules granting <daily_user> rights."
    echo "  4. Locks the root password and adds sudoers deny + polkit deny rules."
    echo "  5. Remember: lock your UEFI/BIOS with a password and disable USB boot."
    exit 1
fi

if [[ "${ADMIN_USER}" == "${DAILY_USER}" ]]; then
    echo "ERROR: admin_account and daily_user must be different accounts." >&2
    exit 1
fi

if [[ ! "${DAILY_USER}" =~ ^[a-z_][a-z0-9_.-]*$ ]] || [[ "${DAILY_USER}" == "root" ]]; then
    echo "ERROR: invalid daily user name '${DAILY_USER}'." >&2
    exit 1
fi

id "${ADMIN_USER}" >/dev/null 2>&1 || { echo "ERROR: admin user '${ADMIN_USER}' does not exist." >&2; exit 1; }
id "${DAILY_USER}" >/dev/null 2>&1 || { echo "ERROR: daily user '${DAILY_USER}' does not exist." >&2; exit 1; }

# Detect sudo group (Debian/Ubuntu: sudo, Fedora/Arch/Silverblue: wheel)
PRIV_GROUP=""
ADMIN_GROUPS="$(id -nG "${ADMIN_USER}" | tr ' ' '\n')"
for g in wheel sudo; do
    if getent group "${g}" >/dev/null 2>&1 && grep -qx "${g}" <<< "${ADMIN_GROUPS}"; then
        PRIV_GROUP="${g}"
        break
    fi
done

if [[ -z "${PRIV_GROUP}" ]]; then
    echo "ERROR: '${ADMIN_USER}' is NOT a member of sudo or wheel. Aborting to prevent lockout!" >&2
    exit 1
fi

# Verify admin account has a usable password (reject L, NP, LK and unknown states)
ADMIN_PW_STATE="$(passwd -S "${ADMIN_USER}" 2>/dev/null | awk '{print $2}' || true)"
if [[ "${ADMIN_PW_STATE}" != "P" ]]; then
    echo "ERROR: '${ADMIN_USER}' has no usable password (status '${ADMIN_PW_STATE:-unknown}'; expected P). Set/unlock it first." >&2
    exit 1
fi

# Refuse explicit sudoers rules for the daily account (bypass tool)
EXPLICIT_RULES=""
check_sudoers_file() {
    local file="$1" hits
    [[ -f "${file}" ]] || return 0
    hits="$(awk -v u="${DAILY_USER}" '
        /^[[:space:]]*(#|$)/ { next }
        {
            line=$0
            sub(/#.*/, "", line)
            gsub(/[(),:]/, " ", line)
            n=split(line, parts, /[[:space:]]+/)
            for (i=1; i<=n; i++) if (parts[i] == u) { print NR ": " $0; break }
        }' "${file}" 2>/dev/null || true)"
    if [[ -n "${hits}" ]]; then
        EXPLICIT_RULES="${EXPLICIT_RULES}${file}: ${hits}"$'\n'
    fi
}
check_sudoers_file "${SUDOERS_FILE}"
if [[ -d "${SUDOERS_DIR}" ]]; then
    while IFS= read -r -d '' f; do
        [[ "${f}" == *"/zz-blocker-deny-"* ]] && continue
        check_sudoers_file "${f}"
    done < <(find "${SUDOERS_DIR}" -maxdepth 1 -type f -print0 2>/dev/null)
fi
if [[ -n "${EXPLICIT_RULES}" ]]; then
    echo "ERROR: explicit sudoers rule(s) reference '${DAILY_USER}'; remove them first:" >&2
    printf '%s' "${EXPLICIT_RULES}" >&2
    exit 1
fi

echo "Verified active admin: ${ADMIN_USER} (group: ${PRIV_GROUP})"
echo "Removing '${DAILY_USER}' from sudo, wheel, docker & lxd..."
REMOVED_GROUPS=""
DAILY_GROUPS="$(id -nG "${DAILY_USER}" | tr ' ' '\n')"
for g in sudo wheel docker lxd; do
    if getent group "${g}" >/dev/null 2>&1 && grep -qx "${g}" <<< "${DAILY_GROUPS}"; then
        gpasswd -d "${DAILY_USER}" "${g}" >/dev/null 2>&1 || true
        REMOVED_GROUPS="${REMOVED_GROUPS}${g},"
    fi
done
DAILY_GROUPS="$(id -nG "${DAILY_USER}" | tr ' ' '\n')"
for g in sudo wheel docker lxd; do
    if getent group "${g}" >/dev/null 2>&1 && grep -qx "${g}" <<< "${DAILY_GROUPS}"; then
        echo "ERROR: failed to remove '${DAILY_USER}' from group '${g}'." >&2
        exit 1
    fi
done

# Lock the root password whenever it is still usable (prevents console/su escalation)
ROOT_PW_STATE="$(passwd -S root 2>/dev/null | awk '{print $2}' || true)"
if [[ "${ROOT_PW_STATE}" != "L" ]]; then
    passwd -l root >/dev/null 2>&1 || {
        echo "ERROR: failed to lock root password." >&2
        exit 1
    }
fi
ROOT_PW_STATE="$(passwd -S root 2>/dev/null | awk '{print $2}' || true)"
if [[ "${ROOT_PW_STATE}" != "L" ]]; then
    echo "ERROR: root password is not locked (status '${ROOT_PW_STATE:-unknown}')." >&2
    exit 1
fi

# Deny-by-default sudoers drop-in (validated with visudo when available)
DROPIN_TMP="$(mktemp)"
cat > "${DROPIN_TMP}" <<EOF
# Managed by SafeZone blocker-lockdown-user
# Explicit deny for daily account (last-match-wins in sudoers.d lexical order)
${DAILY_USER} ALL=(ALL:ALL) !ALL
EOF
chmod 0440 "${DROPIN_TMP}"
if command -v visudo >/dev/null 2>&1; then
    install -d -m 0755 "${SUDOERS_DIR}"
    install -m 0440 "${DROPIN_TMP}" "${SUDOERS_DIR}/zz-blocker-deny-${DAILY_USER}"
    if ! visudo -cf "${SUDOERS_DIR}/zz-blocker-deny-${DAILY_USER}" >/dev/null 2>&1; then
        rm -f "${SUDOERS_DIR}/zz-blocker-deny-${DAILY_USER}" "${DROPIN_TMP}"
        echo "ERROR: generated sudoers deny drop-in failed visudo validation." >&2
        exit 1
    fi
else
    echo "WARN: visudo not found; skipping sudoers deny drop-in." >&2
fi
rm -f "${DROPIN_TMP}"

# Polkit rule: deny admin-auth escalation for the daily account
install -d -m 0755 "${POLKIT_RULES_DIR}"
cat > "${POLKIT_RULES_DIR}/49-blocker-deny-${DAILY_USER}.rules" <<EOF
/* Managed by SafeZone blocker-lockdown-user: deny admin-auth escalation for ${DAILY_USER} */
polkit.addRule(function(action, subject) {
    if (subject.user !== "${DAILY_USER}") {
        return;
    }
    var allowActive = action.lookup("allow_active");
    var allowInactive = action.lookup("allow_inactive");
    if (allowActive === "auth_admin" || allowActive === "auth_admin_keep" ||
        allowInactive === "auth_admin" || allowInactive === "auth_admin_keep") {
        return polkit.Result.NO;
    }
});
EOF
chmod 0644 "${POLKIT_RULES_DIR}/49-blocker-deny-${DAILY_USER}.rules"

install -d -m 0700 "${STATE_DIR}"
cat > "${LOCKDOWN_STATE}" <<EOF
LOCKDOWN_DAILY="${DAILY_USER}"
LOCKDOWN_ADMIN="${ADMIN_USER}"
LOCKDOWN_DATE="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
LOCKDOWN_GROUPS_REMOVED="${REMOVED_GROUPS%,}"
LOCKDOWN_ROOT_PASSWORD="locked"
LOCKDOWN_POLKIT_RULE="${POLKIT_RULES_DIR}/49-blocker-deny-${DAILY_USER}.rules"
LOCKDOWN_SUDOERS_DENY="${SUDOERS_DIR}/zz-blocker-deny-${DAILY_USER}"
EOF
chmod 0600 "${LOCKDOWN_STATE}"

echo "Done. '${DAILY_USER}' no longer has sudo/wheel/docker/lxd, explicit sudoers, polkit or root password escalation."
echo "Log out and back in as '${DAILY_USER}'."
echo "Give '${ADMIN_USER}'s password ONLY to a trusted person or time-delayed vault."
