#!/usr/bin/env bash
# ============================================================================
# SafeZone Hardened v3 — Full 9-component, ATOMIC, plain-text Linux installer
# Target family: @@SZ_0@@ | Profile: @@SZ_1@@
# Binary dirs: @@SZ_2@@ | @@SZ_3@@
# Transactional guarantee: either ALL core components install & validate,
# or the trap automatically rolls back every file, nft table, unit, user & service state.
# NOTE: distro packages installed in step 1 are NOT removed on rollback (package
# manager transactions cannot be safely reversed automatically).
# Review every line before running:  sudo bash install-safezone-hardened.sh
# ============================================================================
set -euo pipefail

[[ "$(id -u)" -eq 0 ]] || { echo "Must be run as root (sudo)." >&2; exit 1; }
@@SZ_4@@

# Prevent concurrent installer runs
TX_LOCK="/run/blocker-adulte-install.lock"
if command -v flock >/dev/null 2>&1; then
    mkdir -p "$(dirname "${TX_LOCK}")"
    exec 9>"${TX_LOCK}"
    if ! flock -n 9; then
        echo "ERROR: another SafeZone installer instance is already running." >&2
        exit 1
    fi
fi

TX_STAGE="$(mktemp -d)"
TX_STARTED=0
TX_COMMITTED=0
TX_CREATED_USER=0
@@SZ_5@@
TX_NFT_MAIN="@@SZ_6@@"
TX_BACKUP="${TX_STAGE}/backup"
TX_BACKUP_LIST="${TX_STAGE}/backed-up.list"
TX_ABSENT_LIST="${TX_STAGE}/absent.list"
TX_GLOB_LIST="${TX_STAGE}/glob.list"
TX_IMMUTABLE_LIST="${TX_STAGE}/immutable.list"
TX_STATE_FILE="${TX_STAGE}/prestate.list"
TX_TABLE_DUMP="${TX_STAGE}/tables"
TX_UNITS="blocker-resolver.service blocker-guard.service blocker-selfheal.service blocker-selfheal.timer blocker-list-update.service blocker-list-update.timer blocker-policies.service blocker-policies.path"
TX_TABLES="ip:blocker_adulte_nat inet:blocker_adulte inet:blocker_adulte_boot inet:blocker_adulte_tunnels ip:blocker_adulte_base_nat inet:blocker_adulte_base"
TX_SNAPSHOT_OK=1
TX_DNSMASQ_ENABLED=0
TX_DNSMASQ_ACTIVE=0
TX_NFTABLES_ENABLED=0
TX_NFTABLES_ACTIVE=0
mkdir -p "${TX_BACKUP}" "${TX_TABLE_DUMP}"
: > "${TX_BACKUP_LIST}"
: > "${TX_ABSENT_LIST}"
: > "${TX_GLOB_LIST}"
: > "${TX_IMMUTABLE_LIST}"
: > "${TX_STATE_FILE}"

sz_list_has() {
    local list="$1" needle="$2"
    [[ -f "${list}" ]] && grep -Fxq -- "${needle}" "${list}" 2>/dev/null
}

sz_is_immutable() {
    local p="$1" attrs flags
    command -v lsattr >/dev/null 2>&1 || return 1
    attrs="$(lsattr -d "${p}" 2>/dev/null || true)"
    flags="${attrs%%[[:space:]]*}"
    [[ "${flags}" == *i* ]]
}

sz_record_immutable_tree() {
    local root="$1" child
    if sz_is_immutable "${root}"; then
        printf '%s\n' "${root}" >> "${TX_IMMUTABLE_LIST}"
    fi
    if [[ -d "${root}" && ! -L "${root}" ]] && command -v find >/dev/null 2>&1; then
        while IFS= read -r -d '' child; do
            if sz_is_immutable "${child}"; then
                printf '%s\n' "${child}" >> "${TX_IMMUTABLE_LIST}"
            fi
        done < <(find "${root}" -xdev -mindepth 1 -print0 2>/dev/null)
    fi
}

sz_clear_immutable_tree() {
    local root="$1" child
    [[ -e "${root}" || -L "${root}" ]] && chattr -i "${root}" >/dev/null 2>&1 || true
    if [[ -d "${root}" && ! -L "${root}" ]] && command -v find >/dev/null 2>&1; then
        while IFS= read -r -d '' child; do
            [[ -e "${child}" || -L "${child}" ]] && chattr -i "${child}" >/dev/null 2>&1 || true
        done < <(find "${root}" -xdev -mindepth 1 -print0 2>/dev/null)
    fi
}

sz_track_path() {
    local p="$1" b
    [[ -n "${p}" ]] || return 0
    if sz_list_has "${TX_BACKUP_LIST}" "${p}" || sz_list_has "${TX_ABSENT_LIST}" "${p}"; then
        return 0
    fi
    if [[ -e "${p}" || -L "${p}" ]]; then
        if command -v chattr >/dev/null 2>&1; then
            sz_record_immutable_tree "${p}"
        fi
        b="${TX_BACKUP}${p}"
        if mkdir -p "$(dirname "${b}")" 2>/dev/null && cp -a "${p}" "${b}" 2>/dev/null; then
            printf '%s\n' "${p}" >> "${TX_BACKUP_LIST}"
        else
            echo "[ROLLBACK] ERROR: failed to snapshot ${p}" >&2
            TX_SNAPSHOT_OK=0
        fi
    else
        printf '%s\n' "${p}" >> "${TX_ABSENT_LIST}"
    fi
}

