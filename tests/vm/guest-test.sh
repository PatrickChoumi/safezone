#!/usr/bin/env bash
# tests/vm/guest-test.sh — In-VM SafeZone verification harness
#
# Usage (executed as root inside the guest VM):
#   sudo bash guest-test.sh <family> <installers_dir> [profile]
#
# Exit codes:
#   0   All requested tests passed
#   1   Test failure
#   42  Reboot required (atomic rpm-ostree layering completed first pass)
set -euo pipefail

FAMILY="${1:-}"
INSTALLERS_DIR="${2:-/tmp/sz-installers}"
ONLY_PROFILE="${3:-}"
LOG_DIR="/tmp/sz-vm-logs"
mkdir -p "${LOG_DIR}"

if [[ "$(id -u)" -ne 0 ]]; then
    echo "ERROR: guest-test.sh must run as root." >&2
    exit 1
fi

if [[ -z "${FAMILY}" ]]; then
    echo "Usage: guest-test.sh <debian|ubuntu|rhel|atomic|arch|suse|alpine> <installers_dir> [profile]" >&2
    exit 1
fi

if [[ -n "${ONLY_PROFILE}" && "${ONLY_PROFILE}" != "all" ]]; then
    PROFILES=("${ONLY_PROFILE}")
else
    PROFILES=("standard" "strict" "maximum")
fi

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf '  [PASS] %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  [FAIL] %s\n' "$1" >&2; }

if [[ "${FAMILY}" == "atomic" ]]; then
    LIB_DIR="/usr/local/lib/blocker-adulte"
    SHARE_DIR="/usr/local/share/blocker-adulte"
    SBIN_DIR="/usr/local/sbin"
    NFT_PERSIST="/etc/sysconfig/nftables.conf"
elif [[ "${FAMILY}" == "rhel" ]]; then
    LIB_DIR="/usr/lib/blocker-adulte"
    SHARE_DIR="/usr/share/blocker-adulte"
    SBIN_DIR="/usr/sbin"
    NFT_PERSIST="/etc/sysconfig/nftables.conf"
else
    LIB_DIR="/usr/lib/blocker-adulte"
    SHARE_DIR="/usr/share/blocker-adulte"
    SBIN_DIR="/usr/sbin"
    NFT_PERSIST="/etc/nftables.conf"
fi

# ---------------------------------------------------------------------------
# Alpine (OpenRC without systemd): verify clean fail-fast & zero mutation
# ---------------------------------------------------------------------------
if [[ "${FAMILY}" == "alpine" ]]; then
    echo "=== VM test: alpine (OpenRC fail-fast check) ==="
    for prof in "${PROFILES[@]}"; do
        inst="${INSTALLERS_DIR}/install-alpine-${prof}.sh"
        [[ -f "${inst}" ]] || { fail "missing installer ${inst}"; continue; }
        out_file="${LOG_DIR}/alpine-${prof}.log"
        set +e
        bash "${inst}" >"${out_file}" 2>&1
        rc=$?
        set -e
        cat "${out_file}"
        if [[ "${rc}" -ne 0 ]]; then
            pass "alpine/${prof}: exited non-zero (${rc}) without systemd"
        else
            fail "alpine/${prof}: unexpectedly exited 0 without systemd"
        fi
        if grep -q "Alpine/OpenRC without systemd detected" "${out_file}"; then
            pass "alpine/${prof}: printed explicit OpenRC/systemd abort message"
        else
            fail "alpine/${prof}: missing expected abort message"
        fi
        for untouched in /etc/blocker-adulte /var/lib/blocker-adulte /etc/nftables/blocker-adulte.nft /etc/dnsmasq.d/blocker-adulte.conf; do
            if [[ ! -e "${untouched}" ]]; then
                pass "alpine/${prof}: untouched ${untouched}"
            else
                fail "alpine/${prof}: unexpected leftover ${untouched}"
            fi
        done
    done
    echo "SUMMARY (${FAMILY}): ${PASS} passed, ${FAIL} failed"
    [[ "${FAIL}" -eq 0 ]]
    exit $?
fi

# ---------------------------------------------------------------------------
# Helpers for systemd-based families
# ---------------------------------------------------------------------------
uninstall_all_phases() {
    local tag="$1"
    local uninst="${SBIN_DIR}/blocker-uninstall"
    if [[ ! -x "${uninst}" ]]; then
        fail "${tag}: missing executable ${uninst}"
        return 1
    fi
    local phase tok_out tok
    for phase in 1 2 3 4; do
        tok_out="$(bash "${uninst}" "${phase}" 2>&1)" || {
            echo "${tok_out}" >&2
            fail "${tag}: uninstall phase ${phase} token generation failed"
            return 1
        }
        tok="$(printf '%s\n' "${tok_out}" | sed -n "s/.*Phase ${phase} token: \([A-Z2-9]\{6\}\).*/\1/p" | head -n 1)"
        if [[ -z "${tok}" ]]; then
            echo "${tok_out}" >&2
            fail "${tag}: could not parse token for phase ${phase}"
            return 1
        fi
        local log_name="${tag//\//-}-uninstall-p${phase}.log"
        if ! bash "${uninst}" "${phase}" "${tok}" >"${LOG_DIR}/${log_name}" 2>&1; then
            cat "${LOG_DIR}/${log_name}" >&2
            fail "${tag}: uninstall phase ${phase} execution failed"
            return 1
        fi
    done
    pass "${tag}: 4-phase uninstall completed"

    for gone in /etc/blocker-adulte /var/lib/blocker-adulte /etc/nftables/blocker-adulte.nft /etc/dnsmasq.d/blocker-adulte.conf "${LIB_DIR}" "${SBIN_DIR}/blocker-audit" "${SBIN_DIR}/blocker-uninstall"; do
        if [[ ! -e "${gone}" ]]; then
            pass "${tag}: removed ${gone}"
        else
            fail "${tag}: leftover after uninstall: ${gone}"
        fi
    done
    if ! getent passwd blocker-adulte >/dev/null 2>&1; then
        pass "${tag}: blocker-adulte user removed"
    else
        fail "${tag}: blocker-adulte user still exists after uninstall"
    fi
    if [[ -f "${NFT_PERSIST}" ]] && grep -q "blocker-adulte" "${NFT_PERSIST}"; then
        fail "${tag}: ${NFT_PERSIST} still references blocker-adulte"
    else
        pass "${tag}: ${NFT_PERSIST} cleaned"
    fi
}

