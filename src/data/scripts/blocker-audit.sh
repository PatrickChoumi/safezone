#!/usr/bin/env bash
# @@SZ_0@@/blocker-audit — active bypass verification suite (SafeZone Hardened v3)
set -uo pipefail

PASS=0; FAIL=0; WARN=0
ok()   { PASS=$((PASS+1)); printf '  [PASS] %s\n' "$1"; }
fail() { FAIL=$((FAIL+1)); printf '  [FAIL] %s\n' "$1"; }
warn() { WARN=$((WARN+1)); printf '  [WARN] %s\n' "$1"; }

echo "=== SafeZone Hardened v3 — Active Bypass Audit ==="

CONF="/etc/blocker-adulte/blocker.conf"
# shellcheck source=/dev/null
[[ -r "${CONF}" ]] && source "${CONF}"

# 0. Config & personal blocklist integrity checks (baseline + SHA-256)
check_baseline() {
    local label="$1" base="$2" target="$3" hash="$4"
    local expected actual
    if [[ -f "${hash}" ]]; then
        if [[ ! -f "${base}" ]]; then
            fail "TAMPER: baseline ${label} is MISSING while its hash exists"
        fi
        if [[ ! -f "${target}" ]]; then
            fail "TAMPER: ${label} is MISSING (self-heal will restore from baseline)"
        else
            expected="$(awk 'NR==1 {print $1}' "${hash}" 2>/dev/null)"
            actual="$(sha256sum "${target}" 2>/dev/null | awk '{print $1}')"
            if [[ -n "${expected}" && "${expected}" == "${actual}" ]]; then
                ok "${label} integrity matches protected baseline SHA-256"
            else
                fail "TAMPER: ${label} differs from baseline SHA-256 (self-heal will revert)"
            fi
        fi
    elif [[ -f "${base}" ]]; then
        if [[ ! -f "${target}" ]]; then
            fail "TAMPER: ${label} is MISSING (self-heal will restore from baseline)"
        elif cmp -s "${base}" "${target}"; then
            ok "${label} integrity matches protected baseline"
        else
            fail "TAMPER: ${label} differs from baseline (self-heal will revert)"
        fi
    else
        fail "TAMPER: baseline ${label} and its SHA-256 are MISSING (integrity cannot be verified)"
    fi
}
check_baseline "blocker.conf" "/var/lib/blocker-adulte/baseline/blocker.conf" "${CONF}" "/var/lib/blocker-adulte/baseline/blocker.conf.sha256"
PERSO_FILE="/var/lib/blocker-adulte/blocklists/50-perso.conf"
check_baseline "50-perso.conf" "/var/lib/blocker-adulte/baseline/50-perso.conf" "${PERSO_FILE}" "/var/lib/blocker-adulte/baseline/50-perso.conf.sha256"
CONF_PERM="$(stat -c '%a %u' "${CONF}" 2>/dev/null || true)"
if [[ "${CONF_PERM}" == "600 0" ]]; then
    ok "blocker.conf permissions are root-only (0600 root)"
else
    fail "blocker.conf permissions are '${CONF_PERM:-missing}' (expected 600 root; partner hash must not be world-readable)"
fi

# 0b. Unexpected blocklist files: dnsmasq loads every *.conf from conf-dir,
# so any file outside the managed registry is an unmanaged side door.
BLOCKLIST_DIR="/var/lib/blocker-adulte/blocklists"
BLOCKLIST_KNOWN=" @@SZ_MANAGED_BLOCKLIST_FILES@@ "
if [[ -d "${BLOCKLIST_DIR}" ]]; then
    for bl_file in "${BLOCKLIST_DIR}"/*.conf; do
        [[ -e "${bl_file}" ]] || continue
        bl_base="${bl_file##*/}"
        case "${BLOCKLIST_KNOWN}" in
            *" ${bl_base} "*) ;;
            *) fail "UNMANAGED blocklist file present: ${bl_base} (dnsmasq loads *.conf; self-heal will quarantine it)" ;;
        esac
    done
fi