sz_track_glob() {
    local pat="$1" m
    printf '%s\n' "${pat}" >> "${TX_GLOB_LIST}"
    while IFS= read -r m; do
        [[ -n "${m}" ]] && sz_track_path "${m}"
    done < <(compgen -G "${pat}" || true)
}

sz_unit_enabled_flag() {
    local raw
    raw="$(systemctl is-enabled "$1" 2>/dev/null || true)"
    case "${raw}" in
        enabled|enabled-runtime|linked|linked-runtime) echo 1 ;;
        *) echo 0 ;;
    esac
}

sz_verify_unit_state() {
    local u="$1" want_en="$2" want_ac="$3" en_now ac_now=0 tries=0
    en_now="$(sz_unit_enabled_flag "${u}")"
    while :; do
        ac_now=0
        systemctl is-active --quiet "${u}" 2>/dev/null && ac_now=1 || true
        if [[ "${ac_now}" -eq "${want_ac}" ]]; then
            break
        fi
        if [[ "${want_ac}" -eq 1 && "${tries}" -lt 20 ]]; then
            tries=$((tries + 1))
            sleep 0.5
            continue
        fi
        break
    done
    if [[ "${en_now}" -ne "${want_en}" || "${ac_now}" -ne "${want_ac}" ]]; then
        echo "[ROLLBACK] ERROR: unit ${u} not restored (enabled=${en_now}/want ${want_en}, active=${ac_now}/want ${want_ac})" >&2
        return 1
    fi
    return 0
}