same_file() {
    local a="$1" b="$2"
    [[ -f "$a" && -f "$b" ]] || return 1
    [[ "$(sha256sum "$a" | awk '{print $1}')" == "$(sha256sum "$b" | awk '{print $1}')" ]]
}

dump_diag() {
    echo "--- resolver diagnostics ---" >&2
    resolvectl status 2>&1 | sed -n '1,60p' >&2 || true
    echo "--- resolved drop-in ---" >&2
    cat /etc/systemd/resolved.conf.d/blocker-adulte.conf >&2 2>&1 || true
    echo "--- listening :53 ---" >&2
    ss -lntup 2>&1 | grep -E ':53 |dnsmasq|resolve' >&2 || true
    echo "--- dig @127.0.0.53 ---" >&2
    dig +time=2 +tries=1 @127.0.0.53 dns.google 2>&1 | sed -n '1,30p' >&2 || true
    echo "--- resolved journal ---" >&2
    journalctl -u systemd-resolved -n 30 --no-pager 2>&1 >&2 || true
}

# 4.7: forwarded DNS from a virtual bridge (container/VM path) must be hijacked
# in PREROUTING and answered by the local resolver.
check_virtual_dns() {
    local tag="$1"
    local br="br-sz47"
    local ns="sz47ns"
    local vh="veth47h"
    local vn="veth47n"
    local ok_virt=0
    local ans

    cleanup_virtual_dns() {
        ip netns del "${ns}" >/dev/null 2>&1 || true
        ip link del "${vh}" >/dev/null 2>&1 || true
        ip link del "${br}" >/dev/null 2>&1 || true
    }

    dump_virtual_diag() {
        {
            echo "--- virtual DNS diagnostics (${tag}) ---"
            ip -d link show "${br}" 2>&1 || true
            ss -lntup 2>&1 | grep -E ':53 |dnsmasq' || true
            nft list chain ip blocker_adulte_nat prerouting 2>&1 || true
            journalctl -u blocker-resolver.service -n 20 --no-pager 2>&1 || true
        } >&2
    }

    # dnsmasq uses bind-dynamic and picks up the new bridge via netlink. On a
    # loaded runner the listener may take several seconds to appear; without a
    # listener the prerouting redirect yields ICMP port-unreachable ("connection
    # refused") rather than a leaked answer.
    wait_virtual_answer() {
        local port="$1" out="" attempt
        for attempt in {1..30}; do
            out="$(ip netns exec "${ns}" dig +short +time=1 +tries=1 -p "${port}" @8.8.8.8 dns.google 2>/dev/null | head -n 1 || true)"
            case "${out}" in
                0.0.0.0|::) printf '%s' "${out}"; return 0 ;;
            esac
            sleep 0.5
        done
        printf '%s' "${out}"
        return 1
    }
    cleanup_virtual_dns
    if ! ip link add "${br}" type bridge >/dev/null 2>&1; then
        fail "${tag}: could not create test bridge ${br} (virtual DNS prerouting test)"
        return 0
    fi
    ip link set "${br}" up
    ip addr add 10.99.0.1/24 dev "${br}"
    ip link add "${vh}" type veth peer name "${vn}"
    ip link set "${vh}" master "${br}" up
    ip link set "${vn}" up
    if ! ip netns add "${ns}" >/dev/null 2>&1; then
        cleanup_virtual_dns
        fail "${tag}: could not create network namespace for virtual DNS test"
        return 0
    fi
    ip link set "${vn}" netns "${ns}"
    ip netns exec "${ns}" ip link set lo up
    ip netns exec "${ns}" ip link set "${vn}" up
    ip netns exec "${ns}" ip addr add 10.99.0.2/24 dev "${vn}"
    ip netns exec "${ns}" ip route add default via 10.99.0.1

    # dnsmasq uses bind-dynamic + interface=br-*, so it must pick up the new
    # bridge shortly after creation.
    if ans="$(wait_virtual_answer 53)"; then
        ok_virt=1
        pass "${tag}: forwarded DNS from virtual bridge hijacked in prerouting (@8.8.8.8 -> ${ans})"
    else
        dump_virtual_diag
        fail "${tag}: forwarded virtual-bridge DNS was NOT hijacked (dig @8.8.8.8 dns.google -> ${ans:-empty})"
    fi

    if ans="$(wait_virtual_answer 1053)"; then
        pass "${tag}: forwarded alternate DNS port (1053) hijacked in prerouting"
    else
        [[ "${ok_virt}" -eq 1 ]] || dump_virtual_diag
        fail "${tag}: forwarded alternate DNS port (1053) NOT hijacked (ans=${ans:-empty})"
    fi

    nat_rules="$(nft list table ip blocker_adulte_nat 2>/dev/null || true)"
    if grep -q 'chain prerouting' <<< "${nat_rules}"; then
        pass "${tag}: ip blocker_adulte_nat exposes prerouting chain"
    else
        fail "${tag}: ip blocker_adulte_nat prerouting chain missing"
    fi

    cleanup_virtual_dns
}