# 1. Watchdogs & core systemd units
for u in blocker-resolver.service blocker-guard.service blocker-selfheal.timer blocker-list-update.timer blocker-policies.path; do
    if systemctl is-active --quiet "${u}" 2>/dev/null; then
        ok "Unit active: ${u}"
    else
        fail "Unit NOT active: ${u}"
    fi
done

# 2. DNS block, RR 64/65 suppression, port 53 hijack, systemd-resolved stub & SafeSearch
if command -v dig >/dev/null 2>&1; then
    for d in dns.google cloudflare-dns.com unfiltered.adguard-dns.com nordvpn.com torproject.org; do
        rc=0
        raw_ans="$(dig +short +time=3 +tries=1 @127.0.0.1 "${d}" 2>/dev/null)" || rc=$?
        ans="$(printf '%s\n' "${raw_ans}" | head -n 1)"
        if [[ "${rc}" -ne 0 ]]; then
            fail "DNS ERROR (@127.0.0.1 ${d}): dig exited ${rc}"
        else
            case "${ans}" in
                0.0.0.0|::) ok "DNS blocked: ${d} -> ${ans}" ;;
                "") fail "DNS LEAK: ${d} returned empty/NXDOMAIN answer (expected 0.0.0.0 or ::)" ;;
                *) fail "DNS LEAK: ${d} resolved to ${ans}" ;;
            esac
        fi
    done

    if systemctl is-active --quiet systemd-resolved 2>/dev/null; then
        rc=0
        raw_ans="$(dig +short +time=3 +tries=1 @127.0.0.53 dns.google 2>/dev/null)" || rc=$?
        ans="$(printf '%s\n' "${raw_ans}" | head -n 1)"
        if [[ "${rc}" -ne 0 ]]; then
            fail "DNS ERROR (@127.0.0.53 dns.google): dig exited ${rc}"
        else
            case "${ans}" in
                0.0.0.0|::) ok "systemd-resolved stub routes through blocker (@127.0.0.53)" ;;
                "") fail "systemd-resolved stub LEAK: @127.0.0.53 dns.google returned empty/NXDOMAIN (expected 0.0.0.0 or ::)" ;;
                *) fail "systemd-resolved stub LEAK: @127.0.0.53 dns.google -> ${ans}" ;;
            esac
        fi
    fi

    for rr in 64 65; do
        rc=0
        raw_ans="$(dig +short +time=2 +tries=1 -t TYPE${rr} @127.0.0.1 www.google.com 2>/dev/null)" || rc=$?
        ans="$(printf '%s\n' "${raw_ans}" | head -n 1)"
        if [[ "${rc}" -ne 0 ]]; then
            fail "RR TYPE${rr} query FAILED (dig exited ${rc})"
        elif [[ -z "${ans}" ]]; then
            ok "RR TYPE${rr} (SVCB/HTTPS) suppressed"
        else
            warn "RR TYPE${rr} returned data: ${ans}"
        fi
    done

    rc=0
    raw_ans="$(dig +short +time=3 +tries=1 @8.8.8.8 dns.google 2>/dev/null)" || rc=$?
    ans="$(printf '%s\n' "${raw_ans}" | head -n 1)"
    if [[ "${rc}" -ne 0 ]]; then
        fail "DNS ERROR (@8.8.8.8 dns.google): dig exited ${rc}"
    else
        case "${ans}" in
            0.0.0.0|::) ok "Port 53 DNAT hijack active (@8.8.8.8 dns.google blocked)" ;;
            "") fail "Port 53 bypass check: @8.8.8.8 dns.google returned empty/NXDOMAIN (expected 0.0.0.0 or ::)" ;;
            *) fail "Port 53 bypass succeeded: @8.8.8.8 dns.google -> ${ans}" ;;
        esac
    fi

    if [[ "${BLOCKER_SAFESEARCH:-oui}" = "oui" ]]; then
        for d in www.google.com www.youtube.com www.bing.com duckduckgo.com; do
            rc=0
            raw_ans="$(dig +short +time=2 +tries=1 @127.0.0.1 "${d}" 2>/dev/null)" || rc=$?
            ans="$(printf '%s\n' "${raw_ans}" | grep -E '^[0-9.]+$' | sort | head -n 1)"
            expected="$(grep "^address=/${d}/" /var/lib/blocker-adulte/blocklists/05-safesearch.conf 2>/dev/null | sed 's|.*/||' | grep -E '^[0-9.]+$' | sort | head -n 1)"
            if [[ "${rc}" -eq 0 && -n "${ans}" && -n "${expected}" && "${ans}" == "${expected}" ]]; then
                ok "SafeSearch enforced: ${d} -> ${ans}"
            else
                fail "SafeSearch mismatch: ${d} rc=${rc} got=${ans:-none} expected=${expected:-none}"
            fi
        done
    else
        warn "SafeSearch disabled (BLOCKER_SAFESEARCH=non)"
    fi
