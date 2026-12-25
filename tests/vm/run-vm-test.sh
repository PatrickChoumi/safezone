#!/usr/bin/env bash
# tests/vm/run-vm-test.sh — Boot an official cloud image in QEMU/KVM, run SafeZone tests, collect logs
#
# Usage:
#   bash tests/vm/run-vm-test.sh <family> <installers_dir> <logs_dir> [profile]
#
# Optional environment overrides:
#   VM_IMAGE_URL      Override cloud image URL
#   VM_CHECKSUM_URL   Override checksum file URL
#   VM_SSH_USER       Override default SSH user
#   VM_MEMORY_MB      RAM in MB (default: 2048; 3072 for atomic)
#   VM_CPUS           vCPUs (default: 2)
#   VM_DISK_GB        Overlay disk size (default: 12G; 20G for atomic)
#   VM_SSH_TIMEOUT    Seconds to wait for SSH (default: 240; 600 for atomic)
#   VM_WORK_DIR       Temporary work directory (default: /tmp/sz-vm-work/<family>)
#   VM_REUSE_CACHE    Cache base image in this directory (default: /tmp/sz-vm-cache)
#   VM_GUEST_SCRIPT   Guest test script path (default: tests/vm/guest-test.sh)
#   VM_EXTRA_PACKAGES Space-separated cloud-init packages to install in the guest (cloud-init families)
set -euo pipefail

FAMILY="${1:-}"
INSTALLERS_DIR="${2:-}"
LOGS_DIR="${3:-}"
ONLY_PROFILE="${4:-}"

if [[ -z "${FAMILY}" || -z "${INSTALLERS_DIR}" || -z "${LOGS_DIR}" ]]; then
    echo "Usage: run-vm-test.sh <debian|ubuntu|rhel|atomic|arch|suse|alpine> <installers_dir> <logs_dir> [profile]" >&2
    exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GUEST_SCRIPT="${VM_GUEST_SCRIPT:-${SCRIPT_DIR}/guest-test.sh}"
[[ -f "${GUEST_SCRIPT}" ]] || { echo "ERROR: missing ${GUEST_SCRIPT}" >&2; exit 1; }
GUEST_SCRIPT="$(cd "$(dirname "${GUEST_SCRIPT}")" && pwd)/$(basename "${GUEST_SCRIPT}")"
GUEST_NAME="$(basename "${GUEST_SCRIPT}")"
[[ -d "${INSTALLERS_DIR}" ]] || { echo "ERROR: missing installers dir ${INSTALLERS_DIR}" >&2; exit 1; }

WORK_DIR="${VM_WORK_DIR:-/tmp/sz-vm-work/${FAMILY}}"
CACHE_DIR="${VM_REUSE_CACHE:-/tmp/sz-vm-cache}"
mkdir -p "${WORK_DIR}" "${CACHE_DIR}" "${LOGS_DIR}"

PROVISION="cloud-init"
NEED_UEFI=0
CHECKSUM_ALGO="sha256"
IMAGE_URL=""
CHECKSUM_URL=""
SSH_USER=""
LOGIN_USER="sztest"
MEM_MB=2048
CPUS=2
DISK_SIZE="12G"
SSH_TIMEOUT=240