# SafeSearch must hijack only www.google.* while leaving Gmail/Drive/apex on
# the normal filtering upstream (no address=/google.com/ wildcard regression).
check_safesearch() {
    local tag="$1"
    local d ans
    for d in www.google.com www.google.cm; do
        ans="$(dig +short +time=2 +tries=1 @127.0.0.1 "${d}" A 2>/dev/null | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1 || true)"
        if [[ "${ans}" == "216.239.38.120" ]]; then
            pass "${tag}: SafeSearch redirects ${d} to 216.239.38.120"
        else
            fail "${tag}: SafeSearch NOT applied to ${d} (got ${ans:-empty})"
        fi
    done
    for d in mail.google.com drive.google.com google.com; do
        ans="$(dig +short +time=2 +tries=1 @127.0.0.1 "${d}" A 2>/dev/null | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1 || true)"
        if [[ -n "${ans}" && "${ans}" != "216.239.38.120" ]]; then
            pass "${tag}: ${d} is not hijacked by SafeSearch (${ans})"
        else
            fail "${tag}: ${d} was wrongly hijacked or unresolved (got ${ans:-empty})"
        fi
    done
}

# Section 5: while blocker-list-update holds list-update-in-progress, guard must
# not restart dnsmasq even if it is unresponsive (simulating slow list loading).
# A stale lock (>15 min, crashed updater) must still allow repair.
wait_for_resolver_grace() {
    local mono now age wait_s i
    for i in $(seq 1 70); do
        mono="$(systemctl show -p ActiveEnterTimestampMonotonic --value blocker-resolver.service 2>/dev/null || true)"
        now="$(awk '{printf "%.0f", $1 * 1000000}' /proc/uptime 2>/dev/null || echo 0)"
        if [[ "${mono}" =~ ^[1-9][0-9]*$ && "${now}" =~ ^[0-9]+$ ]]; then
            age=$((now - mono))
            [[ "${age}" -lt 0 ]] && age=0
            if [[ "${age}" -ge 62000000 ]]; then
                return 0
            fi
            wait_s=$(((62000000 - age + 999999) / 1000000))
            [[ "${wait_s}" -gt 65 ]] && wait_s=65
            sleep "${wait_s}"
        else
            sleep 5
        fi
    done
}

check_guard_list_lock() {
    local tag="$1"
    local lock="/var/lib/blocker-adulte/list-update-in-progress"
    local svc="blocker-resolver.service"
    local guard="${LIB_DIR}/blocker-guard"
    local pid1 pid2 pid3 i
    local out_fresh="${LOG_DIR}/${FAMILY}-guard-lock-fresh.log"
    local out_stale="${LOG_DIR}/${FAMILY}-guard-lock-stale.log"

    if ! command -v timeout >/dev/null 2>&1; then
        fail "${tag}: timeout binary missing, cannot run guard lock VM test"
        return 0
    fi
    systemctl stop blocker-guard.service 2>/dev/null || true
    systemctl stop blocker-selfheal.timer blocker-list-update.timer 2>/dev/null || true
    systemctl start "${svc}" 2>/dev/null || true
    for i in $(seq 1 30); do
        dig +short +time=1 +tries=1 @127.0.0.1 dns.google >/dev/null 2>&1 && break
        sleep 1
    done
    wait_for_resolver_grace
    pid1="$(systemctl show -p MainPID --value "${svc}" 2>/dev/null || echo 0)"
    if [[ ! "${pid1}" =~ ^[1-9][0-9]*$ ]]; then
        fail "${tag}: resolver has no MainPID before guard lock test"
        systemctl start blocker-guard.service blocker-selfheal.timer blocker-list-update.timer 2>/dev/null || true
        return 0
    fi

    : > "${lock}"
    kill -STOP "${pid1}" 2>/dev/null || true
    timeout -k 2 8 bash "${guard}" >"${out_fresh}" 2>&1 || true
    pid2="$(systemctl show -p MainPID --value "${svc}" 2>/dev/null || echo 0)"
    if [[ "${pid2}" == "${pid1}" ]] && ! grep -q "unresponsive to DNS probe, restarting" "${out_fresh}"; then
        pass "${tag}: guard did not restart dnsmasq while fresh list-update lock held"
    else
        fail "${tag}: guard restarted dnsmasq despite fresh list-update lock (pid ${pid1} -> ${pid2})"
    fi

    touch -d '20 minutes ago' "${lock}" 2>/dev/null || touch -t 200001010000 "${lock}" 2>/dev/null || true
    local fake_bin="/tmp/sz-guard-logger-bin"
    mkdir -p "${fake_bin}"
    cat > "${fake_bin}/logger" <<EOF
#!/usr/bin/env bash
printf '%s\\n' "\$*" >> "${out_stale}.logger"
EOF
    chmod 0755 "${fake_bin}/logger"
    rm -f "${out_stale}.logger"
    PATH="${fake_bin}:${PATH}" bash "${guard}" >"${out_stale}" 2>&1 &
    local gpid=$!
    for i in $(seq 1 40); do
        grep -q "unresponsive to DNS probe, restarting" "${out_stale}.logger" 2>/dev/null && break
        sleep 0.5
    done
    # SIGCONT lets systemd deliver the queued SIGTERM so the restart completes.
    kill -CONT "${pid1}" 2>/dev/null || true
    pid3=""
    for i in $(seq 1 30); do
        pid3="$(systemctl show -p MainPID --value "${svc}" 2>/dev/null || echo 0)"
        if [[ "${pid3}" =~ ^[1-9][0-9]*$ && "${pid3}" != "${pid1}" ]]; then
            break
        fi
        sleep 0.5
    done
    kill -TERM "${gpid}" 2>/dev/null || true
    wait "${gpid}" 2>/dev/null || true
    rm -rf "${fake_bin}"
    if [[ "${pid3}" =~ ^[1-9][0-9]*$ && "${pid3}" != "${pid1}" ]]; then
        pass "${tag}: guard repairs unresponsive dnsmasq once list-update lock is stale"
    else
        cat "${out_stale}" "${out_stale}.logger" >&2 2>/dev/null || true
        fail "${tag}: guard ignored stale list-update lock and did not restart dnsmasq (pid ${pid1} -> ${pid3:-none})"
    fi

    rm -f "${lock}"
    kill -CONT "${pid1}" 2>/dev/null || true
    systemctl restart "${svc}" 2>/dev/null || true
    for i in $(seq 1 30); do
        dig +short +time=1 +tries=1 @127.0.0.1 dns.google >/dev/null 2>&1 && break
        sleep 1
    done
    systemctl start blocker-guard.service blocker-selfheal.timer blocker-list-update.timer 2>/dev/null || true
    if systemctl is-active --quiet "${svc}" && systemctl is-active --quiet blocker-guard.service; then
        pass "${tag}: resolver and guard restored after list-update lock test"
    else
        fail "${tag}: resolver or guard not active after list-update lock test"
    fi
}