else
    warn "dig not installed — skipped live DNS queries"
fi

# 3. nftables tables (verify rules actually exist, catching flushed/empty tables)
if command -v nft >/dev/null 2>&1; then
    nft_nat_has_prerouting_guard() {
        local text_out="$1" json_out="" rc=0
        if command -v python3 >/dev/null 2>&1; then
            json_out="$(nft -j list table ip blocker_adulte_nat 2>/dev/null || true)"
            if [[ "${json_out}" == "{"* ]]; then
                python3 - "${json_out}" <<'__SZ_NFT_CHECK__'
import json, sys
try:
    data = json.loads(sys.argv[1])
except Exception:
    sys.exit(2)
items = data.get("nftables", [])
has_prerouting = False
has_redirect53 = False
if_neg = set()
for item in items:
    if "chain" in item and item["chain"].get("name") == "prerouting":
        has_prerouting = True
    rule = item.get("rule")
    if not rule or rule.get("chain") != "prerouting":
        continue
    for expr in rule.get("expr", []):
        red = expr.get("redirect")
        if isinstance(red, dict) and red.get("port") == 53:
            has_redirect53 = True
        m = expr.get("match")
        if isinstance(m, dict) and m.get("op") == "!=":
            left = m.get("left", {})
            if isinstance(left, dict) and left.get("meta", {}).get("key") == "iifname":
                right = m.get("right")
                if isinstance(right, str):
                    if_neg.add(right)
                elif isinstance(right, dict) and isinstance(right.get("set"), list):
                    for s in right["set"]:
                        if isinstance(s, str):
                            if_neg.add(s)
if has_prerouting and has_redirect53 and "veth*" in if_neg and "virbr*" in if_neg:
    sys.exit(0)
sys.exit(1)
__SZ_NFT_CHECK__
                rc=$?
                if [[ "${rc}" -eq 0 ]]; then return 0; fi
                if [[ "${rc}" -eq 1 ]]; then return 1; fi
            fi
        fi
        grep -qE 'redirect to :53' <<< "${text_out}" && grep -q 'chain prerouting' <<< "${text_out}" && grep -qE 'iifname != "veth\*"' <<< "${text_out}" && grep -qE 'iifname != "virbr\*"' <<< "${text_out}"
    }
    nft_table_has_rules() {
        local family="$1" name="$2" out=""
        out="$(nft list table "${family}" "${name}" 2>/dev/null)" || return 1
        case "${family}:${name}" in
            ip:blocker_adulte_nat) nft_nat_has_prerouting_guard "${out}" ;;
            inet:blocker_adulte) grep -qE '(reject|drop)' <<< "${out}" ;;
            inet:blocker_adulte_tunnels) grep -qE '(reject|drop)' <<< "${out}" ;;
            *) [[ -n "${out}" ]] ;;
        esac
    }
    NFT_TABLES=("ip blocker_adulte_nat" "inet blocker_adulte")
    if [[ "${BLOCKER_BLOCK_TUNNELS:-oui}" = "oui" ]]; then
        NFT_TABLES+=("inet blocker_adulte_tunnels")
    fi
    for tbl in "${NFT_TABLES[@]}"; do
        fam="${tbl%% *}"; tname="${tbl#* }"
        if nft_table_has_rules "${fam}" "${tname}"; then
            ok "nftables table loaded: ${tbl}"
        else
            fail "nftables table MISSING: ${tbl}"
        fi
    done
