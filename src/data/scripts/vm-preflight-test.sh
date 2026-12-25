#!/usr/bin/env bash
# vm-preflight-test.sh — Standalone VM verification script (pre-install & post-install)
# Usage:
#   sudo bash vm-preflight-test.sh --pre    # before installing (OS, systemd, tools, conflicts)
#   sudo bash vm-preflight-test.sh --post   # after installing (real nft, dnsmasq, units, audit)
set -uo pipefail

MODE="${1:---post}"
PASS=0; FAIL=0; WARN=0
ok()   { PASS=$((PASS+1)); printf '  [PASS] %s\n' "$1"; }
fail() { FAIL=$((FAIL+1)); printf '  [FAIL] %s\n' "$1"; }
warn() { WARN=$((WARN+1)); printf '  [WARN] %s\n' "$1"; }

echo "=== SafeZone VM Preflight Check (mode: ${MODE}) ==="

# OS & init system check
if [[ -r /etc/os-release ]]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    ok "OS detected: ${PRETTY_NAME:-${ID:-unknown}}"
else
    warn "/etc/os-release missing"
fi

if command -v systemctl >/dev/null 2>&1 && [[ -d /run/systemd/system ]]; then
    ok "systemd present and running ($(command -v systemctl))"
else
    fail "systemd missing or not running — SafeZone requires a running systemd (OpenRC/SysV not supported yet)"
fi

if command -v getenforce >/dev/null 2>&1; then
    ok "SELinux mode: $(getenforce 2>/dev/null || echo unknown)"
fi

if [[ "${MODE}" == "--pre" ]]; then
    for tool in nft dnsmasq dig curl chattr sha256sum; do
        if command -v "${tool}" >/dev/null 2>&1; then
            ok "Tool present: ${tool}"
        else
            warn "Tool not installed yet: ${tool} (installer will install or layer it)"
        fi
    done
    if command -v ss >/dev/null 2>&1 && grep -q '127\.0\.0\.1:53 ' <<< "$(ss -lntu 2>/dev/null || true)"; then
        warn "Port 127.0.0.1:53 is already in use — stop conflicting resolver before install"
    else
        ok "Port 127.0.0.1:53 appears free"
    fi
    if command -v rpm-ostree >/dev/null 2>&1; then
        ok "Atomic rpm-ostree host detected (remember: reboot once after layering packages)"
    fi
    echo
    echo "Pre-install summary: ${PASS} pass, ${WARN} warn, ${FAIL} fail"
    [[ "${FAIL}" -eq 0 ]]
    exit $?
fi

# --post verification (real kernel/tool checks)
if command -v nft >/dev/null 2>&1; then
    for f in /etc/nftables/blocker-adulte.nft /etc/nftables/blocker-adulte-boot.nft /etc/nftables/blocker-adulte-tunnels.nft; do
        if [[ -f "${f}" ]]; then
            if nft -c -f "${f}" >/dev/null 2>&1; then ok "nft -c -f valid: ${f}"; else fail "nft -c -f FAILED: ${f}"; fi
        fi
    done
else
    fail "nft command missing"
fi

if command -v dnsmasq >/dev/null 2>&1 && [[ -f /etc/dnsmasq.d/blocker-adulte.conf ]]; then
    if dnsmasq --test --conf-file=/etc/dnsmasq.d/blocker-adulte.conf >/dev/null 2>&1; then
        ok "dnsmasq --test valid"
    else
        fail "dnsmasq --test FAILED"
    fi
else
    fail "dnsmasq or /etc/dnsmasq.d/blocker-adulte.conf missing"
fi

if command -v systemd-analyze >/dev/null 2>&1; then
    for u in blocker-resolver.service blocker-guard.service blocker-selfheal.timer blocker-list-update.timer blocker-policies.path; do
        if [[ -f "/etc/systemd/system/${u}" ]]; then
            if systemd-analyze verify "/etc/systemd/system/${u}" >/dev/null 2>&1; then
                ok "systemd-analyze verify: ${u}"
            else
                warn "systemd-analyze warnings on ${u} (inspect manually)"
            fi
        fi
    done
fi

if command -v systemctl >/dev/null 2>&1; then
    substate="$(systemctl show -p SubState --value blocker-guard.service 2>/dev/null || echo unknown)"
    if [[ "${substate}" == "running" ]]; then
        ok "blocker-guard.service SubState=running (Type=notify READY=1 accepted)"
    else
        fail "blocker-guard.service SubState=${substate} (expected running)"
    fi
fi

if [[ -x "@@SZ_0@@/blocker-audit" ]]; then
    echo "--- Running @@SZ_0@@/blocker-audit ---"
    if "@@SZ_0@@/blocker-audit"; then
        ok "blocker-audit exited 0"
    else
        fail "blocker-audit reported failures"
    fi
else
    fail "@@SZ_0@@/blocker-audit missing or not executable"
fi

echo
echo "Post-install VM summary: ${PASS} pass, ${WARN} warn, ${FAIL} fail"
[[ "${FAIL}" -eq 0 ]]