# Section 5: blocker-audit must surface the persisted last-success date and a
# lost list source (or rejected refresh) from list-update-status, without
# turning warnings into failures. Uses the real installed audit script while
# temporarily replacing the status file, then restores the original state.
check_list_status_audit() {
    local tag="$1"
    local status="/var/lib/blocker-adulte/list-update-status"
    local backup="/tmp/sz-list-status-backup.$$"
    local out="${LOG_DIR}/${FAMILY}-list-status-audit.log"
    local tmp="${status}.sz-test.$$"
    local had_status=0 rc=0

    if [[ -f "${status}" ]]; then
        cp -a "${status}" "${backup}" || {
            fail "${tag}: could not back up ${status}"
            return 0
        }
        had_status=1
    fi
    install -d -m 0755 /var/lib/blocker-adulte
    cat > "${tmp}" <<'EOF'
LAST_ATTEMPT="2026-01-03T04:05:06Z"
LAST_SUCCESS="2026-01-02T03:04:05Z"
LAST_RESULT="rejected-shrink"
LAST_DETAIL="suspicious drop 1200 < 50% of 3000"
LAST_SOURCES_TOTAL="2"
LAST_SOURCES_FAILED="1"
LAST_FAILED_URLS="https://down.example/list.txt"
LAST_RULES="0"
EOF
    install -m 0644 "${tmp}" "${status}"
    rm -f "${tmp}"
    set +e
    bash "${SBIN_DIR}/blocker-audit" >"${out}" 2>&1
    rc=$?
    set -e
    if [[ "${rc}" -eq 0 ]]; then
        pass "${tag}: blocker-audit exits 0 despite list-update warnings"
    else
        fail "${tag}: blocker-audit failed with synthetic list status (exit ${rc})"
    fi
    if grep -q 'last success: 2026-01-02T03:04:05Z' "${out}"; then
        pass "${tag}: blocker-audit displays last list-update success date"
    else
        fail "${tag}: blocker-audit missing last list-update success date"
    fi
    if grep -q 'Last list-update failed (rejected-shrink: suspicious drop 1200 < 50% of 3000) at 2026-01-03T04:05:06Z; last success: 2026-01-02T03:04:05Z' "${out}"; then
        pass "${tag}: blocker-audit warns on rejected list-update with last success"
    else
        fail "${tag}: blocker-audit missing rejected list-update warning"
    fi
    if grep -q 'List source loss: 1/2 source(s) failed during update (https://down.example/list.txt)' "${out}"; then
        pass "${tag}: blocker-audit warns on lost list source"
    else
        fail "${tag}: blocker-audit missing list source loss warning"
    fi
    if [[ "${rc}" -ne 0 || ! -s "${out}" ]]; then
        cat "${out}" >&2 2>/dev/null || true
    fi
    rm -f "${status}"
    if [[ "${had_status}" -eq 1 ]]; then
        mv "${backup}" "${status}"
    fi
}