else
    fail "nft command missing"
fi

# 4. Outbound DoT (853), unfiltered DoH (AdGuard 94.140.14.140) & Tor (moria1, dizum)
# First prove outbound TCP works against a reference that is NOT filtered by
# nftables (port 80, not 443 which is rejected for DoH IPs). Without this a
# completely offline host would report every blocked port as a false PASS.
if command -v timeout >/dev/null 2>&1; then
    if timeout 2 bash -c "</dev/tcp/1.1.1.1/80" 2>/dev/null; then
        for target in "1.1.1.1/853|DoT 853" "94.140.14.140/443|AdGuard unfiltered DoH" "128.31.0.39/9131|Tor moria1" "45.66.33.45/80|Tor dizum (current)" "194.109.206.212/80|Tor dizum (historical)"; do
            ep="${target%%|*}"; label="${target#*|}"
            if timeout 2 bash -c "</dev/tcp/${ep}" 2>/dev/null; then
                fail "${label} (${ep}) IS OPEN!"
            else
                ok "${label} blocked"
            fi
        done
    else
        warn "Outbound connectivity reference (1.1.1.1/80) unreachable — skipping outbound bypass checks (offline?)"
    fi
fi

# 5. Browser policies (respect BLOCKER_BROWSERS if configured)
if [[ -n "${BLOCKER_BROWSERS+x}" ]]; then
    ENABLED_BROWSERS=",${BLOCKER_BROWSERS},"
else
    ENABLED_BROWSERS=",firefox,chrome,chromium,brave,edge,"
fi
policy_validate() {
    local b="$1" f="$2" norm=""
    if command -v python3 >/dev/null 2>&1; then
        if ! python3 -c 'import json,sys
with open(sys.argv[1], encoding="utf-8") as fh:
    json.load(fh)' "${f}" >/dev/null 2>&1; then
            fail "Policy INVALID JSON: ${f}"
            return
        fi
    elif command -v jq >/dev/null 2>&1; then
        if ! jq empty "${f}" >/dev/null 2>&1; then
            fail "Policy INVALID JSON: ${f}"
            return
        fi
    fi
    norm="$(tr -d '[:space:]' < "${f}" 2>/dev/null || true)"
    case "${b}" in
        firefox)
            if grep -qF '"DNSOverHTTPS":{"Enabled":false' <<< "${norm}" && grep -qF '"Proxy":{"Mode":"system"' <<< "${norm}"; then
                ok "Policy valid & enforced keys present: ${f}"
            else
                fail "Policy incomplete (DNSOverHTTPS/Proxy lock missing): ${f}"
            fi
            ;;
        *)
            if grep -qF '"DnsOverHttpsMode":"off"' <<< "${norm}" && grep -qF '"SafeSitesFilterBehavior":1' <<< "${norm}" && grep -qF '"ForceGoogleSafeSearch":true' <<< "${norm}" && grep -qF '"ProxySettings":{"ProxyMode":"system"}' <<< "${norm}"; then
                ok "Policy valid & enforced keys present: ${f}"
            else
                fail "Policy incomplete (DoH/SafeSearch/Proxy keys missing): ${f}"
            fi
            ;;
    esac
}
# shellcheck disable=SC2043 # rendered with all managed browser policy entries
for entry in @@SZ_MANAGED_POLICY_ENTRIES@@; do
    b="${entry%%|*}"; f="${entry#*|}"
    if [[ "${ENABLED_BROWSERS}" == *",${b},"* ]]; then
        if [[ -s "${f}" ]]; then policy_validate "${b}" "${f}"; else warn "Policy absent: ${f}"; fi
    fi
done
if command -v snap >/dev/null 2>&1 && snap list chromium >/dev/null 2>&1; then
    if [[ -s /etc/chromium-browser/policies/managed/blocker-adulte.json ]]; then
        ok "Snap Chromium detected; Ubuntu policy path deployed (verify chrome://policy)"
    else
        fail "Snap Chromium detected but /etc/chromium-browser/policies policy is missing"
    fi
fi

