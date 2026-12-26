#!/usr/bin/env bash
# @@SZ_0@@/blocker-list-update
# Multi-source atomic updater: hosts, adblock (||domain^), domainswild2 (*.domain), dnsmasq
set -euo pipefail

CONF="/etc/blocker-adulte/blocker.conf"
STATEDIR="/var/lib/blocker-adulte"
DEST="${STATEDIR}/blocklists"
STATUS_FILE="${STATEDIR}/list-update-status"
LOCKFILE="${STATEDIR}/list-update-in-progress"
WORK="$(mktemp -d)"
TMP_TARGET=""
SOURCE_TOTAL=0
SOURCE_FAILED=0
FAILED_URLS=""
cleanup() {
    rm -rf "${WORK}" 2>/dev/null || true
    [[ -n "${TMP_TARGET:-}" ]] && rm -f "${TMP_TARGET}" 2>/dev/null || true
    rm -f "${LOCKFILE}" 2>/dev/null || true
}
trap cleanup EXIT

label_blocklist() {
    local p="$1"
    [[ -d /sys/fs/selinux ]] || return 0
    command -v chcon >/dev/null 2>&1 || return 0
    if grep -qsF '/var/lib/blocker-adulte/blocklists' /etc/selinux/*/contexts/files/file_contexts.local; then
        command -v restorecon >/dev/null 2>&1 && restorecon -F "${p}" >/dev/null 2>&1 || true
    else
        chcon -t dnsmasq_etc_t "${p}" >/dev/null 2>&1 || true
    fi
}

# Download limits come only from the protected config, never caller env.
unset BLOCKER_LIST_MAX_BYTES BLOCKER_LIST_TIMEOUT
# shellcheck source=/dev/null
[[ -r "${CONF}" ]] && source "${CONF}"
# Section 5: bound each feed download using config values when present.
MAX_BYTES="${BLOCKER_LIST_MAX_BYTES:-52428800}"
[[ "${MAX_BYTES}" =~ ^[0-9]+$ && "${MAX_BYTES}" -ge 1024 ]] || MAX_BYTES=52428800
FETCH_TIMEOUT="${BLOCKER_LIST_TIMEOUT:-60}"
[[ "${FETCH_TIMEOUT}" =~ ^[0-9]+$ && "${FETCH_TIMEOUT}" -ge 5 ]] || FETCH_TIMEOUT=60
install -d -m 0755 "${DEST}"

PREV_LAST_SUCCESS=""
if [[ -r "${STATUS_FILE}" ]]; then
    PREV_LAST_SUCCESS="$(awk -F'"' '$1 == "LAST_SUCCESS=" { print $2; exit }' "${STATUS_FILE}" 2>/dev/null || true)"
fi

now_iso() {
    date -u +%Y-%m-%dT%H:%M:%SZ
}

# Persist last attempt/result/source-loss/last-success so blocker-audit and
# operators can see a lost source or a failed refresh even if the old list is kept.
write_status() {
    local result="$1" detail="$2" success_ts="$3"
    local tmp_status="${WORK}/status"
    detail="$(printf '%s' "${detail}" | tr -d '"\r\n')"
    {
        printf 'LAST_ATTEMPT="%s"\n' "$(now_iso)"
        printf 'LAST_SUCCESS="%s"\n' "${success_ts}"
        printf 'LAST_RESULT="%s"\n' "${result}"
        printf 'LAST_DETAIL="%s"\n' "${detail}"
        printf 'LAST_SOURCES_TOTAL="%s"\n' "${SOURCE_TOTAL:-0}"
        printf 'LAST_SOURCES_FAILED="%s"\n' "${SOURCE_FAILED:-0}"
        printf 'LAST_FAILED_URLS="%s"\n' "${FAILED_URLS:-}"
        printf 'LAST_RULES="%s"\n' "${COUNT:-0}"
    } > "${tmp_status}"
    install -m 0644 "${tmp_status}" "${STATUS_FILE}" 2>/dev/null || true
}

mark_source_failed() {
    local url="$1" reason="$2"
    SOURCE_FAILED=$((SOURCE_FAILED + 1))
    FAILED_URLS="${FAILED_URLS}${FAILED_URLS:+ }${url}"
    echo "[list-update] WARN: source lost ${url} (${reason}); continuing with remaining sources." >&2
    logger -t blocker-adulte "WARN: list source lost (${url}: ${reason})" 2>/dev/null || true
}

convert_to_dnsmasq() {
    local fmt="$1" infile="$2"
    case "${fmt}" in
        dnsmasq)
            awk '
                {
                    line = $0
                    sub(/\r$/, "", line)
                    sub(/[[:space:]]*$/, "", line)
                    if (line ~ /^(address|local)=\/[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?\.(xn--[a-zA-Z0-9-]+|[a-zA-Z][a-zA-Z]+)\/(#|0\.0\.0\.0)?$/) {
                        sub(/^(address|local)=\//, "", line)
                        sub(/\/.*$/, "", line)
                        d = tolower(line)
                        if (!index(d, "..") && d !~ /-\./ && d !~ /\.-/) {
                            print "address=/" d "/#"
                        }
                    }
                }
            ' "${infile}"
            ;;
        hosts)
            awk '
                /^[[:space:]]*(0\.0\.0\.0|127\.0\.0\.1)[[:space:]]+/ {
                    for (i=2; i<=NF; i++) {
                        d=$i
                        sub(/\r$/, "", d)
                        if (d ~ /^#/) break
                        d = tolower(d)
                        if (d == "localhost" || d == "localhost.localdomain" || d == "broadcasthost" || d ~ /^0\.0\.0\.0/ || d ~ /^127\./) continue
                        if (d ~ /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.(xn--[a-z0-9-]+|[a-z][a-z]+)$/) {
                            if (!index(d, "..") && d !~ /-\./ && d !~ /\.-/) {
                                print "address=/" d "/#"
                            }
                        }
                    }
                }
            ' "${infile}"
            ;;
        adblock)
            awk '
                {
                    line = $0
                    sub(/\r$/, "", line)
                    sub(/[[:space:]]*$/, "", line)
                    if (line ~ /^\|\|[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?\.(xn--[a-zA-Z0-9-]+|[a-zA-Z][a-zA-Z]+)\^(\$(important|all))?$/) {
                        sub(/^\|\|/, "", line)
                        sub(/\^.*$/, "", line)
                        d = tolower(line)
                        if (!index(d, "..") && d !~ /-\./ && d !~ /\.-/) {
                            print "address=/" d "/#"
                        }
                    }
                }
            ' "${infile}"
            ;;
        domainswild2)
            awk '
                {
                    line = $0
                    sub(/\r$/, "", line)
                    sub(/[[:space:]]*$/, "", line)
                    if (line ~ /^(\*\.)?[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?\.(xn--[a-zA-Z0-9-]+|[a-zA-Z][a-zA-Z]+)$/) {
                        sub(/^\*\./, "", line)
                        d = tolower(line)
                        if (!index(d, "..") && d !~ /-\./ && d !~ /\.-/) {
                            print "address=/" d "/#"
                        }
                    }
                }
            ' "${infile}"
            ;;
        *)
            convert_to_dnsmasq dnsmasq "${infile}"
            convert_to_dnsmasq hosts "${infile}"
            convert_to_dnsmasq adblock "${infile}"
            convert_to_dnsmasq domainswild2 "${infile}"
            ;;
    esac
}

OUT="${WORK}/20-combined.conf"
RAW="${WORK}/raw.txt"
PARSED="${WORK}/parsed.txt"
: > "${PARSED}"

while IFS='|' read -r fmt url; do
    fmt="${fmt%$'\r'}"
    url="${url%$'\r'}"
    fmt="${fmt#"${fmt%%[![:space:]]*}"}"
    url="${url#"${url%%[![:space:]]*}"}"
    url="${url%"${url##*[![:space:]]}"}"
    [[ -n "${url:-}" ]] || continue
    SOURCE_TOTAL=$((SOURCE_TOTAL + 1))
    safe_url="$(printf '%s' "${url}" | tr -d '"\r\n')"
    if [[ "${url}" != https://* ]]; then
        mark_source_failed "${safe_url}" "non-https URL rejected"
        continue
    fi
    echo "[list-update] Fetching ${url} (${fmt})..."
    if curl -fsSL --proto '=https' --max-time "${FETCH_TIMEOUT}" --max-filesize "${MAX_BYTES}" --retry 2 "${url}" -o "${RAW}" 2>"${WORK}/curl.err"; then
        raw_size="$(wc -c < "${RAW}" | tr -d ' ')"
        if [[ "${raw_size}" -gt "${MAX_BYTES}" ]]; then
            mark_source_failed "${safe_url}" "download ${raw_size} bytes exceeds limit ${MAX_BYTES}"
            rm -f "${RAW}"
            continue
        fi
        convert_to_dnsmasq "${fmt}" "${RAW}" >> "${PARSED}"
    else
        fetch_err="$(tr '\n' ' ' < "${WORK}/curl.err" 2>/dev/null | cut -c1-160 || true)"
        mark_source_failed "${safe_url}" "curl failed${fetch_err:+: ${fetch_err}}"
        rm -f "${RAW}"
    fi
done <<< "${BLOCKER_LIST_SOURCES:-}"

sort -u "${PARSED}" > "${OUT}"
COUNT="$(wc -l < "${OUT}" | tr -d ' ')"

if [[ "${COUNT}" -lt 500 ]]; then
    echo "[list-update] ERROR: combined list only has ${COUNT} rules (<500). Keeping existing list." >&2
    logger -t blocker-adulte "WARN: list-update rejected (${COUNT} rules < 500); keeping existing list" 2>/dev/null || true
    write_status "rejected-low-count" "combined list only ${COUNT} rules (<500)" "${PREV_LAST_SUCCESS}"
    exit 1
fi

TARGET="${DEST}/20-combined.conf"
BACKUP="${WORK}/prev.conf"
SS_TARGET="${DEST}/05-safesearch.conf"
SS_BACKUP="${WORK}/prev-safesearch.conf"
SS_EXISTED=0
if [[ -f "${SS_TARGET}" ]]; then
    SS_EXISTED=1
    cp -a "${SS_TARGET}" "${SS_BACKUP}"
fi
if [[ -f "${TARGET}" ]]; then
    PREV_COUNT="$(wc -l < "${TARGET}" | tr -d ' ')"
    if [[ "${PREV_COUNT}" -ge 500 && "${BLOCKER_FORCE_LIST_UPDATE:-0}" != "1" ]]; then
        if (( COUNT * 2 < PREV_COUNT )); then
            echo "[list-update] ERROR: suspicious drop (${COUNT} vs ${PREV_COUNT} previous, >50% shrink). Keeping existing list." >&2
            logger -t blocker-adulte "WARN: list-update rejected (drop ${COUNT} < 50% of ${PREV_COUNT}); keeping existing list" 2>/dev/null || true
            write_status "rejected-shrink" "suspicious drop ${COUNT} < 50% of ${PREV_COUNT}" "${PREV_LAST_SUCCESS}"
            exit 1
        fi
    fi
    cp -a "${TARGET}" "${BACKUP}"
fi

if command -v dnsmasq >/dev/null 2>&1; then
    if ! dnsmasq --test --conf-file="${OUT}" >/dev/null 2>&1; then
        echo "[list-update] ERROR: dnsmasq validation failed. Keeping existing list." >&2
        logger -t blocker-adulte "ERROR: list-update dnsmasq --test failed; keeping existing list" 2>/dev/null || true
        write_status "rejected-dnsmasq-test" "dnsmasq --test failed" "${PREV_LAST_SUCCESS}"
        exit 1
    fi
fi

# Section 5: tell blocker-guard a list refresh/restart is in progress so it
# never restarts dnsmasq while it loads a large list on a slow machine.
: > "${LOCKFILE}" 2>/dev/null || true
install -m 0644 "${OUT}" "${TARGET}"
label_blocklist "${TARGET}"
@@SZ_0@@/blocker-safesearch --no-restart || echo "[list-update] WARN: SafeSearch refresh failed; keeping previous." >&2

if systemctl is-active --quiet blocker-resolver.service 2>/dev/null; then
    if ! systemctl restart blocker-resolver.service; then
        echo "[list-update] ERROR: resolver restart failed, rolling back!" >&2
        logger -t blocker-adulte "ERROR: resolver restart failed after list-update; rolling back" 2>/dev/null || true
        if [[ -f "${BACKUP}" ]]; then
            install -m 0644 "${BACKUP}" "${TARGET}"
            label_blocklist "${TARGET}"
        fi
        if [[ "${SS_EXISTED}" -eq 1 && -f "${SS_BACKUP}" ]]; then
            install -m 0644 "${SS_BACKUP}" "${SS_TARGET}"
            label_blocklist "${SS_TARGET}"
        elif [[ "${SS_EXISTED}" -eq 0 ]]; then
            rm -f "${SS_TARGET}"
        fi
        systemctl restart blocker-resolver.service || true
        write_status "failed-restart" "resolver restart failed; previous list restored" "${PREV_LAST_SUCCESS}"
        exit 1
    fi
    # dnsmasq loads hundreds of thousands of rules after restart; wait until it
    # actually answers so callers (installer audit, timers) never hit a cold socket.
    if command -v dig >/dev/null 2>&1; then
        ready=0
        for _ in $(seq 1 30); do
            if dig +short +time=1 +tries=1 @127.0.0.1 dns.google >/dev/null 2>&1; then
                ready=1
                break
            fi
            sleep 1
        done
        if [[ "${ready}" -ne 1 ]]; then
            echo "[list-update] WARN: blocker-resolver did not answer within 30s" >&2
        fi
    fi
fi

SUCCESS_TS="$(now_iso)"
if [[ "${SOURCE_FAILED}" -gt 0 ]]; then
    write_status "ok-degraded" "${SOURCE_FAILED}/${SOURCE_TOTAL} source(s) failed" "${SUCCESS_TS}"
    echo "[list-update] WARN: ${SOURCE_FAILED}/${SOURCE_TOTAL} source(s) lost (${FAILED_URLS}); update applied with remaining sources." >&2
    logger -t blocker-adulte "WARN: list-update applied with ${SOURCE_FAILED}/${SOURCE_TOTAL} source(s) lost: ${FAILED_URLS}" 2>/dev/null || true
else
    write_status "ok" "" "${SUCCESS_TS}"
fi
logger -t blocker-adulte "OK: list-update active (${COUNT} unique rules)" 2>/dev/null || true
echo "[list-update] OK: ${COUNT} unique rules active."
