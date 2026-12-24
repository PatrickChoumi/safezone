#!/usr/bin/env bash
# tests/vm/container-test.sh — 4.7 real VM validation with Docker and libvirt
#
# Booted by tests/vm/run-vm-test.sh with a Debian cloud image and
# VM_EXTRA_PACKAGES="docker.io libvirt-daemon-system". Installs SafeZone, then
# verifies that DNS queries sent with an explicit public resolver from inside a
# Docker container and from a network namespace attached to libvirt's default
# network (virbr0) are hijacked in PREROUTING and answered by the local resolver.
#
# Usage (as root inside the guest):
#   bash container-test.sh <family> <installers_dir> [profile]

set -euo pipefail

FAMILY="${1:-debian}"
INSTALLERS_DIR="${2:-/tmp/sz-installers}"
ONLY_PROFILE="${3:-strict}"
LOG_DIR="/tmp/sz-vm-logs"
mkdir -p "${LOG_DIR}"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf '  [PASS] %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf '  [FAIL] %s\n' "$1" >&2; }

if [[ "$(id -u)" -ne 0 ]]; then
    echo "ERROR: container-test.sh must run as root." >&2
    exit 1
fi

prof="${ONLY_PROFILE}"
[[ -n "${prof}" && "${prof}" != "all" ]] || prof="strict"
inst="${INSTALLERS_DIR}/install-${FAMILY}-${prof}.sh"
[[ -f "${inst}" ]] || { echo "ERROR: missing installer ${inst}" >&2; exit 1; }

answer_is_blocked() {
    local out="$1"
    grep -qE '(^|[^0-9])(0\.0\.0\.0|::)([^0-9]|$)' <<< "${out}"
}

echo "=== VM container & libvirt DNS tests (4.7): ${FAMILY}/${prof} ==="
uname -a
cat /etc/os-release || true

# ---------------------------------------------------------------------------
# 1. Install SafeZone
# ---------------------------------------------------------------------------
inst_log="${LOG_DIR}/container-install.log"
if bash "${inst}" > "${inst_log}" 2>&1; then
    pass "SafeZone fresh install exited 0"
else
    cat "${inst_log}" >&2
    systemctl status blocker-resolver.service --no-pager -l >&2 2>&1 || true
    journalctl -xeu blocker-resolver.service --no-pager -n 60 >&2 2>&1 || true
    fail "SafeZone fresh install failed"
    echo "SUMMARY (container-test): ${PASS} passed, ${FAIL} failed"
    exit 1
fi

if bash /usr/sbin/blocker-audit > "${LOG_DIR}/container-audit.log" 2>&1; then
    pass "blocker-audit passed with Docker/libvirt virtual interfaces present"
else
    cat "${LOG_DIR}/container-audit.log" >&2
    fail "blocker-audit failed"
fi

# ---------------------------------------------------------------------------
# 2. Real Docker container with explicit external resolver (--dns 8.8.8.8)
# ---------------------------------------------------------------------------
if ! command -v docker >/dev/null 2>&1; then
    fail "docker binary missing in guest (cloud-init package install failed?)"
else
    systemctl enable --now docker >/dev/null 2>&1 || systemctl start docker >/dev/null 2>&1 || true
    docker_ready=0
    for _ in $(seq 1 60); do
        if docker info >/dev/null 2>&1; then
            docker_ready=1
            break
        fi
        sleep 1
    done
    if [[ "${docker_ready}" -ne 1 ]]; then
        fail "Docker daemon did not become ready"
    else
        pass "Docker daemon is ready"
        docker_gw="$(ip -4 -o addr show docker0 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n 1 || true)"
        if [[ -n "${docker_gw}" ]]; then
            pass "Docker default bridge docker0 created (${docker_gw})"
        else
            fail "Docker default bridge docker0 not found"
        fi

        pull_log="${LOG_DIR}/docker-pull.log"
        if timeout 180 docker pull alpine:3.20 > "${pull_log}" 2>&1; then
            pass "docker pull alpine:3.20 succeeded"
        else
            cat "${pull_log}" >&2
            fail "docker pull alpine:3.20 failed"
        fi

        if timeout 60 docker run --rm --dns 8.8.8.8 alpine:3.20 \
                nslookup dns.google 8.8.8.8 > "${LOG_DIR}/docker-explicit-dns.log" 2>&1; then
            if answer_is_blocked "$(cat "${LOG_DIR}/docker-explicit-dns.log")"; then
                pass "Docker container explicit --dns 8.8.8.8 is hijacked and blocked (dns.google -> 0.0.0.0)"
            else
                cat "${LOG_DIR}/docker-explicit-dns.log" >&2
                fail "Docker container explicit --dns 8.8.8.8 bypassed filtering"
            fi
        else
            cat "${LOG_DIR}/docker-explicit-dns.log" >&2
            fail "Docker container explicit --dns query failed"
        fi

        if [[ -n "${docker_gw}" ]]; then
            # bind-dynamic must have attached dnsmasq to the Docker bridge gateway.
            dnsmasq_bound=0
            for _ in $(seq 1 20); do
                if ss -lunp 2>/dev/null | grep -F "${docker_gw}:53" | grep -q dnsmasq; then
                    dnsmasq_bound=1
                    break
                fi
                sleep 0.5
            done
            if [[ "${dnsmasq_bound}" -eq 1 ]]; then
                pass "SafeZone dnsmasq dynamically listens on Docker bridge ${docker_gw}:53"
            else
                ss -lunp 2>&1 | grep ':53' >&2 || true
                fail "SafeZone dnsmasq is NOT listening on Docker bridge ${docker_gw}:53"
            fi
        fi
    fi