# Unexpected *.conf files in the blocklists directory (e.g. a hand-written
# 99-exceptions.conf) must be quarantined by blocker-selfheal.
check_blocklist_quarantine() {
    local tag="$1"
    local bl_dir="/var/lib/blocker-adulte/blocklists"
    local rogue="${bl_dir}/99-exceptions.conf"
    local quar="${rogue}.quarantine"
    local out="${LOG_DIR}/${FAMILY}-quarantine-selfheal.log"
    local ev="/var/lib/blocker-adulte/events.log"

    rm -f "${quar}"
    printf 'address=/sz-quarantine-test.example/#\n' > "${rogue}"
    if bash "${LIB_DIR}/blocker-selfheal" >"${out}" 2>&1; then
        if [[ ! -e "${rogue}" && -e "${quar}" ]]; then
            pass "${tag}: unexpected blocklist file quarantined by self-heal"
        else
            fail "${tag}: self-heal did not quarantine 99-exceptions.conf"
        fi
    else
        cat "${out}" >&2
        fail "${tag}: blocker-selfheal failed during quarantine check"
    fi
    if [[ -f "${ev}" ]] && grep -q 'blocklist-quarantine' "${ev}"; then
        pass "${tag}: quarantine event logged in events.log"
    else
        fail "${tag}: blocklist-quarantine event missing from events.log"
    fi
    rm -f "${quar}"
}

check_rollback_injected() {
    local prof="$1"
    local inst="$2"
    local tag="${FAMILY}/${prof}-rollback"
    local fake_bin="/tmp/sz-fail-bin"
    local marker="/tmp/sz-inject-fail"
    local orig_path="${PATH}"

    rm -rf "${fake_bin}" "${marker}"
    mkdir -p "${fake_bin}"
    : > "${marker}"
    # Resolve the real nft binary dynamically so this works even when nftables
    # is installed during step [1/8] of the installer run.
    cat > "${fake_bin}/nft" <<EOF
#!/usr/bin/env bash
if [[ -f "${marker}" && "\${1:-}" == "-f" ]]; then
    rm -f "${marker}"
    echo "INJECTED: simulated nft -f failure" >&2
    exit 1
fi
PATH="${orig_path}:/usr/local/sbin:/usr/sbin:/sbin" exec nft "\$@"
EOF
    chmod 0755 "${fake_bin}/nft"

    # Pre-seed a benign user nftables marker to verify byte-for-byte restore
    mkdir -p "$(dirname "${NFT_PERSIST}")"
    local sentinel="# sz-vm-user-sentinel-${prof}"
    if [[ -f "${NFT_PERSIST}" ]]; then
        grep -qxF "${sentinel}" "${NFT_PERSIST}" || printf '\n%s\n' "${sentinel}" >> "${NFT_PERSIST}"
    else
        printf '%s\n' "${sentinel}" > "${NFT_PERSIST}"
    fi
    local snap_file="/tmp/sz-nft-before-${prof}"
    cp -a "${NFT_PERSIST}" "${snap_file}"

    local rb_log="${LOG_DIR}/${FAMILY}-${prof}-rollback.log"
    set +e
    env PATH="${fake_bin}:${PATH}" bash "${inst}" >"${rb_log}" 2>&1
    local rc=$?
    set -e
    rm -rf "${fake_bin}" "${marker}"

    if [[ "${rc}" -ne 0 ]]; then
        pass "${tag}: installer exited non-zero (${rc}) on injected nft -f failure"
    else
        fail "${tag}: installer unexpectedly succeeded despite injected nft -f failure"
    fi
    if grep -q "\[ROLLBACK\] Complete" "${rb_log}"; then
        pass "${tag}: rollback completed cleanly"
    else
        cat "${rb_log}" >&2
        fail "${tag}: missing '[ROLLBACK] Complete' in rollback log"
    fi
    if same_file "${snap_file}" "${NFT_PERSIST}"; then
        pass "${tag}: ${NFT_PERSIST} restored byte-for-byte"
    else
        fail "${tag}: ${NFT_PERSIST} differs after rollback"
    fi
    rm -f "${snap_file}"
    for gone in /etc/blocker-adulte /var/lib/blocker-adulte /etc/nftables/blocker-adulte.nft /etc/dnsmasq.d/blocker-adulte.conf "${LIB_DIR}"; do
        if [[ ! -e "${gone}" ]]; then
            pass "${tag}: no leftover ${gone}"
        else
            fail "${tag}: leftover after rollback: ${gone}"
        fi
    done
}