sz_rollback() {
    local rc="$1" p pat src t now_state
    local RB_FAIL=0
    echo "[ROLLBACK] Installation failed (exit ${rc}) — reverting ALL SafeZone changes..." >&2
    set +e
    systemctl disable --now blocker-guard.service blocker-resolver.service blocker-selfheal.timer blocker-list-update.timer blocker-policies.path >/dev/null 2>&1 || true

    if command -v chattr >/dev/null 2>&1; then
        while IFS= read -r p; do
            [[ -n "${p}" ]] || continue
            sz_clear_immutable_tree "${p}"
        done < <(cat "${TX_BACKUP_LIST}" "${TX_ABSENT_LIST}" 2>/dev/null)
        while IFS= read -r pat; do
            [[ -n "${pat}" ]] || continue
            while IFS= read -r p; do
                [[ -n "${p}" ]] || continue
                sz_clear_immutable_tree "${p}"
            done < <(compgen -G "${pat}" || true)
        done < "${TX_GLOB_LIST}"
    fi

    for t in "ip blocker_adulte_nat" "inet blocker_adulte" "inet blocker_adulte_boot" \
             "inet blocker_adulte_tunnels" "ip blocker_adulte_base_nat" "inet blocker_adulte_base"; do
        # shellcheck disable=SC2086
        nft delete table ${t} >/dev/null 2>&1 || true
    done

    # Remove paths that did not exist before the transaction
    while IFS= read -r p; do
        [[ -n "${p}" ]] || continue
        if ! rm -rf -- "${p}" >/dev/null 2>&1; then
            echo "[ROLLBACK] ERROR: failed to remove ${p}" >&2
            RB_FAIL=1
        fi
    done < "${TX_ABSENT_LIST}"

    # Remove newly-created glob matches (e.g. *.target.wants/blocker-*) not present before
    while IFS= read -r pat; do
        [[ -n "${pat}" ]] || continue
        while IFS= read -r p; do
            [[ -n "${p}" ]] || continue
            if ! sz_list_has "${TX_BACKUP_LIST}" "${p}"; then
                if ! rm -rf -- "${p}" >/dev/null 2>&1; then
                    echo "[ROLLBACK] ERROR: failed to remove ${p}" >&2
                    RB_FAIL=1
                fi
            fi
        done < <(compgen -G "${pat}" || true)
    done < "${TX_GLOB_LIST}"

    # Restore pre-existing files/directories byte-for-byte from snapshot
    while IFS= read -r p; do
        [[ -n "${p}" ]] || continue
        src="${TX_BACKUP}${p}"
        if [[ ! -e "${src}" && ! -L "${src}" ]]; then
            echo "[ROLLBACK] ERROR: snapshot missing for ${p}" >&2
            RB_FAIL=1
            continue
        fi
        if [[ -e "${p}" || -L "${p}" ]]; then
            if ! rm -rf -- "${p}" >/dev/null 2>&1; then
                echo "[ROLLBACK] ERROR: failed to remove ${p} before restore" >&2
                RB_FAIL=1
                continue
            fi
        fi
        if ! mkdir -p "$(dirname "${p}")" >/dev/null 2>&1; then
            echo "[ROLLBACK] ERROR: failed to recreate parent dir for ${p}" >&2
            RB_FAIL=1
            continue
        fi
        if ! cp -a "${src}" "${p}" >/dev/null 2>&1; then
            echo "[ROLLBACK] ERROR: failed to restore ${p}" >&2
            RB_FAIL=1
        fi
    done < "${TX_BACKUP_LIST}"

    # Restore original immutable flags on paths that were locked before install (children before parents)
    if command -v chattr >/dev/null 2>&1; then
        while IFS= read -r p; do
            [[ -n "${p}" ]] || continue
            [[ -e "${p}" || -L "${p}" ]] && chattr +i "${p}" >/dev/null 2>&1 || true
        done < <(awk '{ lines[NR] = $0 } END { for (i = NR; i >= 1; i--) print lines[i] }' "${TX_IMMUTABLE_LIST}")
    fi

    # Restore service/unit/table runtime state captured before the transaction.
    # A failed re-install over an existing SafeZone install must leave the
    # previous protection enabled, active and with its nftables tables loaded.
    if command -v systemctl >/dev/null 2>&1; then
        systemctl daemon-reload >/dev/null 2>&1 || true
        # Restore dnsmasq.service / nftables.service enable+active state
        if [[ "${TX_DNSMASQ_ENABLED}" -eq 1 ]]; then
            systemctl enable dnsmasq.service >/dev/null 2>&1 || true
        else
            systemctl disable dnsmasq.service >/dev/null 2>&1 || true
        fi
        if [[ "${TX_DNSMASQ_ACTIVE}" -eq 1 ]]; then
            systemctl start dnsmasq.service >/dev/null 2>&1 || true
        else
            systemctl stop dnsmasq.service >/dev/null 2>&1 || true
        fi
        if [[ "${TX_NFTABLES_ENABLED}" -eq 1 ]]; then
            systemctl enable nftables.service >/dev/null 2>&1 || true
        else
            systemctl disable nftables.service >/dev/null 2>&1 || true
        fi
        if [[ "${TX_NFTABLES_ACTIVE}" -eq 1 ]]; then
            systemctl start nftables.service >/dev/null 2>&1 || true
        else
            systemctl stop nftables.service >/dev/null 2>&1 || true
        fi
        if [[ -f "${TX_STATE_FILE}" ]]; then
            # Re-enable/disable blocker-* units as they were before the transaction
            while read -r kind a b c; do
                [[ "${kind}" == "unit" ]] || continue
                if [[ "${b}" -eq 1 ]]; then
                    systemctl enable "${a}" >/dev/null 2>&1 || true
                else
                    systemctl disable "${a}" >/dev/null 2>&1 || true
                fi
            done < "${TX_STATE_FILE}"
            # Reload every pre-existing nftables table from its captured dump
            while read -r kind a b c; do
                [[ "${kind}" == "table" ]] || continue
                if [[ "${c}" == "present" ]]; then
                    nft delete table "${a}" "${b}" >/dev/null 2>&1 || true
                    if [[ -s "${TX_TABLE_DUMP}/${a}_${b}.nft" ]]; then
                        nft -f "${TX_TABLE_DUMP}/${a}_${b}.nft" >/dev/null 2>&1 || true
                    fi
                fi
            done < "${TX_STATE_FILE}"
            # Restart previously-active units after their files & tables are back
            while read -r kind a b c; do
                [[ "${kind}" == "unit" ]] || continue
                if [[ "${c}" -eq 1 ]]; then
                    systemctl start "${a}" >/dev/null 2>&1 || true
                else
                    systemctl stop "${a}" >/dev/null 2>&1 || true
                fi
            done < "${TX_STATE_FILE}"
        fi
    fi

    if [[ "${TX_CREATED_USER}" -eq 1 ]]; then
        if ! ( @@SZ_7@@ ) >/dev/null 2>&1; then
            echo "[ROLLBACK] ERROR: failed to remove blocker-adulte user" >&2
            RB_FAIL=1
        fi
    fi

    @@SZ_8@@

    command -v augenrules >/dev/null 2>&1 && augenrules --load >/dev/null 2>&1 || true
    systemctl restart systemd-resolved >/dev/null 2>&1 || true

    # Verify that every unit and nftables table is back to its captured state
    if command -v systemctl >/dev/null 2>&1 && [[ -f "${TX_STATE_FILE}" ]]; then
        while read -r kind a b c; do
            case "${kind}" in
                unit)
                    sz_verify_unit_state "${a}" "${b}" "${c}" || RB_FAIL=1
                    ;;
                table)
                    if nft list table "${a}" "${b}" >/dev/null 2>&1; then now_state="present"; else now_state="absent"; fi
                    if [[ "${now_state}" != "${c}" ]]; then
                        echo "[ROLLBACK] ERROR: nft table ${a} ${b} not restored (state=${now_state}, want ${c})" >&2
                        RB_FAIL=1
                    fi
                    ;;
            esac
        done < "${TX_STATE_FILE}"
    fi
    if [[ "${RB_FAIL}" -eq 0 ]]; then
        echo "[ROLLBACK] Complete — system restored to pre-install state." >&2
        return 0
    fi
    echo "[ROLLBACK] INCOMPLETE — manual cleanup required; snapshot kept at ${TX_STAGE}." >&2
    return 1
}