case "${FAMILY}" in
    debian)
        IMAGE_URL="https://cloud.debian.org/images/cloud/trixie/latest/debian-13-genericcloud-amd64.qcow2"
        CHECKSUM_URL="https://cloud.debian.org/images/cloud/trixie/latest/SHA512SUMS"
        CHECKSUM_ALGO="sha512"
        SSH_USER="debian"
        ;;
    ubuntu)
        IMAGE_URL="https://cloud-images.ubuntu.com/releases/26.04/release/ubuntu-26.04-server-cloudimg-amd64.img"
        CHECKSUM_URL="https://cloud-images.ubuntu.com/releases/26.04/release/SHA256SUMS"
        CHECKSUM_ALGO="sha256"
        SSH_USER="ubuntu"
        ;;
    rhel)
        IMAGE_URL="https://download.fedoraproject.org/pub/fedora/linux/releases/43/Cloud/x86_64/images/Fedora-Cloud-Base-Generic-43-1.6.x86_64.qcow2"
        CHECKSUM_URL="https://download.fedoraproject.org/pub/fedora/linux/releases/43/Cloud/x86_64/images/Fedora-Cloud-43-1.6-x86_64-CHECKSUM"
        CHECKSUM_ALGO="sha256"
        SSH_USER="fedora"
        ;;
    arch)
        IMAGE_URL="https://geo.mirror.pkgbuild.com/images/latest/Arch-Linux-x86_64-cloudimg.qcow2"
        CHECKSUM_URL="https://geo.mirror.pkgbuild.com/images/latest/Arch-Linux-x86_64-cloudimg.qcow2.SHA256"
        CHECKSUM_ALGO="sha256"
        SSH_USER="arch"
        ;;
    suse)
        IMAGE_URL="https://download.opensuse.org/tumbleweed/appliances/openSUSE-Tumbleweed-Minimal-VM.x86_64-Cloud.qcow2"
        CHECKSUM_URL="https://download.opensuse.org/tumbleweed/appliances/openSUSE-Tumbleweed-Minimal-VM.x86_64-Cloud.qcow2.sha256"
        CHECKSUM_ALGO="sha256"
        SSH_USER="opensuse"
        ;;
    alpine)
        IMAGE_URL="https://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/cloud/alpine-3.25.1-x86_64-cloudinit-r0.qcow2"
        CHECKSUM_URL="https://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/cloud/alpine-3.25.1-x86_64-cloudinit-r0.qcow2.sha512"
        CHECKSUM_ALGO="sha512"
        SSH_USER="alpine"
        MEM_MB=1024
        DISK_SIZE="6G"
        ;;
    atomic)
        IMAGE_URL="https://download.fedoraproject.org/pub/fedora/linux/releases/45/Silverblue/x86_64/images/Fedora-Silverblue-QCOW-45-1.4.x86_64.qcow2"
        CHECKSUM_URL="https://download.fedoraproject.org/pub/fedora/linux/releases/45/Silverblue/x86_64/images/Fedora-Silverblue-45-1.4-x86_64-CHECKSUM"
        CHECKSUM_ALGO="sha256"
        SSH_USER="core"
        LOGIN_USER="core"
        PROVISION="ignition"
        NEED_UEFI=1
        MEM_MB=3072
        DISK_SIZE="20G"
        SSH_TIMEOUT=600
        ;;
    *)
        echo "ERROR: unknown family '${FAMILY}'" >&2
        exit 1
        ;;
esac

IMAGE_URL="${VM_IMAGE_URL:-${IMAGE_URL}}"
CHECKSUM_URL="${VM_CHECKSUM_URL:-${CHECKSUM_URL}}"
SSH_USER="${VM_SSH_USER:-${SSH_USER}}"
MEM_MB="${VM_MEMORY_MB:-${MEM_MB}}"
CPUS="${VM_CPUS:-${CPUS}}"
DISK_SIZE="${VM_DISK_GB:-${DISK_SIZE}}"
SSH_TIMEOUT="${VM_SSH_TIMEOUT:-${SSH_TIMEOUT}}"

for tool in qemu-system-x86_64 qemu-img ssh scp ssh-keygen curl python3; do
    command -v "${tool}" >/dev/null 2>&1 || { echo "ERROR: required tool missing: ${tool}" >&2; exit 1; }
done
if [[ "${PROVISION}" == "cloud-init" ]]; then
    command -v cloud-localds >/dev/null 2>&1 || { echo "ERROR: required tool missing: cloud-localds" >&2; exit 1; }
fi

