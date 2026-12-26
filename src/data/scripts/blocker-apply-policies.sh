#!/usr/bin/env bash
# @@SZ_0@@/blocker-apply-policies — redeploy browser policies (native + Flatpak on Silverblue)
set -uo pipefail

CONF="/etc/blocker-adulte/blocker.conf"
SRC="@@SZ_1@@/policies"
OPTOUT="/run/blocker-adulte/uninstall-in-progress"
# shellcheck source=/dev/null
[[ -r "${CONF}" ]] && source "${CONF}"
[[ -e "${OPTOUT}" ]] && exit 0

if [[ -n "${BLOCKER_BROWSERS+x}" ]]; then
    ENABLED_BROWSERS=",${BLOCKER_BROWSERS},"
else
    ENABLED_BROWSERS=",firefox,chrome,chromium,brave,edge,"
fi

browser_enabled() {
    [[ "${ENABLED_BROWSERS}" == *",$1,"* ]]
}

deploy() {
    local src="$1" dir="$2" name="$3"
    if [[ ! -s "${src}" ]]; then
        logger -t blocker-adulte "ERROR: policy template missing or empty: ${src}" 2>/dev/null || true
        return 1
    fi
    if ! install -d -m 0755 "${dir}" 2>/dev/null; then
        logger -t blocker-adulte "ERROR: cannot create policy directory ${dir}" 2>/dev/null || true
        return 1
    fi
    local dst="${dir}/${name}"
    if [[ ! -s "${dst}" ]] || ! cmp -s "${src}" "${dst}"; then
        command -v chattr >/dev/null 2>&1 && [[ -e "${dst}" ]] && chattr -i "${dst}" 2>/dev/null || true
        if ! install -m 0644 "${src}" "${dst}"; then
            logger -t blocker-adulte "ERROR: failed to install policy ${dst}" 2>/dev/null || true
            return 1
        fi
        command -v restorecon >/dev/null 2>&1 && restorecon -F "${dst}" >/dev/null 2>&1 || true
        if [[ "${BLOCKER_ATOMIC_OS:-non}" != "oui" ]] && command -v chattr >/dev/null 2>&1; then
            chattr +i "${dst}" 2>/dev/null || true
        fi
        logger -t blocker-adulte "REPAIR: restored policy ${dst}" 2>/dev/null || true
    fi
    return 0
}

deploy_firefox() {
    local src="$1" dir="/etc/firefox/policies" dst="/etc/firefox/policies/policies.json" tmp="" merge_notice=""
    if [[ ! -s "${src}" ]]; then
        logger -t blocker-adulte "ERROR: policy template missing or empty: ${src}" 2>/dev/null || true
        return 1
    fi
    if ! install -d -m 0755 "${dir}" 2>/dev/null; then
        logger -t blocker-adulte "ERROR: cannot create policy directory ${dir}" 2>/dev/null || true
        return 1
    fi
    tmp="$(mktemp "${dst}.tmp.XXXXXX" 2>/dev/null)" || {
        logger -t blocker-adulte "ERROR: cannot create temporary policy file for ${dst}" 2>/dev/null || true
        return 1
    }
    if [[ -s "${dst}" ]]; then
        if ! merge_notice="$(merge_json_policy "${src}" "${dst}" "${tmp}")"; then
            rm -f "${tmp}"
            logger -t blocker-adulte "ERROR: failed to merge Firefox policy ${dst}" 2>/dev/null || true
            return 1
        fi
        if [[ "${merge_notice}" == *MALFORMED* ]]; then
            logger -t blocker-adulte "WARN: existing Firefox policy ${dst} is malformed JSON; resetting to managed template" 2>/dev/null || true
        fi
    elif ! cp "${src}" "${tmp}"; then
        rm -f "${tmp}"
        logger -t blocker-adulte "ERROR: failed to stage Firefox policy ${dst}" 2>/dev/null || true
        return 1
    fi
    if [[ ! -s "${dst}" ]] || ! cmp -s "${tmp}" "${dst}"; then
        command -v chattr >/dev/null 2>&1 && [[ -e "${dst}" ]] && chattr -i "${dst}" 2>/dev/null || true
        if ! install -m 0644 "${tmp}" "${dst}"; then
            rm -f "${tmp}"
            logger -t blocker-adulte "ERROR: failed to install policy ${dst}" 2>/dev/null || true
            return 1
        fi
        command -v restorecon >/dev/null 2>&1 && restorecon -F "${dst}" >/dev/null 2>&1 || true
        if [[ "${BLOCKER_ATOMIC_OS:-non}" != "oui" ]] && command -v chattr >/dev/null 2>&1; then
            chattr +i "${dst}" 2>/dev/null || true
        fi
        logger -t blocker-adulte "REPAIR: restored policy ${dst}" 2>/dev/null || true
    fi
    rm -f "${tmp}"
    return 0
}