sz_on_exit() {
    local rc="$1" keep_stage=0
    if [[ "${TX_STARTED}" -eq 1 && "${TX_COMMITTED}" -ne 1 ]]; then
        if ! sz_rollback "${rc}"; then
            keep_stage=1
        fi
    fi
    if [[ "${keep_stage}" -eq 0 ]]; then
        rm -rf "${TX_STAGE}" >/dev/null 2>&1 || true
    fi
}
trap 'sz_on_exit $?' EXIT

echo "[0/8] Snapshotting pre-existing state for transactional rollback..."
for p in \
@@SZ_MANAGED_SNAPSHOT_STATIC_PATHS@@ \
    "${TX_NFT_MAIN}" \
    @@SZ_2@@ @@SZ_9@@ \
    @@SZ_3@@/blocker-audit @@SZ_3@@/blocker-edit @@SZ_3@@/blocker-uninstall @@SZ_3@@/blocker-lockdown-user @@SZ_3@@/blocker-os-upgrade; do
    sz_track_path "${p}"
done
sz_track_glob '/etc/systemd/system/*.target.wants/blocker-*'

if command -v systemctl >/dev/null 2>&1; then
    systemctl is-enabled --quiet dnsmasq.service 2>/dev/null && TX_DNSMASQ_ENABLED=1 || true
    systemctl is-active --quiet dnsmasq.service 2>/dev/null && TX_DNSMASQ_ACTIVE=1 || true
    systemctl is-enabled --quiet nftables.service 2>/dev/null && TX_NFTABLES_ENABLED=1 || true
    systemctl is-active --quiet nftables.service 2>/dev/null && TX_NFTABLES_ACTIVE=1 || true
    # Snapshot blocker-* unit enable/active state so rollback restores an existing install
    for u in ${TX_UNITS}; do
        unit_en="$(sz_unit_enabled_flag "${u}")"
        unit_ac=0
        systemctl is-active --quiet "${u}" 2>/dev/null && unit_ac=1 || true
        printf 'unit %s %s %s\n' "${u}" "${unit_en}" "${unit_ac}" >> "${TX_STATE_FILE}"
    done
fi
# Snapshot presence and exact ruleset of every nftables table
# shellcheck disable=SC2086
for spec in ${TX_TABLES}; do
    tf="${spec%%:*}"; tn="${spec#*:}"
    if nft list table "${tf}" "${tn}" >/dev/null 2>&1; then
        printf 'table %s %s present\n' "${tf}" "${tn}" >> "${TX_STATE_FILE}"
        nft list table "${tf}" "${tn}" > "${TX_TABLE_DUMP}/${tf}_${tn}.nft" 2>/dev/null || true
    else
        printf 'table %s %s absent\n' "${tf}" "${tn}" >> "${TX_STATE_FILE}"
    fi
done

if [[ "${TX_SNAPSHOT_OK}" -ne 1 ]]; then
    echo "ERROR: failed to snapshot pre-existing state; aborting before any change." >&2
    exit 1
fi
TX_STARTED=1

echo "[1/8] Checking/installing dependencies (@@SZ_10@@)..."
@@SZ_11@@

DNSMASQ_BIN="$(command -v dnsmasq || echo /usr/sbin/dnsmasq)"
NOLOGIN_BIN="$(command -v nologin || echo /usr/sbin/nologin)"

echo "[2/8] Creating blocker-adulte system user and persistent directories..."
if ! getent passwd blocker-adulte >/dev/null 2>&1; then
    if command -v useradd >/dev/null 2>&1; then
        useradd --system --user-group --no-create-home --home-dir /nonexistent --shell "${NOLOGIN_BIN}" blocker-adulte
    else
        getent group blocker-adulte >/dev/null 2>&1 || addgroup -S blocker-adulte
        adduser -S -D -H -h /nonexistent -s "${NOLOGIN_BIN}" -G blocker-adulte blocker-adulte
    fi
    TX_CREATED_USER=1
fi
install -d -m 0755 /etc/blocker-adulte @@SZ_2@@ @@SZ_9@@/policies @@SZ_9@@/extras /var/lib/blocker-adulte/blocklists /run/blocker-adulte @@SZ_3@@
install -d -m 0700 /var/lib/blocker-adulte/baseline
install -d -m 0755 /etc/nftables /etc/dnsmasq.d /etc/systemd/resolved.conf.d /etc/audit/rules.d