QEMU_PID=""
cleanup() {
    local rc=$?
    if [[ -n "${QEMU_PID}" ]] && kill -0 "${QEMU_PID}" 2>/dev/null; then
        echo "Stopping QEMU (pid ${QEMU_PID})..."
        kill -TERM "${QEMU_PID}" 2>/dev/null || true
        for _ in $(seq 1 10); do
            kill -0 "${QEMU_PID}" 2>/dev/null || break
            sleep 1
        done
        kill -KILL "${QEMU_PID}" 2>/dev/null || true
    fi
    if [[ -f "${WORK_DIR}/serial.log" ]]; then
        cp -f "${WORK_DIR}/serial.log" "${LOGS_DIR}/${FAMILY}-serial.log" || true
    fi
    if [[ -f "${WORK_DIR}/qemu.log" ]]; then
        cp -f "${WORK_DIR}/qemu.log" "${LOGS_DIR}/${FAMILY}-qemu.log" || true
    fi
    return "${rc}"
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# 1. Download base image & verify checksum
# ---------------------------------------------------------------------------
BASE_NAME="$(basename "${IMAGE_URL}")"
BASE_IMG="${CACHE_DIR}/${BASE_NAME}"
SUM_FILE="${CACHE_DIR}/${BASE_NAME}.checksum"

if [[ ! -s "${BASE_IMG}" ]]; then
    echo "Downloading ${IMAGE_URL} ..."
    curl -fsSL --retry 3 --retry-delay 5 -o "${BASE_IMG}.part" "${IMAGE_URL}"
    mv -f "${BASE_IMG}.part" "${BASE_IMG}"
fi

if [[ -n "${CHECKSUM_URL}" ]]; then
    echo "Verifying ${CHECKSUM_ALGO} checksum from ${CHECKSUM_URL} ..."
    curl -fsSL --retry 3 --retry-delay 5 -o "${SUM_FILE}" "${CHECKSUM_URL}"
    expected="$(python3 - "${SUM_FILE}" "${BASE_NAME}" <<'PY'
import re, sys
sum_file, base_name = sys.argv[1], sys.argv[2]
text = open(sum_file, 'r', encoding='utf-8', errors='replace').read()
# Handle BSD format: SHA256 (file) = <hex>
m = re.search(rf'\(\s*{re.escape(base_name)}\s*\)\s*=\s*([0-9a-fA-F]{{64,128}})', text)
if m:
    print(m.group(1).lower()); sys.exit(0)
# Handle GNU format: <hex> [* ]file
for line in text.splitlines():
    m = re.match(rf'^([0-9a-fA-F]{{64,128}})\s+\*?{re.escape(base_name)}\s*$', line.strip())
    if m:
        print(m.group(1).lower()); sys.exit(0)
# Handle single-hash file
m = re.match(r'^([0-9a-fA-F]{64,128})\b', text.strip())
if m and len([l for l in text.splitlines() if l.strip()]) == 1:
    print(m.group(1).lower()); sys.exit(0)
sys.exit(1)
PY
)"
    if [[ "${CHECKSUM_ALGO}" == "sha512" ]]; then
        actual="$(sha512sum "${BASE_IMG}" | awk '{print $1}')"
    else
        actual="$(sha256sum "${BASE_IMG}" | awk '{print $1}')"
    fi
    if [[ "${expected}" != "${actual}" ]]; then
        echo "ERROR: checksum mismatch for ${BASE_NAME} (expected ${expected}, got ${actual})" >&2
        exit 1
    fi
    echo "Checksum verified (${CHECKSUM_ALGO}): ${actual}"
fi

# ---------------------------------------------------------------------------
# 2. Prepare overlay disk, ephemeral SSH key, and provisioning payload
# ---------------------------------------------------------------------------
OVERLAY="${WORK_DIR}/disk.qcow2"
rm -f "${OVERLAY}" "${WORK_DIR}/seed.iso" "${WORK_DIR}/config.ign" \
      "${WORK_DIR}/serial.log" "${WORK_DIR}/qemu.log" "${WORK_DIR}/OVMF_VARS.fd"
qemu-img create -f qcow2 -F qcow2 -b "${BASE_IMG}" "${OVERLAY}" "${DISK_SIZE}"

SSH_KEY="${WORK_DIR}/id_ed25519"
rm -f "${SSH_KEY}" "${SSH_KEY}.pub"
ssh-keygen -q -t ed25519 -N "" -C "safezone-vm-ci" -f "${SSH_KEY}"
PUB_KEY="$(cat "${SSH_KEY}.pub")"