if command -v flatpak >/dev/null 2>&1; then
    for fp_entry in \
        "firefox|org.mozilla.firefox|/etc/firefox/policies" \
        "chrome|com.google.Chrome|/etc/opt/chrome/policies" \
        "chromium|org.chromium.Chromium|/etc/chromium/policies" \
        "brave|com.brave.Browser|/etc/brave/policies" \
        "edge|com.microsoft.Edge|/etc/opt/edge/policies"; do
        fp_b="${fp_entry%%|*}"; fp_rest="${fp_entry#*|}"; fp_app="${fp_rest%%|*}"; fp_path="${fp_rest#*|}"
        [[ "${ENABLED_BROWSERS}" == *",${fp_b},"* ]] || continue
        fp_override="$(flatpak override --system --show "${fp_app}" 2>/dev/null || true)"
        if grep -qF "${fp_path}" <<< "${fp_override}"; then
            ok "Flatpak ${fp_b} override active (${fp_app})"
        else
            warn "Flatpak ${fp_b} override missing (${fp_app}; run blocker-apply-policies)"
        fi
    done
fi

# 5b. Unmanaged browser, Tor launcher & extra tunnel detection (bypass risk!)
# shellcheck disable=SC2043
for bin in @@SZ_UNMANAGED_BROWSER_BINARIES@@; do
    if command -v "${bin}" >/dev/null 2>&1; then
        warn "Unmanaged browser/Tor binary detected: ${bin} (no policy lock; block via OpenSnitch/remove)"
    fi
done
# shellcheck disable=SC2043
for bin in @@SZ_EXTRA_TUNNEL_BINARIES@@; do
    if command -v "${bin}" >/dev/null 2>&1; then
        warn "Circumvention/tunnel binary detected: ${bin} (block via OpenSnitch/remove if unused)"
    fi
done
if command -v flatpak >/dev/null 2>&1; then
    # shellcheck disable=SC2043
    for app_id in @@SZ_UNMANAGED_BROWSER_FLATPAKS@@; do
        if flatpak info "${app_id}" >/dev/null 2>&1; then
            warn "Unmanaged Flatpak browser/Tor detected: ${app_id} (outside managed policies)"
        fi
    done
fi

# 5c. NetworkManager DNS-lock dispatcher check
if command -v NetworkManager >/dev/null 2>&1; then
    if [[ -x /etc/NetworkManager/dispatcher.d/90-blocker-adulte ]]; then
        ok "NetworkManager DNS-lock dispatcher installed"
    else
        warn "NetworkManager dispatcher missing (/etc/NetworkManager/dispatcher.d/90-blocker-adulte)"
    fi
fi

# 6. Privilege separation check (daily user without sudo is critical for true 100% self-control)
SUDOERS_COUNT="$(getent group sudo wheel 2>/dev/null | cut -d: -f4 | tr ',' '\n' | sort -u | grep -c . || true)"
if [[ "${SUDOERS_COUNT}" -gt 1 ]]; then
    warn "Multiple users have sudo/wheel (${SUDOERS_COUNT}); consider blocker-lockdown-user for daily account"
fi

# 6a. Root-equivalent container/hypervisor groups (docker/lxd grant effective root)
for grp in docker lxd; do
    if getent group "${grp}" >/dev/null 2>&1; then
        grp_members="$(getent group "${grp}" 2>/dev/null | cut -d: -f4 | tr ',' '\n' | grep -v '^$' | grep -vx 'root' || true)"
        if [[ -n "${grp_members}" ]]; then
            warn "Root-equivalent group '${grp}' contains: $(printf '%s' "${grp_members}" | tr '\n' ' ')"
        fi
    fi
done

# 6b. Root password must be locked (two-account model)
ROOT_PW_STATE="$(passwd -S root 2>/dev/null | awk '{print $2}' || true)"
if [[ "${ROOT_PW_STATE}" == "L" ]]; then
    ok "Root password is locked"
else
    warn "Root password status '${ROOT_PW_STATE:-unknown}' (not locked; blocker-lockdown-user locks it with passwd -l)"
fi