fi

# ---------------------------------------------------------------------------
# 3. Real libvirt default network (virbr0) + network namespace simulating a VM
# ---------------------------------------------------------------------------
if ! command -v virsh >/dev/null 2>&1; then
    fail "virsh binary missing in guest (libvirt-daemon-system install failed?)"
else
    systemctl start libvirtd >/dev/null 2>&1 || true
    systemctl start virtqemud.socket virtnetworkd.socket >/dev/null 2>&1 || true
    virsh_ready=0
    for _ in $(seq 1 40); do
        if virsh uri >/dev/null 2>&1; then
            virsh_ready=1
            break
        fi
        sleep 1
    done
    if [[ "${virsh_ready}" -ne 1 ]]; then
        fail "libvirt daemon did not become ready"
    else
        pass "libvirt is reachable via virsh"
        if ! virsh net-info default >/dev/null 2>&1; then
            cat > /tmp/sz-default-net.xml <<'XML'
<network>
  <name>default</name>
  <bridge name='virbr0'/>
  <forward mode='nat'/>
  <ip address='192.168.122.1' netmask='255.255.255.0'>
    <dhcp><range start='192.168.122.2' end='192.168.122.254'/></dhcp>
  </ip>
</network>
XML
            virsh net-define /tmp/sz-default-net.xml >/dev/null 2>&1 || true
        fi
        virsh net-start default >/dev/null 2>&1 || true
        virsh net-autostart default >/dev/null 2>&1 || true

        libvirt_gw=""
        for _ in $(seq 1 20); do
            libvirt_gw="$(ip -4 -o addr show virbr0 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n 1 || true)"
            [[ -n "${libvirt_gw}" ]] && break
            sleep 0.5
        done
        if [[ -z "${libvirt_gw}" ]]; then
            fail "libvirt default network did not create virbr0 with an IPv4 gateway"
        else
            pass "libvirt default network virbr0 gateway is ${libvirt_gw}"

            if ss -lunp 2>/dev/null | grep -F "${libvirt_gw}:53" | grep -q dnsmasq; then
                pass "libvirt dnsmasq listens on virbr0 ${libvirt_gw}:53 (no SafeZone port conflict)"
            else
                ss -lunp 2>&1 | grep ':53' >&2 || true
                fail "libvirt dnsmasq is not listening on ${libvirt_gw}:53"
            fi

            ns="szvlns"
            vh="vethvlh"
            vn="vethvln"
            cleanup_libvirt_ns() {
                ip netns del "${ns}" >/dev/null 2>&1 || true
                ip link del "${vh}" >/dev/null 2>&1 || true
            }
            cleanup_libvirt_ns
            if ip netns add "${ns}" >/dev/null 2>&1; then
                ip link add "${vh}" type veth peer name "${vn}"
                ip link set "${vh}" master virbr0 up
                ip link set "${vn}" up
                ip link set "${vn}" netns "${ns}"
                ip netns exec "${ns}" ip link set lo up
                ip netns exec "${ns}" ip link set "${vn}" up
                # Static address inside libvirt's default 192.168.122.0/24 subnet
                ip netns exec "${ns}" ip addr add 192.168.122.240/24 dev "${vn}"
                ip netns exec "${ns}" ip route add default via "${libvirt_gw}"

                blocked=0
                ans=""
                for _ in $(seq 1 10); do
                    ans="$(ip netns exec "${ns}" dig +short +time=2 +tries=1 @8.8.8.8 dns.google 2>/dev/null | head -n 1 || true)"
                    if [[ "${ans}" == "0.0.0.0" || "${ans}" == "::" ]]; then
                        blocked=1
                        break
                    fi
                    sleep 0.5
                done
                if [[ "${blocked}" -eq 1 ]]; then
                    pass "libvirt network forwarded DNS @8.8.8.8 hijacked in prerouting (dns.google -> ${ans})"
                else
                    fail "libvirt network forwarded DNS @8.8.8.8 bypassed filtering (ans=${ans:-empty})"
                fi
                gw_ans="$(ip netns exec "${ns}" dig +short +time=2 +tries=1 @"${libvirt_gw}" dns.google 2>/dev/null | head -n 1 || true)"
                if [[ "${gw_ans}" == "0.0.0.0" || "${gw_ans}" == "::" ]]; then
                    pass "libvirt gateway DNS forwards through SafeZone (dns.google -> ${gw_ans})"
                else
                    fail "libvirt gateway DNS did not forward through SafeZone (ans=${gw_ans:-empty})"
                fi
                cleanup_libvirt_ns
            else
                fail "could not create network namespace for libvirt test"
            fi
        fi
    fi
fi

echo ""
echo "SUMMARY (container-test): ${PASS} passed, ${FAIL} failed"
[[ "${FAIL}" -eq 0 ]]