# C2: a failed re-install over an EXISTING SafeZone install must restore the
# previous protection (units enabled/active + nftables tables loaded), not
# leave the machine silently unprotected.
check_rollback_existing() {
    local prof="$1"
    local inst="$2"
    local tag="${FAMILY}/${prof}-rollback-existing"
    local fake_bin="/tmp/sz-fail-bin-reinstall"
    local marker="/tmp/sz-inject-fail-reinstall"
    local orig_path="${PATH}"
    local units="blocker-resolver.service blocker-guard.service blocker-selfheal.timer blocker-list-update.timer blocker-policies.path"
    local tables="ip:blocker_adulte_nat inet:blocker_adulte inet:blocker_adulte_tunnels"
    local state_dir="/tmp/sz-prefail-${prof}"
    local u t tf tn idx now_state want_state want_en want_ac en_raw en_now ac_now i ready

    rm -rf "${state_dir}" "${fake_bin}" "${marker}"
    mkdir -p "${state_dir}" "${fake_bin}"
    for u in ${units}; do
        systemctl is-enabled "${u}" >/dev/null 2>&1 && echo 1 || echo 0
        systemctl is-active --quiet "${u}" >/dev/null 2>&1 && echo 1 || echo 0
    done > "${state_dir}/units"
    for t in ${tables}; do
        tf="${t%%:*}"; tn="${t#*:}"
        if nft list table "${tf}" "${tn}" >/dev/null 2>&1; then echo present; else echo absent; fi
    done > "${state_dir}/tables"
    cp -a "${NFT_PERSIST}" "${state_dir}/nft-persist"
    sha256sum /etc/blocker-adulte/blocker.conf | awk '{print $1}' > "${state_dir}/conf.sha"
    sha256sum /etc/nftables/blocker-adulte.nft | awk '{print $1}' > "${state_dir}/nft.sha"

    : > "${marker}"
    cat > "${fake_bin}/nft" <<EOF
#!/usr/bin/env bash
if [[ -f "${marker}" && "\${1:-}" == "-f" ]]; then
    rm -f "${marker}"
    echo "INJECTED: simulated nft -f failure during reinstall" >&2
    exit 1
fi
PATH="${orig_path}:/usr/local/sbin:/usr/sbin:/sbin" exec nft "\$@"
EOF
    chmod 0755 "${fake_bin}/nft"

    local rb_log="${LOG_DIR}/${FAMILY}-${prof}-rollback-existing.log"
    set +e
    env PATH="${fake_bin}:${PATH}" bash "${inst}" >"${rb_log}" 2>&1
    local rc=$?
    set -e
    rm -rf "${fake_bin}" "${marker}"

    if [[ "${rc}" -ne 0 ]]; then
        pass "${tag}: reinstall exited non-zero (${rc}) on injected failure"
    else
        fail "${tag}: reinstall unexpectedly succeeded despite injected failure"
    fi
    if grep -q "\[ROLLBACK\] Complete" "${rb_log}"; then
        pass "${tag}: rollback completed cleanly"
    else
        tail -n 80 "${rb_log}" >&2
        fail "${tag}: missing '[ROLLBACK] Complete' on reinstall failure"
    fi

    idx=0
    for u in ${units}; do
        want_en="$(sed -n "$((idx * 2 + 1))p" "${state_dir}/units")"
        want_ac="$(sed -n "$((idx * 2 + 2))p" "${state_dir}/units")"
        en_raw="$(systemctl is-enabled "${u}" 2>/dev/null || true)"
        en_now=0
        case "${en_raw}" in enabled|enabled-runtime|linked|linked-runtime) en_now=1 ;; esac
        ac_now=0
        systemctl is-active --quiet "${u}" >/dev/null 2>&1 && ac_now=1 || true
        if [[ "${en_now}" -eq "${want_en}" && "${ac_now}" -eq "${want_ac}" ]]; then
            pass "${tag}: unit ${u} restored (enabled=${en_now}, active=${ac_now})"
        else
            systemctl status "${u}" --no-pager -l >&2 2>&1 || true
            journalctl -u "${u}" -n 40 --no-pager >&2 2>&1 || true
            fail "${tag}: unit ${u} NOT restored (enabled=${en_now}/want ${want_en}, active=${ac_now}/want ${want_ac})"
        fi
        idx=$((idx + 1))
    done

    idx=0
    for t in ${tables}; do
        tf="${t%%:*}"; tn="${t#*:}"
        now_state=absent
        nft list table "${tf}" "${tn}" >/dev/null 2>&1 && now_state=present
        want_state="$(sed -n "$((idx + 1))p" "${state_dir}/tables")"
        if [[ "${now_state}" == "${want_state}" ]]; then
            pass "${tag}: nft table ${tf} ${tn} restored (${now_state})"
        else
            fail "${tag}: nft table ${tf} ${tn} NOT restored (state=${now_state}, want ${want_state})"
        fi
        idx=$((idx + 1))
    done
    nat_dump="$(nft list table ip blocker_adulte_nat 2>&1 || true)"
    if grep -q 'redirect to :53' <<< "${nat_dump}"; then
        pass "${tag}: DNS redirect rule active after rollback"
    else
        echo "--- nft list table ip blocker_adulte_nat ---" >&2
        printf '%s\n' "${nat_dump}" >&2
        journalctl -u blocker-guard -n 30 --no-pager >&2 2>&1 || true
        fail "${tag}: DNS redirect rule missing after rollback"
    fi

    if same_file "${state_dir}/nft-persist" "${NFT_PERSIST}"; then
        pass "${tag}: ${NFT_PERSIST} restored byte-for-byte"
    else
        fail "${tag}: ${NFT_PERSIST} differs after failed reinstall"
    fi
    if [[ "$(sha256sum /etc/blocker-adulte/blocker.conf | awk '{print $1}')" == "$(cat "${state_dir}/conf.sha")" ]]; then
        pass "${tag}: blocker.conf restored byte-for-byte"
    else
        fail "${tag}: blocker.conf differs after failed reinstall"
    fi
    if [[ "$(sha256sum /etc/nftables/blocker-adulte.nft | awk '{print $1}')" == "$(cat "${state_dir}/nft.sha")" ]]; then
        pass "${tag}: blocker-adulte.nft restored byte-for-byte"
    else
        fail "${tag}: blocker-adulte.nft differs after failed reinstall"
    fi

    ready=0
    for i in 1 2 3 4 5 6 7 8 9 10; do
        if dig +short +time=1 +tries=1 @127.0.0.1 dns.google >/dev/null 2>&1; then ready=1; break; fi
        sleep 1
    done
    if bash "${SBIN_DIR}/blocker-audit" >"${LOG_DIR}/${FAMILY}-${prof}-audit-post-rollback.log" 2>&1; then
        pass "${tag}: blocker-audit passed after rollback"
    else
        cat "${LOG_DIR}/${FAMILY}-${prof}-audit-post-rollback.log" >&2
        fail "${tag}: blocker-audit failed after rollback"
    fi
    if [[ "${ready}" -eq 1 ]]; then
        pass "${tag}: resolver answers after rollback"
    else
        dump_diag
        fail "${tag}: resolver does not answer after rollback"
    fi
    rm -rf "${state_dir}"
}