if [[ "${PROVISION}" == "cloud-init" ]]; then
    ADMIN_GROUP="wheel"
    EXTRA_CLOUD_CFG=""
    EXTRA_RUNCMD=""
    USER_SHELL="/bin/bash"
    if [[ "${FAMILY}" == "debian" || "${FAMILY}" == "ubuntu" ]]; then
        ADMIN_GROUP="sudo"
    elif [[ "${FAMILY}" == "alpine" ]]; then
        USER_SHELL="/bin/sh"
        EXTRA_CLOUD_CFG=$'packages:\n  - bash\n  - sudo\n'
        EXTRA_RUNCMD=$'runcmd:\n  - [sh, -c, "mkdir -p /etc/sudoers.d && echo c3p0ZXN0IEFMTD0oQUxMKSBOT1BBU1NXRDpBTEwK | base64 -d > /etc/sudoers.d/99-sztest && chmod 440 /etc/sudoers.d/99-sztest"]\n'
    fi
    if [[ -n "${VM_EXTRA_PACKAGES:-}" && "${EXTRA_CLOUD_CFG}" != *"packages:"* ]]; then
        EXTRA_CLOUD_CFG="packages:"
        for pkg in ${VM_EXTRA_PACKAGES}; do
            EXTRA_CLOUD_CFG+=$'\n'"  - ${pkg}"
        done
        EXTRA_CLOUD_CFG+=$'\n'
    fi
    cat > "${WORK_DIR}/meta-data" <<EOF
instance-id: safezone-${FAMILY}
local-hostname: sz-${FAMILY}
EOF
    cat > "${WORK_DIR}/user-data" <<EOF
#cloud-config
hostname: sz-${FAMILY}
ssh_pwauth: false
disable_root: false
${EXTRA_CLOUD_CFG}ssh_authorized_keys:
  - ${PUB_KEY}
users:
  - default
  - name: sztest
    groups: [${ADMIN_GROUP}]
    shell: ${USER_SHELL}
    lock_passwd: true
    sudo: ALL=(ALL) NOPASSWD:ALL
    ssh_authorized_keys:
      - ${PUB_KEY}
${EXTRA_RUNCMD}
EOF
    cloud-localds "${WORK_DIR}/seed.iso" "${WORK_DIR}/user-data" "${WORK_DIR}/meta-data"
else
    python3 - "${WORK_DIR}/config.ign" "${PUB_KEY}" "${SSH_USER}" <<'PY'
import base64, json, sys
out_path, pub_key, ssh_user = sys.argv[1], sys.argv[2], sys.argv[3]
sudoers = f"{ssh_user} ALL=(ALL) NOPASSWD:ALL\n"
b64 = base64.b64encode(sudoers.encode("utf-8")).decode("ascii")
cfg = {
    "ignition": {"version": "3.4.0"},
    "passwd": {
        "users": [
            {
                "name": ssh_user,
                "groups": ["wheel"],
                "sshAuthorizedKeys": [pub_key],
            }
        ]
    },
    "storage": {
        "files": [
            {
                "path": "/etc/sudoers.d/99-sztest",
                "mode": 0o440,
                "overwrite": True,
                "user": {"name": "root"},
                "group": {"name": "root"},
                "contents": {
                    "source": "data:text/plain;charset=utf-8;base64," + b64
                },
            }
        ]
    },
    "systemd": {
        "units": [
            {"name": "sshd.service", "enabled": True}
        ]
    },
}
with open(out_path, "w", encoding="utf-8") as f:
    json.dump(cfg, f)
PY
fi

# ---------------------------------------------------------------------------
# 3. Pick a free local TCP port and launch QEMU
# ---------------------------------------------------------------------------
SSH_PORT="$(python3 - <<'PY'
import socket
s = socket.socket()
s.bind(('127.0.0.1', 0))
print(s.getsockname()[1])
s.close()
PY
)"

QEMU_ARGS=(
    -name "safezone-${FAMILY}"
    -machine q35
    -m "${MEM_MB}"
    -smp "${CPUS}"
    -display none
    -monitor none
    -serial "file:${WORK_DIR}/serial.log"
    -drive "file=${OVERLAY},if=virtio,format=qcow2"
    -netdev "user,id=net0,hostfwd=tcp:127.0.0.1:${SSH_PORT}-:22"
    -device "virtio-net-pci,netdev=net0"
)

