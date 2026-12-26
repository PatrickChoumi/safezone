#!/usr/bin/env bash
# @@SZ_0@@/blocker-guard — watchdog cross-monitoring blocker-resolver.service & nftables
# Only the authorized uninstall opt-out flag (/run/blocker-adulte/uninstall-in-progress)
# is treated as voluntary removal; manual systemctl disable/mask is repaired.
set -uo pipefail

CONF="/etc/blocker-adulte/blocker.conf"
OPTOUT="/run/blocker-adulte/uninstall-in-progress"
# shellcheck source=/dev/null
[[ -r "${CONF}" ]] && source "${CONF}"
INTERVAL="${BLOCKER_GUARD_INTERVAL:-15}"
[[ "${INTERVAL}" =~ ^[0-9]+$ && "${INTERVAL}" -ge 5 ]] || INTERVAL=15
if [[ -n "${WATCHDOG_USEC:-}" && "${WATCHDOG_USEC}" =~ ^[0-9]+$ ]]; then
    WD_HALF=$(( WATCHDOG_USEC / 2000000 ))
    if [[ "${WD_HALF}" -ge 5 && "${INTERVAL}" -gt "${WD_HALF}" ]]; then
        INTERVAL="${WD_HALF}"
    fi
fi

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

notify_watchdog() {
    if command -v systemd-notify >/dev/null 2>&1 && [[ -n "${WATCHDOG_USEC:-}" ]]; then
        systemd-notify WATCHDOG=1 2>/dev/null || true
    fi
}

# Section 5: blocker-list-update holds this lock while swapping lists and while
# dnsmasq loads them. Ignore stale locks older than 15 minutes (crashed update).
list_update_running() {
    local lock="/var/lib/blocker-adulte/list-update-in-progress"
    [[ -e "${lock}" ]] || return 1
    local mtime now
    mtime="$(stat -c %Y "${lock}" 2>/dev/null || echo 0)"
    now="$(date +%s 2>/dev/null || echo 0)"
    [[ "${mtime}" =~ ^[0-9]+$ && "${now}" =~ ^[0-9]+$ ]] || return 1
    [[ "${mtime}" -gt 0 && $(( now - mtime )) -lt 900 ]]
}

# Signal readiness for systemd Type=notify (prevents 90s startup timeout & rollback)
if command -v systemd-notify >/dev/null 2>&1; then
    systemd-notify --ready 2>/dev/null || true
fi

while true; do
    if [[ -e "${OPTOUT}" ]]; then
        notify_watchdog
        sleep "${INTERVAL}"
        continue
    fi

    # A manually disabled/masked resolver is NOT an authorized removal; re-enable it.
    res_state="$(systemctl is-enabled blocker-resolver.service 2>/dev/null || true)"
    case "${res_state}" in
        enabled|enabled-runtime|static|indirect) ;;
        *)
            logger -t blocker-adulte "REPAIR: blocker-resolver.service is ${res_state:-absent}, re-enabling"
            systemctl unmask blocker-resolver.service 2>/dev/null || true
            systemctl enable blocker-resolver.service 2>/dev/null || true
            ;;
    esac

    if ! systemctl is-active --quiet blocker-resolver.service 2>/dev/null; then
        logger -t blocker-adulte "REPAIR: blocker-resolver.service inactive, restarting"
        if ! systemctl start blocker-resolver.service 2>/dev/null; then
            logger -t blocker-adulte "ERROR: failed to start blocker-resolver.service" 2>/dev/null || true
        fi
    elif command -v dig >/dev/null 2>&1; then
        # On slow machines dnsmasq may take a while to load large blocklists
        # right after starting. Never restart it during that warm-up window.
        res_mono="$(systemctl show -p ActiveEnterTimestampMonotonic --value blocker-resolver.service 2>/dev/null || true)"
        now_mono="$(awk '{printf "%.0f", $1 * 1000000}' /proc/uptime 2>/dev/null || true)"
        res_grace=0
        if [[ "${res_mono}" =~ ^[1-9][0-9]*$ && "${now_mono}" =~ ^[0-9]+$ ]]; then
            res_age=$(( now_mono - res_mono ))
            if [[ "${res_age}" -ge 0 && "${res_age}" -lt 60000000 ]]; then
                res_grace=1
            fi
        fi
        if list_update_running; then
            # Let blocker-list-update load the new list; do not restart dnsmasq mid-load.
            :
        elif [[ "${res_grace}" -eq 0 ]] && ! dig +short +time=2 +tries=1 @127.0.0.1 dns.google >/dev/null 2>&1; then
            logger -t blocker-adulte "REPAIR: blocker-resolver.service unresponsive to DNS probe, restarting"
            if ! systemctl restart blocker-resolver.service 2>/dev/null; then
                logger -t blocker-adulte "ERROR: failed to restart blocker-resolver.service" 2>/dev/null || true
            fi
        fi
    fi

    if ! nft_table_has_rules ip blocker_adulte_nat || ! nft_table_has_rules inet blocker_adulte; then
        logger -t blocker-adulte "REPAIR: nftables DNS/DoH rules missing or flushed, reloading"
        if ! nft -f /etc/nftables/blocker-adulte.nft 2>/dev/null; then
            logger -t blocker-adulte "ERROR: failed to reload /etc/nftables/blocker-adulte.nft" 2>/dev/null || true
        fi
    fi

    if [[ "${BLOCKER_BLOCK_TUNNELS:-oui}" = "oui" ]] && ! nft_table_has_rules inet blocker_adulte_tunnels; then
        if [[ -f /etc/nftables/blocker-adulte-tunnels.nft ]]; then
            logger -t blocker-adulte "REPAIR: nftables tunnel rules missing or flushed, reloading"
            if ! nft -f /etc/nftables/blocker-adulte-tunnels.nft 2>/dev/null; then
                logger -t blocker-adulte "ERROR: failed to reload /etc/nftables/blocker-adulte-tunnels.nft" 2>/dev/null || true
            fi
        fi
    fi

    notify_watchdog
    sleep "${INTERVAL}"
done