# Durable backups of the pre-existing user state (created once, preserved across
# reinstalls and restored on uninstall). Rollback removes them on failed fresh install.
BACKUP_DIR="/var/lib/blocker-adulte/backups"
if [[ ! -f "${BACKUP_DIR}/initialized" ]]; then
    install -d -m 0700 "${BACKUP_DIR}"
    if [[ -e /etc/firefox/policies/policies.json ]]; then
        cp -a /etc/firefox/policies/policies.json "${BACKUP_DIR}/firefox-policies.json"
        chmod 0600 "${BACKUP_DIR}/firefox-policies.json"
        echo "firefox_policies=present" > "${BACKUP_DIR}/firefox-policies.state"
    else
        echo "firefox_policies=absent" > "${BACKUP_DIR}/firefox-policies.state"
    fi
    printf '%s\n' "${TX_NFT_MAIN}" > "${BACKUP_DIR}/nftables-persist.path"
    if [[ -e "${TX_NFT_MAIN}" ]]; then
        cp -a "${TX_NFT_MAIN}" "${BACKUP_DIR}/nftables-persist.conf"
        chmod 0600 "${BACKUP_DIR}/nftables-persist.conf"
        echo "nftables_persist=present" > "${BACKUP_DIR}/nftables-persist.state"
    else
        echo "nftables_persist=absent" > "${BACKUP_DIR}/nftables-persist.state"
    fi
    printf 'enabled=%s\nactive=%s\n' "${TX_DNSMASQ_ENABLED}" "${TX_DNSMASQ_ACTIVE}" > "${BACKUP_DIR}/dnsmasq.state"
    printf 'enabled=%s\nactive=%s\n' "${TX_NFTABLES_ENABLED}" "${TX_NFTABLES_ACTIVE}" > "${BACKUP_DIR}/nftables.state"
    chmod 0600 "${BACKUP_DIR}"/*.state "${BACKUP_DIR}/nftables-persist.path" 2>/dev/null || true
    : > "${BACKUP_DIR}/initialized"
    chmod 0600 "${BACKUP_DIR}/initialized" 2>/dev/null || true
fi

echo "[3/8] Writing hardened configuration, baseline snapshot & blocklists..."
# Clear any chattr +i left by a prior SafeZone install so re-installs are idempotent
if command -v chattr >/dev/null 2>&1; then
    # shellcheck disable=SC2043 # rendered with all managed immutable files
    for f in @@SZ_MANAGED_IMMUTABLE_FILES@@; do
        [[ -e "${f}" ]] && chattr -i "${f}" >/dev/null 2>&1 || true
    done
fi
cat <<'__SZ_EOF__' > /etc/blocker-adulte/blocker.conf
@@SZ_12@@
__SZ_EOF__
chmod 0600 /etc/blocker-adulte/blocker.conf
chown root:root /etc/blocker-adulte/blocker.conf 2>/dev/null || true
cp -a /etc/blocker-adulte/blocker.conf /var/lib/blocker-adulte/baseline/blocker.conf
chmod 0600 /var/lib/blocker-adulte/baseline/blocker.conf
sha256sum /etc/blocker-adulte/blocker.conf > /var/lib/blocker-adulte/baseline/blocker.conf.sha256

cat <<'__SZ_EOF__' > /var/lib/blocker-adulte/blocklists/01-upstream.conf
@@SZ_13@@
__SZ_EOF__

cat <<'__SZ_EOF__' > /var/lib/blocker-adulte/blocklists/00-base.conf
@@SZ_14@@
__SZ_EOF__

cat <<'__SZ_EOF__' > /var/lib/blocker-adulte/blocklists/50-perso.conf
@@SZ_15@@
__SZ_EOF__
cp -a /var/lib/blocker-adulte/blocklists/50-perso.conf /var/lib/blocker-adulte/baseline/50-perso.conf
sha256sum /var/lib/blocker-adulte/blocklists/50-perso.conf > /var/lib/blocker-adulte/baseline/50-perso.conf.sha256

cat <<'__SZ_EOF__' > /etc/dnsmasq.d/blocker-adulte.conf
@@SZ_16@@
__SZ_EOF__

cat <<'__SZ_EOF__' > /etc/systemd/resolved.conf.d/blocker-adulte.conf
@@SZ_17@@
__SZ_EOF__

if command -v NetworkManager >/dev/null 2>&1 || [[ -d /etc/NetworkManager/dispatcher.d ]]; then
    install -d -m 0755 /etc/NetworkManager/dispatcher.d
    cat <<'__SZ_EOF__' > /etc/NetworkManager/dispatcher.d/90-blocker-adulte
@@SZ_18@@
__SZ_EOF__
    chmod 0755 /etc/NetworkManager/dispatcher.d/90-blocker-adulte
fi

echo "[4/8] Validating and loading symmetric IPv4+IPv6 nftables rulesets..."
cat <<'__SZ_EOF__' > /etc/nftables/blocker-adulte.nft
@@SZ_19@@
__SZ_EOF__

cat <<'__SZ_EOF__' > /etc/nftables/blocker-adulte-boot.nft
@@SZ_20@@
__SZ_EOF__

cat <<'__SZ_EOF__' > /etc/nftables/blocker-adulte-tunnels.nft
@@SZ_21@@
__SZ_EOF__

nft -c -f /etc/nftables/blocker-adulte.nft
nft -c -f /etc/nftables/blocker-adulte-boot.nft
@@SZ_22@@
nft -f /etc/nftables/blocker-adulte.nft
@@SZ_23@@

NFT_MAIN="@@SZ_6@@"
install -d -m 0755 "$(dirname "${NFT_MAIN}")"
touch "${NFT_MAIN}"
grep -qF '/etc/nftables/blocker-adulte.nft' "${NFT_MAIN}" || echo 'include "/etc/nftables/blocker-adulte.nft"' >> "${NFT_MAIN}"
@@SZ_24@@

@@SZ_25@@
@@SZ_26@@

echo "[5/8] Saving & deploying browser policy templates (native + Flatpak)..."
cat <<'__SZ_EOF__' > @@SZ_9@@/policies/firefox-policies.json
@@SZ_27@@
__SZ_EOF__
cat <<'__SZ_EOF__' > @@SZ_9@@/policies/chrome-policies.json
@@SZ_28@@
__SZ_EOF__
cat <<'__SZ_EOF__' > @@SZ_9@@/policies/chromium-policies.json
@@SZ_29@@
__SZ_EOF__
cat <<'__SZ_EOF__' > @@SZ_9@@/policies/brave-policies.json
@@SZ_30@@
__SZ_EOF__
cat <<'__SZ_EOF__' > @@SZ_9@@/policies/edge-policies.json
@@SZ_31@@
__SZ_EOF__

# Optional advanced artifacts (OpenSnitch individual per-rule JSONs + Squid/e2guardian HTTPS inspection)
@@SZ_32@@
if [[ -d /etc/opensnitchd/rules ]]; then
    echo "  Detected OpenSnitch — deploying per-process anti-bypass rules to /etc/opensnitchd/rules/..."
    install -m 0644 @@SZ_9@@/extras/sz-deny-tor-stack.json @@SZ_9@@/extras/sz-deny-vpn-binaries.json @@SZ_9@@/extras/sz-deny-proxies.json /etc/opensnitchd/rules/
    @@SZ_33@@
fi
cat <<'__SZ_EOF__' > @@SZ_9@@/extras/squid-ssl-bump.conf
@@SZ_34@@
__SZ_EOF__
cat <<'__SZ_EOF__' > @@SZ_9@@/extras/e2guardian-bannedurllist
@@SZ_35@@
__SZ_EOF__
cat <<'__SZ_EOF__' > @@SZ_9@@/extras/vm-preflight-test.sh
@@SZ_36@@
__SZ_EOF__
chmod 0755 @@SZ_9@@/extras/vm-preflight-test.sh

cat <<'__SZ_EOF__' > /etc/audit/rules.d/blocker-adulte.rules
@@SZ_37@@
__SZ_EOF__
command -v augenrules >/dev/null 2>&1 && augenrules --load || true

echo "[6/8] Installing SafeSearch, updater, guard, self-heal, audit, edit, lockdown & uninstall scripts..."
cat <<'__SZ_EOF__' > @@SZ_2@@/blocker-safesearch
@@SZ_38@@
__SZ_EOF__
cat <<'__SZ_EOF__' > @@SZ_2@@/blocker-list-update
@@SZ_39@@
__SZ_EOF__
cat <<'__SZ_EOF__' > @@SZ_2@@/blocker-guard
@@SZ_40@@
__SZ_EOF__
cat <<'__SZ_EOF__' > @@SZ_2@@/blocker-selfheal
@@SZ_41@@
__SZ_EOF__
cat <<'__SZ_EOF__' > @@SZ_2@@/blocker-apply-policies
@@SZ_42@@
__SZ_EOF__
cat <<'__SZ_EOF__' > @@SZ_3@@/blocker-audit
@@SZ_43@@
__SZ_EOF__
cat <<'__SZ_EOF__' > @@SZ_3@@/blocker-edit
@@SZ_44@@
__SZ_EOF__
cat <<'__SZ_EOF__' > @@SZ_3@@/blocker-uninstall
@@SZ_45@@
__SZ_EOF__
cat <<'__SZ_EOF__' > @@SZ_3@@/blocker-lockdown-user
@@SZ_46@@
__SZ_EOF__
@@SZ_47@@
chmod 0755 @@SZ_2@@/blocker-{safesearch,list-update,guard,selfheal,apply-policies} @@SZ_3@@/blocker-{audit,edit,uninstall,lockdown-user}

# Restore SELinux labels on Fedora / Silverblue 45 (Enforcing by default)
if command -v restorecon >/dev/null 2>&1; then
    restorecon -Rv /etc/blocker-adulte /var/lib/blocker-adulte/baseline /etc/dnsmasq.d/blocker-adulte.conf /etc/nftables/blocker-adulte*.nft @@SZ_2@@ @@SZ_3@@/blocker-* >/dev/null 2>&1 || true
fi

# MAC confinement: allow confined dnsmasq to read SafeZone blocklists and use its pidfile
if command -v getenforce >/dev/null 2>&1 && [[ -d /sys/fs/selinux ]] && [[ "$(getenforce 2>/dev/null || true)" != "Disabled" ]]; then
    if command -v semanage >/dev/null 2>&1; then
        semanage fcontext -a -t dnsmasq_etc_t '/var/lib/blocker-adulte/blocklists(/.*)?' >/dev/null 2>&1 || \
            semanage fcontext -m -t dnsmasq_etc_t '/var/lib/blocker-adulte/blocklists(/.*)?' >/dev/null 2>&1 || true
        command -v restorecon >/dev/null 2>&1 && restorecon -RF /var/lib/blocker-adulte/blocklists >/dev/null 2>&1 || true
    fi
    if command -v chcon >/dev/null 2>&1; then
        chcon -R -t dnsmasq_etc_t /var/lib/blocker-adulte/blocklists >/dev/null 2>&1 || true
    fi
fi
for aa_profile in /etc/apparmor.d/usr.sbin.dnsmasq /etc/apparmor.d/usr.bin.dnsmasq; do
    [[ -f "${aa_profile}" ]] || continue
    command -v apparmor_parser >/dev/null 2>&1 || continue
    install -d -m 0755 /etc/apparmor.d/local
    aa_local="/etc/apparmor.d/local/${aa_profile##*/}"
    if ! grep -q '# >>> SafeZone blocker-adulte >>>' "${aa_local}" 2>/dev/null; then
        cat >> "${aa_local}" <<'__SZ_AA_EOF__'