# Lot 2: validate blocker-lockdown-user privilege separation on temporary accounts
check_lockdown_user() {
    local tag="$1"
    local lockdown="${SBIN_DIR}/blocker-lockdown-user"
    local admin_u="szvmguard" daily_u="szvmdaily"
    local priv_grp="" orig_shadow=""

    if [[ ! -x "${lockdown}" ]]; then
        fail "${tag}: missing executable ${lockdown}"
        return 0
    fi
    if ! command -v useradd >/dev/null 2>&1 || ! command -v userdel >/dev/null 2>&1 || ! command -v chpasswd >/dev/null 2>&1; then
        echo "  [INFO] ${tag}: skipping lockdown-user VM check (useradd/userdel/chpasswd missing)"
        return 0
    fi
    if getent group sudo >/dev/null 2>&1; then
        priv_grp="sudo"
    elif getent group wheel >/dev/null 2>&1; then
        priv_grp="wheel"
    else
        echo "  [INFO] ${tag}: skipping lockdown-user VM check (no sudo/wheel group)"
        return 0
    fi

    cleanup_lockdown_test() {
        rm -f "/etc/sudoers.d/zz-blocker-deny-${daily_u}" "/etc/polkit-1/rules.d/49-blocker-deny-${daily_u}.rules" /var/lib/blocker-adulte/lockdown-state
        userdel -r "${daily_u}" >/dev/null 2>&1 || true
        userdel -r "${admin_u}" >/dev/null 2>&1 || true
        if [[ -n "${orig_shadow}" ]]; then
            local cur_pw
            cur_pw="$(passwd -S root 2>/dev/null | awk '{print $2}' || true)"
            if [[ "${orig_shadow}" != "L" && "${cur_pw}" == "L" ]]; then
                usermod -U root >/dev/null 2>&1 || true
            fi
        fi
    }

    orig_shadow="$(passwd -S root 2>/dev/null | awk '{print $2}' || true)"
    cleanup_lockdown_test
    useradd -m -s /bin/bash -G "${priv_grp}" "${admin_u}"
    useradd -m -s /bin/bash -G "${priv_grp}" "${daily_u}"
    printf '%s:%s\n' "${admin_u}" "SzGuardPass-2026!" | chpasswd
    printf '%s:%s\n' "${daily_u}" "SzDailyPass-2026!" | chpasswd

    local ld_log="${LOG_DIR}/${FAMILY}-lockdown-user.log"
    if bash "${lockdown}" "${admin_u}" "${daily_u}" >"${ld_log}" 2>&1; then
        pass "${tag}: blocker-lockdown-user succeeded on temporary accounts"
    else
        cat "${ld_log}" >&2
        fail "${tag}: blocker-lockdown-user failed"
        cleanup_lockdown_test
        return 0
    fi
    if id -nG "${daily_u}" | tr ' ' '\n' | grep -qx "${priv_grp}"; then
        fail "${tag}: ${daily_u} still belongs to ${priv_grp} after lockdown"
    else
        pass "${tag}: ${daily_u} stripped from ${priv_grp}"
    fi
    if [[ -f "/etc/polkit-1/rules.d/49-blocker-deny-${daily_u}.rules" && -f /var/lib/blocker-adulte/lockdown-state ]]; then
        pass "${tag}: lockdown polkit rule and state file created"
    else
        fail "${tag}: lockdown polkit rule or state file missing"
    fi
    if bash "${SBIN_DIR}/blocker-audit" >"${LOG_DIR}/${FAMILY}-audit-lockdown.log" 2>&1; then
        pass "${tag}: blocker-audit passed with active lockdown state"
    else
        cat "${LOG_DIR}/${FAMILY}-audit-lockdown.log" >&2
        fail "${tag}: blocker-audit failed with active lockdown state"
    fi
    cleanup_lockdown_test
}

# ---------------------------------------------------------------------------
# Main profile loop
# ---------------------------------------------------------------------------
echo "=== VM test: ${FAMILY} (profiles: ${PROFILES[*]}) ==="
uname -a
cat /etc/os-release || true
GUARD_LOCK_CHECKED=0
LIST_STATUS_CHECKED=0
LOCKDOWN_CHECKED=0
QUARANTINE_CHECKED=0