if [[ -r /dev/kvm && -w /dev/kvm ]]; then
    echo "KVM available — enabling hardware acceleration."
    QEMU_ARGS+=(-enable-kvm -cpu host)
else
    echo "WARNING: /dev/kvm unavailable — falling back to TCG software emulation (slow)."
    QEMU_ARGS+=(-cpu max)
fi

if [[ "${NEED_UEFI}" -eq 1 ]]; then
    OVMF_CODE=""
    OVMF_VARS_SRC=""
    for pair in \
        "/usr/share/OVMF/OVMF_CODE_4M.fd:/usr/share/OVMF/OVMF_VARS_4M.fd" \
        "/usr/share/OVMF/OVMF_CODE.fd:/usr/share/OVMF/OVMF_VARS.fd" \
        "/usr/share/edk2/ovmf/OVMF_CODE.fd:/usr/share/edk2/ovmf/OVMF_VARS.fd"; do
        code="${pair%%:*}"; vars="${pair#*:}"
        if [[ -f "${code}" ]]; then
            OVMF_CODE="${code}"
            [[ -f "${vars}" ]] && OVMF_VARS_SRC="${vars}"
            break
        fi
    done
    if [[ -n "${OVMF_CODE}" ]]; then
        QEMU_ARGS+=(-drive "if=pflash,format=raw,unit=0,readonly=on,file=${OVMF_CODE}")
        if [[ -n "${OVMF_VARS_SRC}" ]]; then
            cp -f "${OVMF_VARS_SRC}" "${WORK_DIR}/OVMF_VARS.fd"
            QEMU_ARGS+=(-drive "if=pflash,format=raw,unit=1,file=${WORK_DIR}/OVMF_VARS.fd")
        fi
    else
        echo "WARNING: OVMF firmware not found; UEFI image may fail to boot." >&2
    fi
fi

if [[ "${PROVISION}" == "cloud-init" ]]; then
    QEMU_ARGS+=(-drive "file=${WORK_DIR}/seed.iso,if=virtio,format=raw,readonly=on")
else
    QEMU_ARGS+=(-fw_cfg "name=opt/com.coreos/config,file=${WORK_DIR}/config.ign")
fi

echo "Launching QEMU for ${FAMILY} on SSH port ${SSH_PORT} ..."
qemu-system-x86_64 "${QEMU_ARGS[@]}" </dev/null >"${WORK_DIR}/qemu.log" 2>&1 &
QEMU_PID=$!

# ---------------------------------------------------------------------------
# 4. SSH helpers & readiness wait
# ---------------------------------------------------------------------------
SSH_OPTS=(
    -i "${SSH_KEY}"
    -p "${SSH_PORT}"
    -o StrictHostKeyChecking=no
    -o UserKnownHostsFile=/dev/null
    -o ConnectTimeout=5
    -o BatchMode=yes
    -o LogLevel=ERROR
)
SCP_OPTS=(
    -P "${SSH_PORT}"
    -i "${SSH_KEY}"
    -o StrictHostKeyChecking=no
    -o UserKnownHostsFile=/dev/null
    -o BatchMode=yes
    -o LogLevel=ERROR
)

dump_diagnostics() {
    echo "--- last 40 serial lines ---" >&2
    tail -n 40 "${WORK_DIR}/serial.log" 2>/dev/null >&2 || true
    echo "--- last 40 qemu log lines ---" >&2
    tail -n 40 "${WORK_DIR}/qemu.log" 2>/dev/null >&2 || true
}

