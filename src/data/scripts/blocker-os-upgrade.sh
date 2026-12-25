#!/usr/bin/env bash
# /usr/local/sbin/blocker-os-upgrade — Safe rpm-ostree upgrade wrapper for Fedora Silverblue / Atomic
# Temporarily lifts any chattr +i flags on managed /etc files, pauses self-heal locking,
# runs rpm-ostree upgrade, and restores protection on exit (even if upgrade fails).
set -euo pipefail

[[ "$(id -u)" -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }
command -v rpm-ostree >/dev/null 2>&1 || { echo "ERROR: rpm-ostree not found." >&2; exit 1; }

FLAG="/run/blocker-adulte/os-upgrade-in-progress"
install -d -m 0755 /run/blocker-adulte
date -Is > "${FLAG}"

cleanup() {
    rm -f "${FLAG}"
    /usr/local/lib/blocker-adulte/blocker-selfheal || true
}
trap cleanup EXIT

if command -v chattr >/dev/null 2>&1; then
    # shellcheck disable=SC2043 # rendered with all managed files
    for f in @@SZ_MANAGED_IMMUTABLE_FILES_WITH_HOSTS@@; do
        [[ -e "${f}" ]] && chattr -i "${f}" 2>/dev/null || true
    done
fi

echo "[blocker-os-upgrade] Running rpm-ostree upgrade..."
rpm-ostree upgrade "$@"
echo "[blocker-os-upgrade] Done. Reboot to activate the new deployment."