# 6c. Verify blocker-lockdown-user hardening when it has been applied
LOCKDOWN_STATE="/var/lib/blocker-adulte/lockdown-state"
if [[ -r "${LOCKDOWN_STATE}" ]]; then
    # shellcheck source=/dev/null
    source "${LOCKDOWN_STATE}"
    if [[ -n "${LOCKDOWN_DAILY-}" ]]; then
        if id "${LOCKDOWN_DAILY}" >/dev/null 2>&1; then
            daily_bad=""
            daily_groups="$(id -nG "${LOCKDOWN_DAILY}" 2>/dev/null | tr ' ' '\n' || true)"
            for grp in sudo wheel docker lxd; do
                if getent group "${grp}" >/dev/null 2>&1 && grep -qx "${grp}" <<< "${daily_groups}"; then
                    daily_bad="${daily_bad} ${grp}"
                fi
            done
            if [[ -z "${daily_bad}" ]]; then
                ok "Daily user '${LOCKDOWN_DAILY}' removed from sudo/wheel/docker/lxd"
            else
                fail "Daily user '${LOCKDOWN_DAILY}' still member of:${daily_bad}"
            fi
            explicit_rules=""
            for sf in /etc/sudoers /etc/sudoers.d/*; do
                [[ -f "${sf}" ]] || continue
                [[ "${sf}" == *"/zz-blocker-deny-${LOCKDOWN_DAILY}" ]] && continue
                hits="$(awk -v u="${LOCKDOWN_DAILY}" '
                    /^[[:space:]]*(#|$)/ { next }
                    {
                        line=$0
                        sub(/#.*/, "", line)
                        gsub(/[(),:]/, " ", line)
                        n=split(line, parts, /[[:space:]]+/)
                        for (i=1; i<=n; i++) if (parts[i] == u) { print FILENAME ":" NR; break }
                    }' "${sf}" 2>/dev/null || true)"
                if [[ -n "${hits}" ]]; then explicit_rules="${explicit_rules} ${hits}"; fi
            done
            if [[ -z "${explicit_rules}" ]]; then
                ok "No explicit sudoers rule grants '${LOCKDOWN_DAILY}' privileges"
            else
                fail "Explicit sudoers rule(s) still grant '${LOCKDOWN_DAILY}':${explicit_rules}"
            fi
            if [[ -f "/etc/sudoers.d/zz-blocker-deny-${LOCKDOWN_DAILY}" ]]; then
                ok "sudoers deny drop-in present for '${LOCKDOWN_DAILY}'"
            elif command -v visudo >/dev/null 2>&1; then
                warn "sudoers deny drop-in missing for '${LOCKDOWN_DAILY}' (rerun blocker-lockdown-user)"
            fi
            if [[ -f "/etc/polkit-1/rules.d/49-blocker-deny-${LOCKDOWN_DAILY}.rules" ]]; then
                ok "polkit admin-auth deny rule present for '${LOCKDOWN_DAILY}'"
            else
                warn "polkit deny rule missing for '${LOCKDOWN_DAILY}' (rerun blocker-lockdown-user)"
            fi
        else
            warn "Lockdown state references missing daily user '${LOCKDOWN_DAILY}'"
        fi
        if [[ "${ROOT_PW_STATE}" == "L" ]]; then
            ok "Lockdown root password remains locked"
        else
            fail "Lockdown active but root password is not locked (status '${ROOT_PW_STATE:-unknown}')"
        fi
    fi
fi

# 7. auditd status
if [[ -e /etc/audit/rules.d/blocker-adulte.rules ]] && command -v auditctl >/dev/null 2>&1; then
    nb="$(auditctl -l 2>/dev/null | grep -c blocker-adulte || true)"
    # shellcheck disable=SC2309 # @@SZ_1@@ is rendered as a numeric literal before execution
    if [[ "${nb}" -eq @@SZ_1@@ ]]; then
        ok "auditd watching all ${nb} blocker-adulte rules"
    elif [[ "${nb}" -gt 0 ]]; then
        warn "auditd loaded only ${nb}/@@SZ_1@@ blocker-adulte rules (missing watches)"
    else
        warn "auditd rules installed but not loaded (0/@@SZ_1@@)"
    fi
fi