merge_json_policy() {
    local src="$1" dst="$2" out="$3"
    if command -v python3 >/dev/null 2>&1; then
        python3 - "${src}" "${dst}" "${out}" <<'__SZ_PY_EOF__'
import json
import os
import sys


def merge(base, over):
    if isinstance(base, dict) and isinstance(over, dict):
        result = dict(base)
        for key, value in over.items():
            result[key] = merge(base[key], value) if key in base else value
        return result
    return over


with open(sys.argv[1], encoding='utf-8') as handle:
    template = json.load(handle)
if not isinstance(template, dict):
    sys.exit(2)
existing = {}
malformed = False
if os.path.isfile(sys.argv[2]):
    try:
        with open(sys.argv[2], encoding='utf-8') as handle:
            loaded = json.load(handle)
    except Exception:
        loaded = None
    if isinstance(loaded, dict):
        existing = loaded
    else:
        malformed = True
merged = merge(existing, template)
with open(sys.argv[3], 'w', encoding='utf-8') as handle:
    json.dump(merged, handle, indent=2)
    handle.write('\n')
if malformed:
    print('MALFORMED')
__SZ_PY_EOF__
        return $?
    fi
    if command -v jq >/dev/null 2>&1; then
        if [[ -s "${dst}" ]]; then
            if jq -e 'type == "object"' "${dst}" >/dev/null 2>&1; then
                jq -s '.[0] * .[1]' "${dst}" "${src}" > "${out}" 2>/dev/null
                return $?
            fi
            printf 'MALFORMED'
        fi
        cp "${src}" "${out}"
        return $?
    fi
    logger -t blocker-adulte "WARN: python3/jq unavailable; deploying Firefox policy without merging existing keys" 2>/dev/null || true
    cp "${src}" "${out}"
}

RC=0
if browser_enabled firefox; then
    deploy_firefox "${SRC}/firefox-policies.json" || RC=1
    command -v flatpak >/dev/null 2>&1 && flatpak override --system --filesystem=/etc/firefox/policies:ro org.mozilla.firefox 2>/dev/null || true
fi
if browser_enabled chrome; then
    deploy "${SRC}/chrome-policies.json" /etc/opt/chrome/policies/managed blocker-adulte.json || RC=1
    command -v flatpak >/dev/null 2>&1 && flatpak override --system --filesystem=/etc/opt/chrome/policies:ro com.google.Chrome 2>/dev/null || true
fi
if browser_enabled chromium; then
    deploy "${SRC}/chromium-policies.json" /etc/chromium/policies/managed blocker-adulte.json || RC=1
    deploy "${SRC}/chromium-policies.json" /etc/chromium-browser/policies/managed blocker-adulte.json || RC=1
    deploy "${SRC}/chromium-policies.json" /etc/opt/chromium/policies/managed blocker-adulte.json || RC=1
    command -v flatpak >/dev/null 2>&1 && flatpak override --system --filesystem=/etc/chromium/policies:ro org.chromium.Chromium 2>/dev/null || true
fi
if browser_enabled brave; then
    deploy "${SRC}/brave-policies.json" /etc/brave/policies/managed blocker-adulte.json || RC=1
    command -v flatpak >/dev/null 2>&1 && flatpak override --system --filesystem=/etc/brave/policies:ro com.brave.Browser 2>/dev/null || true
fi
if browser_enabled edge; then
    deploy "${SRC}/edge-policies.json" /etc/opt/edge/policies/managed blocker-adulte.json || RC=1
    command -v flatpak >/dev/null 2>&1 && flatpak override --system --filesystem=/etc/opt/edge/policies:ro com.microsoft.Edge 2>/dev/null || true
fi
exit "${RC}"