for prof in "${PROFILES[@]}"; do
    inst="${INSTALLERS_DIR}/install-${FAMILY}-${prof}.sh"
    tag="${FAMILY}/${prof}"
    [[ -f "${inst}" ]] || { fail "${tag}: missing installer ${inst}"; continue; }

    echo ""
    echo "--- Testing profile: ${tag} ---"

    # For atomic systems, handle first-pass rpm-ostree layering cleanly
    if [[ "${FAMILY}" == "atomic" ]]; then
        MISSING=0
        for cmd in dnsmasq nft dig curl chattr auditctl; do
            command -v "${cmd}" >/dev/null 2>&1 || MISSING=1
        done
        if [[ "${MISSING}" -eq 1 ]]; then
            layer_log="${LOG_DIR}/atomic-layering.log"
            set +e
            bash "${inst}" >"${layer_log}" 2>&1
            lrc=$?
            set -e
            cat "${layer_log}"
            if [[ "${lrc}" -ne 0 ]]; then
                fail "atomic: first-pass rpm-ostree layering exited ${lrc}"
                exit 1
            fi
            if grep -q "\[ROLLBACK\]" "${layer_log}"; then
                fail "atomic: false rollback emitted during first-pass layering"
                exit 1
            fi
            if grep -q "Reboot your Fedora Silverblue system" "${layer_log}"; then
                echo "INFO: atomic layering complete; requesting host reboot (exit 42)."
                exit 42
            fi
            fail "atomic: layering run did not request reboot as expected"
            exit 1
        fi
    fi

    # 1. Injected rollback test (runs on a clean system before real install)
    check_rollback_injected "${prof}" "${inst}"

    # 2. Full real installation
    inst_log="${LOG_DIR}/${FAMILY}-${prof}-install.log"
    if bash "${inst}" >"${inst_log}" 2>&1; then
        pass "${tag}: fresh install exited 0"
    else
        cat "${inst_log}" >&2
        systemctl status blocker-resolver.service --no-pager -l >&2 2>&1 || true
        journalctl -xeu blocker-resolver.service --no-pager -n 40 >&2 2>&1 || true
        fail "${tag}: fresh install failed"
        continue
    fi

    # 3. Preflight --post (real nft -c, dnsmasq --test, systemd-analyze, SubState, blocker-audit)
    preflight="${SHARE_DIR}/extras/vm-preflight-test.sh"
    if [[ -x "${preflight}" ]]; then
        if bash "${preflight}" --post >"${LOG_DIR}/${FAMILY}-${prof}-preflight.log" 2>&1; then
            pass "${tag}: vm-preflight-test.sh --post passed"
        else
            cat "${LOG_DIR}/${FAMILY}-${prof}-preflight.log" >&2
            dump_diag
            fail "${tag}: vm-preflight-test.sh --post failed"
        fi
    else
        fail "${tag}: missing ${preflight}"
    fi

    # 4. Active audit script directly
    if bash "${SBIN_DIR}/blocker-audit" >"${LOG_DIR}/${FAMILY}-${prof}-audit.log" 2>&1; then
        pass "${tag}: blocker-audit passed"
    else
        cat "${LOG_DIR}/${FAMILY}-${prof}-audit.log" >&2
        fail "${tag}: blocker-audit reported failures"
    fi

    # 4. SafeSearch redirects www.google.* without blocking Gmail/Drive/apex
    check_safesearch "${tag}"

    # 4a. Forwarded DNS from container/VM virtual bridge is hijacked in prerouting (4.7)
    check_virtual_dns "${tag}"

    # 4a-bis. Guard must not restart dnsmasq while list-update lock is fresh (section 5)
    if [[ "${GUARD_LOCK_CHECKED}" -eq 0 ]]; then
        check_guard_list_lock "${tag}"
        GUARD_LOCK_CHECKED=1
    fi

    # 4a-ter. Audit reports last success date, lost source and rejected refresh (section 5)
    if [[ "${LIST_STATUS_CHECKED}" -eq 0 ]]; then
        check_list_status_audit "${tag}"
        LIST_STATUS_CHECKED=1
    fi

    # 4a-quater. Validate blocker-lockdown-user privilege separation on temp accounts
    if [[ "${LOCKDOWN_CHECKED}" -eq 0 ]]; then
        check_lockdown_user "${tag}"
        LOCKDOWN_CHECKED=1
    fi

    # 4a-quinquies. Unexpected blocklist *.conf must be quarantined by self-heal
    if [[ "${QUARANTINE_CHECKED}" -eq 0 ]]; then
        check_blocklist_quarantine "${tag}"
        QUARANTINE_CHECKED=1
    fi

    # 4b. Injected failure over the EXISTING install must restore protection
    check_rollback_existing "${prof}" "${inst}"

    # 5. Idempotent re-install over existing hardened files (including chattr +i)
    reinst_log="${LOG_DIR}/${FAMILY}-${prof}-reinstall.log"
    if bash "${inst}" >"${reinst_log}" 2>&1; then
        pass "${tag}: idempotent re-install exited 0"
    else
        cat "${reinst_log}" >&2
        fail "${tag}: idempotent re-install failed"
    fi
    if bash "${SBIN_DIR}/blocker-audit" >"${LOG_DIR}/${FAMILY}-${prof}-audit-post-reinstall.log" 2>&1; then
        pass "${tag}: blocker-audit passed after re-install"
    else
        cat "${LOG_DIR}/${FAMILY}-${prof}-audit-post-reinstall.log" >&2
        fail "${tag}: blocker-audit failed after re-install"
    fi

    # 6. Hardened 4-phase uninstall
    uninstall_all_phases "${tag}"
done

echo ""
echo "SUMMARY (${FAMILY}): ${PASS} passed, ${FAIL} failed"
[[ "${FAIL}" -eq 0 ]]