wait_for_ssh() {
    local deadline=$(( $(date +%s) + SSH_TIMEOUT ))
    while [[ $(date +%s) -lt "${deadline}" ]]; do
        if ! kill -0 "${QEMU_PID}" 2>/dev/null; then
            echo "ERROR: QEMU exited unexpectedly while waiting for SSH." >&2
            dump_diagnostics
            return 1
        fi
        if ssh "${SSH_OPTS[@]}" "${LOGIN_USER}@127.0.0.1" "true" >/dev/null 2>&1; then
            echo "SSH ready as ${LOGIN_USER}@127.0.0.1:${SSH_PORT}"
            return 0
        fi
        sleep 4
    done
    echo "ERROR: timed out waiting for SSH on port ${SSH_PORT} after ${SSH_TIMEOUT}s." >&2
    dump_diagnostics
    return 1
}

wait_for_ssh_down() {
    local deadline=$(( $(date +%s) + 90 ))
    while [[ $(date +%s) -lt "${deadline}" ]]; do
        if ! ssh "${SSH_OPTS[@]}" "${LOGIN_USER}@127.0.0.1" "true" >/dev/null 2>&1; then
            return 0
        fi
        sleep 2
    done
    return 0
}

run_root() {
    local cmd="$1"
    ssh "${SSH_OPTS[@]}" "${LOGIN_USER}@127.0.0.1" \
        "if [ \"\$(id -u)\" -eq 0 ]; then ${cmd}; elif command -v sudo >/dev/null 2>&1; then sudo -n ${cmd}; elif command -v doas >/dev/null 2>&1; then doas -n ${cmd}; else echo 'No root escalation tool found' >&2; exit 1; fi"
}

wait_for_root() {
    local deadline=$(( $(date +%s) + 180 ))
    while [[ $(date +%s) -lt "${deadline}" ]]; do
        if run_root "true" >/dev/null 2>&1; then
            return 0
        fi
        sleep 3
    done
    echo "ERROR: passwordless root escalation did not become available within 180s." >&2
    return 1
}

copy_payload() {
    ssh "${SSH_OPTS[@]}" "${LOGIN_USER}@127.0.0.1" \
        "rm -rf /tmp/sz-installers && mkdir -p /tmp/sz-installers"
    scp "${SCP_OPTS[@]}" \
        "${INSTALLERS_DIR}/install-${FAMILY}-"*.sh "${GUEST_SCRIPT}" \
        "${LOGIN_USER}@127.0.0.1:/tmp/sz-installers/"
}

fetch_logs() {
    local dest="$1"
    mkdir -p "${dest}"
    scp -r "${SCP_OPTS[@]}" \
        "${LOGIN_USER}@127.0.0.1:/tmp/sz-vm-logs/." "${dest}/" >/dev/null 2>&1 || true
}

wait_for_ssh
wait_for_root
if [[ "${PROVISION}" == "cloud-init" ]]; then
    run_root "cloud-init status --wait" >/dev/null 2>&1 || true
fi
if [[ "${FAMILY}" == "alpine" ]]; then
    run_root "apk add --no-cache bash" >/dev/null 2>&1 || true
fi

copy_payload

set +e
run_root "bash /tmp/sz-installers/${GUEST_NAME} '${FAMILY}' /tmp/sz-installers '${ONLY_PROFILE}'"
GUEST_RC=$?
set -e

if [[ "${GUEST_RC}" -eq 42 ]]; then
    echo "Guest requested reboot (atomic rpm-ostree layering); rebooting VM..."
    fetch_logs "${LOGS_DIR}/${FAMILY}-guest-firstboot"
    run_root "systemctl reboot" >/dev/null 2>&1 || true
    sleep 5
    wait_for_ssh_down
    wait_for_ssh
    wait_for_root
    copy_payload
    set +e
    run_root "bash /tmp/sz-installers/${GUEST_NAME} '${FAMILY}' /tmp/sz-installers '${ONLY_PROFILE}'"
    GUEST_RC=$?
    set -e
    if [[ "${GUEST_RC}" -eq 42 ]]; then
        echo "ERROR: guest still requested a reboot after the second pass; rpm-ostree layering did not complete." >&2
        GUEST_RC=1
    fi
fi

fetch_logs "${LOGS_DIR}/${FAMILY}-guest"

run_root "poweroff" >/dev/null 2>&1 || true
for _ in $(seq 1 10); do
    kill -0 "${QEMU_PID}" 2>/dev/null || break
    sleep 1
done

exit "${GUEST_RC}"