# 8. Blocklist freshness check (20-combined.conf updated automatically by blocker-list-update.timer)
STATUS_FILE="/var/lib/blocker-adulte/list-update-status"
COMBINED="/var/lib/blocker-adulte/blocklists/20-combined.conf"
LAST_OK=""
if [[ -r "${STATUS_FILE}" ]]; then
    status_get() {
        awk -F'"' -v k="$1" '$1 == k "=" { print $2; exit }' "${STATUS_FILE}" 2>/dev/null || true
    }
    LAST_OK="$(status_get LAST_SUCCESS)"
    LAST_RESULT="$(status_get LAST_RESULT)"
    LAST_DETAIL="$(status_get LAST_DETAIL)"
    LAST_ATTEMPT="$(status_get LAST_ATTEMPT)"
    SRC_FAILED="$(status_get LAST_SOURCES_FAILED)"
    SRC_TOTAL="$(status_get LAST_SOURCES_TOTAL)"
    SRC_FAILED_URLS="$(status_get LAST_FAILED_URLS)"
    if [[ -n "${LAST_RESULT}" && "${LAST_RESULT}" != "ok" && "${LAST_RESULT}" != "ok-degraded" ]]; then
        warn "Last list-update failed (${LAST_RESULT}: ${LAST_DETAIL:-unknown}) at ${LAST_ATTEMPT:-unknown}; last success: ${LAST_OK:-never}"
    fi
    if [[ "${SRC_FAILED:-0}" =~ ^[1-9][0-9]*$ ]]; then
        warn "List source loss: ${SRC_FAILED}/${SRC_TOTAL:-?} source(s) failed during update (${SRC_FAILED_URLS:-unknown}) — check network/URLs"
    fi
fi
if [[ -s "${COMBINED}" ]]; then
    cnt="$(wc -l < "${COMBINED}" | tr -d ' ')"
    comb_mtime="$(stat -c %Y "${COMBINED}" 2>/dev/null || date +%s)"
    age_sec=$(( $(date +%s) - comb_mtime ))
    age_h=$(( age_sec / 3600 ))
    last_date="${LAST_OK}"
    if [[ -z "${last_date}" ]]; then
        last_date="$(date -u -d "@${comb_mtime}" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || stat -c %y "${COMBINED}" 2>/dev/null || echo unknown)"
    fi
    if [[ "${age_h}" -le 72 ]]; then
        ok "Combined blocklist fresh: ${cnt} rules (${age_h}h old, last success: ${last_date})"
    else
        warn "Combined blocklist stale (${age_h}h old, ${cnt} rules, last success: ${last_date}) — check blocker-list-update.timer"
    fi
else
    if [[ -n "${LAST_OK}" ]]; then
        warn "Combined blocklist not downloaded yet (base rules active; runs via blocker-list-update.timer; last success: ${LAST_OK})"
    else
        warn "Combined blocklist not downloaded yet (base rules active; runs via blocker-list-update.timer)"
    fi
fi

# 9. Security events log (tamper reverts, clock jumps, unverified reboots,
#    quarantined blocklists, partner failures, unlock attempts)
EVENTS_LOG="/var/lib/blocker-adulte/events.log"
if [[ -s "${EVENTS_LOG}" ]]; then
    ev_count="$(wc -l < "${EVENTS_LOG}" | tr -d ' ')"
    ev_recent="$(tail -n 5 "${EVENTS_LOG}" 2>/dev/null || true)"
    if grep -qE '(tamper-revert|clock-jump|unverified-reboot|partner-lockout|partner-fail|phase-gap-(blocked|reset)|blocklist-quarantine)' "${EVENTS_LOG}" 2>/dev/null; then
        warn "Security events logged (${ev_count} total; sensitive activity recorded in ${EVENTS_LOG})"
    else
        ok "Security events log active (${ev_count} event(s) in ${EVENTS_LOG})"
    fi
    while IFS= read -r ev_line; do
        [[ -n "${ev_line}" ]] && printf '    %s\n' "${ev_line}"
    done <<< "${ev_recent}"
fi

echo
echo "Summary: ${PASS} pass, ${WARN} warn, ${FAIL} fail"
[[ "${FAIL}" -eq 0 ]]