# >>> SafeZone blocker-adulte >>>
  /etc/dnsmasq.d/blocker-adulte.conf r,
  /var/lib/blocker-adulte/blocklists/ r,
  /var/lib/blocker-adulte/blocklists/*.conf r,
  /run/dnsmasq-blocker-adulte.pid rw,
# <<< SafeZone blocker-adulte <<<
__SZ_AA_EOF__
    fi
    apparmor_parser -r "${aa_profile}" >/dev/null 2>&1 || true
done

echo "[7/8] Writing systemd units (dynamic dnsmasq path, watchdogs, timers & path unit)..."
install -d -m 0755 /etc/systemd/system
cat <<__SZ_EOF__ > /etc/systemd/system/blocker-resolver.service
[Unit]
Description=SafeZone Local DNS Resolver (dnsmasq)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
RuntimeDirectory=blocker-adulte
RuntimeDirectoryMode=0755
RuntimeDirectoryPreserve=yes
ExecStartPre=${DNSMASQ_BIN} --test --conf-file=/etc/dnsmasq.d/blocker-adulte.conf
ExecStart=${DNSMASQ_BIN} --keep-in-foreground --conf-file=/etc/dnsmasq.d/blocker-adulte.conf
ExecStartPost=/bin/sh -c 'systemctl is-enabled --quiet blocker-guard.service 2>/dev/null && systemctl start --no-block blocker-guard.service || true'
Restart=always
RestartSec=2
NoNewPrivileges=yes
PrivateTmp=yes
ProtectHome=yes
ProtectSystem=full
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
LockPersonality=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK

[Install]
WantedBy=multi-user.target
__SZ_EOF__

cat <<'__SZ_EOF__' > /etc/systemd/system/blocker-guard.service
[Unit]
Description=SafeZone Cross-Monitoring Watchdog
After=blocker-resolver.service

[Service]
Type=notify
NotifyAccess=all
WatchdogSec=@@SZ_48@@
ExecStart=@@SZ_2@@/blocker-guard
Restart=always
RestartSec=3
NoNewPrivileges=yes
PrivateTmp=yes
ProtectHome=yes
ProtectSystem=full
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
LockPersonality=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK

[Install]
WantedBy=multi-user.target
__SZ_EOF__

cat <<'__SZ_EOF__' > /etc/systemd/system/blocker-selfheal.service
[Unit]
Description=SafeZone Self-Heal Pass

[Service]
Type=oneshot
ExecStart=@@SZ_2@@/blocker-selfheal
NoNewPrivileges=yes
PrivateTmp=yes
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
LockPersonality=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK
__SZ_EOF__

cat <<'__SZ_EOF__' > /etc/systemd/system/blocker-selfheal.timer
[Unit]
Description=SafeZone Self-Heal Timer (5 min)

[Timer]
OnBootSec=1min
OnUnitActiveSec=5min
Persistent=true

[Install]
WantedBy=timers.target
__SZ_EOF__

cat <<'__SZ_EOF__' > /etc/systemd/system/blocker-list-update.service
[Unit]
Description=SafeZone Multi-Source Blocklist & SafeSearch Update
After=network-online.target

[Service]
Type=oneshot
ExecStart=@@SZ_2@@/blocker-list-update
NoNewPrivileges=yes
PrivateTmp=yes
ProtectHome=yes
ProtectSystem=full
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
LockPersonality=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK
__SZ_EOF__

cat <<'__SZ_EOF__' > /etc/systemd/system/blocker-list-update.timer
[Unit]
Description=Automatic SafeZone Blocklist Update (every 12h + boot catch-up)

[Timer]
OnBootSec=2min
OnUnitActiveSec=12h
RandomizedDelaySec=15min
Persistent=true

[Install]
WantedBy=timers.target
__SZ_EOF__

cat <<'__SZ_EOF__' > /etc/systemd/system/blocker-policies.service
[Unit]
Description=SafeZone Browser Policy Reapply

[Service]
Type=oneshot
ExecStart=@@SZ_2@@/blocker-apply-policies
NoNewPrivileges=yes
PrivateTmp=yes
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
LockPersonality=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK
__SZ_EOF__

cat <<'__SZ_EOF__' > /etc/systemd/system/blocker-policies.path
[Unit]
Description=Watch browser policy directories

[Path]
PathChanged=/etc/firefox/policies
PathChanged=/etc/opt/chrome/policies/managed
PathChanged=/etc/chromium/policies/managed
PathChanged=/etc/chromium-browser/policies/managed
PathChanged=/etc/opt/chromium/policies/managed
PathChanged=/etc/brave/policies/managed
PathChanged=/etc/opt/edge/policies/managed

[Install]
WantedBy=multi-user.target
__SZ_EOF__

# Restore SELinux labels on freshly written units (Fedora / Silverblue 45)
if command -v restorecon >/dev/null 2>&1; then
    restorecon -Rv /etc/systemd/system/blocker-*.service /etc/systemd/system/blocker-*.timer /etc/systemd/system/blocker-*.path >/dev/null 2>&1 || true
fi

echo "[8/8] Validating dnsmasq, enabling units, committing transaction & running initial sync..."
"${DNSMASQ_BIN}" --test --conf-file=/etc/dnsmasq.d/blocker-adulte.conf
@@SZ_2@@/blocker-apply-policies
# Stop/disable distro dnsmasq.service if present so it does not conflict on 127.0.0.1:53
if systemctl list-unit-files dnsmasq.service >/dev/null 2>&1; then
    systemctl disable --now dnsmasq.service 2>/dev/null || true
fi
systemctl daemon-reload
systemctl enable nftables.service 2>/dev/null || true
systemctl enable --now blocker-resolver.service blocker-guard.service blocker-selfheal.timer blocker-list-update.timer blocker-policies.path
systemctl restart systemd-resolved 2>/dev/null || true

# COMMIT POINT: all core firewall, DNS, policy & watchdog layers succeeded!
TX_COMMITTED=1

# Initial online fetch is non-fatal (offline installs remain protected by 00-base.conf;
# blocker-list-update.timer automatically retries 2 min after boot & every 12h).
@@SZ_2@@/blocker-list-update || echo "WARN: initial list fetch failed (offline?); base rules remain active (timer retries every 12h)."
@@SZ_2@@/blocker-selfheal || true

echo
echo "=== Installation COMMITTED atomically. Running active audit: ==="
@@SZ_3@@/blocker-audit || true

# 4.8: propose the two-account privilege split after commit (interactive terminals only, never automatic)
if [[ -t 0 ]]; then
    echo
    echo "=== Optional: two-account privilege separation (recommended) ==="
    echo "  Removes the daily account from sudo/wheel/docker/lxd, refuses explicit sudoers rules,"
    echo "  locks the root password and drops polkit admin-auth escalation for that account."
    LOCKDOWN_CHOICE=""
    read -r -p "Configure daily account lockdown now? [y/N] " LOCKDOWN_CHOICE || true
    case "${LOCKDOWN_CHOICE}" in
        [yY]|[yY][eE][sS])
            LOCKDOWN_ADMIN_USER=""
            LOCKDOWN_DAILY_USER=""
            read -r -p "Admin account (keeps sudo): " LOCKDOWN_ADMIN_USER || true
            read -r -p "Daily account (loses sudo/docker/lxd): " LOCKDOWN_DAILY_USER || true
            if [[ -n "${LOCKDOWN_ADMIN_USER}" && -n "${LOCKDOWN_DAILY_USER}" ]]; then
                @@SZ_3@@/blocker-lockdown-user "${LOCKDOWN_ADMIN_USER}" "${LOCKDOWN_DAILY_USER}" || \
                    echo "WARN: lockdown failed; run @@SZ_3@@/blocker-lockdown-user manually." >&2
            else
                echo "Skipped (both account names are required)." >&2
            fi
            ;;
        *)
            echo "Skipped. Run later: sudo @@SZ_3@@/blocker-lockdown-user <admin> <daily>"
            ;;
    esac
fi

echo
echo "Commands:"
echo "  sudo @@SZ_3@@/blocker-audit                              # verify DNS/DNAT/DoT/DoH/Tor/IPv6/QUIC/RR64-65"
echo "  sudo @@SZ_2@@/blocker-list-update                         # refresh HaGeZi + OISD + StevenBlack + SafeSearch"
echo "  sudo @@SZ_3@@/blocker-edit add-domain <domain>           # instant block (remove/config requires lock)"
echo "  sudo @@SZ_3@@/blocker-lockdown-user <admin> <daily>      # sudoers/docker/lxd/polkit/root-pw lockdown"
@@SZ_49@@
echo "  sudo @@SZ_3@@/blocker-uninstall                          # hardened 4-phase removal"
echo "  Extras saved in: @@SZ_9@@/extras/ (OpenSnitch JSON, Squid SSL Bump, e2guardian URL list, vm-preflight-test.sh)"
