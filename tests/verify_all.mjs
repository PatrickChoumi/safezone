#!/usr/bin/env node
// Comprehensive automated verification suite for SafeZone Hardened v3 (blocker-adulte).
// Executes directly against the real TypeScript generators & evaluators.
//
// Usage:
//   npm test                          # run full suite and clean temp files
//   node tests/verify_all.mjs --export-dir /tmp/sz-ci   # also export generated artifacts for real shellcheck/nft/dnsmasq in CI

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const exportIdx = args.indexOf('--export-dir');
const exportDir = exportIdx >= 0 && args[exportIdx + 1] ? path.resolve(args[exportIdx + 1]) : null;
const exportVmIdx = args.indexOf('--export-vm-dir');
const exportVmDir = exportVmIdx >= 0 && args[exportVmIdx + 1] ? path.resolve(args[exportVmIdx + 1]) : null;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'safezone-verify-'));
let pass = 0;
let fail = 0;
const failures = [];

function assert(cond, msg) {
  if (cond) {
    pass += 1;
  } else {
    fail += 1;
    failures.push(msg);
    console.error(`  [FAIL] ${msg}`);
  }
}

function section(title) {
  console.log(`\n=== ${title} ===`);
}

function cleanupAndExit() {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    // ignore cleanup error
  }
  console.log(`\nSUMMARY: ${pass} passed, ${fail} failed`);
  if (fail > 0) {
    console.error('\nFailed assertions:');
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  process.exit(0);
}

// ---------------------------------------------------------------------------
// 0. Compile real TS modules with Vite's bundled esbuild
// ---------------------------------------------------------------------------
let esbuildApi = null;
try {
  esbuildApi = require('esbuild');
} catch {
  esbuildApi = null;
}
let esbuildBin = null;
try {
  esbuildBin = require.resolve('esbuild/bin/esbuild');
} catch {
  esbuildBin = null;
}
function compileTs(entry, outName) {
  const outFile = path.join(tmp, outName);
  const entryPoint = path.join(rootDir, entry);
  if (esbuildApi && typeof esbuildApi.buildSync === 'function') {
    esbuildApi.buildSync({
      entryPoints: [entryPoint],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile: outFile,
      logLevel: 'silent',
    });
  } else if (esbuildBin) {
    // Spawn the esbuild CLI directly: on Linux it is a native executable, not
    // a JavaScript file to hand to `node`.
    execFileSync(
      esbuildBin,
      [entryPoint, '--bundle', '--platform=node', '--format=cjs', `--outfile=${outFile}`],
      { stdio: 'pipe' }
    );
  } else {
    throw new Error('esbuild is required but was not found in node_modules (run npm install)');
  }
  return require(outFile);
}

const bg = compileTs('src/data/bundleGenerator.ts', 'bundleGenerator.cjs');
const gn = compileTs('src/data/generators.ts', 'generators.cjs');
const rp = compileTs('src/data/repoData.ts', 'repoData.cjs');
const ev = compileTs('src/lib/evaluator.ts', 'evaluator.cjs');

const FAMILIES = ['debian', 'rhel', 'atomic', 'arch', 'suse', 'alpine'];
const PROFILES = ['standard', 'strict', 'maximum'];
// VM matrix families: Ubuntu shares the Debian installer logic (apt,
// initramfs-tools, /etc/nftables.conf) but is booted from an official Ubuntu
// cloud image so the primary target distribution is tested end-to-end.
const VM_FAMILIES = [
  { family: 'ubuntu', osFamily: 'debian', experimental: false },
  { family: 'debian', osFamily: 'debian', experimental: false },
  { family: 'rhel', osFamily: 'rhel', experimental: false },
  { family: 'arch', osFamily: 'arch', experimental: false },
  { family: 'suse', osFamily: 'suse', experimental: false },
  { family: 'alpine', osFamily: 'alpine', experimental: true },
  { family: 'atomic', osFamily: 'atomic', experimental: true },
];
// VM harness needs to exercise uninstall end-to-end without waiting 72h or a
// phase gap. Lock enforcement (delay, phase gap, partner hash) is tested
// separately in sandbox tests where env overrides are proven to be ignored.
const VM_EXPORT_LOCK_OVERRIDES = {
  coolingOffHours: 0,
  uninstallPhaseGapMin: 0,
  partnerPasswordHash: '',
};
const PERSONAL = ['reddit.com', 'x.com', 'tumblr.com'];

function writeExec(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, { mode: 0o755 });
  return filePath;
}

// 4.5: salted PBKDF2-SHA256 partner hash helper (minimum allowed iterations = 100000).
function makePartnerHash(passphrase, iterations = 100000, saltHex = '00112233445566778899aabbccddeeff') {
  const derived = crypto
    .pbkdf2Sync(passphrase, Buffer.from(saltHex, 'hex'), iterations, 32, 'sha256')
    .toString('hex');
  return `pbkdf2-sha256:${iterations}:${saltHex}:${derived}`;
}

function writeMockStat(mockBin, value = '600 0') {
  writeExec(
    path.join(mockBin, 'stat'),
    `#!/usr/bin/env bash
if [[ "$1" == "-c" && "$2" == "%a %u" ]]; then echo "${value}"; exit 0; fi
exec /usr/bin/stat "$@"
`
  );
}

function currentBootId() {
  try {
    return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() || 'unknown';
  } catch {
    return 'unknown';
  }
}

function currentMono() {
  try {
    return String(Math.floor(Number(fs.readFileSync('/proc/uptime', 'utf8').trim().split(/\s+/)[0]) || 0));
  } catch {
    return '0';
  }
}

function writeUnlockRecord(filePath, fields) {
  const merged = { boot_id: 'test-previous-boot', mono: '0', ...fields };
  const lines = [];
  for (const [k, v] of Object.entries(merged)) lines.push(`${k}=${v}`);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${lines.join('\n')}\n`);
  return filePath;
}

function extractHeredocs(script) {
  // Extracts cat <<'__SZ_EOF__' > <target> ... __SZ_EOF__ blocks
  const files = [];
  const lines = script.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(/^cat\s+<<'?(__SZ_EOF__)'?\s+>\s+(.+?)\s*$/);
    if (!m) continue;
    const delim = m[1];
    const target = m[2].replace(/^['"]|['"]$/g, '');
    const body = [];
    i += 1;
    while (i < lines.length && lines[i] !== delim) {
      body.push(lines[i]);
      i += 1;
    }
    files.push({ target, content: body.join('\n') });
  }
  return files;
}

function isValidIpv4(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d+$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
}

function isValidCidr(token) {
  if (token.includes('/')) {
    const [addr, maskStr] = token.split('/');
    if (!/^\d+$/.test(maskStr)) return false;
    const mask = Number(maskStr);
    if (addr.includes(':')) {
      return /^[0-9a-fA-F:]+$/.test(addr) && mask >= 0 && mask <= 128;
    }
    return isValidIpv4(addr) && mask >= 0 && mask <= 32;
  }
  if (token.includes(':')) {
    return /^[0-9a-fA-F:]+$/.test(token) && token.includes(':');
  }
  return isValidIpv4(token);
}

function validateNftRuleset(label, text) {
  // Balanced braces
  const open = (text.match(/\{/g) || []).length;
  const close = (text.match(/\}/g) || []).length;
  assert(open === close && open > 0, `${label}: balanced braces (${open}/${close})`);

  // Strip comments for semantic checks
  const clean = text
    .split('\n')
    .map((l) => l.replace(/#.*$/, ''))
    .join('\n');

  // Every table definition must be preceded by table + delete table for idempotency
  const tableDefMatches = [...clean.matchAll(/table\s+(ip|ip6|inet)\s+(\w+)\s*\{/g)];
  assert(tableDefMatches.length > 0, `${label}: declares at least one table`);
  for (const tm of tableDefMatches) {
    const fam = tm[1];
    const name = tm[2];
    const delRegex = new RegExp(`delete\\s+table\\s+${fam}\\s+${name}\\b`);
    assert(delRegex.test(clean), `${label}: idempotent delete table ${fam} ${name}`);

    // Extract table body to verify set references inside that table
    const startIdx = tm.index + tm[0].length;
    let depth = 1;
    let endIdx = startIdx;
    while (endIdx < clean.length && depth > 0) {
      if (clean[endIdx] === '{') depth += 1;
      else if (clean[endIdx] === '}') depth -= 1;
      endIdx += 1;
    }
    const body = clean.slice(startIdx, endIdx - 1);
    const declaredSets = new Set([...body.matchAll(/\bset\s+(\w+)\s*\{/g)].map((m) => m[1]));
    const referencedSets = [...body.matchAll(/@(\w+)\b/g)].map((m) => m[1]);
    for (const ref of referencedSets) {
      assert(declaredSets.has(ref), `${label} (${fam} ${name}): referenced @${ref} is declared`);
    }
  }

  // No drop/reject inside type nat hook chains
  const chainRegex = /chain\s+(\w+)\s*\{([^}]*)\}/g;
  let cm;
  while ((cm = chainRegex.exec(clean)) !== null) {
    const chainName = cm[1];
    const body = cm[2];
    if (/type\s+nat\s+hook/.test(body)) {
      assert(
        !/\b(drop|reject)\b/.test(body),
        `${label}: nat chain '${chainName}' has no drop/reject`
      );
    }
  }

  // Forbid bare 'reject with tcp reset' without explicit TCP match (invalid/partial on strict kernels)
  for (const rawLine of clean.split('\n')) {
    const line = rawLine.trim();
    if (/reject\s+with\s+tcp\s+reset/.test(line)) {
      assert(
        /\b(meta\s+l4proto\s+tcp|tcp\s+(d|s)port)\b/.test(line),
        `${label}: 'reject with tcp reset' has explicit TCP match (${line})`
      );
    }
  }

  // BigInt CIDR parsing for exact duplicate/overlap detection inside nftables sets
  const parseIpv4Big = (ip) =>
    ip.split('.').reduce((acc, oct) => (acc << 8n) + BigInt(Number(oct)), 0n);
  const parseIpv6Big = (ip) => {
    const [head, tail] = ip.split('::');
    const h = head ? head.split(':').filter(Boolean) : [];
    const t = tail !== undefined ? tail.split(':').filter(Boolean) : null;
    const groups = t !== null ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
    if (groups.length !== 8) return null;
    return groups.reduce((acc, g) => (acc << 16n) + BigInt(parseInt(g, 16)), 0n);
  };
  const toRange = (cidr) => {
    const isV6 = cidr.includes(':');
    const [addr, maskStr] = cidr.split('/');
    const bits = isV6 ? 128n : 32n;
    const mask = maskStr !== undefined ? BigInt(Number(maskStr)) : bits;
    const base = isV6 ? parseIpv6Big(addr) : parseIpv4Big(addr);
    if (base === null) return null;
    const size = 1n << (bits - mask);
    const start = (base / size) * size;
    const end = start + size - 1n;
    return { isV6, start, end, cidr };
  };

  // Strict elements = { ... } comma, IP/CIDR, duplicate & interval-overlap validation
  const elemRegex = /elements\s*=\s*\{([^}]*)\}/g;
  let elemCount = 0;
  while ((cm = elemRegex.exec(text)) !== null) {
    elemCount += 1;
    const ranges = [];
    const lines = cm[1]
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    for (let i = 0; i < lines.length; i += 1) {
      const code = lines[i].replace(/#.*$/, '').trim();
      const hasComma = code.endsWith(',');
      assert(
        i < lines.length - 1 ? hasComma : !hasComma,
        `${label}: set #${elemCount} line ${i + 1} comma valid (${code})`
      );
      const token = code.replace(/,$/, '').trim();
      // Support single-line inline sets like { 10.0.0.0/8, 172.16.0.0/12 }
      const parts = token.split(',').map((p) => p.trim()).filter(Boolean);
      for (const p of parts) {
        assert(isValidCidr(p), `${label}: set #${elemCount} valid IP/CIDR (${p})`);
        const rng = toRange(p);
        assert(rng !== null, `${label}: set #${elemCount} parseable CIDR (${p})`);
        if (rng) ranges.push(rng);
      }
    }
    // Check exact duplicates & overlapping intervals (causes nft 'conflicting intervals')
    for (let a = 0; a < ranges.length; a += 1) {
      for (let b = a + 1; b < ranges.length; b += 1) {
        if (ranges[a].isV6 !== ranges[b].isV6) continue;
        const overlaps = ranges[a].start <= ranges[b].end && ranges[b].start <= ranges[a].end;
        assert(
          !overlaps,
          `${label}: set #${elemCount} no duplicate/overlap (${ranges[a].cidr} vs ${ranges[b].cidr})`
        );
      }
    }
  }
  assert(elemCount > 0, `${label}: contains element sets`);
}

function validateSystemdUnit(label, content, expectedBinPrefix, installedPaths) {
  assert(content.includes('[Unit]'), `${label}: has [Unit]`);
  assert(
    content.includes('[Service]') || content.includes('[Timer]') || content.includes('[Path]'),
    `${label}: has unit type section`
  );
  if (content.includes('Type=notify')) {
    assert(/WatchdogSec=\d+/.test(content), `${label}: Type=notify has WatchdogSec`);
  }
  if (content.includes('[Service]')) {
    for (const directive of [
      'NoNewPrivileges=yes',
      'PrivateTmp=yes',
      'ProtectHome=yes',
      'ProtectKernelTunables=yes',
      'ProtectKernelModules=yes',
      'ProtectControlGroups=yes',
      'RestrictSUIDSGID=yes',
      'LockPersonality=yes',
      'RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK',
    ]) {
      assert(content.includes(directive), `${label}: hardened with ${directive}`);
    }
    if (content.includes('/blocker-selfheal\n') || content.includes('/blocker-apply-policies\n')) {
      assert(
        !content.includes('ProtectSystem=full') && !content.includes('ProtectSystem=strict'),
        `${label}: keeps /etc writable for self-heal/browser policy writes`
      );
    } else {
      assert(content.includes('ProtectSystem=full'), `${label}: ProtectSystem=full for read-only services`);
    }
  }
  for (const line of content.split('\n')) {
    if (line.startsWith('ExecStart=') || line.startsWith('ExecStartPre=')) {
      const bin = line.split('=')[1].trim().split(/\s+/)[0];
      if (bin.startsWith('${DNSMASQ_BIN}') || bin.startsWith('${NFT_BIN}')) continue;
      assert(
        bin.startsWith(expectedBinPrefix),
        `${label}: ${bin} uses expected prefix ${expectedBinPrefix}`
      );
      assert(installedPaths.has(bin), `${label}: ${bin} is actually written by installer`);
    }
  }
}

// ---------------------------------------------------------------------------
// 1. Exhaustive installer & extracted-artifact validation (6 OS x 3 profiles)
// ---------------------------------------------------------------------------
section('1. Installers, heredocs, extracted files & syntax (6 OS x 3 profiles)');
for (const fam of FAMILIES) {
  for (const prof of PROFILES) {
    const isAtomic = fam === 'atomic';
    const expectedLib = isAtomic ? '/usr/local/lib/blocker-adulte' : '/usr/lib/blocker-adulte';
    const expectedSbin = isAtomic ? '/usr/local/sbin' : '/usr/sbin';
    const cfg = {
      ...rp.applyStrictnessProfile(rp.DEFAULT_CONFIG, prof),
      osFamily: fam,
      mkinitcpioHook: fam === 'arch' && prof === 'maximum',
    };
    const installer = bg.buildSelfContainedInstaller(cfg, PERSONAL);
    const instPath = writeExec(path.join(tmp, 'inst', `${fam}-${prof}.sh`), installer);
    const bRes = spawnSync('bash', ['-n', instPath], { encoding: 'utf8' });
    assert(bRes.status === 0, `bash -n installer-${fam}-${prof}.sh${bRes.stderr ? `: ${bRes.stderr.trim()}` : ''}`);
    assert(
      installer.includes("semanage fcontext -a -t dnsmasq_etc_t '/var/lib/blocker-adulte/blocklists(/.*)?'") &&
        installer.includes('chcon -R -t dnsmasq_etc_t /var/lib/blocker-adulte/blocklists'),
      `${fam}/${prof}: labels blocklists for SELinux dnsmasq_t`
    );
    assert(
      installer.includes('/etc/apparmor.d/local/${aa_profile##*/}') &&
        installer.includes('/var/lib/blocker-adulte/blocklists/*.conf r,') &&
        installer.includes('/run/dnsmasq-blocker-adulte.pid rw,'),
      `${fam}/${prof}: grants AppArmor dnsmasq profile access to blocklists and pidfile`
    );
    assert(
      fam === 'atomic' ? installer.includes('"cmp:diffutils"') : /\bdiffutils\b/.test(installer),
      `${fam}/${prof}: installs diffutils (cmp is required by apply-policies/selfheal/audit)`
    );

    // Balanced heredocs
    const opens = (installer.match(/<<'?__SZ_EOF__'?/g) || []).length;
    const closes = (installer.match(/^__SZ_EOF__$/gm) || []).length;
    assert(opens > 0 && opens === closes, `${fam}/${prof}: balanced heredocs (${opens}/${closes})`);

    // Extract ALL embedded files and validate EVERY single one!
    const extracted = extractHeredocs(installer);
    const installedPaths = new Set(extracted.map((e) => e.target));
    assert(extracted.length >= 25, `${fam}/${prof}: extracted ${extracted.length} embedded files (>=25)`);

    // Verify atomic immutability invariants
    if (isAtomic) {
      const codeLines = installer
        .split('\n')
        .filter((l) => !l.trim().startsWith('#') && !l.trim().startsWith('echo '));
      assert(
        !codeLines.some((l) => /(^|\s|>)\/usr\/(lib|share|sbin)\/blocker-/.test(l)),
        `atomic/${prof}: zero writes to /usr/{lib,share,sbin}/blocker-*`
      );
      assert(
        codeLines.some((l) => l.includes('rpm-ostree install')),
        `atomic/${prof}: installs packages via rpm-ostree`
      );
      assert(!codeLines.some((l) => /\bdnf install\b/.test(l)), `atomic/${prof}: zero dnf install`);
      assert(!codeLines.some((l) => /\bdracut --force\b/.test(l)), `atomic/${prof}: zero dracut --force`);
      assert(installedPaths.has('/usr/local/sbin/blocker-os-upgrade'), `atomic/${prof}: installs blocker-os-upgrade`);
      assert(installer.includes('restorecon'), `atomic/${prof}: invokes SELinux restorecon`);
    }

    for (const file of extracted) {
      const tag = `${fam}/${prof}:${file.target}`;
      const fOut = path.join(tmp, 'ext', fam, prof, file.target.replace(/^\//, ''));
      fs.mkdirSync(path.dirname(fOut), { recursive: true });
      fs.writeFileSync(fOut, file.content);

      if (file.target.endsWith('.json')) {
        let parsed = null;
        try {
          parsed = JSON.parse(file.content);
          assert(true, `${tag} valid JSON`);
        } catch (err) {
          assert(false, `${tag} INVALID JSON: ${err.message}`);
        }
        if (parsed && file.target.includes('firefox')) {
          assert(parsed.policies?.DNSOverHTTPS?.Enabled === false, `${tag}: DoH disabled`);
          assert(parsed.policies?.DNSOverHTTPS?.Locked === true, `${tag}: DoH locked`);
          assert(parsed.policies?.Preferences?.['network.trr.mode']?.Value === 5, `${tag}: trr.mode=5`);
        }
        if (parsed && /chrome|chromium|brave|edge/.test(file.target)) {
          assert(parsed.DnsOverHttpsMode === 'off', `${tag}: DnsOverHttpsMode=off`);
          assert(parsed.QuicAllowed === false, `${tag}: QuicAllowed=false`);
        }
      } else if (file.target.endsWith('.nft')) {
        validateNftRuleset(tag, file.content);
      } else if (file.content.startsWith('#!/usr/bin/env bash') || file.content.startsWith('#!/bin/bash')) {
        const r = spawnSync('bash', ['-n', fOut], { encoding: 'utf8' });
        assert(r.status === 0, `${tag}: bash -n ok${r.stderr ? ` (${r.stderr.trim()})` : ''}`);
        if (/(blocker-safesearch|blocker-list-update|blocker-selfheal|blocker-edit)$/.test(file.target)) {
          assert(
            file.content.includes('label_blocklist') && file.content.includes('chcon -t dnsmasq_etc_t'),
            `${tag}: relabels blocklists for confined dnsmasq`
          );
        }
      } else if (file.content.startsWith('#!/bin/sh')) {
        const r = spawnSync('sh', ['-n', fOut], { encoding: 'utf8' });
        assert(r.status === 0, `${tag}: POSIX sh -n ok${r.stderr ? ` (${r.stderr.trim()})` : ''}`);
      } else if (file.target.startsWith('/etc/systemd/system/blocker-')) {
        validateSystemdUnit(tag, file.content, expectedLib, installedPaths);
      } else if (file.target === '/etc/audit/rules.d/blocker-adulte.rules') {
        const ruleLines = file.content.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
        const expectSysconfig = fam === 'rhel' || fam === 'atomic';
        assert(ruleLines.length >= 25, `${tag}: >=25 audit watches (${ruleLines.length})`);
        for (const rl of ruleLines) {
          assert(/^-w\s+\/\S+\s+-p\s+[rwxa]+\s+-k\s+blocker-adulte/.test(rl), `${tag}: valid watch (${rl})`);
        }
        assert(
          file.content.includes('/etc/sysconfig/nftables.conf') === expectSysconfig,
          `${tag}: /etc/sysconfig/nftables.conf watch matches OS family`
        );
        assert(file.content.includes('/etc/blocker-adulte/blocker.conf'), `${tag}: watches blocker.conf`);
        assert(file.content.includes('/var/lib/blocker-adulte/blocklists/50-perso.conf'), `${tag}: watches 50-perso.conf`);
        assert(file.content.includes('/var/lib/blocker-adulte/edit-unlock-request'), `${tag}: watches edit-unlock-request`);
        assert(file.content.includes(`${expectedSbin}/blocker-edit`), `${tag}: watches ${expectedSbin}/blocker-edit`);
        assert(file.content.includes('/var/lib/blocker-adulte/baseline'), `${tag}: watches baseline dir`);
        assert(file.content.includes('/etc/nftables/blocker-adulte-boot.nft'), `${tag}: watches boot ruleset`);
        if (isAtomic) {
          assert(!file.content.includes('/usr/lib/blocker-adulte'), `${tag}: no /usr/lib watch on atomic`);
          assert(file.content.includes(`${expectedLib}`), `${tag}: watches ${expectedLib}`);
          assert(file.content.includes(`${expectedSbin}/blocker-uninstall`), `${tag}: watches ${expectedSbin}/blocker-uninstall`);
        }
      } else if (file.target === '/etc/dnsmasq.d/blocker-adulte.conf') {
        for (const req of ['no-resolv', 'no-poll', 'listen-address=127.0.0.1', 'port=53', 'bind-dynamic', 'interface=docker*', 'interface=br-*', 'user=blocker-adulte', 'pid-file=/run/dnsmasq-blocker-adulte.pid', 'stop-dns-rebind', 'filter-rr=65']) {
          assert(file.content.includes(req), `${tag}: contains ${req}`);
        }
        if (cfg.blockEchAndSvcb) {
          assert(file.content.includes('filter-rr=64'), `${tag}: contains filter-rr=64`);
        }
      } else if (file.target === '/etc/systemd/resolved.conf.d/blocker-adulte.conf') {
        for (const req of ['DNS=127.0.0.1', 'Domains=~.', 'FallbackDNS=', 'DNSOverTLS=no', 'LLMNR=no', 'MulticastDNS=no']) {
          assert(file.content.includes(req), `${tag}: contains ${req}`);
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 2. Semantic coverage of DoH unfiltered IPs & Tor authorities
// ---------------------------------------------------------------------------
section('2. DoH unfiltered & Tor authority coverage');
{
  const cfg = rp.applyStrictnessProfile(rp.DEFAULT_CONFIG, 'strict');
  const nftMain = gn.buildNftablesMain(cfg);
  const nftTun = gn.buildNftablesTunnels(cfg);
  for (const ip of ['94.140.14.140', '94.140.14.141', '1.1.1.2', '1.0.0.2', '9.9.9.10', '9.9.9.11', '2a10:50c0::1:ff', '2620:fe::10']) {
    assert(nftMain.includes(ip), `nftMain blocks unfiltered DoH IP ${ip}`);
  }
  assert(nftMain.includes('udp dport 443 drop'), 'nftMain drops global QUIC/HTTP3 UDP 443 in strict');
  for (const ip of ['45.66.33.45', '194.109.206.212', '2001:67c:289c::9', '128.31.0.39']) {
    assert(nftTun.includes(ip), `nftTunnels blocks Tor authority ${ip}`);
  }
  const osnFiles = gn.getOpenSnitchRuleFiles();
  assert(Array.isArray(osnFiles) && osnFiles.length === 4, 'OpenSnitch exports 4 individual rule files');
  let combinedRegex = '';
  for (const rf of osnFiles) {
    assert(/^sz-deny-[a-z0-9-]+\.json$/.test(rf.filename), `OpenSnitch filename valid: ${rf.filename}`);
    const parsed = JSON.parse(rf.content);
    assert(parsed && typeof parsed === 'object' && !Array.isArray(parsed), `OpenSnitch ${rf.filename} is a single JSON object (not array)`);
    assert(parsed.action === 'deny' && parsed.enabled === true && parsed.duration === 'always', `OpenSnitch rule strict: ${parsed.name}`);
    assert(parsed.operator?.type === 'regexp' && parsed.operator?.operand === 'process.path', `OpenSnitch operator valid: ${parsed.name}`);
    let validRx = true;
    try { new RegExp(parsed.operator.data); } catch { validRx = false; }
    assert(validRx, `OpenSnitch regexp valid: ${parsed.name}`);
    combinedRegex += ` ${parsed.operator.data}`;
  }
  for (const bin of ['torbrowser-launcher', 'warp-svc', 'zerotier-one', 'ngrok']) {
    assert(combinedRegex.includes(bin), `OpenSnitch blocks ${bin}`);
  }
  for (const dom of ['zerotier.com', 'ngrok.com', 'urban-vpn.net', 'bridges.torproject.org']) {
    assert(rp.BASE_VPN_PROXY_DOMAINS.includes(dom), `BASE_VPN_PROXY_DOMAINS includes ${dom}`);
  }
  const ssConf = gn.buildSafeSearchConf(true);
  assert(ssConf.includes('www2.bing.com') && ssConf.includes('www3.bing.com'), 'SafeSearch includes www2/www3.bing.com');
  assert(!ssConf.includes('yandex'), 'SafeSearch omits Yandex (no universal DNS VIP)');

  // Validate skuid-free early-boot ruleset
  const nftBoot = gn.buildNftablesBoot(cfg);
  validateNftRuleset('nftBoot', nftBoot);
  const nftBootActive = nftBoot
    .split('\n')
    .filter((l) => !l.trim().startsWith('#'))
    .join('\n');
  assert(!nftBootActive.includes('skuid'), 'nftBoot contains ZERO meta skuid matches (safe before /etc/passwd mount)');

  // Validate domain lists: unique, lowercase, valid syntax
  for (const [listName, arr] of [
    ['BASE_DOH_DOMAINS', rp.BASE_DOH_DOMAINS],
    ['BASE_VPN_PROXY_DOMAINS', rp.BASE_VPN_PROXY_DOMAINS],
    ['NO_SAFESEARCH_SEARCH_ENGINES', rp.NO_SAFESEARCH_SEARCH_ENGINES],
  ]) {
    const seen = new Set();
    for (const d of arr) {
      assert(d === d.toLowerCase() && rp.isValidDomain(d), `${listName}: valid lowercase domain (${d})`);
      assert(!seen.has(d), `${listName}: no duplicate (${d})`);
      seen.add(d);
    }
  }

  // Ensure ZERO official UPSTREAM_PRESETS IP collides with DOH_IPV4_LIST
  const ipToNum = (ip) => ip.split('.').reduce((a, o) => a * 256 + Number(o), 0);
  const dohRanges = rp.DOH_IPV4_LIST.map((entry) => {
    const [ip, m] = entry.split('/');
    const mask = m ? Number(m) : 32;
    const size = 2 ** (32 - mask);
    const start = Math.floor(ipToNum(ip) / size) * size;
    return [start, start + size - 1, entry];
  });
  for (const preset of rp.UPSTREAM_PRESETS) {
    for (const up of [preset.primary, preset.secondary]) {
      const n = ipToNum(up);
      const hit = dohRanges.find(([s, e]) => n >= s && n <= e);
      assert(!hit, `Upstream preset ${preset.id} (${up}) does not collide with DoH block set (${hit?.[2]})`);
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Edge-case generator matrix
// ---------------------------------------------------------------------------
section('3. Edge-case config matrix');
{
  const edgeCases = [
    { name: 'all-off', patch: { blockIpv6DnsStrict: false, blockEchAndSvcb: false, blockQuicGlobal: false, blockTunnels: false, safesearch: false, blockNoSafeSearchEngines: false } },
    { name: 'tailscale-blocked', patch: { blockTailscalePort: true } },
    { name: 'no-personal-domains', patch: { coolingOffHours: 0 }, personal: [] },
    { name: 'docker-lock-hosts', patch: { dockerDetected: true, lockHosts: 'oui' } },
    { name: 'atomic-lock-hosts', patch: { osFamily: 'atomic', lockHosts: 'oui' } },
    { name: 'bad-upstreams', patch: { upstream1: '999.1.1.1', upstream2: 'not-an-ip' } },
    { name: 'http-custom-url', patch: { customListUrls: ['http://insecure.example/list.txt'] } },
  ];
  for (const tc of edgeCases) {
    const cfg = { ...rp.DEFAULT_CONFIG, ...tc.patch };
    const pers = tc.personal ?? PERSONAL;
    validateNftRuleset(`edge:${tc.name}:main`, gn.buildNftablesMain(cfg));
    validateNftRuleset(`edge:${tc.name}:tunnels`, gn.buildNftablesTunnels(cfg));
    const inst = bg.buildSelfContainedInstaller(cfg, pers);
    const f = writeExec(path.join(tmp, 'edge', `${tc.name}.sh`), inst);
    const r = spawnSync('bash', ['-n', f], { encoding: 'utf8' });
    assert(r.status === 0, `edge:${tc.name}: bash -n ok`);
  }
  const fBad = ev.evaluateHardeningAudit({ ...rp.DEFAULT_CONFIG, upstream1: '999.1.1.1' }, PERSONAL);
  assert(fBad.some((f) => f.id === 'bad-upstream-1' && f.severity === 'critical'), 'audit flags invalid upstream1');
  const fAtom = ev.evaluateHardeningAudit({ ...rp.DEFAULT_CONFIG, osFamily: 'atomic', lockHosts: 'oui' }, PERSONAL);
  assert(fAtom.some((f) => f.id === 'atomic-hosts-lock'), 'audit flags forced chattr +i on atomic');
  const fQuic = ev.evaluateHardeningAudit({ ...rp.DEFAULT_CONFIG, blockQuicGlobal: false }, PERSONAL);
  assert(fQuic.some((f) => f.id === 'quic-open'), 'audit flags QUIC open');

  // 4.9: explicit tunable side effects — WebRTC, public proxy ports 3128/8080, GRE/ESP + IKE, empty personal list
  const ffBlocked = JSON.parse(gn.buildFirefoxPolicy(rp.DEFAULT_CONFIG));
  assert(
    ffBlocked.policies.Preferences['media.peerconnection.enabled'].Value === false,
    'default Firefox policy blocks WebRTC'
  );
  const ffAllowed = JSON.parse(
    gn.buildFirefoxPolicy({ ...rp.DEFAULT_CONFIG, blockWebRtc: false })
  );
  assert(
    ffAllowed.policies.Preferences['media.peerconnection.enabled'].Value === true,
    'Firefox policy allows WebRTC when blockWebRtc is disabled'
  );
  const nftDefault = gn.buildNftablesTunnels(rp.DEFAULT_CONFIG);
  validateNftRuleset('tunnels-default-4.9', nftDefault);
  assert(
    nftDefault.includes('tcp dport { 1080, 3128, 8080, 8118, 9040 }') &&
      nftDefault.includes('udp dport { 500, 4500 } drop') &&
      nftDefault.includes('meta l4proto { esp, ah, gre } drop'),
    'default tunnels rules keep 3128/8080 and GRE/ESP/IKE blocked'
  );
  const nftOpen = gn.buildNftablesTunnels({
    ...rp.DEFAULT_CONFIG,
    blockPublicProxyPorts: false,
    blockGreEsp: false,
  });
  validateNftRuleset('tunnels-open-ports-4.9', nftOpen);
  assert(
    nftOpen.includes('tcp dport { 1080, 8118, 9040 }') &&
      !/tcp dport \{[^}]*\b(3128|8080)\b/.test(nftOpen),
    'tunnels rules allow public proxy ports 3128/8080 when blockPublicProxyPorts is disabled'
  );
  assert(
    !nftOpen.includes('udp dport { 500, 4500 } drop') &&
      !nftOpen.includes('meta l4proto { esp, ah } drop') &&
      !nftOpen.includes('meta l4proto gre drop') &&
      !nftOpen.includes('meta l4proto { esp, ah, gre } drop'),
    'tunnels rules allow GRE/AH/ESP and IKE (500/4500) when blockGreEsp is disabled'
  );
  assert(
    nftOpen.includes('udp dport 51820 drop') && nftOpen.includes('udp dport 1194 drop'),
    'disabling GRE/ESP keeps WireGuard/OpenVPN default blocks'
  );
  const conf49 = gn.buildBlockerConf({
    ...rp.DEFAULT_CONFIG,
    blockWebRtc: false,
    blockPublicProxyPorts: false,
    blockGreEsp: false,
  });
  assert(
    conf49.includes('BLOCKER_BLOCK_WEBRTC="non"') &&
      conf49.includes('BLOCKER_BLOCK_PROXY_PORTS="non"') &&
      conf49.includes('BLOCKER_BLOCK_GRE_ESP="non"'),
    'buildBlockerConf emits explicit WebRTC/proxy/GRE-ESP choices'
  );
  const fDefault49 = ev.evaluateHardeningAudit(rp.DEFAULT_CONFIG, PERSONAL);
  assert(
    fDefault49.some((f) => f.id === 'webrtc-blocked') &&
      fDefault49.some((f) => f.id === 'proxy-ports-blocked') &&
      fDefault49.some((f) => f.id === 'gre-esp-blocked'),
    'audit displays the consequence of restrictive default choices'
  );
  const fOpen49 = ev.evaluateHardeningAudit(
    { ...rp.DEFAULT_CONFIG, blockWebRtc: false, blockPublicProxyPorts: false, blockGreEsp: false },
    PERSONAL
  );
  assert(
    fOpen49.some((f) => f.id === 'webrtc-allowed') &&
      fOpen49.some((f) => f.id === 'proxy-ports-open') &&
      fOpen49.some((f) => f.id === 'gre-esp-open'),
    'audit displays the consequence of opened options'
  );
  assert(rp.DEFAULT_PERSONAL_DOMAINS.length === 0, 'default personal blocklist is empty');
  assert(
    rp.migrateLegacyPersonalDomains([...rp.LEGACY_DEFAULT_PERSONAL_DOMAINS]).length === 0,
    'legacy pre-filled Reddit/X/Tumblr personal list migrates to empty'
  );
  assert(
    rp.migrateLegacyPersonalDomains(['example.org']).join(',') === 'example.org',
    'user-chosen personal domains are preserved during migration'
  );
}

// ---------------------------------------------------------------------------
// 4. Functional Bash runtime tests with isolated temp dirs & mocked PATH
// ---------------------------------------------------------------------------
section('4. Functional Bash tests (sandboxed mocks)');

// 4a. blocker.conf sourcing under set -euo pipefail
for (const prof of PROFILES) {
  const cfg = rp.applyStrictnessProfile(rp.DEFAULT_CONFIG, prof);
  const confFile = path.join(tmp, `blocker-${prof}.conf`);
  fs.writeFileSync(confFile, gn.buildBlockerConf(cfg));
  const r = spawnSync(
    'bash',
    ['-c', `set -euo pipefail; source "${confFile}"; printf '%s\n' "$BLOCKER_LIST_SOURCES" | wc -l`],
    { encoding: 'utf8' }
  );
  assert(r.status === 0 && Number(r.stdout.trim()) === 4, `source blocker.conf (${prof}) yields 4 sources`);
}

// 4b. convert_to_dnsmasq (mawk-safe literal dots, CRLF, whitelists, garbage)
{
  const fnMatch = bg.buildListUpdateScript(false).match(/convert_to_dnsmasq\(\) \{[\s\S]*?\n\}/);
  assert(Boolean(fnMatch), 'extract convert_to_dnsmasq function');
  const fx = path.join(tmp, 'fixtures');
  fs.mkdirSync(fx);
  fs.writeFileSync(
    path.join(fx, 'hosts.txt'),
    '# comment\n0.0.0.0 BadSite.COM\n127.0.0.1 localhost\n0.0.0.0 0.0.0.0\n0.0.0.0 127.0.0.5\n0.0.0.0 foo.example.org # inline\n0.0.0.0 evil.com\r\n0.0.0.0 badXcom\n0.0.0.0 a.b\n'
  );
  fs.writeFileSync(
    path.join(fx, 'adblock.txt'),
    '! header\n||NSFW.Example.net^\n||sub.bad.org^\n@@||whitelist.example.com^\n||badXcom^\n'
  );
  fs.writeFileSync(path.join(fx, 'wild.txt'), '*.WildBad.IO\nplainbad.xxx\n# c\n123bad\nbadXio\n');
  fs.writeFileSync(path.join(fx, 'dnsmasq.txt'), 'address=/doh.example.com/#\nserver=1.1.1.1\n');
  const runner = writeExec(
    path.join(tmp, 'test_conv.sh'),
    `#!/usr/bin/env bash\nset -euo pipefail\n${fnMatch[0]}\nconvert_to_dnsmasq hosts "${fx}/hosts.txt"\nconvert_to_dnsmasq adblock "${fx}/adblock.txt"\nconvert_to_dnsmasq domainswild2 "${fx}/wild.txt"\nconvert_to_dnsmasq dnsmasq "${fx}/dnsmasq.txt"\n`
  );
  const r = spawnSync('bash', [runner], { encoding: 'utf8' });
  assert(r.status === 0, 'convert_to_dnsmasq exits 0');
  const lines = r.stdout.trim().split('\n');
  assert(lines.includes('address=/badsite.com/#'), 'hosts: lowercase BadSite.COM');
  assert(lines.includes('address=/foo.example.org/#'), 'hosts: inline comment stripped');
  assert(lines.includes('address=/evil.com/#'), 'hosts: CRLF stripped');
  assert(!lines.some((l) => l.includes('localhost') || l.includes('badxcom') || l.includes('a.b')), 'hosts: rejects localhost, badXcom, a.b');
  assert(lines.includes('address=/nsfw.example.net/#') && lines.includes('address=/sub.bad.org/#'), 'adblock: valid domains extracted');
  assert(!lines.some((l) => l.includes('whitelist')), 'adblock: @@whitelist ignored');
  assert(lines.includes('address=/wildbad.io/#') && lines.includes('address=/plainbad.xxx/#'), 'domainswild2: strips *.');
  assert(!lines.some((l) => l.includes('123bad') || l.includes('badxio')), 'domainswild2: rejects invalid entries');
  assert(lines.includes('address=/doh.example.com/#') && !lines.some((l) => l.includes('1.1.1.1')), 'dnsmasq: keeps only address=/.../#');
}

// 4c. blocker-list-update atomic rollback test + <500 threshold guard
{
  const sbox = path.join(tmp, 'upd-sbox');
  const mockBin = path.join(sbox, 'bin');
  const stateDir = path.join(sbox, 'state');
  const blDir = path.join(stateDir, 'blocklists');
  fs.mkdirSync(mockBin, { recursive: true });
  fs.mkdirSync(blDir, { recursive: true });
  fs.writeFileSync(path.join(blDir, '20-combined.conf'), 'address=/original-keep.example/#\n');
  fs.writeFileSync(path.join(sbox, 'blocker.conf'), 'BLOCKER_LIST_SOURCES="hosts|https://mock.local/list.txt"\n');
  writeExec(path.join(mockBin, 'blocker-safesearch'), '#!/usr/bin/env bash\nexit 0\n');
  writeExec(
    path.join(mockBin, 'curl'),
    `#!/usr/bin/env bash\nout=""\nwhile [[ $# -gt 0 ]]; do [[ "$1" == "-o" ]] && { out="$2"; shift 2; } || shift; done\nawk 'BEGIN{for(i=1;i<=600;i++) print "0.0.0.0 site" i ".example.com"}' > "$out"\n`
  );
  writeExec(path.join(mockBin, 'dnsmasq'), '#!/usr/bin/env bash\nexit 0\n');
  // Mock systemctl: active=true, restart=FAIL -> must trigger automatic rollback!
  writeExec(
    path.join(mockBin, 'systemctl'),
    `#!/usr/bin/env bash\nif [[ "$1" == "is-active" ]]; then exit 0; fi\nif [[ "$1" == "restart" ]]; then\n  count="$(cat "${sbox}/restart_count" 2>/dev/null || echo 0)"\n  echo $((count + 1)) > "${sbox}/restart_count"\n  if [[ "$count" -eq 0 ]]; then exit 1; fi\n  exit 0\nfi\nexit 0\n`
  );
  const patched = bg
    .buildListUpdateScript(false)
    .replaceAll('/etc/blocker-adulte/blocker.conf', path.join(sbox, 'blocker.conf'))
    .replaceAll('/var/lib/blocker-adulte', stateDir)
    .replaceAll('/usr/lib/blocker-adulte/blocker-safesearch', path.join(mockBin, 'blocker-safesearch'));
  const scriptPath = writeExec(path.join(sbox, 'updater.sh'), patched);
  const r = spawnSync('bash', [scriptPath], {
    env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  const after = fs.readFileSync(path.join(blDir, '20-combined.conf'), 'utf8');
  assert(r.status === 1 && r.stderr.includes('rolling back'), 'blocker-list-update rolls back on resolver restart failure');
  assert(after.includes('original-keep.example'), 'blocker-list-update restored previous 20-combined.conf intact');

  // Now test <500 rules rejection keeps existing list
  writeExec(
    path.join(mockBin, 'curl'),
    `#!/usr/bin/env bash\nout=""\nwhile [[ $# -gt 0 ]]; do [[ "$1" == "-o" ]] && { out="$2"; shift 2; } || shift; done\nprintf '0.0.0.0 onlyone.example.com\n' > "$out"\n`
  );
  const rSmall = spawnSync('bash', [scriptPath], {
    env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  assert(rSmall.status === 1 && rSmall.stderr.includes('<500'), 'blocker-list-update rejects feed with <500 rules');
  assert(
    fs.readFileSync(path.join(blDir, '20-combined.conf'), 'utf8').includes('original-keep.example'),
    'blocker-list-update preserves old list when <500 rules'
  );
}

// 4d. blocker-safesearch test with mocked dig
{
  const sbox = path.join(tmp, 'ss-sbox');
  const mockBin = path.join(sbox, 'bin');
  const stateDir = path.join(sbox, 'state');
  fs.mkdirSync(mockBin, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(sbox, 'blocker.conf'), 'BLOCKER_SAFESEARCH="oui"\nBLOCKER_UPSTREAM_1="94.140.14.15"\n');
  writeExec(
    path.join(mockBin, 'dig'),
    `#!/usr/bin/env bash\nif echo "$*" | grep -q -- '-tAAAA'; then echo '2001:4860:4802:32::78'; else echo '216.239.38.120'; fi\n`
  );
  writeExec(path.join(mockBin, 'dnsmasq'), '#!/usr/bin/env bash\nexit 0\n');
  const patched = bg
    .buildSafeSearchScript(false)
    .replaceAll('/etc/blocker-adulte/blocker.conf', path.join(sbox, 'blocker.conf'))
    .replaceAll('/var/lib/blocker-adulte', stateDir);
  const f = writeExec(path.join(sbox, 'safesearch.sh'), patched);
  const r = spawnSync('bash', [f], {
    env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  const ssOut = fs.readFileSync(path.join(stateDir, 'blocklists', '05-safesearch.conf'), 'utf8');
  assert(r.status === 0 && r.stdout.includes('4 engine(s) locked'), 'blocker-safesearch locks 4 verified engines');
  assert(ssOut.includes('address=/www2.bing.com/216.239.38.120'), 'blocker-safesearch includes www2.bing.com');
  assert(ssOut.includes('address=/www.google.com/2001:4860:4802:32::78'), 'blocker-safesearch includes IPv6 VIP');
  assert(
    !ssOut.includes('address=/google.com/') &&
      !ssOut.includes('address=/google.cm/') &&
      !ssOut.includes('address=/google.com.ng/') &&
      !ssOut.includes('address=/google.com.eg/'),
    'blocker-safesearch never blocks Google apex (google.com / google.<tld>)'
  );
  assert(
    ssOut.includes('address=/www.google.cm/') &&
      ssOut.includes('address=/www.google.com.ng/') &&
      ssOut.includes('address=/www.google.com.eg/'),
    'blocker-safesearch covers www.google.<country> domains'
  );
  assert(!ssOut.includes('yandex'), 'blocker-safesearch excludes Yandex');

  // 4.6: one engine failing DNS must keep its previous entries (per-engine preservation)
  writeExec(
    path.join(mockBin, 'dig'),
    `#!/usr/bin/env bash\nif [[ "$*" == *"strict.bing.com"* ]]; then exit 0; fi\nif echo "$*" | grep -q -- '-tAAAA'; then echo '2001:4860:4802:32::78'; else echo '216.239.38.120'; fi\n`
  );
  const rPartial = spawnSync('bash', [f], {
    env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  const ssPartial = fs.readFileSync(path.join(stateDir, 'blocklists', '05-safesearch.conf'), 'utf8');
  assert(rPartial.status === 0 && rPartial.stderr.includes('strict.bing.com did not resolve; preserving previous entries'), 'blocker-safesearch preserves failed engine entries');
  assert(ssPartial.includes('address=/www2.bing.com/216.239.38.120') && ssPartial.includes('preserved from previous run'), 'blocker-safesearch keeps previous Bing rules when Bing resolution fails');
  assert(ssPartial.includes('address=/www.google.com/') && rPartial.stdout.includes('3 refreshed, 1 preserved'), 'blocker-safesearch still refreshes other engines and reports preservation');
}

// 4e. blocker-os-upgrade trap cleanup test (even when rpm-ostree fails!)
{
  const sbox = path.join(tmp, 'atom-sbox');
  const mockBin = path.join(sbox, 'bin');
  const runDir = path.join(sbox, 'run');
  fs.mkdirSync(mockBin, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });
  writeExec(path.join(mockBin, 'rpm-ostree'), '#!/usr/bin/env bash\necho "simulated upgrade error" >&2\nexit 2\n');
  writeExec(path.join(mockBin, 'selfheal-mock'), `#!/usr/bin/env bash\ntouch "${sbox}/selfheal_called"\nexit 0\n`);
  const patched = bg
    .buildAtomicUpgradeWrapper()
    .replace('[[ "$(id -u)" -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }', '# bypass root')
    .replaceAll('/run/blocker-adulte', runDir)
    .replaceAll('/usr/local/lib/blocker-adulte/blocker-selfheal', path.join(mockBin, 'selfheal-mock'));
  const f = writeExec(path.join(sbox, 'upgrade.sh'), patched);
  const r = spawnSync('bash', [f], {
    env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  assert(r.status === 2, 'blocker-os-upgrade propagates rpm-ostree failure exit code');
  assert(!fs.existsSync(path.join(runDir, 'os-upgrade-in-progress')), 'blocker-os-upgrade cleans up flag even on failure');
  assert(fs.existsSync(path.join(sbox, 'selfheal_called')), 'blocker-os-upgrade invokes self-heal on exit trap');
}

// 4f. blocker-lockdown-user full anti-lockout & privilege-split matrix (4.8)
{
  const sbox = path.join(tmp, 'lock-sbox');
  const mockBin = path.join(sbox, 'bin');
  const groupsDir = path.join(sbox, 'groups');
  const etcDir = path.join(sbox, 'etc');
  const sudoersDir = path.join(etcDir, 'sudoers.d');
  const stateDir = path.join(sbox, 'state');
  fs.mkdirSync(mockBin, { recursive: true });
  fs.mkdirSync(groupsDir, { recursive: true });
  fs.mkdirSync(sudoersDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(etcDir, 'sudoers'), '# main sudoers\nroot ALL=(ALL:ALL) ALL\n');
  const groupMembership = {
    guardian: 'guardian wheel',
    lockedadmin: 'lockedadmin wheel',
    npadmin: 'npadmin wheel',
    lkadmin: 'lkadmin wheel',
    alice: 'alice wheel sudo docker lxd',
    nosudo: 'nosudo users',
  };
  for (const [user, groups] of Object.entries(groupMembership)) {
    fs.writeFileSync(path.join(groupsDir, user), groups);
  }
  const logFile = path.join(sbox, 'gpasswd.log');
  fs.writeFileSync(logFile, '');
  const rootLockedFile = path.join(sbox, 'root-locked');
  writeExec(
    path.join(mockBin, 'id'),
    `#!/usr/bin/env bash
if [[ "$1" == "-nG" ]]; then
  [[ -f "${groupsDir}/$2" ]] || exit 1
  cat "${groupsDir}/$2"
  exit 0
fi
if [[ "$1" == "-u" ]]; then echo 0; exit 0; fi
[[ -f "${groupsDir}/$1" ]] && exit 0
exit 1
`
  );
  writeExec(
    path.join(mockBin, 'getent'),
    `#!/usr/bin/env bash
if [[ "$1" == "group" ]]; then
  for g in "\${@:2}"; do
    case "$g" in
      wheel|sudo|docker|lxd) echo "$g:x:100:$g" ;;
    esac
  done
  exit 0
fi
exit 2
`
  );
  writeExec(
    path.join(mockBin, 'passwd'),
    `#!/usr/bin/env bash
if [[ "$1" == "-S" ]]; then
  case "$2" in
    lockedadmin) echo "lockedadmin L 2026-01-01"; exit 0 ;;
    npadmin) echo "npadmin NP 2026-01-01"; exit 0 ;;
    lkadmin) echo "lkadmin LK 2026-01-01"; exit 0 ;;
    root) if [[ -f "${rootLockedFile}" ]]; then echo "root L 2026-01-01"; else echo "root P 2026-01-01"; fi; exit 0 ;;
    *) echo "$2 P 2026-01-01"; exit 0 ;;
  esac
fi
if [[ "$1" == "-l" && "$2" == "root" ]]; then touch "${rootLockedFile}"; exit 0; fi
exit 1
`
  );
  writeExec(
    path.join(mockBin, 'gpasswd'),
    `#!/usr/bin/env bash
echo "$*" >> "${logFile}"
if [[ "$1" == "-d" && -n "$2" && -n "$3" ]]; then
  f="${groupsDir}/$2"
  [[ -f "$f" ]] || exit 1
  tr ' ' '\\n' < "$f" | grep -vx "$3" | tr '\\n' ' ' | sed 's/ *$//' > "$f.tmp"
  mv "$f.tmp" "$f"
fi
exit 0
`
  );
  writeExec(
    path.join(mockBin, 'visudo'),
    `#!/usr/bin/env bash
grep -q '!ALL' "$2"
`
  );
  const patched = bg
    .buildLockdownUserScript(false)
    .replace('[[ "$(id -u)" -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }', '# bypass root')
    .replace('ETC_DIR="/etc"', `ETC_DIR="${etcDir}"`)
    .replace('STATE_DIR="/var/lib/blocker-adulte"', `STATE_DIR="${stateDir}"`);
  const f = writeExec(path.join(sbox, 'lockdown.sh'), patched);
  const env = { ...process.env, PATH: `${mockBin}:${process.env.PATH}` };

  assert(spawnSync('bash', [f], { env, encoding: 'utf8' }).status === 1, 'lockdown-user rejects missing args');
  assert(spawnSync('bash', [f, 'alice', 'alice'], { env, encoding: 'utf8' }).status === 1, 'lockdown-user rejects identical users');
  assert(spawnSync('bash', [f, 'ghost', 'alice'], { env, encoding: 'utf8' }).status === 1, 'lockdown-user rejects missing admin');
  assert(spawnSync('bash', [f, 'nosudo', 'alice'], { env, encoding: 'utf8' }).status === 1, 'lockdown-user aborts if admin lacks sudo/wheel');
  assert(spawnSync('bash', [f, 'lockedadmin', 'alice'], { env, encoding: 'utf8' }).status === 1, 'lockdown-user aborts if admin password is locked');
  const rNp = spawnSync('bash', [f, 'npadmin', 'alice'], { env, encoding: 'utf8' });
  assert(
    rNp.status === 1 && rNp.stderr.includes("status 'NP'") && rNp.stderr.includes('expected P'),
    'lockdown-user aborts if admin password status is NP (no password)'
  );
  const rLk = spawnSync('bash', [f, 'lkadmin', 'alice'], { env, encoding: 'utf8' });
  assert(
    rLk.status === 1 && rLk.stderr.includes("status 'LK'") && rLk.stderr.includes('expected P'),
    'lockdown-user aborts if admin password status is LK (locked, must require P)'
  );
  assert(spawnSync('bash', [f, 'root', 'alice'], { env, encoding: 'utf8' }).status === 1, 'lockdown-user rejects root as daily account');

  // Explicit sudoers.d rule for the daily account must abort the lockdown
  const explicitRule = path.join(sudoersDir, '10-alice-dev');
  fs.writeFileSync(explicitRule, 'alice ALL=(ALL) NOPASSWD: ALL\n');
  const rExplicit = spawnSync('bash', [f, 'guardian', 'alice'], { env, encoding: 'utf8' });
  assert(
    rExplicit.status === 1 && rExplicit.stderr.includes('explicit sudoers rule') && rExplicit.stderr.includes('10-alice-dev'),
    'lockdown-user refuses explicit sudoers.d rule granting daily user privileges'
  );
  assert(
    fs.readFileSync(path.join(groupsDir, 'alice'), 'utf8').includes('wheel'),
    'lockdown-user leaves groups untouched when explicit sudoers rule is present'
  );
  fs.rmSync(explicitRule);
  fs.writeFileSync(
    path.join(etcDir, 'sudoers'),
    '# main sudoers\n# alice is mentioned only in a comment\nroot ALL=(ALL:ALL) ALL # alice is also only mentioned in an inline comment\n'
  );

  const okRun = spawnSync('bash', [f, 'guardian', 'alice'], { env, encoding: 'utf8' });
  assert(okRun.status === 0, `lockdown-user succeeds with valid guardian admin (${okRun.stderr})`);
  const gpLog = fs.readFileSync(logFile, 'utf8');
  assert(
    ['sudo', 'wheel', 'docker', 'lxd'].every((g) => gpLog.includes(`-d alice ${g}`)) && !gpLog.includes('guardian'),
    'lockdown-user removes alice from sudo/wheel/docker/lxd only, never guardian'
  );
  const aliceGroups = fs.readFileSync(path.join(groupsDir, 'alice'), 'utf8');
  assert(
    !/\b(sudo|wheel|docker|lxd)\b/.test(aliceGroups),
    'lockdown-user removes daily account from all root-equivalent groups'
  );
  assert(fs.existsSync(rootLockedFile), 'lockdown-user locks the root password');
  const denyDropin = path.join(sudoersDir, 'zz-blocker-deny-alice');
  assert(
    fs.existsSync(denyDropin) && fs.readFileSync(denyDropin, 'utf8').includes('alice ALL=(ALL:ALL) !ALL'),
    'lockdown-user installs validated sudoers deny drop-in for daily user'
  );
  const polkitRule = path.join(etcDir, 'polkit-1', 'rules.d', '49-blocker-deny-alice.rules');
  assert(
    fs.existsSync(polkitRule) &&
      fs.readFileSync(polkitRule, 'utf8').includes('subject.user !== "alice"') &&
      fs.readFileSync(polkitRule, 'utf8').includes('polkit.Result.NO'),
    'lockdown-user installs polkit deny rule for admin-auth escalation'
  );
  const lockdownStateFile = path.join(stateDir, 'lockdown-state');
  const lockdownState = fs.existsSync(lockdownStateFile)
    ? fs.readFileSync(lockdownStateFile, 'utf8')
    : '';
  assert(
    lockdownState.includes('LOCKDOWN_DAILY="alice"') &&
      lockdownState.includes('LOCKDOWN_ADMIN="guardian"') &&
      lockdownState.includes('LOCKDOWN_ROOT_PASSWORD="locked"'),
    'lockdown-user records applied lockdown state'
  );
  assert(
    fs.existsSync(lockdownStateFile) && (fs.statSync(lockdownStateFile).mode & 0o777) === 0o600,
    'lockdown-user writes state file root-only (0600)'
  );
  // Idempotent re-run
  const rerun = spawnSync('bash', [f, 'guardian', 'alice'], { env, encoding: 'utf8' });
  assert(rerun.status === 0, 'lockdown-user is idempotent on an already locked daily account');

  const inst = bg.buildSelfContainedInstaller(rp.DEFAULT_CONFIG, []);
  assert(
    inst.includes('Optional: two-account privilege separation') &&
      inst.includes('Configure daily account lockdown now?') &&
      inst.includes('sudoers/docker/lxd/polkit/root-pw lockdown'),
    'installer proposes the two-account lockdown step in the installation flow'
  );
  const auditSrc = bg.buildAuditScript(false);
  assert(
    auditSrc.includes('Root password is locked') &&
      auditSrc.includes('lockdown-state') &&
      auditSrc.includes('polkit admin-auth deny rule present') &&
      auditSrc.includes('sudoers deny drop-in present'),
    'blocker-audit verifies lockdown state (groups, sudoers, polkit, root password)'
  );
}

// 4g. blocker-uninstall complete gate + token lifecycle test
{
  const sbox = path.join(tmp, 'uninst-sbox');
  fs.mkdirSync(sbox, { recursive: true });
  // Deterministic clock reference: synchronized NTP (timedatectl reports yes)
  const clockBin = path.join(sbox, 'clockbin');
  fs.mkdirSync(clockBin, { recursive: true });
  writeExec(path.join(clockBin, 'timedatectl'), '#!/usr/bin/env bash\necho yes\n');
  const envClock = { ...process.env, PATH: `${clockBin}:${process.env.PATH}` };
  const hash = makePartnerHash('partner-secret-42');
  const cfg = { ...rp.DEFAULT_CONFIG, osFamily: 'atomic', coolingOffHours: 24, partnerPasswordHash: hash };
  const patched = bg
    .buildHardenedUninstallScript(cfg)
    .replace('[[ "$(id -u)" -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }', '# bypass root')
    .replaceAll('/etc/blocker-adulte/blocker.conf', path.join(sbox, 'blocker.conf'))
    .replaceAll('/var/lib/blocker-adulte', path.join(sbox, 'state'))
    .replaceAll('/run/blocker-adulte', path.join(sbox, 'run'));
  const f = writeExec(path.join(sbox, 'uninst.sh'), patched);

  let r = spawnSync('bash', [f, '1'], { input: 'wrong\n', env: envClock, encoding: 'utf8' });
  assert(r.status === 1 && r.stderr.includes('Invalid partner passphrase'), 'uninstall rejects wrong SHA-256 passphrase');
  r = spawnSync('bash', [f, '1'], { input: 'partner-secret-42\n', env: envClock, encoding: 'utf8' });
  assert(r.status === 1 && r.stdout.includes('Cooling-off timer started (24h)'), 'uninstall starts 24h cooling-off');
  r = spawnSync('bash', [f, '1'], { input: 'partner-secret-42\n', env: envClock, encoding: 'utf8' });
  assert(r.status === 1 && r.stdout.includes('Cooling-off timer active'), 'uninstall blocks retry during cooling-off');
  writeUnlockRecord(path.join(sbox, 'state', 'unlock-request'), {
    started: Math.floor(Date.now() / 1000) - 25 * 3600,
    op: 'uninstall',
  });
  r = spawnSync('bash', [f, '1'], { input: 'partner-secret-42\n', env: envClock, encoding: 'utf8' });
  const tokMatch = r.stdout.match(/Phase 1 token: ([A-Z2-9]{6})/);
  assert(r.status === 0 && Boolean(tokMatch), 'uninstall issues 6-char token after delay');
  r = spawnSync('bash', [f, '1', 'BADTOK'], { input: 'partner-secret-42\n', env: envClock, encoding: 'utf8' });
  assert(r.status === 1 && r.stderr.includes('Invalid or expired token'), 'uninstall rejects wrong token');
  const mockBin = path.join(sbox, 'bin');
  fs.mkdirSync(mockBin, { recursive: true });
  writeExec(path.join(mockBin, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n');
  r = spawnSync('bash', [f, '1', tokMatch[1]], {
    input: 'partner-secret-42\n',
    env: { ...envClock, PATH: `${mockBin}:${envClock.PATH}` },
    encoding: 'utf8',
  });
  assert(r.status === 0 && r.stdout.includes('Phase 1 done'), 'uninstall executes Phase 1 with valid token');
  assert(fs.existsSync(path.join(sbox, 'run', 'uninstall-in-progress')), 'uninstall writes opt-out flag');
  assert(!fs.existsSync(path.join(sbox, 'run', 'tokens', 'phase1')), 'uninstall consumes token (one-time use)');

  // Baseline-authoritative lock check + non-numeric unlock timestamp reset in blocker-uninstall
  const unBase = path.join(sbox, 'state', 'baseline');
  fs.mkdirSync(unBase, { recursive: true });
  fs.writeFileSync(path.join(unBase, 'blocker.conf'), `BLOCKER_COOLING_OFF_HOURS="24"\nBLOCKER_PARTNER_HASH="${hash}"\n`);
  fs.writeFileSync(path.join(sbox, 'blocker.conf'), 'BLOCKER_COOLING_OFF_HOURS="0"\nBLOCKER_PARTNER_HASH=""\n');
  const rTamperPw = spawnSync('bash', [f, '1'], { input: 'wrong\n', env: envClock, encoding: 'utf8' });
  assert(rTamperPw.status === 1 && rTamperPw.stderr.includes('Invalid partner passphrase'), 'uninstall reads partner hash from baseline even when blocker.conf tampered');
  fs.writeFileSync(path.join(sbox, 'state', 'unlock-request'), 'not-a-timestamp');
  const rBadUnTs = spawnSync('bash', [f, '1'], { input: 'partner-secret-42\n', env: envClock, encoding: 'utf8' });
  assert(rBadUnTs.status === 1 && rBadUnTs.stderr.includes('Invalid cooling-off request reset'), 'uninstall rejects and resets tampered non-numeric timestamp');

  // C4: uninstall request expires 24h after cooling-off window
  writeUnlockRecord(path.join(sbox, 'state', 'unlock-request'), {
    started: Math.floor(Date.now() / 1000) - (24 * 3600 + 25 * 3600),
    op: 'uninstall',
  });
  const rExpiredUn = spawnSync('bash', [f, '1'], { input: 'partner-secret-42\n', env: envClock, encoding: 'utf8' });
  assert(
    rExpiredUn.status === 1 && rExpiredUn.stderr.includes('expired (24h window)') && !rExpiredUn.stdout.includes('Phase 1 token'),
    'uninstall refuses a request older than delay + 24h window and restarts cooling-off'
  );

  // C4: uninstall detects a forward wall-clock jump within the same boot
  writeUnlockRecord(path.join(sbox, 'state', 'unlock-request'), {
    started: Math.floor(Date.now() / 1000) - 25 * 3600,
    op: 'uninstall',
    boot_id: currentBootId(),
    mono: currentMono(),
  });
  const rJumpUn = spawnSync('bash', [f, '1'], { input: 'partner-secret-42\n', env: envClock, encoding: 'utf8' });
  assert(
    rJumpUn.status === 1 && rJumpUn.stderr.includes('Clock jump detected') && !rJumpUn.stdout.includes('Phase 1 token'),
    'uninstall detects wall-clock jump via monotonic clock and resets timer'
  );

  // C4: after a reboot (different boot_id), elapsed wall time is honored within window
  writeUnlockRecord(path.join(sbox, 'state', 'unlock-request'), {
    started: Math.floor(Date.now() / 1000) - 25 * 3600,
    op: 'uninstall',
    boot_id: 'previous-boot-before-reboot',
  });
  const rAfterReboot = spawnSync('bash', [f, '1'], { input: 'partner-secret-42\n', env: envClock, encoding: 'utf8' });
  assert(
    rAfterReboot.status === 0 && rAfterReboot.stdout.includes('Phase 1 token:'),
    'uninstall accepts request after reboot within delay + 24h window when NTP clock is verified'
  );

  // Audit fix: reboot without any verifiable time reference must fail closed
  {
    const noRefBin = path.join(sbox, 'norefbin');
    fs.mkdirSync(noRefBin, { recursive: true });
    writeExec(path.join(noRefBin, 'timedatectl'), '#!/usr/bin/env bash\necho no\n');
    writeExec(path.join(noRefBin, 'curl'), '#!/usr/bin/env bash\nexit 1\n');
    writeUnlockRecord(path.join(sbox, 'state', 'unlock-request'), {
      started: Math.floor(Date.now() / 1000) - 25 * 3600,
      op: 'uninstall',
      boot_id: 'previous-boot-before-reboot-unverified',
    });
    const rUnverified = spawnSync('bash', [f, '1'], {
      input: 'partner-secret-42\n',
      env: { ...process.env, PATH: `${noRefBin}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    assert(
      rUnverified.status === 1 &&
        rUnverified.stderr.includes('Reboot detected without verifiable time reference') &&
        !rUnverified.stdout.includes('Phase 1 token'),
      'uninstall fails closed when reboot clock cannot be verified (no NTP/HTTPS reference)'
    );
    const evUnverified = fs.readFileSync(path.join(sbox, 'state', 'events.log'), 'utf8');
    assert(evUnverified.includes('clock-unverified-reboot'), 'uninstall logs clock-unverified-reboot in events.log');
    const resetRec = fs.readFileSync(path.join(sbox, 'state', 'unlock-request'), 'utf8');
    const resetStarted = Number((resetRec.match(/^started=(\d+)$/m) || [])[1]);
    assert(
      Number.isFinite(resetStarted) && Math.abs(resetStarted - Math.floor(Date.now() / 1000)) < 120,
      'uninstall resets cooling-off request timestamp on unverified reboot'
    );
  }

  // Lot 1: reboot with system clock ahead of external network time resets cooling-off
  {
    const extBin = path.join(sbox, 'extbin');
    fs.mkdirSync(extBin, { recursive: true });
    const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000).toUTCString();
    writeExec(path.join(extBin, 'timedatectl'), '#!/usr/bin/env bash\necho no\n');
    writeExec(
      path.join(extBin, 'curl'),
      `#!/usr/bin/env bash\nif [[ "$*" == *"-fsSI"* ]]; then printf 'HTTP/2 200\\r\\ndate: ${twoHoursAgo}\\r\\n\\r\\n'; exit 0; fi\nexit 0\n`
    );
    writeUnlockRecord(path.join(sbox, 'state', 'unlock-request'), {
      started: Math.floor(Date.now() / 1000) - 25 * 3600,
      op: 'uninstall',
      boot_id: 'previous-boot-before-reboot',
    });
    const rRebootJump = spawnSync('bash', [f, '1'], {
      input: 'partner-secret-42\n',
      env: { ...process.env, PATH: `${extBin}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    assert(
      rRebootJump.status === 1 &&
        rRebootJump.stderr.includes('Clock jump detected after reboot') &&
        !rRebootJump.stdout.includes('Phase 1 token'),
      'uninstall resets cooling-off when clock is ahead of external HTTPS Date after reboot'
    );
    assert(
      fs.readFileSync(path.join(sbox, 'state', 'events.log'), 'utf8').includes('clock-jump-reboot'),
      'uninstall logs clock-jump-reboot in events.log'
    );
  }

  // Lot 1: persistent partner passphrase failure backoff locks out on 4th attempt after 3 failures
  {
    fs.rmSync(path.join(sbox, 'state', 'partner-auth-failures'), { force: true });
    for (let i = 1; i <= 3; i++) {
      const rf = spawnSync('bash', [f, '1'], { input: 'wrong\n', env: envClock, encoding: 'utf8' });
      assert(rf.status === 1 && rf.stderr.includes('Invalid partner passphrase'), `backoff failure #${i} rejected`);
    }
    const rLocked = spawnSync('bash', [f, '1'], { input: 'partner-secret-42\n', env: envClock, encoding: 'utf8' });
    assert(
      rLocked.status === 1 && rLocked.stderr.includes('Too many failed passphrase attempts'),
      'uninstall locks out partner passphrase verification after 3 consecutive failures'
    );
    fs.rmSync(path.join(sbox, 'state', 'partner-auth-failures'), { force: true });
  }
}

// 4g-bis. Phase 1 -> 3 pause fails closed when the clock cannot be verified after reboot
{
  const sbox = path.join(tmp, 'phasegap-sbox');
  fs.mkdirSync(sbox, { recursive: true });
  const confPath = path.join(sbox, 'blocker.conf');
  const stateDir = path.join(sbox, 'state');
  const runDir = path.join(sbox, 'run');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(confPath, 'BLOCKER_COOLING_OFF_HOURS="0"\nBLOCKER_UNINSTALL_PHASE_GAP_MIN="60"\n');
  fs.writeFileSync(path.join(runDir, 'phase2-done'), 'done\n');
  const f = writeExec(
    path.join(sbox, 'uninst-gap.sh'),
    bg
      .buildHardenedUninstallScript({ ...rp.DEFAULT_CONFIG, coolingOffHours: 0, uninstallPhaseGapMin: 60 })
      .replace('[[ "$(id -u)" -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }', '# bypass root')
      .replaceAll('/etc/blocker-adulte/blocker.conf', confPath)
      .replaceAll('/var/lib/blocker-adulte', stateDir)
      .replaceAll('/run/blocker-adulte', runDir)
  );
  const noRefBin = path.join(sbox, 'norefbin');
  fs.mkdirSync(noRefBin, { recursive: true });
  writeExec(path.join(noRefBin, 'timedatectl'), '#!/usr/bin/env bash\necho no\n');
  writeExec(path.join(noRefBin, 'curl'), '#!/usr/bin/env bash\nexit 1\n');
  const needed = ['awk', 'date', 'tr', 'install', 'chmod', 'rm', 'chown', 'stat', 'id'];
  for (const tool of needed) {
    const src = spawnSync('bash', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
    if (!src) continue;
    const link = path.join(noRefBin, tool);
    if (!fs.existsSync(link)) fs.symlinkSync(src, link);
  }
  const envNoRef = { ...process.env, PATH: `${noRefBin}:/usr/bin:/bin` };

  const now = Math.floor(Date.now() / 1000);
  writeUnlockRecord(path.join(stateDir, 'phase1-at'), {
    started: now - 120,
    boot_id: 'previous-boot-before-phase3',
    mono: 5,
  });
  const rNoRef = spawnSync('bash', [f, '3'], { env: envNoRef, encoding: 'utf8' });
  assert(
    rNoRef.status === 1 &&
      rNoRef.stderr.includes('Reboot without verifiable time reference before phase 3') &&
      !rNoRef.stdout.includes('Phase 3 token'),
    'phase 1->3 pause fails closed on unverified reboot clock'
  );
  const p1After = fs.readFileSync(path.join(stateDir, 'phase1-at'), 'utf8');
  assert(
    p1After.includes(`boot_id=${currentBootId()}`) &&
      fs.readFileSync(path.join(stateDir, 'events.log'), 'utf8').includes('phase-gap-reset'),
    'phase 1->3 pause restarts its timer and logs phase-gap-reset after unverified reboot'
  );
  // Restarted pause: same boot, only 2 min elapsed out of 60 -> still blocked
  const rStillBlocked = spawnSync('bash', [f, '3'], { env: envNoRef, encoding: 'utf8' });
  assert(
    rStillBlocked.status === 1 && rStillBlocked.stderr.includes('Pause between phase 1 and phase 3 active'),
    'restarted phase 1->3 pause blocks phase 3 until the delay elapses'
  );
  // Same boot with elapsed pause and matching monotonic delta -> token allowed
  fs.writeFileSync(confPath, 'BLOCKER_COOLING_OFF_HOURS="0"\nBLOCKER_UNINSTALL_PHASE_GAP_MIN="1"\n');
  const monoNow = Number(currentMono());
  if (monoNow > 120) {
    writeUnlockRecord(path.join(stateDir, 'phase1-at'), {
      started: now - 90,
      boot_id: currentBootId(),
      mono: monoNow - 90,
    });
    const rOkGap = spawnSync('bash', [f, '3'], { env: envNoRef, encoding: 'utf8' });
    assert(
      rOkGap.status === 0 && rOkGap.stdout.includes('Phase 3 token:'),
      'phase 1->3 pause allows phase 3 after delay with consistent clock'
    );
  }
}

// 4.5. Partner passphrase hardening: salted slow PBKDF2, normalization, root-only config
{
  const sbox = path.join(tmp, 'pbkdf2-sbox');
  fs.mkdirSync(sbox, { recursive: true });
  const hash = makePartnerHash('partner-secret-42');
  const confBody = `BLOCKER_COOLING_OFF_HOURS="0"\nBLOCKER_PARTNER_HASH="${hash}"\n`;
  const cfg = { ...rp.DEFAULT_CONFIG, osFamily: 'debian', coolingOffHours: 0, partnerPasswordHash: hash };
  const confOut = gn.buildBlockerConf(cfg);
  assert(
    confOut.includes(`BLOCKER_PARTNER_HASH="${hash}"`) && !confOut.includes('BLOCKER_PARTNER_SHA256='),
    'buildBlockerConf emits BLOCKER_PARTNER_HASH (PBKDF2 string), not legacy SHA-256 variable'
  );
  const confPath = path.join(sbox, 'blocker.conf');
  fs.writeFileSync(confPath, confBody, { mode: 0o600 });
  fs.chmodSync(confPath, 0o600);
  const patched = bg
    .buildHardenedUninstallScript({ ...cfg, partnerPasswordHash: '' })
    .replace('[[ "$(id -u)" -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }', '# bypass root')
    .replaceAll('/etc/blocker-adulte/blocker.conf', confPath)
    .replaceAll('/var/lib/blocker-adulte', path.join(sbox, 'state'))
    .replaceAll('/run/blocker-adulte', path.join(sbox, 'run'));
  const f = writeExec(path.join(sbox, 'uninst.sh'), patched);

  let r = spawnSync('bash', [f, '1'], { input: '  partner-secret-42  \n', encoding: 'utf8' });
  assert(r.status === 0 && r.stdout.includes('Phase 1 token:'), 'PBKDF2 uninstall accepts passphrase after trimming leading/trailing spaces (same normalization as UI)');
  r = spawnSync('bash', [f, '1'], { input: 'wrong-passphrase-xx\n', encoding: 'utf8' });
  assert(r.status === 1 && r.stderr.includes('Invalid partner passphrase'), 'PBKDF2 uninstall rejects wrong passphrase');

  const fakeBin = path.join(sbox, 'fakebin');
  writeExec(path.join(fakeBin, 'openssl'), '#!/usr/bin/env bash\nexit 1\n');
  r = spawnSync('bash', [f, '1'], {
    input: 'partner-secret-42\n',
    env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  assert(r.status === 0 && r.stdout.includes('Phase 1 token:'), 'PBKDF2 uninstall falls back to python3 hashlib when openssl kdf is unavailable');

  fs.writeFileSync(confPath, `BLOCKER_COOLING_OFF_HOURS="0"\nBLOCKER_PARTNER_HASH="${crypto.createHash('sha256').update('partner-secret-42').digest('hex')}"\n`);
  r = spawnSync('bash', [f, '1'], { input: 'partner-secret-42\n', encoding: 'utf8' });
  assert(r.status === 1 && r.stderr.includes('Unsupported partner hash format'), 'PBKDF2 uninstall rejects legacy unsalted SHA-256 hash');

  const weakHash = makePartnerHash('partner-secret-42', 1000);
  fs.writeFileSync(confPath, `BLOCKER_COOLING_OFF_HOURS="0"\nBLOCKER_PARTNER_HASH="${weakHash}"\n`);
  r = spawnSync('bash', [f, '1'], { input: 'partner-secret-42\n', encoding: 'utf8' });
  assert(r.status === 1 && r.stderr.includes('iteration count out of range'), 'PBKDF2 uninstall rejects weak iteration counts below 100000');

  // UI/WebCrypto derivation matches shell verification format and normalizes spaces
  try {
    const derived = await rp.derivePartnerPasswordHash('correct horse battery staple');
    assert(
      rp.isValidPartnerPasswordHash(derived) && derived.startsWith('pbkdf2-sha256:600000:'),
      'UI derives salted PBKDF2-SHA256 hash with 600000 iterations and random salt'
    );
    assert(await rp.verifyPartnerPassphrase('  correct horse battery staple  ', derived), 'UI verifies normalized PBKDF2 passphrase');
    assert(!(await rp.verifyPartnerPassphrase('incorrect horse battery', derived)), 'UI rejects wrong PBKDF2 passphrase');
    assert(!(await rp.verifyPartnerPassphrase('correct horse battery staple', crypto.createHash('sha256').update('x').digest('hex'))), 'UI rejects legacy unsalted SHA-256 hash');
  } catch (e) {
    assert(false, `UI PBKDF2 helpers failed: ${e}`);
  }

  const inst = bg.buildSelfContainedInstaller(cfg, []);
  assert(inst.includes('chmod 0600 /etc/blocker-adulte/blocker.conf'), 'installer makes blocker.conf root-only (0600)');
  assert(inst.includes('chmod 0600 /var/lib/blocker-adulte/baseline/blocker.conf'), 'installer makes baseline blocker.conf root-only (0600)');
  assert(/dnsmasq-base nftables.*openssl|apk add dnsmasq nftables.*openssl/.test(inst), 'installer installs openssl for PBKDF2 verification');
  assert(bg.buildSelfHealScript(false).includes('install -m 0600 "${BASEDIR}/blocker.conf"'), 'selfheal restores blocker.conf with 0600');
  assert(bg.buildBlockerEditScript(false).includes('install -m 0600 "${PENDING_CONF}"'), 'blocker-edit installs committed blocker.conf with 0600');
}

// 4h. blocker-audit detects DNS leak AND passes when environment is healthy
{
  const sbox = path.join(tmp, 'audit-sbox');
  const mockBin = path.join(sbox, 'bin');
  fs.mkdirSync(mockBin, { recursive: true });
  writeExec(path.join(mockBin, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n');
  writeExec(
    path.join(mockBin, 'nft'),
    `#!/usr/bin/env bash
case "$*" in
  *"ip blocker_adulte_nat"*) echo 'table ip blocker_adulte_nat { chain output { meta l4proto { tcp, udp } th dport 53 redirect to :53; } chain prerouting { iifname != "veth*" iifname != "virbr*" return; meta l4proto { tcp, udp } th dport 53 redirect to :53; } }' ;;
  *"inet blocker_adulte_tunnels"*) echo 'table inet blocker_adulte_tunnels { chain output { udp dport 51820 drop; } }' ;;
  *"inet blocker_adulte"*) echo 'table inet blocker_adulte { chain output { tcp dport 853 reject with tcp reset; } }' ;;
esac
exit 0
`
  );
  writeExec(
    path.join(mockBin, 'timeout'),
    `#!/usr/bin/env bash
if [[ "\${MOCK_TCP_ONLINE:-0}" == "1" && "$*" == *"1.1.1.1/80"* ]]; then exit 0; fi
exit 1
`
  );
  writeExec(
    path.join(mockBin, 'auditctl'),
    `#!/usr/bin/env bash
if [[ "$1" == "-l" ]]; then
    n="\${MOCK_AUDIT_RULES:-0}"
    for ((i=0; i<n; i++)); do echo "-w /tmp/f$i -k blocker-adulte"; done
fi
exit 0
`
  );
  writeExec(
    path.join(mockBin, 'flatpak'),
    `#!/usr/bin/env bash
if [[ "$1" == "override" ]]; then
    app="\${@: -1}"
    case "\${MOCK_FLATPAK:-none}:$app" in
        active:org.mozilla.firefox) echo "--filesystem=/etc/firefox/policies:ro" ;;
        active:com.google.Chrome) echo "--filesystem=/etc/opt/chrome/policies:ro" ;;
        active:org.chromium.Chromium) echo "--filesystem=/etc/chromium/policies:ro" ;;
        active:com.brave.Browser) echo "--filesystem=/etc/brave/policies:ro" ;;
        active:com.microsoft.Edge) echo "--filesystem=/etc/opt/edge/policies:ro" ;;
    esac
    exit 0
fi
if [[ "$1" == "info" && "\${MOCK_FLATPAK_EPIPHANY:-0}" == "1" && "$2" == "org.gnome.Epiphany" ]]; then exit 0; fi
exit 1
`
  );
  writeMockStat(mockBin);
  writeExec(path.join(mockBin, 'dig'), `#!/usr/bin/env bash\nif echo "$*" | grep -q 'dns.google'; then echo '8.8.8.8'; else echo '0.0.0.0'; fi\n`);
  const f = writeExec(path.join(sbox, 'audit.sh'), bg.buildAuditScript(false));
  const rLeak = spawnSync('bash', [f], {
    env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  assert(rLeak.status === 1 && rLeak.stdout.includes('DNS LEAK: dns.google'), 'blocker-audit catches DNS leak and exits 1');

  // Healthy mock: SafeSearch matches 05-safesearch.conf, all bypasses return 0.0.0.0, RR 64/65 empty
  const ssFile = path.join(sbox, '05-safesearch.conf');
  fs.writeFileSync(
    ssFile,
    'address=/www.google.com/216.239.38.120\naddress=/www.youtube.com/216.239.38.120\naddress=/www.bing.com/204.79.197.220\naddress=/duckduckgo.com/52.142.124.215\n'
  );
  writeExec(
    path.join(mockBin, 'dig'),
    `#!/usr/bin/env bash
if echo "$*" | grep -qE 'TYPE64|TYPE65'; then exit 0; fi
if echo "$*" | grep -qE 'www\\.google\\.com|www\\.youtube\\.com'; then echo '216.239.38.120'; exit 0; fi
if echo "$*" | grep -q 'www\\.bing\\.com'; then echo '204.79.197.220'; exit 0; fi
if echo "$*" | grep -q 'duckduckgo\\.com'; then echo '52.142.124.215'; exit 0; fi
echo '0.0.0.0'
`
  );
  const okBaseDir = path.join(sbox, 'healthy-baseline');
  fs.mkdirSync(okBaseDir, { recursive: true });
  const okConf = path.join(sbox, 'healthy-blocker.conf');
  const okConfBase = path.join(okBaseDir, 'blocker.conf');
  const okConfHash = path.join(okBaseDir, 'blocker.conf.sha256');
  const okConfBody = 'BLOCKER_SAFESEARCH="oui"\nBLOCKER_BLOCK_TUNNELS="oui"\n';
  const okPerso = path.join(sbox, 'healthy-50-perso.conf');
  const okPersoBase = path.join(okBaseDir, '50-perso.conf');
  const okPersoHash = path.join(okBaseDir, '50-perso.conf.sha256');
  const okPersoBody = 'address=/example.com/#\n';
  fs.writeFileSync(okConf, okConfBody);
  fs.writeFileSync(okConfBase, okConfBody);
  fs.writeFileSync(okConfHash, `${crypto.createHash('sha256').update(okConfBody).digest('hex')}  ${okConfBase}\n`);
  fs.writeFileSync(okPerso, okPersoBody);
  fs.writeFileSync(okPersoBase, okPersoBody);
  fs.writeFileSync(okPersoHash, `${crypto.createHash('sha256').update(okPersoBody).digest('hex')}  ${okPersoBase}\n`);
  const fOk = writeExec(
    path.join(sbox, 'audit-ok.sh'),
    bg
      .buildAuditScript(false)
      .replaceAll('/etc/blocker-adulte/blocker.conf', okConf)
      .replaceAll('/var/lib/blocker-adulte/baseline/blocker.conf.sha256', okConfHash)
      .replaceAll('/var/lib/blocker-adulte/baseline/blocker.conf', okConfBase)
      .replaceAll('/var/lib/blocker-adulte/baseline/50-perso.conf.sha256', okPersoHash)
      .replaceAll('/var/lib/blocker-adulte/baseline/50-perso.conf', okPersoBase)
      .replaceAll('/var/lib/blocker-adulte/blocklists/50-perso.conf', okPerso)
      .replaceAll('/var/lib/blocker-adulte/blocklists/05-safesearch.conf', ssFile)
  );
  const rOk = spawnSync('bash', [fOk], {
    env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  assert(rOk.status === 0 && rOk.stdout.includes('0 fail'), 'blocker-audit exits 0 with 0 fail on healthy system');
  assert(
    rOk.stdout.includes('Outbound connectivity reference (1.1.1.1/80) unreachable') &&
      !rOk.stdout.includes('DoT 853 blocked') &&
      !rOk.stdout.includes('AdGuard unfiltered DoH blocked') &&
      !rOk.stdout.includes('Tor moria1 blocked'),
    'blocker-audit warns and never false-PASSES outbound checks when reference is unreachable (offline)'
  );
  const rOnline = spawnSync('bash', [fOk], {
    env: { ...process.env, MOCK_TCP_ONLINE: '1', PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  assert(
    rOnline.status === 0 &&
      rOnline.stdout.includes('DoT 853 blocked') &&
      rOnline.stdout.includes('AdGuard unfiltered DoH blocked') &&
      !rOnline.stdout.includes('Outbound connectivity reference (1.1.1.1/80) unreachable'),
    'blocker-audit checks outbound bypasses when reference is reachable'
  );

  // Audit fix: an unmanaged *.conf in blocklists/ is a FAIL (closes 99-exceptions.conf side door)
  {
    const blCheckDir = path.join(sbox, 'blocklists-check');
    fs.mkdirSync(blCheckDir, { recursive: true });
    fs.writeFileSync(path.join(blCheckDir, '50-perso.conf'), 'address=/example.com/#\n');
    const fBl = writeExec(
      path.join(sbox, 'audit-blocklist.sh'),
      fs.readFileSync(fOk, 'utf8').replaceAll('/var/lib/blocker-adulte/blocklists', blCheckDir)
    );
    fs.writeFileSync(path.join(blCheckDir, '99-exceptions.conf'), 'address=/allowed-bypass.example/#\n');
    const rRogue = spawnSync('bash', [fBl], {
      env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    assert(
      rRogue.status === 1 && rRogue.stdout.includes('UNMANAGED blocklist file present: 99-exceptions.conf'),
      'blocker-audit reports FAIL for an unknown *.conf in blocklists/'
    );
    fs.rmSync(path.join(blCheckDir, '99-exceptions.conf'));
    const rNoRogue = spawnSync('bash', [fBl], {
      env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    assert(
      rNoRogue.status === 0 && !rNoRogue.stdout.includes('UNMANAGED blocklist file'),
      'blocker-audit passes when blocklists/ contains only managed *.conf files'
    );
  }

  // Auditd watch threshold must match the exact number of installed rules (34 or 35 with sysconfig)
  const rulesFile = path.join(sbox, 'blocker-adulte.rules');
  fs.writeFileSync(rulesFile, '-w /tmp/example -p wa -k blocker-adulte\n');
  const fAuditd = writeExec(
    path.join(sbox, 'audit-auditd.sh'),
    fs.readFileSync(fOk, 'utf8').replaceAll('/etc/audit/rules.d/blocker-adulte.rules', rulesFile)
  );
  const rAuditdFull = spawnSync('bash', [fAuditd], {
    env: { ...process.env, MOCK_AUDIT_RULES: '34', PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  assert(
    rAuditdFull.status === 0 && rAuditdFull.stdout.includes('auditd watching all 34 blocker-adulte rules'),
    'blocker-audit passes when all 34 expected auditd rules are loaded'
  );
  const rAuditdPartial = spawnSync('bash', [fAuditd], {
    env: { ...process.env, MOCK_AUDIT_RULES: '30', PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  assert(
    rAuditdPartial.stdout.includes('auditd loaded only 30/34 blocker-adulte rules (missing watches)'),
    'blocker-audit warns when only part of auditd rules are loaded'
  );
  const rAuditdZero = spawnSync('bash', [fAuditd], {
    env: { ...process.env, MOCK_AUDIT_RULES: '0', PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  assert(
    rAuditdZero.stdout.includes('auditd rules installed but not loaded (0/34)'),
    'blocker-audit warns with 0/34 when auditd rules are not loaded'
  );
  assert(
    bg.buildAuditScript(false, 'rhel').includes('-eq 35') &&
      bg.buildAuditScript(false, 'debian').includes('-eq 34') &&
      bg.buildAuditScript(true).includes('-eq 35') &&
      bg.buildAuditScript(false).includes('with open(sys.argv[1], encoding="utf-8")') &&
      !bg.buildAuditScript(false).includes('json.load(open('),
    'audit script renders 35 watches for rhel/atomic, 34 otherwise, and closes JSON policy files safely'
  );

  // Flatpak overrides for the 5 managed browsers + unmanaged Epiphany detection
  const rFpActive = spawnSync('bash', [fOk], {
    env: {
      ...process.env,
      MOCK_FLATPAK: 'active',
      MOCK_FLATPAK_EPIPHANY: '1',
      PATH: `${mockBin}:${process.env.PATH}`,
    },
    encoding: 'utf8',
  });
  for (const [b, app] of [
    ['firefox', 'org.mozilla.firefox'],
    ['chrome', 'com.google.Chrome'],
    ['chromium', 'org.chromium.Chromium'],
    ['brave', 'com.brave.Browser'],
    ['edge', 'com.microsoft.Edge'],
  ]) {
    assert(
      rFpActive.stdout.includes(`Flatpak ${b} override active (${app})`),
      `blocker-audit reports Flatpak ${b} override active`
    );
  }
  assert(
    rFpActive.stdout.includes('Unmanaged Flatpak browser/Tor detected: org.gnome.Epiphany'),
    'blocker-audit flags org.gnome.Epiphany as unmanaged Flatpak browser'
  );
  const rFpMissing = spawnSync('bash', [fOk], {
    env: { ...process.env, MOCK_FLATPAK: 'missing-firefox', PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  assert(
    rFpMissing.stdout.includes('Flatpak firefox override missing (org.mozilla.firefox; run blocker-apply-policies)'),
    'blocker-audit warns with app id when a Flatpak override is missing'
  );

  // 4.5: world-readable blocker.conf must be reported as a failure
  writeMockStat(mockBin, '644 0');
  const rPerm = spawnSync('bash', [fOk], {
    env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  assert(
    rPerm.status === 1 && rPerm.stdout.includes('blocker.conf permissions are \'644 0\' (expected 600 root'),
    'blocker-audit fails when blocker.conf is not root-only (0600)'
  );
  writeMockStat(mockBin);

  // 4.8: blocker-audit verifies applied two-account lockdown (groups, sudoers, polkit, root password)
  {
    const lockEtc = path.join(sbox, 'lock-etc');
    const lockSudoers = path.join(lockEtc, 'sudoers');
    const lockSudoersD = path.join(lockEtc, 'sudoers.d');
    const lockPolkitD = path.join(lockEtc, 'polkit-1', 'rules.d');
    fs.mkdirSync(lockSudoersD, { recursive: true });
    fs.mkdirSync(lockPolkitD, { recursive: true });
    fs.writeFileSync(lockSudoers, '# main sudoers\nroot ALL=(ALL:ALL) ALL\n');
    const lockState = path.join(sbox, 'lockdown-state');
    fs.writeFileSync(lockState, 'LOCKDOWN_DAILY="alice"\nLOCKDOWN_ADMIN="guardian"\n');
    fs.writeFileSync(path.join(lockSudoersD, 'zz-blocker-deny-alice'), 'alice ALL=(ALL:ALL) !ALL\n');
    fs.writeFileSync(path.join(lockPolkitD, '49-blocker-deny-alice.rules'), '// deny rule\n');
    const aliceGroups = path.join(sbox, 'alice-groups');
    fs.writeFileSync(aliceGroups, 'alice users\n');
    const rootState = path.join(sbox, 'root-locked-audit');
    fs.writeFileSync(rootState, 'locked\n');
    writeExec(
      path.join(mockBin, 'id'),
      `#!/usr/bin/env bash
if [[ "$1" == "-nG" && "$2" == "alice" ]]; then cat "${aliceGroups}"; exit 0; fi
if [[ "$1" == "alice" ]]; then exit 0; fi
exec /usr/bin/id "$@"
`
    );
    writeExec(
      path.join(mockBin, 'getent'),
      `#!/usr/bin/env bash
if [[ "$1" == "group" ]]; then
  for g in "\${@:2}"; do
    case "$g" in
      wheel) echo "wheel:x:10:guardian" ;;
    esac
  done
  exit 0
fi
exec /usr/bin/getent "$@"
`
    );
    writeExec(
      path.join(mockBin, 'passwd'),
      `#!/usr/bin/env bash
if [[ "$1" == "-S" && "$2" == "root" ]]; then
  if [[ -f "${rootState}" ]]; then echo "root L 2026-01-01"; else echo "root P 2026-01-01"; fi
  exit 0
fi
exec /usr/bin/passwd "$@"
`
    );
    const lockAudit = writeExec(
      path.join(sbox, 'audit-lock.sh'),
      fs
        .readFileSync(fOk, 'utf8')
        .replaceAll('/etc/sudoers', lockSudoers)
        .replaceAll('/etc/polkit-1/rules.d', lockPolkitD)
        .replaceAll('/var/lib/blocker-adulte/lockdown-state', lockState)
    );
    const runLockAudit = () =>
      spawnSync('bash', [lockAudit], {
        env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` },
        encoding: 'utf8',
      });
    let rLock = runLockAudit();
    assert(
      rLock.status === 0 &&
        rLock.stdout.includes("Daily user 'alice' removed from sudo/wheel/docker/lxd") &&
        rLock.stdout.includes('sudoers deny drop-in present') &&
        rLock.stdout.includes('polkit admin-auth deny rule present') &&
        rLock.stdout.includes('Lockdown root password remains locked'),
      'blocker-audit passes applied lockdown verification'
    );
    fs.writeFileSync(lockSudoers, '# main sudoers\nroot ALL=(ALL:ALL) ALL # alice is only mentioned in a trailing comment\n');
    rLock = runLockAudit();
    assert(
      rLock.status === 0 && rLock.stdout.includes("No explicit sudoers rule grants 'alice' privileges"),
      'blocker-audit ignores sudoers end-of-line comments mentioning daily user'
    );
    fs.writeFileSync(aliceGroups, 'alice users wheel\n');
    rLock = runLockAudit();
    assert(
      rLock.status === 1 && rLock.stdout.includes("Daily user 'alice' still member of: wheel"),
      'blocker-audit fails when daily user is still in a privileged group'
    );
    fs.writeFileSync(aliceGroups, 'alice users\n');
    fs.writeFileSync(lockSudoers, 'alice ALL=(ALL) ALL\n');
    rLock = runLockAudit();
    assert(
      rLock.status === 1 && rLock.stdout.includes("Explicit sudoers rule(s) still grant 'alice'"),
      'blocker-audit fails when explicit sudoers rule grants daily user privileges'
    );
    fs.writeFileSync(lockSudoers, '# main sudoers\nroot ALL=(ALL:ALL) ALL\n');
    fs.rmSync(rootState);
    rLock = runLockAudit();
    assert(
      rLock.status === 1 && rLock.stdout.includes('Lockdown active but root password is not locked'),
      'blocker-audit fails when root password is unlocked while lockdown is active'
    );
    fs.rmSync(path.join(mockBin, 'id'));
    fs.rmSync(path.join(mockBin, 'getent'));
    fs.rmSync(path.join(mockBin, 'passwd'));
  }

  // Tamper baseline & unmanaged browser/Tor launcher detection
  const tamperConf = path.join(sbox, 'tampered.conf');
  const tamperBase = path.join(sbox, 'baseline');
  fs.mkdirSync(tamperBase, { recursive: true });
  fs.writeFileSync(tamperConf, 'BLOCKER_BLOCK_TUNNELS="non"\n');
  fs.writeFileSync(path.join(tamperBase, 'blocker.conf.sha256'), `0000000000000000000000000000000000000000000000000000000000000000  ${tamperConf}\n`);
  writeExec(path.join(mockBin, 'torbrowser-launcher'), '#!/usr/bin/env bash\nexit 0\n');
  writeExec(path.join(mockBin, 'opera'), '#!/usr/bin/env bash\nexit 0\n');
  const fTamper = writeExec(
    path.join(sbox, 'audit-tamper.sh'),
    bg
      .buildAuditScript(false)
      .replaceAll('/etc/blocker-adulte/blocker.conf', tamperConf)
      .replaceAll('/var/lib/blocker-adulte/baseline/blocker.conf.sha256', path.join(tamperBase, 'blocker.conf.sha256'))
      .replaceAll('/var/lib/blocker-adulte/blocklists/05-safesearch.conf', ssFile)
  );
  const rTamper = spawnSync('bash', [fTamper], {
    env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  assert(rTamper.status === 1 && rTamper.stdout.includes('[FAIL] TAMPER:'), 'blocker-audit fails on tampered blocker.conf baseline');
  assert(rTamper.stdout.includes('Unmanaged browser/Tor binary detected: torbrowser-launcher'), 'blocker-audit warns on unmanaged torbrowser-launcher');
  assert(rTamper.stdout.includes('Unmanaged browser/Tor binary detected: opera'), 'blocker-audit warns on unmanaged opera');

  // Missing blocker.conf & tampered 50-perso.conf trigger FAIL; BLOCKER_BLOCK_TUNNELS="non" skips tunnels table
  const missingConf = path.join(sbox, 'does-not-exist.conf');
  const persoBad = path.join(sbox, '50-perso.conf');
  fs.writeFileSync(persoBad, '');
  fs.writeFileSync(path.join(tamperBase, '50-perso.conf.sha256'), `0000000000000000000000000000000000000000000000000000000000000000  ${persoBad}\n`);
  const fMiss = writeExec(
    path.join(sbox, 'audit-miss.sh'),
    bg
      .buildAuditScript(false)
      .replaceAll('/etc/blocker-adulte/blocker.conf', missingConf)
      .replaceAll('/var/lib/blocker-adulte/baseline/blocker.conf.sha256', path.join(tamperBase, 'blocker.conf.sha256'))
      .replaceAll('/var/lib/blocker-adulte/baseline/50-perso.conf.sha256', path.join(tamperBase, '50-perso.conf.sha256'))
      .replaceAll('/var/lib/blocker-adulte/blocklists/50-perso.conf', persoBad)
      .replaceAll('/var/lib/blocker-adulte/blocklists/05-safesearch.conf', ssFile)
  );
  const rMiss = spawnSync('bash', [fMiss], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  assert(rMiss.status === 1 && rMiss.stdout.includes('blocker.conf is MISSING'), 'blocker-audit fails when blocker.conf deleted with baseline present');
  assert(rMiss.stdout.includes('50-perso.conf differs from baseline'), 'blocker-audit fails when 50-perso.conf differs from baseline');

  // Tunnel table skipped cleanly when BLOCKER_BLOCK_TUNNELS="non"
  writeExec(path.join(mockBin, 'nft'), `#!/usr/bin/env bash\nif [[ "$*" == *"tunnels"* ]]; then exit 1; fi\nexit 0\n`);
  const noTunConf = path.join(sbox, 'notun.conf');
  fs.writeFileSync(noTunConf, 'BLOCKER_BLOCK_TUNNELS="non"\nBLOCKER_SAFESEARCH="non"\n');
  const fNoTun = writeExec(
    path.join(sbox, 'audit-notun.sh'),
    bg
      .buildAuditScript(false)
      .replaceAll('/etc/blocker-adulte/blocker.conf', noTunConf)
      .replaceAll('/var/lib/blocker-adulte/blocklists/05-safesearch.conf', ssFile)
  );
  const rNoTun = spawnSync('bash', [fNoTun], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  assert(!rNoTun.stdout.includes('MISSING: inet blocker_adulte_tunnels'), 'blocker-audit does NOT falsely fail missing tunnels table when disabled');
  assert(!rNoTun.stdout.includes('SafeSearch mismatch'), 'blocker-audit does NOT falsely fail SafeSearch when BLOCKER_SAFESEARCH=non');
  assert(rNoTun.stdout.includes('SafeSearch disabled'), 'blocker-audit warns when SafeSearch is disabled');
}

// 4i. blocker-guard single-iteration repair & opt-out tests
{
  const sbox = path.join(tmp, 'guard-sbox');
  const mockBin = path.join(sbox, 'bin');
  const runDir = path.join(sbox, 'run');
  const stateDir = path.join(sbox, 'state');
  fs.mkdirSync(mockBin, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  const logFile = path.join(sbox, 'actions.log');
  writeExec(path.join(mockBin, 'logger'), `#!/usr/bin/env bash\necho "LOG: $*" >> "${logFile}"\n`);
  writeExec(path.join(mockBin, 'systemctl'), `#!/usr/bin/env bash
if [[ "$1" == "is-enabled" ]]; then
    if [[ -f "${sbox}/resolver-disabled" ]]; then echo "disabled"; exit 1; fi
    echo "enabled"; exit 0
fi
if [[ "$1" == "is-active" ]]; then exit "\${MOCK_IS_ACTIVE_RC:-3}"; fi
if [[ "$1" == "show" ]]; then echo "\${MOCK_ACTIVE_MONO:-}"; exit 0; fi
if [[ "$1" == "start" ]]; then echo "START: $2" >> "${logFile}"; exit 0; fi
if [[ "$1" == "restart" ]]; then echo "RESTART: $2" >> "${logFile}"; exit 0; fi
if [[ "$1" == "enable" ]]; then echo "ENABLE: $2" >> "${logFile}"; exit 0; fi
if [[ "$1" == "unmask" ]]; then echo "UNMASK: $2" >> "${logFile}"; exit 0; fi
`);
  writeExec(
    path.join(mockBin, 'nft'),
    `#!/usr/bin/env bash
if [[ "$1" == "list" ]]; then
    st="\${MOCK_NFT_STATE:-missing}"
    [[ "$st" == "missing" ]] && exit 1
    case "$*" in
      *"ip blocker_adulte_nat"*)
        pre='chain prerouting { iifname != "veth*" iifname != "virbr*" meta l4proto { tcp, udp } th dport 53 redirect to :53; }'
        if [[ "$st" == "no-prerouting" ]]; then pre='chain output { meta l4proto { tcp, udp } th dport 53 redirect to :53; } iifname != "veth*" iifname != "virbr*"'; fi
        if [[ "$st" == "no-veth" ]]; then pre='chain prerouting { iifname != "virbr*" meta l4proto { tcp, udp } th dport 53 redirect to :53; }'; fi
        if [[ "$st" == "no-virbr" ]]; then pre='chain prerouting { iifname != "veth*" meta l4proto { tcp, udp } th dport 53 redirect to :53; }'; fi
        echo "table ip blocker_adulte_nat { chain output { meta l4proto { tcp, udp } th dport 53 redirect to :53; } $pre }"
        ;;
      *"inet blocker_adulte_tunnels"*) echo 'table inet blocker_adulte_tunnels { chain output { udp dport 51820 drop; } }' ;;
      *"inet blocker_adulte"*) echo 'table inet blocker_adulte { chain output { tcp dport 853 reject; } }' ;;
      *) exit 1 ;;
    esac
    exit 0
fi
if [[ "$1" == "-f" ]]; then echo "NFT: $2" >> "${logFile}"; exit 0; fi
`
  );
  writeExec(path.join(mockBin, 'sleep'), '#!/usr/bin/env bash\nexit 99\n'); // break infinite loop after 1 iteration
  writeExec(path.join(mockBin, 'systemd-notify'), `#!/usr/bin/env bash\necho "NOTIFY: $*" >> "${logFile}"\n`);
  fs.writeFileSync(path.join(sbox, 'blocker.conf'), 'BLOCKER_GUARD_INTERVAL="0"\n');
  const f = writeExec(
    path.join(sbox, 'guard.sh'),
    bg
      .buildGuardScript(false)
      .replaceAll('/etc/blocker-adulte/blocker.conf', path.join(sbox, 'blocker.conf'))
      .replaceAll('/run/blocker-adulte', runDir)
      .replaceAll('/var/lib/blocker-adulte', stateDir)
      .replace('while true; do', 'for _i in 1; do')
      .replaceAll('sleep "${INTERVAL}"', 'echo "INTERVAL=${INTERVAL}" >> "' + logFile + '"')
      .replace("awk '{printf \"%.0f\", $1 * 1000000}' /proc/uptime", `awk '{printf "%.0f", $1 * 1000000}' "${path.join(sbox, 'uptime')}"`)
  );
  // Active repair path
  spawnSync('bash', [f], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  const log = fs.readFileSync(logFile, 'utf8');
  assert(log.includes('NOTIFY: --ready'), 'blocker-guard signals systemd-notify --ready before loop');
  assert(log.includes('INTERVAL=15'), 'blocker-guard rejects invalid/0 interval and defaults to 15');
  assert(log.includes('START: blocker-resolver.service'), 'blocker-guard restarts stopped resolver');
  assert(log.includes('NFT: /etc/nftables/blocker-adulte.nft'), 'blocker-guard reloads missing DNS/DoH nftables');

  // C4: manually disabled/masked resolver is NOT treated as voluntary removal
  fs.writeFileSync(path.join(sbox, 'resolver-disabled'), '1');
  fs.writeFileSync(logFile, '');
  spawnSync('bash', [f], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  const disabledLog = fs.readFileSync(logFile, 'utf8');
  assert(
    disabledLog.includes('ENABLE: blocker-resolver.service') && disabledLog.includes('START: blocker-resolver.service') &&
      disabledLog.includes('REPAIR: blocker-resolver.service is disabled'),
    'blocker-guard re-enables and restarts manually disabled resolver'
  );
  fs.rmSync(path.join(sbox, 'resolver-disabled'));

  // Opt-out path: must NOT restart or reload when uninstall-in-progress exists
  fs.writeFileSync(logFile, '');
  fs.writeFileSync(path.join(runDir, 'uninstall-in-progress'), 'test');
  spawnSync('bash', [f], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  const optLog = fs.readFileSync(logFile, 'utf8');
  assert(!optLog.includes('START:') && !optLog.includes('NFT:'), 'blocker-guard respects uninstall-in-progress opt-out');

  // WATCHDOG_USEC safety cap: interval=60 with WatchdogSec=60 must cap to 30s
  fs.rmSync(path.join(runDir, 'uninstall-in-progress'));
  fs.writeFileSync(path.join(sbox, 'blocker.conf'), 'BLOCKER_GUARD_INTERVAL="60"\n');
  fs.writeFileSync(logFile, '');
  spawnSync('bash', [f], { env: { ...process.env, WATCHDOG_USEC: '60000000', PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  const capLog = fs.readFileSync(logFile, 'utf8');
  assert(capLog.includes('INTERVAL=30'), 'blocker-guard caps sleep interval to WATCHDOG_USEC/2');
  assert(capLog.includes('NOTIFY: WATCHDOG=1'), 'blocker-guard pings systemd WATCHDOG=1 when WATCHDOG_USEC set');

  // Slow-load protection: never restart dnsmasq during its warm-up window
  writeExec(path.join(mockBin, 'dig'), '#!/usr/bin/env bash\nexit 1\n');
  fs.writeFileSync(path.join(sbox, 'uptime'), '2000.00 0.00\n');
  fs.writeFileSync(logFile, '');
  spawnSync('bash', [f], {
    env: { ...process.env, MOCK_IS_ACTIVE_RC: '0', MOCK_ACTIVE_MONO: '1999000000', PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  const warmLog = fs.readFileSync(logFile, 'utf8');
  assert(!warmLog.includes('RESTART: blocker-resolver.service'), 'blocker-guard does not restart dnsmasq while it is warming up');
  fs.writeFileSync(logFile, '');
  spawnSync('bash', [f], {
    env: { ...process.env, MOCK_IS_ACTIVE_RC: '0', MOCK_ACTIVE_MONO: '1900000000', PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  const staleLog = fs.readFileSync(logFile, 'utf8');
  assert(staleLog.includes('RESTART: blocker-resolver.service'), 'blocker-guard restarts a long-running unresponsive resolver');
  // Unknown/zero activation timestamp must still be probed, never treated as warm-up
  fs.writeFileSync(logFile, '');
  spawnSync('bash', [f], {
    env: { ...process.env, MOCK_IS_ACTIVE_RC: '0', MOCK_ACTIVE_MONO: '0', PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  const zeroLog = fs.readFileSync(logFile, 'utf8');
  assert(zeroLog.includes('RESTART: blocker-resolver.service'), 'blocker-guard probes resolver when activation timestamp is unavailable');
  // Section 5: fresh list-update lock suppresses restarts even after the 60s warm-up window
  const updLock = path.join(stateDir, 'list-update-in-progress');
  fs.writeFileSync(updLock, '');
  fs.writeFileSync(logFile, '');
  spawnSync('bash', [f], {
    env: { ...process.env, MOCK_IS_ACTIVE_RC: '0', MOCK_ACTIVE_MONO: '1900000000', PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  const lockLog = fs.readFileSync(logFile, 'utf8');
  assert(!lockLog.includes('RESTART: blocker-resolver.service'), 'blocker-guard does not restart dnsmasq while list-update lock is held');
  assert(!lockLog.includes('START: blocker-resolver.service'), 'blocker-guard leaves active resolver running while list-update lock is held');
  // Stale lock older than 15 min is ignored so a crashed updater cannot disable repair
  const staleLockTime = new Date(Date.now() - 20 * 60 * 1000);
  fs.utimesSync(updLock, staleLockTime, staleLockTime);
  fs.writeFileSync(logFile, '');
  spawnSync('bash', [f], {
    env: { ...process.env, MOCK_IS_ACTIVE_RC: '0', MOCK_ACTIVE_MONO: '1900000000', PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  const staleLockLog = fs.readFileSync(logFile, 'utf8');
  assert(staleLockLog.includes('RESTART: blocker-resolver.service'), 'blocker-guard ignores stale list-update lock older than 15 min');
  fs.rmSync(updLock);

  // Complete nftables output satisfies the guard (no reload); any missing nat
  // element (chain prerouting, veth* or virbr* exclusion) must trigger repair.
  const nftEnv = {
    ...process.env,
    MOCK_IS_ACTIVE_RC: '0',
    MOCK_ACTIVE_MONO: '1999000000',
    PATH: `${mockBin}:${process.env.PATH}`,
  };
  fs.writeFileSync(logFile, '');
  spawnSync('bash', [f], { env: { ...nftEnv, MOCK_NFT_STATE: 'valid' }, encoding: 'utf8' });
  const validNftLog = fs.readFileSync(logFile, 'utf8');
  assert(!validNftLog.includes('NFT:'), 'blocker-guard accepts complete nftables tables without reloading');
  for (const state of ['no-prerouting', 'no-veth', 'no-virbr']) {
    fs.writeFileSync(logFile, '');
    spawnSync('bash', [f], { env: { ...nftEnv, MOCK_NFT_STATE: state }, encoding: 'utf8' });
    const incompleteLog = fs.readFileSync(logFile, 'utf8');
    assert(
      incompleteLog.includes('NFT: /etc/nftables/blocker-adulte.nft'),
      `blocker-guard reloads nftables when nat table is incomplete (${state})`
    );
  }
  fs.rmSync(path.join(mockBin, 'dig'));
}

// 4j. blocker-selfheal skips chattr +i during atomic upgrade & AUTO-REVERTS tampered baseline BEFORE sourcing
{
  const sbox = path.join(tmp, 'sh-sbox');
  const mockBin = path.join(sbox, 'bin');
  const runDir = path.join(sbox, 'run');
  const stateDir = path.join(sbox, 'state');
  const baseDir = path.join(stateDir, 'baseline');
  const blDir = path.join(stateDir, 'blocklists');
  fs.mkdirSync(mockBin, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });
  fs.mkdirSync(baseDir, { recursive: true });
  fs.mkdirSync(blDir, { recursive: true });
  const logFile = path.join(sbox, 'sh.log');
  writeExec(path.join(mockBin, 'logger'), `#!/usr/bin/env bash\necho "LOG: $*" >> "${logFile}"\n`);
  writeExec(path.join(mockBin, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n');
  writeExec(path.join(mockBin, 'nft'), `#!/usr/bin/env bash\nif [[ "$1" == "list" && "$*" == *"tunnels"* ]]; then exit 1; fi\nif [[ "$1" == "-f" ]]; then echo "NFT: $2" >> "${logFile}"; fi\nexit 0\n`);
  writeExec(path.join(mockBin, 'chattr'), `#!/usr/bin/env bash\necho "CHATTR: $*" >> "${logFile}"\n`);
  writeExec(path.join(mockBin, 'apply-pol-mock'), '#!/usr/bin/env bash\nexit 0\n');

  const confPath = path.join(sbox, 'blocker.conf');
  const persoPath = path.join(blDir, '50-perso.conf');
  const cleanConf = 'BLOCKER_ATOMIC_OS="oui"\nBLOCKER_BLOCK_TUNNELS="oui"\n';
  const cleanPerso = 'address=/reddit.com/#\n';
  fs.writeFileSync(confPath, cleanConf);
  fs.writeFileSync(path.join(baseDir, 'blocker.conf'), cleanConf);
  const confHash = crypto.createHash('sha256').update(cleanConf).digest('hex');
  fs.writeFileSync(path.join(baseDir, 'blocker.conf.sha256'), `${confHash}  ${confPath}\n`);
  fs.writeFileSync(persoPath, cleanPerso);
  fs.writeFileSync(path.join(baseDir, '50-perso.conf'), cleanPerso);
  const persoHash = crypto.createHash('sha256').update(cleanPerso).digest('hex');
  fs.writeFileSync(path.join(baseDir, '50-perso.conf.sha256'), `${persoHash}  ${persoPath}\n`);

  fs.writeFileSync(path.join(runDir, 'os-upgrade-in-progress'), 'now');
  const f = writeExec(
    path.join(sbox, 'selfheal.sh'),
    bg
      .buildSelfHealScript(true)
      .replaceAll('/etc/blocker-adulte/blocker.conf', confPath)
      .replaceAll('/run/blocker-adulte', runDir)
      .replaceAll('/var/lib/blocker-adulte', stateDir)
      .replaceAll('/usr/local/lib/blocker-adulte/blocker-apply-policies', path.join(mockBin, 'apply-pol-mock'))
  );
  const rUpg = spawnSync('bash', [f], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  const shLog1 = fs.readFileSync(logFile, 'utf8');
  assert(rUpg.status === 0, 'blocker-selfheal exits 0 (no unbound STATEDIR/DEST)');
  assert(!shLog1.includes('CHATTR:'), 'blocker-selfheal skips chattr +i during atomic upgrade');

  // Auto-revert test: attacker disables tunnels in blocker.conf AND empties 50-perso.conf
  fs.rmSync(path.join(runDir, 'os-upgrade-in-progress'));
  fs.writeFileSync(confPath, 'BLOCKER_ATOMIC_OS="oui"\nBLOCKER_BLOCK_TUNNELS="non"\n');
  fs.writeFileSync(persoPath, '');
  fs.writeFileSync(logFile, '');
  const rRev = spawnSync('bash', [f], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  const shLog2 = fs.readFileSync(logFile, 'utf8');
  assert(rRev.status === 0, 'blocker-selfheal auto-revert exits 0');
  assert(shLog2.includes('REVERT: unauthorized change or deletion') && shLog2.includes('blocker.conf'), 'blocker-selfheal logs REVERT on tampered blocker.conf');
  assert(shLog2.includes('50-perso.conf'), 'blocker-selfheal logs REVERT on tampered 50-perso.conf');
  assert(fs.readFileSync(confPath, 'utf8') === cleanConf, 'blocker-selfheal restored clean blocker.conf');
  assert(fs.readFileSync(persoPath, 'utf8') === cleanPerso, 'blocker-selfheal restored clean 50-perso.conf');
  assert(shLog2.includes('NFT: /etc/nftables/blocker-adulte-tunnels.nft'), 'blocker-selfheal reverted blocker.conf BEFORE sourcing so tunnels still reloaded');

  // Authorized edit flag skips auto-revert
  fs.writeFileSync(confPath, 'BLOCKER_ATOMIC_OS="oui"\nBLOCKER_BLOCK_TUNNELS="oui"\n# authorized change\n');
  fs.writeFileSync(path.join(runDir, 'config-edit-authorized'), 'ok');
  fs.writeFileSync(logFile, '');
  spawnSync('bash', [f], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  assert(fs.readFileSync(confPath, 'utf8').includes('# authorized change'), 'blocker-selfheal respects config-edit-authorized flag');

  // DELETION recovery: completely deleting blocker.conf and 50-perso.conf restores both from baseline
  fs.rmSync(path.join(runDir, 'config-edit-authorized'));
  fs.rmSync(confPath);
  fs.rmSync(persoPath);
  fs.writeFileSync(logFile, '');
  const rDel = spawnSync('bash', [f], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  assert(rDel.status === 0, 'blocker-selfheal deletion recovery exits 0');
  assert(fs.existsSync(confPath) && fs.readFileSync(confPath, 'utf8') === cleanConf, 'blocker-selfheal restores completely deleted blocker.conf');
  assert(fs.existsSync(persoPath) && fs.readFileSync(persoPath, 'utf8') === cleanPerso, 'blocker-selfheal restores completely deleted 50-perso.conf');

  // Self-heal restarts stopped blocker-list-update.timer too
  writeExec(path.join(mockBin, 'systemctl'), `#!/usr/bin/env bash
if [[ "$1" == "is-enabled" ]]; then
    if [[ -f "${sbox}/units-disabled" ]]; then echo "disabled"; exit 1; fi
    echo "enabled"; exit 0
fi
if [[ "$1" == "is-active" ]]; then exit 3; fi
if [[ "$1" == "start" ]]; then echo "START: $2" >> "${logFile}"; exit 0; fi
if [[ "$1" == "enable" ]]; then echo "ENABLE: $2" >> "${logFile}"; exit 0; fi
if [[ "$1" == "unmask" ]]; then echo "UNMASK: $2" >> "${logFile}"; exit 0; fi
`);
  fs.writeFileSync(logFile, '');
  spawnSync('bash', [f], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  assert(fs.readFileSync(logFile, 'utf8').includes('START: blocker-list-update.timer'), 'blocker-selfheal restarts stopped blocker-list-update.timer');

  // C4: self-heal repairs manually disabled units instead of accepting removal
  fs.writeFileSync(path.join(sbox, 'units-disabled'), '1');
  fs.writeFileSync(logFile, '');
  spawnSync('bash', [f], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  const disabledShLog = fs.readFileSync(logFile, 'utf8');
  assert(
    disabledShLog.includes('ENABLE: blocker-resolver.service') &&
      disabledShLog.includes('START: blocker-resolver.service') &&
      disabledShLog.includes('REPAIR: re-enabling blocker-resolver.service'),
    'blocker-selfheal re-enables and restarts manually disabled resolver'
  );
  fs.rmSync(path.join(sbox, 'units-disabled'));

  // Audit fix: unexpected *.conf in blocklists/ (99-exceptions.conf side door) is quarantined
  {
    const rogue = path.join(blDir, '99-exceptions.conf');
    const quarantined = `${rogue}.quarantine`;
    const eventsFile = path.join(stateDir, 'events.log');
    fs.rmSync(quarantined, { force: true });
    fs.rmSync(eventsFile, { force: true });
    fs.writeFileSync(rogue, 'address=/allowed-bypass.example/#\n');
    fs.writeFileSync(logFile, '');
    const rQ = spawnSync('bash', [f], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
    const qLog = fs.readFileSync(logFile, 'utf8');
    const qEvents = fs.existsSync(eventsFile) ? fs.readFileSync(eventsFile, 'utf8') : '';
    assert(rQ.status === 0, 'blocker-selfheal exits 0 after quarantining unexpected blocklist file');
    assert(
      !fs.existsSync(rogue) && fs.existsSync(quarantined) && fs.readFileSync(quarantined, 'utf8').includes('allowed-bypass.example'),
      'blocker-selfheal quarantines 99-exceptions.conf as .quarantine'
    );
    assert(qLog.includes('QUARANTINE') && qEvents.includes('blocklist-quarantine'), 'blocker-selfheal logs blocklist-quarantine event');
    assert(
      fs.existsSync(persoPath) && fs.readFileSync(persoPath, 'utf8') === cleanPerso && !fs.existsSync(`${persoPath}.quarantine`),
      'blocker-selfheal leaves managed 50-perso.conf untouched (quarantine only targets unknown *.conf)'
    );
  }
}

// 4k. blocker-edit asymmetric Plucky-style lock tests
{
  const sbox = path.join(tmp, 'edit-sbox');
  const mockBin = path.join(sbox, 'bin');
  const stateDir = path.join(sbox, 'state');
  const baseDir = path.join(stateDir, 'baseline');
  const blDir = path.join(stateDir, 'blocklists');
  const runDir = path.join(sbox, 'run');
  fs.mkdirSync(mockBin, { recursive: true });
  fs.mkdirSync(baseDir, { recursive: true });
  fs.mkdirSync(blDir, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });
  writeExec(path.join(mockBin, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n');
  writeExec(path.join(mockBin, 'timedatectl'), '#!/usr/bin/env bash\necho yes\n');

  const hash = makePartnerHash('guard-pw-99');
  const confPath = path.join(sbox, 'blocker.conf');
  const origConf = `BLOCKER_COOLING_OFF_HOURS="24"\nBLOCKER_PARTNER_HASH="${hash}"\n`;
  fs.writeFileSync(confPath, origConf);
  fs.writeFileSync(path.join(baseDir, 'blocker.conf'), origConf);
  const origHash = crypto.createHash('sha256').update(origConf).digest('hex');
  fs.writeFileSync(path.join(baseDir, 'blocker.conf.sha256'), `${origHash}  ${confPath}\n`);

  const f = writeExec(
    path.join(sbox, 'blocker-edit'),
    bg
      .buildBlockerEditScript(false)
      .replace('[[ "$(id -u)" -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }', '# bypass root')
      .replaceAll('/etc/blocker-adulte/blocker.conf', confPath)
      .replaceAll('/var/lib/blocker-adulte', stateDir)
      .replaceAll('/run/blocker-adulte', runDir)
  );
  const env = { ...process.env, PATH: `${mockBin}:${process.env.PATH}` };

  // Invalid domain rejected
  assert(spawnSync('bash', [f, 'add-domain', 'not a domain'], { env, encoding: 'utf8' }).status === 1, 'blocker-edit rejects invalid domain');
  const tooLongDomain = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(58)}.com`;
  assert(tooLongDomain.length === 254, 'test fixture domain is 254 characters long');
  assert(
    spawnSync('bash', [f, 'add-domain', tooLongDomain], { env, encoding: 'utf8' }).status === 1,
    'blocker-edit rejects domains longer than 253 characters'
  );
  const label64Domain = `${'a'.repeat(64)}.com`;
  assert(
    spawnSync('bash', [f, 'add-domain', label64Domain], { env, encoding: 'utf8' }).status === 1,
    'blocker-edit rejects domains with labels longer than 63 characters'
  );

  // Tamper blocker.conf BEFORE add-domain -> add-domain MUST NOT bless the tampered blocker.conf!
  fs.writeFileSync(confPath, 'BLOCKER_COOLING_OFF_HOURS="0"\nBLOCKER_PARTNER_SHA256=""\n');
  const rAdd1 = spawnSync('bash', [f, 'add-domain', 'HTTPS://WWW.BadSite.COM/nsfw'], { env, encoding: 'utf8' });
  assert(rAdd1.status === 0 && rAdd1.stdout.includes('blocked badsite.com immediately'), 'blocker-edit add-domain is instant and normalizes URL');
  assert(fs.readFileSync(path.join(baseDir, 'blocker.conf'), 'utf8') === origConf, 'blocker-edit add-domain NEVER overwrites baseline blocker.conf');
  assert(fs.readFileSync(path.join(baseDir, 'blocker.conf.sha256'), 'utf8').startsWith(origHash), 'blocker-edit add-domain preserves baseline blocker.conf hash');
  {
    const pNow = fs.readFileSync(path.join(blDir, '50-perso.conf'), 'utf8');
    const bNow = fs.readFileSync(path.join(baseDir, '50-perso.conf'), 'utf8');
    const hNow = fs.readFileSync(path.join(baseDir, '50-perso.conf.sha256'), 'utf8');
    assert(bNow === pNow && hNow.startsWith(crypto.createHash('sha256').update(pNow).digest('hex')), 'blocker-edit add-domain refreshes 50-perso baseline and its SHA-256 atomically');
  }

  // Even while blocker.conf is tampered to 0h / empty hash, commit-config MUST enforce baseline locks!
  const candLock = path.join(sbox, 'candidate-lock.conf');
  fs.writeFileSync(candLock, origConf);
  const rTamperCommit = spawnSync('bash', [f, 'commit-config', candLock], { input: 'wrong\n', env, encoding: 'utf8' });
  assert(rTamperCommit.status === 1 && rTamperCommit.stderr.includes('Invalid partner passphrase'), 'blocker-edit commit-config enforces baseline lock despite tampered blocker.conf');

  // Restore clean blocker.conf and add a decoy domain badXcom-like to verify exact dot escaping on remove
  fs.writeFileSync(confPath, origConf);
  spawnSync('bash', [f, 'add-domain', 'a.b.com'], { env, encoding: 'utf8' });
  spawnSync('bash', [f, 'add-domain', 'axb.com'], { env, encoding: 'utf8' });

  // remove-domain blocked by wrong passphrase
  const rWrong = spawnSync('bash', [f, 'remove-domain', 'a.b.com'], { input: 'nope\n', env, encoding: 'utf8' });
  assert(rWrong.status === 1 && rWrong.stderr.includes('Invalid partner passphrase'), 'blocker-edit remove-domain rejects wrong partner passphrase');

  // remove-domain starts cooling-off timer on right passphrase
  const rStart = spawnSync('bash', [f, 'remove-domain', 'a.b.com'], { input: 'guard-pw-99\n', env, encoding: 'utf8' });
  assert(rStart.status === 1 && rStart.stdout.includes('Edit cooling-off started (24h)'), 'blocker-edit remove-domain enforces cooling-off start');

  // remove-domain succeeds after delay; dot escaping preserves axb.com!
  writeUnlockRecord(path.join(stateDir, 'edit-unlock-request'), {
    started: Math.floor(Date.now() / 1000) - 25 * 3600,
    op: 'remove-domain',
    target: 'a.b.com',
    extra: '',
  });
  const rRem = spawnSync('bash', [f, 'remove-domain', 'a.b.com'], { input: 'guard-pw-99\n', env, encoding: 'utf8' });
  assert(rRem.status === 0 && rRem.stdout.includes('removed a.b.com'), 'blocker-edit remove-domain succeeds after delay + passphrase');
  const persoAfter = fs.readFileSync(path.join(blDir, '50-perso.conf'), 'utf8');
  assert(!persoAfter.includes('address=/a.b.com/#'), 'blocker-edit removed a.b.com');
  assert(persoAfter.includes('address=/axb.com/#'), 'blocker-edit dot-escaped sed preserved axb.com');
  {
    const bAfter = fs.readFileSync(path.join(baseDir, '50-perso.conf'), 'utf8');
    const hAfter = fs.readFileSync(path.join(baseDir, '50-perso.conf.sha256'), 'utf8');
    assert(!bAfter.includes('a.b.com') && bAfter === persoAfter && hAfter.startsWith(crypto.createHash('sha256').update(persoAfter).digest('hex')), 'blocker-edit remove-domain refreshes 50-perso baseline and its SHA-256');
  }

  // Non-numeric unlock timestamp is rejected & reset
  fs.writeFileSync(path.join(stateDir, 'edit-unlock-request'), 'tampered-text');
  const rBadTs = spawnSync('bash', [f, 'remove-domain', 'axb.com'], { input: 'guard-pw-99\n', env, encoding: 'utf8' });
  assert(rBadTs.status === 1 && rBadTs.stderr.includes('cooling-off request reset'), 'blocker-edit resets tampered cooling-off timestamp');

  // Cooling-off tied to the requested domain: another domain cannot reuse it (C4)
  fs.rmSync(path.join(stateDir, 'edit-unlock-request'), { force: true });
  const rStartOther = spawnSync('bash', [f, 'remove-domain', 'axb.com'], { input: 'guard-pw-99\n', env, encoding: 'utf8' });
  assert(rStartOther.status === 1 && rStartOther.stdout.includes('Edit cooling-off started'), 'blocker-edit starts cooling-off for axb.com');
  writeUnlockRecord(path.join(stateDir, 'edit-unlock-request'), {
    started: Math.floor(Date.now() / 1000) - 25 * 3600,
    op: 'remove-domain',
    target: 'axb.com',
    extra: '',
  });
  const rMismatch = spawnSync('bash', [f, 'remove-domain', 'a.b.com'], { input: 'guard-pw-99\n', env, encoding: 'utf8' });
  assert(
    rMismatch.status === 1 && rMismatch.stderr.includes('mismatched cooling-off request reset') &&
      fs.readFileSync(path.join(blDir, '50-perso.conf'), 'utf8').includes('address=/axb.com/#'),
    'blocker-edit refuses to reuse cooling-off from another domain and resets timer'
  );

  // C4: edit cooling-off expires 24h after the delay window
  writeUnlockRecord(path.join(stateDir, 'edit-unlock-request'), {
    started: Math.floor(Date.now() / 1000) - (24 * 3600 + 25 * 3600),
    op: 'remove-domain',
    target: 'axb.com',
    extra: '',
  });
  const rEditExpired = spawnSync('bash', [f, 'remove-domain', 'axb.com'], { input: 'guard-pw-99\n', env, encoding: 'utf8' });
  assert(
    rEditExpired.status === 1 && rEditExpired.stderr.includes('expired (24h window)') &&
      fs.readFileSync(path.join(blDir, '50-perso.conf'), 'utf8').includes('address=/axb.com/#'),
    'blocker-edit refuses expired cooling-off request and keeps domain blocked'
  );

  // C4: edit cooling-off detects wall-clock jump via monotonic clock
  writeUnlockRecord(path.join(stateDir, 'edit-unlock-request'), {
    started: Math.floor(Date.now() / 1000) - 25 * 3600,
    op: 'remove-domain',
    target: 'axb.com',
    extra: '',
    boot_id: currentBootId(),
    mono: currentMono(),
  });
  const rEditJump = spawnSync('bash', [f, 'remove-domain', 'axb.com'], { input: 'guard-pw-99\n', env, encoding: 'utf8' });
  assert(
    rEditJump.status === 1 && rEditJump.stderr.includes('Clock jump detected') &&
      fs.readFileSync(path.join(blDir, '50-perso.conf'), 'utf8').includes('address=/axb.com/#'),
    'blocker-edit detects clock jump via monotonic clock and resets timer'
  );

  // Audit fix: reboot during edit cooling-off without verifiable clock fails closed
  {
    const noRefBin = path.join(sbox, 'norefbin');
    fs.mkdirSync(noRefBin, { recursive: true });
    writeExec(path.join(noRefBin, 'timedatectl'), '#!/usr/bin/env bash\necho no\n');
    writeExec(path.join(noRefBin, 'curl'), '#!/usr/bin/env bash\nexit 1\n');
    const noRefEnv = { ...env, PATH: `${noRefBin}:${env.PATH}` };
    writeUnlockRecord(path.join(stateDir, 'edit-unlock-request'), {
      started: Math.floor(Date.now() / 1000) - 25 * 3600,
      op: 'remove-domain',
      target: 'axb.com',
      extra: '',
      boot_id: 'previous-boot-edit-unverified',
    });
    const rEditUnverified = spawnSync('bash', [f, 'remove-domain', 'axb.com'], {
      input: 'guard-pw-99\n',
      env: noRefEnv,
      encoding: 'utf8',
    });
    assert(
      rEditUnverified.status === 1 &&
        rEditUnverified.stderr.includes('Reboot detected without verifiable time reference') &&
        fs.readFileSync(path.join(blDir, '50-perso.conf'), 'utf8').includes('address=/axb.com/#'),
      'blocker-edit fails closed on unverified reboot clock and keeps domain blocked'
    );
    const editEv = fs.readFileSync(path.join(stateDir, 'events.log'), 'utf8');
    assert(editEv.includes('edit-clock-unverified-reboot'), 'blocker-edit logs edit-clock-unverified-reboot in events.log');
    const editReset = fs.readFileSync(path.join(stateDir, 'edit-unlock-request'), 'utf8');
    const editStarted = Number((editReset.match(/^started=(\d+)$/m) || [])[1]);
    assert(
      editReset.includes(`boot_id=${currentBootId()}`) &&
        Number.isFinite(editStarted) &&
        Math.abs(editStarted - Math.floor(Date.now() / 1000)) < 120,
      'blocker-edit resets edit cooling-off request on unverified reboot'
    );
  }
}

// 4l. NetworkManager 90-blocker-adulte dispatcher test
{
  const sbox = path.join(tmp, 'nm-sbox');
  const mockBin = path.join(sbox, 'bin');
  const runDir = path.join(sbox, 'run');
  fs.mkdirSync(mockBin, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });
  const logFile = path.join(sbox, 'resolvectl.log');
  writeExec(path.join(mockBin, 'resolvectl'), `#!/usr/bin/env bash\necho "$*" >> "${logFile}"\n`);
  const f = writeExec(
    path.join(sbox, '90-blocker-adulte'),
    gn.buildNetworkManagerDispatcher().replaceAll('/run/blocker-adulte', runDir)
  );
  const env = { ...process.env, PATH: `${mockBin}:${process.env.PATH}` };
  assert(spawnSync('bash', ['-n', f], { encoding: 'utf8' }).status === 0, 'NM dispatcher bash -n ok');

  // wlan0 up -> locks DNS to 127.0.0.1 and ~.
  spawnSync('bash', [f, 'wlan0', 'up'], { env, encoding: 'utf8' });
  const nmLog = fs.readFileSync(logFile, 'utf8');
  assert(nmLog.includes('dns wlan0 127.0.0.1'), 'NM dispatcher locks wlan0 DNS to 127.0.0.1');
  assert(nmLog.includes('domain wlan0 ~.'), 'NM dispatcher routes all domains (~.) through wlan0 local DNS');
  assert(nmLog.includes('dnsovertls wlan0 no'), 'NM dispatcher disables opportunistic DoT');

  // lo ignored
  fs.writeFileSync(logFile, '');
  spawnSync('bash', [f, 'lo', 'up'], { env, encoding: 'utf8' });
  assert(fs.readFileSync(logFile, 'utf8').trim() === '', 'NM dispatcher ignores loopback interface');

  // uninstall-in-progress opt-out respected
  fs.writeFileSync(path.join(runDir, 'uninstall-in-progress'), 'yes');
  spawnSync('bash', [f, 'wlan0', 'dhcp4-change'], { env, encoding: 'utf8' });
  assert(fs.readFileSync(logFile, 'utf8').trim() === '', 'NM dispatcher respects uninstall-in-progress opt-out');
}

// 4m. blocker-apply-policies (native + Flatpak per-user + atomic no-chattr + opt-out)
{
  const sbox = path.join(tmp, 'pol-sbox');
  const root = path.join(sbox, 'root');
  const mockBin = path.join(sbox, 'bin');
  fs.mkdirSync(mockBin, { recursive: true });
  const tplDir = path.join(root, 'usr/share/blocker-adulte/policies');
  fs.mkdirSync(tplDir, { recursive: true });
  fs.writeFileSync(path.join(tplDir, 'firefox-policies.json'), '{"policies":{"DNSOverHTTPS":{"Enabled":false}}}\n');
  fs.writeFileSync(path.join(tplDir, 'chrome-policies.json'), '{"DnsOverHttpsMode":"off"}\n');
  fs.writeFileSync(path.join(tplDir, 'chromium-policies.json'), '{"DnsOverHttpsMode":"off"}\n');
  fs.writeFileSync(path.join(tplDir, 'brave-policies.json'), '{"TorDisabled":true}\n');
  fs.writeFileSync(path.join(tplDir, 'edge-policies.json'), '{"DnsOverHttpsMode":"off"}\n');
  // Simulate Flatpak Firefox & Brave under /home/alice
  fs.mkdirSync(path.join(root, 'home/alice/.var/app/org.mozilla.firefox'), { recursive: true });
  fs.mkdirSync(path.join(root, 'home/alice/.var/app/com.brave.Browser'), { recursive: true });
  fs.mkdirSync(path.join(root, 'etc/blocker-adulte'), { recursive: true });
  fs.writeFileSync(path.join(root, 'etc/blocker-adulte/blocker.conf'), 'BLOCKER_ATOMIC_OS="non"\n');

  const logFile = path.join(sbox, 'pol.log');
  writeExec(path.join(mockBin, 'flatpak'), `#!/usr/bin/env bash\necho "FLATPAK: $*" >> "${logFile}"\n`);
  writeExec(path.join(mockBin, 'chown'), `#!/usr/bin/env bash\necho "CHOWN: $*" >> "${logFile}"\n`);
  writeExec(path.join(mockBin, 'chattr'), `#!/usr/bin/env bash\necho "CHATTR: $*" >> "${logFile}"\n`);
  writeExec(path.join(mockBin, 'restorecon'), `#!/usr/bin/env bash\necho "RESTORECON: $*" >> "${logFile}"\n`);
  writeExec(path.join(mockBin, 'logger'), `#!/usr/bin/env bash\necho "LOG: $*" >> "${logFile}"\n`);

  const patchRoot = (s) =>
    s
      .replaceAll('/etc/blocker-adulte', path.join(root, 'etc/blocker-adulte'))
      .replaceAll('/usr/share/blocker-adulte', path.join(root, 'usr/share/blocker-adulte'))
      .replaceAll('/run/blocker-adulte', path.join(root, 'run/blocker-adulte'))
      .replaceAll('/etc/firefox', path.join(root, 'etc/firefox'))
      .replaceAll('/etc/opt/chrome', path.join(root, 'etc/opt/chrome'))
      .replaceAll('/etc/chromium', path.join(root, 'etc/chromium'))
      .replaceAll('/etc/opt/chromium', path.join(root, 'etc/opt/chromium'))
      .replaceAll('/etc/brave', path.join(root, 'etc/brave'))
      .replaceAll('/etc/opt/edge', path.join(root, 'etc/opt/edge'))
      .replaceAll('/home/*', `${path.join(root, 'home')}/*`);

  fs.mkdirSync(path.join(root, 'etc/firefox/policies'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'etc/firefox/policies/policies.json'),
    JSON.stringify({ policies: { SearchBar: 'use-address-bar', Preferences: { 'browser.startup.homepage': 'https://example.org' } } }) + '\n'
  );
  const f = writeExec(path.join(sbox, 'apply-policies.sh'), patchRoot(bg.buildApplyPoliciesScript(false)));
  const env = { ...process.env, PATH: `${mockBin}:${process.env.PATH}` };
  assert(spawnSync('bash', [f], { env, encoding: 'utf8' }).status === 0, 'blocker-apply-policies exits 0');
  assert(fs.existsSync(path.join(root, 'etc/firefox/policies/policies.json')), 'apply-policies deployed native Firefox policy');
  const mergedPol = JSON.parse(fs.readFileSync(path.join(root, 'etc/firefox/policies/policies.json'), 'utf8'));
  assert(
    mergedPol.policies.SearchBar === 'use-address-bar' &&
      mergedPol.policies.Preferences['browser.startup.homepage'] === 'https://example.org' &&
      mergedPol.policies.DNSOverHTTPS.Enabled === false,
    'apply-policies merges existing Firefox policies.json keys while overriding enforced keys'
  );
  assert(fs.existsSync(path.join(root, 'etc/chromium-browser/policies/managed/blocker-adulte.json')), 'apply-policies deployed Ubuntu Chromium policy path');
  assert(!fs.existsSync(path.join(root, 'home/alice/.var/app/org.mozilla.firefox/.mozilla/firefox/policies.json')), 'apply-policies does not create bogus per-user Flatpak Firefox copy');
  assert(!fs.existsSync(path.join(root, 'home/alice/.var/app/com.brave.Browser/config/brave/policies/managed/blocker-adulte.json')), 'apply-policies does not create bogus per-user Flatpak Brave copy');
  const polLog1 = fs.readFileSync(logFile, 'utf8');
  assert(polLog1.includes('FLATPAK: override --system --filesystem=') && polLog1.includes('org.mozilla.firefox'), 'apply-policies sets system Flatpak override for Firefox');
  assert(polLog1.includes('com.brave.Browser'), 'apply-policies sets system Flatpak override for Brave');
  assert(polLog1.includes('CHATTR: +i'), 'apply-policies locks policies on mutable OS');
  assert(
    polLog1.includes(`RESTORECON: -F ${path.join(root, 'etc/firefox/policies/policies.json')}`) &&
      polLog1.includes(`RESTORECON: -F ${path.join(root, 'etc/chromium-browser/policies/managed/blocker-adulte.json')}`),
    'apply-policies restores SELinux contexts after installing policies'
  );

  // Empty/tamper native Firefox policy -> must be restored!
  fs.writeFileSync(path.join(root, 'etc/firefox/policies/policies.json'), '');
  spawnSync('bash', [f], { env, encoding: 'utf8' });
  assert(fs.readFileSync(path.join(root, 'etc/firefox/policies/policies.json'), 'utf8').includes('DNSOverHTTPS'), 'apply-policies restores emptied policy');

  // Malformed native Firefox policy -> warn explicitly and reset to managed template
  fs.writeFileSync(path.join(root, 'etc/firefox/policies/policies.json'), '{ not valid JSON\n');
  fs.writeFileSync(logFile, '');
  const rMalformed = spawnSync('bash', [f], { env, encoding: 'utf8' });
  const malformedLog = fs.readFileSync(logFile, 'utf8');
  const resetPol = fs.readFileSync(path.join(root, 'etc/firefox/policies/policies.json'), 'utf8');
  assert(
    rMalformed.status === 0 &&
      malformedLog.includes('LOG: -t blocker-adulte WARN: existing Firefox policy') &&
      malformedLog.includes('malformed JSON; resetting to managed template') &&
      JSON.parse(resetPol).policies.DNSOverHTTPS.Enabled === false,
    'apply-policies warns explicitly and resets malformed Firefox policies.json'
  );

  // Atomic mode must NOT call chattr +i
  fs.writeFileSync(path.join(root, 'etc/blocker-adulte/blocker.conf'), 'BLOCKER_ATOMIC_OS="oui"\n');
  fs.writeFileSync(path.join(root, 'etc/brave/policies/managed/blocker-adulte.json'), '');
  fs.writeFileSync(logFile, '');
  spawnSync('bash', [f], { env, encoding: 'utf8' });
  assert(!fs.readFileSync(logFile, 'utf8').includes('CHATTR: +i'), 'apply-policies skips chattr +i on atomic OS');

  // Opt-out flag skips everything
  fs.mkdirSync(path.join(root, 'run/blocker-adulte'), { recursive: true });
  fs.writeFileSync(path.join(root, 'run/blocker-adulte/uninstall-in-progress'), '1');
  fs.rmSync(path.join(root, 'etc/firefox/policies/policies.json'));
  spawnSync('bash', [f], { env, encoding: 'utf8' });
  assert(!fs.existsSync(path.join(root, 'etc/firefox/policies/policies.json')), 'apply-policies respects uninstall-in-progress');
}

// 4n. blocker-list-update & blocker-safesearch failure/disable edge cases
{
  const sbox = path.join(tmp, 'edge-upd');
  const mockBin = path.join(sbox, 'bin');
  const stateDir = path.join(sbox, 'state');
  const blDir = path.join(stateDir, 'blocklists');
  fs.mkdirSync(mockBin, { recursive: true });
  fs.mkdirSync(blDir, { recursive: true });
  fs.writeFileSync(path.join(blDir, '20-combined.conf'), 'address=/keep.example/#\n');
  writeExec(path.join(mockBin, 'curl'), '#!/usr/bin/env bash\nexit 22\n');
  writeExec(path.join(mockBin, 'blocker-safesearch'), '#!/usr/bin/env bash\nexit 0\n');
  fs.writeFileSync(path.join(sbox, 'blocker.conf'), 'BLOCKER_LIST_SOURCES="hosts|http://insecure.example/x\nhosts|https://down.example/y"\n');
  const fUpd = writeExec(
    path.join(sbox, 'upd.sh'),
    bg
      .buildListUpdateScript(false)
      .replaceAll('/etc/blocker-adulte/blocker.conf', path.join(sbox, 'blocker.conf'))
      .replaceAll('/var/lib/blocker-adulte', stateDir)
      .replaceAll('/usr/lib/blocker-adulte/blocker-safesearch', path.join(mockBin, 'blocker-safesearch'))
  );
  const rDown = spawnSync('bash', [fUpd], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  assert(rDown.status === 1 && !rDown.stdout.includes('insecure.example'), 'list-update skips http:// URLs and handles curl failure safely');
  const downStatus = fs.readFileSync(path.join(stateDir, 'list-update-status'), 'utf8');
  assert(
    rDown.stderr.includes('source lost http://insecure.example/x (non-https URL rejected)') &&
      downStatus.includes('LAST_SOURCES_TOTAL="2"') &&
      downStatus.includes('LAST_SOURCES_FAILED="2"'),
    'list-update marks non-https URLs as failed sources in warnings and persisted status'
  );
  assert(fs.readFileSync(path.join(blDir, '20-combined.conf'), 'utf8').includes('keep.example'), 'list-update keeps previous list when offline');

  // SafeSearch disabled removes 05-safesearch.conf
  fs.writeFileSync(path.join(blDir, '05-safesearch.conf'), 'address=/www.google.com/216.239.38.120\n');
  fs.writeFileSync(path.join(sbox, 'ss.conf'), 'BLOCKER_SAFESEARCH="non"\n');
  writeExec(path.join(mockBin, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n');
  const fSs = writeExec(
    path.join(sbox, 'ss.sh'),
    bg
      .buildSafeSearchScript(false)
      .replaceAll('/etc/blocker-adulte/blocker.conf', path.join(sbox, 'ss.conf'))
      .replaceAll('/var/lib/blocker-adulte', stateDir)
  );
  const rOff = spawnSync('bash', [fSs], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  assert(rOff.status === 0 && !fs.existsSync(path.join(blDir, '05-safesearch.conf')), 'safesearch removes 05-safesearch.conf when disabled');

  // SafeSearch OK=0 with no prior file returns exit 1
  fs.writeFileSync(path.join(sbox, 'ss.conf'), 'BLOCKER_SAFESEARCH="oui"\n');
  writeExec(path.join(mockBin, 'dig'), '#!/usr/bin/env bash\nexit 0\n');
  const rEmpty = spawnSync('bash', [fSs], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  assert(rEmpty.status === 1 && rEmpty.stderr.includes('no engine resolved'), 'safesearch exits 1 if no engine resolves and no prior file exists');

  // Disable + restart failure restores previous 05-safesearch.conf and exits 1
  const ssTarget = path.join(blDir, '05-safesearch.conf');
  const prevSs = 'address=/www.google.com/216.239.38.120\n';
  fs.writeFileSync(ssTarget, prevSs);
  fs.writeFileSync(path.join(sbox, 'ss.conf'), 'BLOCKER_SAFESEARCH="non"\n');
  writeExec(path.join(mockBin, 'systemctl'), `#!/usr/bin/env bash\nif [[ "$1" == "is-active" ]]; then exit 0; fi\nif [[ "$1" == "restart" ]]; then echo "restart fail" >&2; exit 1; fi\nexit 0\n`);
  const rOffFail = spawnSync('bash', [fSs], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  assert(
    rOffFail.status === 1 &&
      rOffFail.stderr.includes('previous SafeSearch config restored') &&
      fs.readFileSync(ssTarget, 'utf8') === prevSs,
    'safesearch disable failure restores previous 05-safesearch.conf'
  );

  // Enable + restart failure restores previous 05-safesearch.conf and exits 1
  fs.writeFileSync(path.join(sbox, 'ss.conf'), 'BLOCKER_SAFESEARCH="oui"\nBLOCKER_UPSTREAM_1="94.140.14.15"\n');
  writeExec(path.join(mockBin, 'dig'), `#!/usr/bin/env bash\nif echo "$*" | grep -q -- '-tAAAA'; then echo '2001:4860:4802:32::78'; else echo '216.239.38.120'; fi\n`);
  writeExec(path.join(mockBin, 'dnsmasq'), '#!/usr/bin/env bash\nexit 0\n');
  const rOnFail = spawnSync('bash', [fSs], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  assert(
    rOnFail.status === 1 &&
      rOnFail.stderr.includes('previous config restored') &&
      fs.readFileSync(ssTarget, 'utf8') === prevSs,
    'safesearch update failure restores previous 05-safesearch.conf'
  );
}

// 4o. blocker-audit full failure matrix (unit down, stub leak, DNAT bypass, SafeSearch mismatch, nft missing, DoT open)
{
  const sbox = path.join(tmp, 'aud-mat');
  const mockBin = path.join(sbox, 'bin');
  fs.mkdirSync(mockBin, { recursive: true });
  const ssFile = path.join(sbox, '05-safesearch.conf');
  fs.writeFileSync(ssFile, 'address=/www.google.com/216.239.38.120\n');
  writeExec(path.join(mockBin, 'systemctl'), `#!/usr/bin/env bash\nif [[ "$*" == *"blocker-guard.service"* ]]; then exit 3; fi\nexit 0\n`);
  writeExec(path.join(mockBin, 'nft'), `#!/usr/bin/env bash\nif [[ "$*" == *"tunnels"* ]]; then exit 1; fi\nexit 0\n`);
  writeExec(path.join(mockBin, 'timeout'), `#!/usr/bin/env bash\nif [[ "$*" == *"1.1.1.1/80"* ]]; then exit 0; fi\nif [[ "$*" == *"1.1.1.1/853"* ]]; then exit 0; fi\nexit 1\n`);
  writeExec(path.join(mockBin, 'auditctl'), '#!/usr/bin/env bash\nexit 0\n');
  writeExec(
    path.join(mockBin, 'dig'),
    `#!/usr/bin/env bash
if [[ "$*" == *"@127.0.0.53"* ]]; then echo '8.8.8.8'; exit 0; fi
if [[ "$*" == *"@8.8.8.8"* ]]; then echo '8.8.8.8'; exit 0; fi
if [[ "$*" == *"www.google.com"* && "$*" != *"TYPE"* ]]; then echo '142.250.74.4'; exit 0; fi
echo '0.0.0.0'
`
  );
  const f = writeExec(
    path.join(sbox, 'audit-mat.sh'),
    bg.buildAuditScript(false).replaceAll('/var/lib/blocker-adulte/blocklists/05-safesearch.conf', ssFile)
  );
  const r = spawnSync('bash', [f], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  assert(r.status === 1, 'audit matrix exits 1 when bypasses exist');
  assert(r.stdout.includes('Unit NOT active: blocker-guard.service'), 'audit flags inactive watchdog');
  assert(r.stdout.includes('systemd-resolved stub LEAK'), 'audit flags 127.0.0.53 stub leak');
  assert(r.stdout.includes('Port 53 bypass succeeded'), 'audit flags port 53 DNAT bypass');
  assert(r.stdout.includes('SafeSearch mismatch: www.google.com'), 'audit flags SafeSearch hijack');
  assert(r.stdout.includes('nftables table MISSING: inet blocker_adulte_tunnels'), 'audit flags missing tunnels table');
  assert(r.stdout.includes('DoT 853 (1.1.1.1/853) IS OPEN!'), 'audit flags open DoT port 853');
  assert(!r.stdout.includes('Outbound connectivity reference (1.1.1.1/80) unreachable'), 'audit runs outbound checks when reference is reachable');
}

// 4p. blocker-edit commit-config two-step pending flow (C3)
{
  const sbox = path.join(tmp, 'edit-cc');
  const stateDir = path.join(sbox, 'state');
  const baseDir = path.join(stateDir, 'baseline');
  const runDir = path.join(sbox, 'run');
  const mockBin = path.join(sbox, 'bin');
  fs.mkdirSync(baseDir, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });
  fs.mkdirSync(mockBin, { recursive: true });
  const restartLog = path.join(sbox, 'restarts.log');
  writeExec(path.join(mockBin, 'systemctl'), `#!/usr/bin/env bash\necho "$*" >> "${restartLog}"\nexit 0\n`);
  writeExec(path.join(mockBin, 'timedatectl'), '#!/usr/bin/env bash\necho yes\n');
  const confPath = path.join(sbox, 'blocker.conf');
  const origConf = 'BLOCKER_COOLING_OFF_HOURS="12"\nBLOCKER_PARTNER_SHA256=""\n# original\n';
  // Minimal valid config: only cooling-off + empty partner hash must be accepted.
  const newConf = 'BLOCKER_COOLING_OFF_HOURS="24"\nBLOCKER_PARTNER_SHA256=""\n';
  const newConf2 = 'BLOCKER_COOLING_OFF_HOURS="48"\nBLOCKER_PARTNER_SHA256=""\n# candidate-v2\n';
  fs.writeFileSync(confPath, origConf);
  fs.writeFileSync(path.join(baseDir, 'blocker.conf'), origConf);
  fs.writeFileSync(
    path.join(baseDir, 'blocker.conf.sha256'),
    `${crypto.createHash('sha256').update(origConf).digest('hex')}  ${confPath}\n`
  );
  const f = writeExec(
    path.join(sbox, 'edit-cc.sh'),
    bg
      .buildBlockerEditScript(false)
      .replace('[[ "$(id -u)" -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }', '# bypass root')
      .replaceAll('/etc/blocker-adulte/blocker.conf', confPath)
      .replaceAll('/var/lib/blocker-adulte', stateDir)
      .replaceAll('/run/blocker-adulte', runDir)
  );
  const env = { ...process.env, PATH: `${mockBin}:${process.env.PATH}` };
  const pendingPath = path.join(stateDir, 'pending', 'blocker.conf');

  // No pending config and no candidate -> explicit error, nothing modified
  let r = spawnSync('bash', [f, 'commit-config'], { env, encoding: 'utf8' });
  assert(r.status === 1 && r.stderr.includes('no pending configuration'), 'commit-config without pending or candidate fails explicitly');
  assert(fs.readFileSync(confPath, 'utf8') === origConf, 'commit-config no-op leaves blocker.conf untouched');

  // Invalid shell syntax candidate is rejected before staging
  const badCand = path.join(sbox, 'bad.conf');
  fs.writeFileSync(badCand, 'if then fi (\n');
  r = spawnSync('bash', [f, 'commit-config', badCand], { env, encoding: 'utf8' });
  assert(r.status === 1 && r.stderr.includes('invalid shell syntax') && !fs.existsSync(pendingPath), 'commit-config rejects syntactically invalid candidate');

  // Semantic validation rejects malformed keys before staging anything
  const invalidCandidates = [
    ['bool', 'BLOCKER_SAFESEARCH="maybe"\n', 'BLOCKER_SAFESEARCH must be'],
    ['upstream', 'BLOCKER_UPSTREAM_1="999.1.1.1"\n', 'BLOCKER_UPSTREAM_1 must be a valid IPv4 or IPv6 address'],
    ['upstream-unspecified-v4', 'BLOCKER_UPSTREAM_1="0.0.0.0"\n', 'must not be an unspecified address'],
    ['upstream-unspecified-v6', 'BLOCKER_UPSTREAM_2="::"\n', 'must not be an unspecified address'],
    ['upstream-loopback-v4', 'BLOCKER_UPSTREAM_1="127.0.0.1"\n', 'must not be a loopback address'],
    ['upstream-loopback-v4-range', 'BLOCKER_UPSTREAM_2="127.42.0.9"\n', 'must not be a loopback address'],
    ['upstream-loopback-v6', 'BLOCKER_UPSTREAM_1="::1"\n', 'must not be a loopback address'],
    ['upstream-loopback-v6-expanded', 'BLOCKER_UPSTREAM_2="0:0:0:0:0:0:0:1"\n', 'must not be a loopback address'],
    ['upstream-loopback-v6-compressed', 'BLOCKER_UPSTREAM_1="::0:1"\n', 'must not be a loopback address'],
    ['hash-format', 'BLOCKER_PARTNER_SHA256="deadbeef"\n', 'BLOCKER_PARTNER_SHA256 must be empty or pbkdf2-sha256'],
    ['hash-iter', `BLOCKER_PARTNER_SHA256="pbkdf2-sha256:99999:00112233445566778899aabbccddeeff:${'a'.repeat(64)}"\n`, 'iteration count must be between 100000 and 5000000'],
    ['sources', 'BLOCKER_LIST_SOURCES="hosts|http://insecure.example/list"\n', 'BLOCKER_LIST_SOURCES lines must be fmt|https://'],
    ['browsers', 'BLOCKER_BROWSERS="firefox,opera"\n', 'BLOCKER_BROWSERS must be a comma-separated subset'],
    ['browsers-dup', 'BLOCKER_BROWSERS="firefox,firefox"\n', 'BLOCKER_BROWSERS must not contain duplicates'],
    ['max-bytes', 'BLOCKER_LIST_MAX_BYTES="512"\n', 'BLOCKER_LIST_MAX_BYTES must be an integer >= 1024'],
    ['timeout', 'BLOCKER_LIST_TIMEOUT="2"\n', 'BLOCKER_LIST_TIMEOUT must be an integer >= 5'],
    ['interval', 'BLOCKER_GUARD_INTERVAL="2"\n', 'BLOCKER_GUARD_INTERVAL must be an integer >= 5'],
    ['cooling', 'BLOCKER_COOLING_OFF_HOURS="abc"\n', 'BLOCKER_COOLING_OFF_HOURS must be numeric'],
    ['cooling-max', 'BLOCKER_COOLING_OFF_HOURS="999999"\n', 'BLOCKER_COOLING_OFF_HOURS must be between 0 and 168'],
    ['webhook-http', 'BLOCKER_ALERT_WEBHOOK_URL="http://ntfy.example/topic"\n', 'BLOCKER_ALERT_WEBHOOK_URL must be empty or an https:// URL'],
    ['phase-gap-max', 'BLOCKER_UNINSTALL_PHASE_GAP_MIN="2000"\n', 'BLOCKER_UNINSTALL_PHASE_GAP_MIN must be between 0 and 1440'],
  ];
  for (const [name, body, expected] of invalidCandidates) {
    const badSem = path.join(sbox, `bad-sem-${name}.conf`);
    fs.writeFileSync(badSem, body);
    const rBad = spawnSync('bash', [f, 'commit-config', badSem], { env, encoding: 'utf8' });
    assert(
      rBad.status === 1 &&
        rBad.stderr.includes(expected) &&
        rBad.stderr.includes('failed semantic validation') &&
        !fs.existsSync(pendingPath),
      `commit-config rejects invalid candidate (${name}) without staging`
    );
  }
  // Valid IPv6 upstream must pass semantic validation
  {
    const v6Cand = path.join(sbox, 'valid-v6.conf');
    fs.writeFileSync(v6Cand, 'BLOCKER_UPSTREAM_1="2606:4700:4700::1111"\nBLOCKER_BROWSERS="firefox,edge"\n');
    // Use a temp state dir so the real flow's cooling-off timer/state is untouched
    const sboxV6 = path.join(sbox, 'v6');
    const stateV6 = path.join(sboxV6, 'state');
    const runV6 = path.join(sboxV6, 'run');
    fs.mkdirSync(stateV6, { recursive: true });
    fs.mkdirSync(runV6, { recursive: true });
    const confV6 = path.join(sboxV6, 'blocker.conf');
    fs.writeFileSync(confV6, 'BLOCKER_COOLING_OFF_HOURS="1"\n');
    const fV6 = writeExec(
      path.join(sbox, 'edit-v6.sh'),
      bg
        .buildBlockerEditScript(false)
        .replace('[[ "$(id -u)" -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }', '# bypass root')
        .replaceAll('/etc/blocker-adulte/blocker.conf', confV6)
        .replaceAll('/var/lib/blocker-adulte', stateV6)
        .replaceAll('/run/blocker-adulte', runV6)
    );
    const rV6 = spawnSync('bash', [fV6, 'commit-config', v6Cand], { env, encoding: 'utf8' });
    assert(rV6.status === 1 && rV6.stdout.includes('Edit cooling-off started (1h)'), 'commit-config accepts valid IPv6 upstream and browser subset candidate');
  }

  // Stage a valid minimal candidate -> pending file created, cooling-off starts, active config untouched
  const cand1 = path.join(sbox, 'candidate1.conf');
  fs.writeFileSync(cand1, newConf);
  r = spawnSync('bash', [f, 'commit-config', cand1], { env, encoding: 'utf8' });
  assert(r.status === 1 && r.stdout.includes('Edit cooling-off started (12h)'), 'commit-config stage starts cooling-off');
  assert(fs.existsSync(pendingPath) && fs.readFileSync(pendingPath, 'utf8') === newConf, 'commit-config stores candidate in pending file');
  assert((fs.statSync(pendingPath).mode & 0o777) === 0o600, 'pending candidate config is root-only (0600)');
  assert(fs.readFileSync(confPath, 'utf8') === origConf, 'staged candidate does not touch live blocker.conf');
  assert(fs.readFileSync(path.join(baseDir, 'blocker.conf'), 'utf8') === origConf, 'staged candidate does not touch baseline');

  // Pending config is re-validated before apply: tampered pending must be refused
  fs.writeFileSync(pendingPath, 'BLOCKER_SAFESEARCH="maybe"\n', { mode: 0o600 });
  r = spawnSync('bash', [f, 'commit-config'], { env, encoding: 'utf8' });
  assert(
    r.status === 1 && r.stderr.includes('pending configuration failed semantic validation') && fs.readFileSync(confPath, 'utf8') === origConf,
    'commit-config re-validates pending candidate semantics before apply'
  );
  fs.writeFileSync(pendingPath, newConf, { mode: 0o600 });

  // Retry before delay is refused
  r = spawnSync('bash', [f, 'commit-config'], { env, encoding: 'utf8' });
  assert(r.status === 1 && r.stdout.includes('Edit cooling-off active'), 'commit-config apply blocked during cooling-off');
  assert(fs.readFileSync(confPath, 'utf8') === origConf, 'blocker.conf still untouched during cooling-off');

  // Stage a DIFFERENT candidate -> unlock hash mismatch resets timer, still not applied
  const cand2 = path.join(sbox, 'candidate2.conf');
  fs.writeFileSync(cand2, newConf2);
  r = spawnSync('bash', [f, 'commit-config', cand2], { env, encoding: 'utf8' });
  assert(r.status === 1 && r.stderr.includes('mismatched cooling-off request reset'), 'commit-config resets timer when candidate changes');
  assert(fs.readFileSync(pendingPath, 'utf8') === newConf2, 'pending candidate updated to new proposal');
  assert(fs.readFileSync(confPath, 'utf8') === origConf, 'changed candidate not applied before new delay');

  // Simulate elapsed delay for the exact pending hash -> apply atomically as baseline
  const pendingHash = crypto.createHash('sha256').update(newConf2).digest('hex');
  writeUnlockRecord(path.join(stateDir, 'edit-unlock-request'), {
    started: Math.floor(Date.now() / 1000) - 13 * 3600,
    op: 'commit-config',
    target: 'blocker.conf',
    extra: pendingHash,
  });
  r = spawnSync('bash', [f, 'commit-config'], { env, encoding: 'utf8' });
  assert(r.status === 0 && r.stdout.includes('applied as new baseline'), 'commit-config applies pending candidate after delay');
  assert(fs.readFileSync(confPath, 'utf8') === newConf2, 'commit-config installed pending config atomically');
  assert(fs.readFileSync(path.join(baseDir, 'blocker.conf'), 'utf8') === newConf2, 'commit-config updated baseline blocker.conf');
  assert(
    fs.readFileSync(path.join(baseDir, 'blocker.conf.sha256'), 'utf8').startsWith(
      crypto.createHash('sha256').update(newConf2).digest('hex')
    ),
    'commit-config refreshed baseline blocker.conf SHA-256'
  );
  assert(!fs.existsSync(pendingPath), 'commit-config consumes pending candidate');
  assert(!fs.existsSync(path.join(stateDir, 'edit-unlock-request')), 'commit-config clears unlock request');
  assert(!fs.existsSync(path.join(runDir, 'config-edit-authorized')), 'commit-config clears config-edit-authorized flag');
  assert(
    fs.existsSync(restartLog) && fs.readFileSync(restartLog, 'utf8').includes('restart blocker-resolver.service blocker-guard.service'),
    'commit-config restarted resolver and guard services'
  );
}

// 4p-bis. commit-config rolls back to the previous config when service restart fails
{
  const sbox = path.join(tmp, 'edit-cc-rollback');
  const stateDir = path.join(sbox, 'state');
  const baseDir = path.join(stateDir, 'baseline');
  const runDir = path.join(sbox, 'run');
  const mockBin = path.join(sbox, 'bin');
  fs.mkdirSync(baseDir, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });
  fs.mkdirSync(mockBin, { recursive: true });
  const restartLog = path.join(sbox, 'restarts.log');
  writeExec(
    path.join(mockBin, 'systemctl'),
    `#!/usr/bin/env bash
echo "$*" >> "${restartLog}"
if [[ "$1" == "restart" ]]; then echo "simulated restart failure" >&2; exit 1; fi
exit 0
`
  );
  writeExec(path.join(mockBin, 'timedatectl'), '#!/usr/bin/env bash\necho yes\n');
  const confPath = path.join(sbox, 'blocker.conf');
  const origConf = 'BLOCKER_COOLING_OFF_HOURS="12"\nBLOCKER_PARTNER_SHA256=""\n# previous\n';
  const candidate = 'BLOCKER_COOLING_OFF_HOURS="24"\nBLOCKER_PARTNER_SHA256=""\n';
  fs.writeFileSync(confPath, origConf);
  fs.writeFileSync(path.join(baseDir, 'blocker.conf'), origConf);
  fs.writeFileSync(
    path.join(baseDir, 'blocker.conf.sha256'),
    `${crypto.createHash('sha256').update(origConf).digest('hex')}  ${confPath}\n`
  );
  const pendingDir = path.join(stateDir, 'pending');
  const pendingPath = path.join(pendingDir, 'blocker.conf');
  fs.mkdirSync(pendingDir, { recursive: true });
  fs.writeFileSync(pendingPath, candidate, { mode: 0o600 });
  const unlockPath = path.join(stateDir, 'edit-unlock-request');
  writeUnlockRecord(unlockPath, {
    started: Math.floor(Date.now() / 1000) - 13 * 3600,
    op: 'commit-config',
    target: 'blocker.conf',
    extra: crypto.createHash('sha256').update(candidate).digest('hex'),
  });
  const f = writeExec(
    path.join(sbox, 'edit-cc-rb.sh'),
    bg
      .buildBlockerEditScript(false)
      .replace('[[ "$(id -u)" -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }', '# bypass root')
      .replaceAll('/etc/blocker-adulte/blocker.conf', confPath)
      .replaceAll('/var/lib/blocker-adulte', stateDir)
      .replaceAll('/run/blocker-adulte', runDir)
  );
  const env = { ...process.env, PATH: `${mockBin}:${process.env.PATH}` };
  const r = spawnSync('bash', [f, 'commit-config'], { env, encoding: 'utf8' });
  assert(r.status === 1, 'commit-config fails when service restart fails');
  assert(
    r.stderr.includes('previous configuration restored; pending candidate and cooling-off request kept for retry'),
    'commit-config rollback reports that previous config and pending state are kept'
  );
  assert(fs.readFileSync(confPath, 'utf8') === origConf, 'commit-config rollback restored previous blocker.conf');
  assert(fs.readFileSync(path.join(baseDir, 'blocker.conf'), 'utf8') === origConf, 'commit-config rollback refreshed baseline with previous config');
  assert(
    fs.readFileSync(path.join(baseDir, 'blocker.conf.sha256'), 'utf8').startsWith(
      crypto.createHash('sha256').update(origConf).digest('hex')
    ),
    'commit-config rollback restored baseline SHA-256 for previous config'
  );
  assert(
    fs.existsSync(pendingPath) && fs.readFileSync(pendingPath, 'utf8') === candidate,
    'commit-config rollback keeps pending candidate for retry'
  );
  assert(fs.existsSync(unlockPath), 'commit-config rollback keeps cooling-off unlock request for retry');
  assert(
    fs.readFileSync(restartLog, 'utf8').split('\n').filter((l) => l.startsWith('restart ')).length >= 2,
    'commit-config rollback retried service restart after restoring previous config'
  );
}

// 4p-ter. commit-config removes a first-time blocker.conf if baseline refresh fails without backup
{
  const sbox = path.join(tmp, 'edit-cc-nobackup');
  const stateDir = path.join(sbox, 'state');
  const baseDir = path.join(stateDir, 'baseline');
  const runDir = path.join(sbox, 'run');
  const mockBin = path.join(sbox, 'bin');
  fs.mkdirSync(baseDir, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });
  fs.mkdirSync(mockBin, { recursive: true });
  writeExec(path.join(mockBin, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n');
  writeExec(path.join(mockBin, 'chattr'), '#!/usr/bin/env bash\nexit 0\n');
  const confPath = path.join(sbox, 'blocker.conf');
  const persoPath = path.join(stateDir, 'blocklists', '50-perso.conf');
  fs.mkdirSync(path.dirname(persoPath), { recursive: true });
  fs.writeFileSync(persoPath, 'address=/existing.example/#\n');
  const f = writeExec(
    path.join(sbox, 'edit-cc-nobackup.sh'),
    bg
      .buildBlockerEditScript(false)
      .replace('[[ "$(id -u)" -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }', '# bypass root')
      .replaceAll('/etc/blocker-adulte/blocker.conf', confPath)
      .replaceAll('/var/lib/blocker-adulte', stateDir)
      .replaceAll('/run/blocker-adulte', runDir)
      .replace('require_locks "commit-config" "blocker.conf" "${pending_hash}"', ': # bypass locks')
      .replace('if ! write_baseline_copy "${PERSO}" "50-perso.conf"; then', 'if ! false; then')
  );
  const cand = path.join(sbox, 'candidate.conf');
  fs.writeFileSync(cand, 'BLOCKER_COOLING_OFF_HOURS="0"\nBLOCKER_PARTNER_SHA256=""\n');
  const r = spawnSync('bash', [f, 'commit-config', cand], {
    env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  assert(
    r.status === 1 &&
      r.stderr.includes('failed configuration removed') &&
      !fs.existsSync(confPath) &&
      !fs.existsSync(path.join(baseDir, 'blocker.conf')) &&
      !fs.existsSync(path.join(baseDir, 'blocker.conf.sha256')),
    'commit-config removes first-time blocker.conf and its baseline when baseline refresh fails without backup'
  );
}

// 4q. End-to-end sandboxed INSTALLER (ALL 6 OS families) + 4-phase UNINSTALL (debian & atomic)
{
  const rewritePaths = (script, root) => {
    const map = [
      ['/etc/blocker-adulte', path.join(root, 'etc/blocker-adulte')],
      ['/etc/nftables/blocker-adulte', path.join(root, 'etc/nftables/blocker-adulte')],
      ['/etc/nftables.conf', path.join(root, 'etc/nftables.conf')],
      ['/etc/sysconfig/nftables.conf', path.join(root, 'etc/sysconfig/nftables.conf')],
      ['/etc/nftables', path.join(root, 'etc/nftables')],
      ['/etc/dnsmasq.d', path.join(root, 'etc/dnsmasq.d')],
      ['/etc/systemd/resolved.conf.d', path.join(root, 'etc/systemd/resolved.conf.d')],
      ['/etc/systemd/system', path.join(root, 'etc/systemd/system')],
      ['/etc/NetworkManager/dispatcher.d', path.join(root, 'etc/NetworkManager/dispatcher.d')],
      ['/etc/apparmor.d', path.join(root, 'etc/apparmor.d')],
      ['/etc/opensnitchd/rules', path.join(root, 'etc/opensnitchd/rules')],
      ['/etc/sudoers.d', path.join(root, 'etc/sudoers.d')],
      ['/etc/polkit-1/rules.d', path.join(root, 'etc/polkit-1/rules.d')],
      ['/etc/audit/rules.d', path.join(root, 'etc/audit/rules.d')],
      ['/etc/firefox/policies', path.join(root, 'etc/firefox/policies')],
      ['/etc/opt/chrome/policies', path.join(root, 'etc/opt/chrome/policies')],
      ['/etc/chromium-browser/policies', path.join(root, 'etc/chromium-browser/policies')],
      ['/etc/chromium/policies', path.join(root, 'etc/chromium/policies')],
      ['/etc/opt/chromium/policies', path.join(root, 'etc/opt/chromium/policies')],
      ['/etc/brave/policies', path.join(root, 'etc/brave/policies')],
      ['/etc/opt/edge/policies', path.join(root, 'etc/opt/edge/policies')],
      ['/etc/initramfs-tools', path.join(root, 'etc/initramfs-tools')],
      ['/etc/dracut.conf.d', path.join(root, 'etc/dracut.conf.d')],
      ['/etc/initcpio', path.join(root, 'etc/initcpio')],
      ['/etc/mkinitcpio.conf.avant-blocker-adulte', path.join(root, 'etc/mkinitcpio.conf.avant-blocker-adulte')],
      ['/etc/mkinitcpio.conf', path.join(root, 'etc/mkinitcpio.conf')],
      ['/etc/hosts', path.join(root, 'etc/hosts')],
      ['/usr/local/lib/blocker-adulte', path.join(root, 'usr/local/lib/blocker-adulte')],
      ['/usr/local/share/blocker-adulte', path.join(root, 'usr/local/share/blocker-adulte')],
      ['/usr/local/sbin', path.join(root, 'usr/local/sbin')],
      ['/usr/lib/blocker-adulte', path.join(root, 'usr/lib/blocker-adulte')],
      ['/usr/share/blocker-adulte', path.join(root, 'usr/share/blocker-adulte')],
      ['/usr/lib/dracut/modules.d', path.join(root, 'usr/lib/dracut/modules.d')],
      ['/usr/sbin/blocker-', path.join(root, 'usr/sbin/blocker-')],
      ['/usr/sbin', path.join(root, 'usr/sbin')],
      ['/var/lib/blocker-adulte', path.join(root, 'var/lib/blocker-adulte')],
      ['/run/systemd/system', path.join(root, 'run/systemd/system')],
      ['/run/blocker-adulte-install.lock', path.join(root, 'run/blocker-adulte-install.lock')],
      ['/run/blocker-adulte', path.join(root, 'run/blocker-adulte')],
    ];
    let out = script
      .replace('[[ "$(id -u)" -eq 0 ]] || { echo "Must be run as root (sudo)." >&2; exit 1; }', '# sandbox root bypass')
      .replace('[[ "$(id -u)" -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }', '# sandbox root bypass')
      .replaceAll('/usr/sbin/dnsmasq', path.join(root, 'mock-bin/dnsmasq'))
      .replaceAll('/usr/sbin/nologin', '/bin/false')
      .replaceAll('/home/*', `${path.join(root, 'home')}/*`);
    // Protect already-rewritten root paths by substituting longer prefixes first using placeholders
    const tokens = [];
    for (let i = 0; i < map.length; i += 1) {
      const [from, to] = map[i];
      const ph = `__SZ_PATH_${i}__`;
      tokens.push([ph, to]);
      out = out.replaceAll(from, ph);
    }
    for (const [ph, to] of tokens) out = out.replaceAll(ph, to);
    return out;
  };

  for (const fam of FAMILIES) {
    const sbox = path.join(tmp, `e2e-${fam}`);
    const root = path.join(sbox, 'root');
    const mockBin = path.join(root, 'mock-bin');
    fs.mkdirSync(mockBin, { recursive: true });
    fs.mkdirSync(path.join(root, 'etc/opensnitchd/rules'), { recursive: true });
    fs.mkdirSync(path.join(root, 'etc/NetworkManager/dispatcher.d'), { recursive: true });
    fs.mkdirSync(path.join(root, 'etc/sysconfig'), { recursive: true });
    fs.mkdirSync(path.join(root, 'home'), { recursive: true });
    fs.mkdirSync(path.join(root, 'usr/sbin'), { recursive: true });
    // Simulate a running systemd inside the sandbox so Alpine fail-fast/guards never depend on the host
    fs.mkdirSync(path.join(root, 'etc/firefox/policies'), { recursive: true });
    fs.mkdirSync(path.join(root, 'run/systemd/system'), { recursive: true });
    fs.writeFileSync(path.join(root, 'etc/hosts'), '127.0.0.1 localhost\n');
    const origFirefoxPolicy =
      JSON.stringify({
        policies: {
          SearchBar: 'use-address-bar',
          Preferences: { 'browser.startup.homepage': 'https://example.org' },
        },
      }) + '\n';
    fs.writeFileSync(path.join(root, 'etc/firefox/policies/policies.json'), origFirefoxPolicy);
    if (fam === 'arch') {
      fs.writeFileSync(
        path.join(root, 'etc/mkinitcpio.conf'),
        'HOOKS=(base udev autodetect modconf block filesystems keyboard fsck blocker-adulte-extra my-blocker-adulte) # keep  two spaces and (paren ) intact\n# (default) HOOKS=(base udev)\n# commented HOOKS=(base)\n'
      );
    }
    const nftPersist = fam === 'rhel' || fam === 'atomic' ? 'etc/sysconfig/nftables.conf' : 'etc/nftables.conf';
    fs.writeFileSync(path.join(root, nftPersist), '# user existing rule\nflush ruleset\n');

    const cmdLog = path.join(sbox, 'cmds.log');
    for (const tool of ['apt-get', 'dnf', 'rpm-ostree', 'pacman', 'zypper', 'apk', 'useradd', 'userdel', 'groupdel', 'deluser', 'augenrules', 'semanage', 'chcon', 'apparmor_parser', 'update-initramfs', 'dracut', 'mkinitcpio', 'chattr', 'logger', 'NetworkManager']) {
      writeExec(path.join(mockBin, tool), `#!/usr/bin/env bash\necho "${tool}: $*" >> "${cmdLog}"\nexit 0\n`);
    }
    writeExec(path.join(mockBin, 'dnsmasq'), `#!/usr/bin/env bash\necho "dnsmasq: $*" >> "${cmdLog}"\nexit 0\n`);
    writeExec(
      path.join(mockBin, 'nft'),
      `#!/usr/bin/env bash
echo "nft: $*" >> "${cmdLog}"
if [[ "$1" == "delete" ]]; then exit 1; fi
exit 0
`
    );
    writeExec(path.join(mockBin, 'systemctl'), `#!/usr/bin/env bash\necho "systemctl: $*" >> "${cmdLog}"\nexit 0\n`);
    writeExec(
      path.join(mockBin, 'restorecon'),
      `#!/usr/bin/env bash
echo "restorecon: $*" >> "${cmdLog}"
if [[ "$*" == *"systemd/system"* ]]; then
  for u in blocker-resolver.service blocker-guard.service blocker-selfheal.timer blocker-list-update.timer blocker-policies.path; do
    [[ -f "${root}/etc/systemd/system/$u" ]] || echo "restorecon-missing: $u" >> "${cmdLog}"
  done
fi
exit 0
`
    );
    writeExec(path.join(mockBin, 'getent'), '#!/usr/bin/env bash\nexit 0\n');
    if (fam === 'alpine') {
      writeExec(
        path.join(mockBin, 'getent'),
        `#!/usr/bin/env bash
if [[ "$1" == "passwd" && "$2" == "blocker-adulte" ]]; then
  [[ -f "${root}/user-created" ]] && { echo "blocker-adulte:x:999:999::/nonexistent:/sbin/nologin"; exit 0; }
  exit 2
fi
if [[ "$1" == "group" && "$2" == "blocker-adulte" ]]; then
  [[ -f "${root}/group-created" ]] && { echo "blocker-adulte:x:999:"; exit 0; }
  exit 2
fi
exit 0
`
      );
      writeExec(
        path.join(mockBin, 'addgroup'),
        `#!/usr/bin/env bash
echo "addgroup: $*" >> "${cmdLog}"
touch "${root}/group-created"
exit 0
`
      );
      writeExec(
        path.join(mockBin, 'adduser'),
        `#!/usr/bin/env bash
echo "adduser: $*" >> "${cmdLog}"
touch "${root}/user-created"
exit 0
`
      );
    }
    writeExec(path.join(mockBin, 'dig'), '#!/usr/bin/env bash\necho "0.0.0.0"\n');
    writeExec(path.join(mockBin, 'curl'), '#!/usr/bin/env bash\nexit 22\n');
    writeExec(path.join(mockBin, 'timeout'), '#!/usr/bin/env bash\nexit 1\n');
    writeExec(path.join(mockBin, 'auditctl'), '#!/usr/bin/env bash\necho "blocker-adulte"\n');

    const cfg = {
      ...rp.applyStrictnessProfile(rp.DEFAULT_CONFIG, 'strict'),
      osFamily: fam,
      mkinitcpioHook: fam === 'arch',
      coolingOffHours: 0,
      partnerPasswordHash: '',
    };
    const instScript = rewritePaths(bg.buildSelfContainedInstaller(cfg, PERSONAL), root);
    const instPath = writeExec(path.join(sbox, 'install.sh'), instScript);
    const env = { ...process.env, PATH: `${mockBin}:${process.env.PATH}` };
    // Alpine has no useradd: hide any host useradd so the adduser/addgroup fallback is exercised.
    const runEnv =
      fam === 'alpine'
        ? {
            ...env,
            'BASH_FUNC_command%%':
              '() { if [[ "$1" == "-v" && "$2" == "useradd" ]]; then return 1; fi; builtin command "$@"; }',
          }
        : env;

    const rInst = spawnSync('bash', [instPath], { env: runEnv, encoding: 'utf8' });
    assert(rInst.status === 0, `e2e:${fam}: installer exits 0${rInst.stderr ? ` (${rInst.stderr.slice(0, 200).trim()})` : ''}`);
    const log = fs.existsSync(cmdLog) ? fs.readFileSync(cmdLog, 'utf8') : '';
    const isAtomic = fam === 'atomic';
    const libBase = isAtomic ? 'usr/local/lib/blocker-adulte' : 'usr/lib/blocker-adulte';
    const sbinBase = isAtomic ? 'usr/local/sbin' : 'usr/sbin';

    assert(
      log.includes('restorecon: -Rv') && !log.includes('restorecon-missing:'),
      `e2e:${fam}: SELinux restorecon runs after all systemd units are written`
    );
    if (fam === 'alpine') {
      assert(
        log.includes('addgroup: -S blocker-adulte') &&
          log.includes('adduser: ') &&
          log.includes('-G blocker-adulte blocker-adulte') &&
          !log.includes('useradd:'),
        'e2e:alpine: user creation falls back to addgroup/adduser when useradd is absent'
      );
    }
    assert(fs.existsSync(path.join(root, 'etc/blocker-adulte/blocker.conf')), `e2e:${fam}: blocker.conf created`);
    assert(fs.existsSync(path.join(root, 'var/lib/blocker-adulte/baseline/blocker.conf.sha256')), `e2e:${fam}: baseline sha256 created`);
    assert(fs.existsSync(path.join(root, 'etc/nftables/blocker-adulte-boot.nft')), `e2e:${fam}: boot nft ruleset created`);
    assert(fs.existsSync(path.join(root, 'etc/NetworkManager/dispatcher.d/90-blocker-adulte')), `e2e:${fam}: NM dispatcher deployed`);
    assert(fs.existsSync(path.join(root, 'etc/opensnitchd/rules/sz-deny-tor-stack.json')), `e2e:${fam}: OpenSnitch rules auto-deployed`);
    assert(fs.existsSync(path.join(root, 'etc/chromium-browser/policies/managed/blocker-adulte.json')), `e2e:${fam}: Ubuntu Chromium policy deployed`);
    const deployedFirefox = JSON.parse(fs.readFileSync(path.join(root, 'etc/firefox/policies/policies.json'), 'utf8'));
    assert(
      deployedFirefox.policies &&
        deployedFirefox.policies.DNSOverHTTPS &&
        deployedFirefox.policies.DNSOverHTTPS.Enabled === false &&
        deployedFirefox.policies.Proxy &&
        deployedFirefox.policies.Proxy.Mode === 'system' &&
        deployedFirefox.policies.SearchBar === 'use-address-bar' &&
        deployedFirefox.policies.Preferences &&
        deployedFirefox.policies.Preferences['browser.startup.homepage'] === 'https://example.org' &&
        deployedFirefox.policies.Preferences['network.trr.mode'].Value === 5,
      `e2e:${fam}: Firefox policy merges existing user keys while enforcing SafeZone keys`
    );
    assert(
      fs.readFileSync(path.join(root, 'var/lib/blocker-adulte/backups/firefox-policies.json'), 'utf8') === origFirefoxPolicy &&
        fs.existsSync(path.join(root, 'var/lib/blocker-adulte/backups/dnsmasq.state')) &&
        fs.existsSync(path.join(root, 'var/lib/blocker-adulte/backups/nftables.state')) &&
        fs.existsSync(path.join(root, 'var/lib/blocker-adulte/backups/nftables-persist.conf')),
      `e2e:${fam}: durable backups of Firefox policy, nftables persist and service states created`
    );
    assert(fs.existsSync(path.join(root, libBase, 'blocker-selfheal')), `e2e:${fam}: blocker-selfheal installed`);
    assert(fs.existsSync(path.join(root, sbinBase, 'blocker-edit')), `e2e:${fam}: blocker-edit installed`);
    const resolverUnit = path.join(root, 'etc/systemd/system/blocker-resolver.service');
    assert(
      fs.existsSync(resolverUnit) && fs.readFileSync(resolverUnit, 'utf8').includes('RuntimeDirectory=blocker-adulte'),
      `e2e:${fam}: resolver has RuntimeDirectory=blocker-adulte`
    );
    const updTimerUnit = path.join(root, 'etc/systemd/system/blocker-list-update.timer');
    if (fs.existsSync(updTimerUnit)) {
      const tText = fs.readFileSync(updTimerUnit, 'utf8');
      assert(tText.includes('OnUnitActiveSec=12h') && tText.includes('RandomizedDelaySec=15min') && tText.includes('Persistent=true'), `e2e:${fam}: list-update timer runs every 12h with jitter & catch-up`);
    }
    assert(log.includes('systemctl: enable nftables.service'), `e2e:${fam}: nftables.service enabled on boot`);
    assert(log.includes('nft: -c -f') && log.includes('blocker-adulte-boot.nft'), `e2e:${fam}: boot nft validated via nft -c -f`);
    if (fam === 'arch') {
      const mkConf = fs.readFileSync(path.join(root, 'etc/mkinitcpio.conf'), 'utf8');
      assert(
        mkConf.includes(
          'HOOKS=(base udev autodetect modconf block filesystems keyboard fsck blocker-adulte-extra my-blocker-adulte blocker-adulte) # keep  two spaces and (paren ) intact'
        ) &&
          mkConf.includes('# (default) HOOKS=(base udev)') &&
          mkConf.includes('# commented HOOKS=(base)'),
        `e2e:arch: blocker-adulte hook added only to active HOOKS (prefix lookalikes & comments untouched)`
      );
      assert(!fs.existsSync(path.join(root, 'etc/mkinitcpio.conf.avant-blocker-adulte')), `e2e:arch: no stale mkinitcpio backup created`);
      assert(log.includes('mkinitcpio: -P'), `e2e:arch: mkinitcpio -P executed`);
    }
    if (isAtomic) {
      assert(log.includes('restorecon:'), `e2e:atomic: SELinux restorecon executed`);
      assert(fs.existsSync(path.join(root, 'usr/local/sbin/blocker-os-upgrade')), `e2e:atomic: blocker-os-upgrade installed`);
      assert(fs.existsSync(path.join(root, 'etc/dracut.conf.d/99-blocker-adulte.conf')), `e2e:atomic: dracut drop-in created`);
    }

    // Full 4-phase uninstall cycle on debian, atomic & arch
    if (fam === 'debian' || fam === 'atomic' || fam === 'arch') {
      const uninstPath = path.join(root, sbinBase, 'blocker-uninstall');
      // Make installed uninstall script sandbox-safe (it already has rewritten paths from installer!)
      const uninstContent = rewritePaths(bg.buildHardenedUninstallScript(cfg), root);
      writeExec(uninstPath, uninstContent);
      if (fam === 'arch') {
        // Simulate a user change made after install: must survive uninstall (only the hook token is removed)
        const mkNow = fs.readFileSync(path.join(root, 'etc/mkinitcpio.conf'), 'utf8');
        fs.writeFileSync(path.join(root, 'etc/mkinitcpio.conf'), mkNow.replace(' blocker-adulte)', ' blocker-adulte btrfs)'));
      }
      // Simulate lockdown drop-ins that phase 3 must remove
      fs.mkdirSync(path.join(root, 'etc/sudoers.d'), { recursive: true });
      fs.mkdirSync(path.join(root, 'etc/polkit-1/rules.d'), { recursive: true });
      fs.writeFileSync(path.join(root, 'etc/sudoers.d/zz-blocker-deny-alice'), 'alice ALL=(ALL:ALL) !ALL\n');
      fs.writeFileSync(path.join(root, 'etc/polkit-1/rules.d/49-blocker-deny-alice.rules'), 'polkit.addRule(function(){});\n');

      for (const phase of ['1', '2', '3', '4']) {
        const rTok = spawnSync('bash', [uninstPath, phase], { env, encoding: 'utf8' });
        const tm = rTok.stdout.match(new RegExp(`Phase ${phase} token: ([A-Z2-9]{6})`));
        assert(rTok.status === 0 && Boolean(tm), `e2e:${fam}: uninstall phase ${phase} issued token`);
        const rDo = spawnSync('bash', [uninstPath, phase, tm[1]], { env, encoding: 'utf8' });
        assert(rDo.status === 0 && rDo.stdout.includes(`Phase ${phase} done`), `e2e:${fam}: uninstall phase ${phase} completed`);
        if (fam === 'arch' && phase === '4') {
          assert(rDo.stdout.includes('mkinitcpio -P rebuilt initramfs without blocker-adulte hook'), 'e2e:arch: uninstall rebuilds initramfs after stripping hook');
        }
      }

      // Assert ZERO critical leftovers & user's nftables rule preserved
      for (const gone of [
        'etc/blocker-adulte',
        'etc/nftables/blocker-adulte.nft',
        'etc/nftables/blocker-adulte-boot.nft',
        'etc/nftables/blocker-adulte-tunnels.nft',
        'etc/dnsmasq.d/blocker-adulte.conf',
        'etc/systemd/resolved.conf.d/blocker-adulte.conf',
        'etc/NetworkManager/dispatcher.d/90-blocker-adulte',
        'etc/opensnitchd/rules/sz-deny-tor-stack.json',
        'etc/opensnitchd/rules/sz-deny-vpn-binaries.json',
        'etc/opensnitchd/rules/sz-deny-proxies.json',
        'etc/audit/rules.d/blocker-adulte.rules',
        'etc/sudoers.d/zz-blocker-deny-alice',
        'etc/polkit-1/rules.d/49-blocker-deny-alice.rules',
        'etc/systemd/system/blocker-resolver.service',
        'etc/chromium-browser/policies/managed/blocker-adulte.json',
        'var/lib/blocker-adulte',
        'run/blocker-adulte',
        libBase,
        `${sbinBase}/blocker-audit`,
        `${sbinBase}/blocker-edit`,
        `${sbinBase}/blocker-uninstall`,
      ]) {
        assert(!fs.existsSync(path.join(root, gone)), `e2e:${fam}: uninstall removed /${gone}`);
      }
      assert(
        fs.readFileSync(path.join(root, 'etc/firefox/policies/policies.json'), 'utf8') === origFirefoxPolicy,
        `e2e:${fam}: uninstall restored original Firefox policies.json byte-for-byte`
      );
      const unLog = fs.readFileSync(cmdLog, 'utf8');
      assert(
        unLog.includes('systemctl: enable dnsmasq.service') &&
          unLog.includes('systemctl: start dnsmasq.service') &&
          unLog.includes('systemctl: start nftables.service'),
        `e2e:${fam}: uninstall restored pre-install dnsmasq/nftables service state`
      );
      assert(
        unLog.includes('nft: delete table ip blocker_adulte_nat'),
        `e2e:${fam}: uninstall tolerates nft delete failing on already-absent tables`
      );
      if (fam === 'debian') {
        assert(!fs.existsSync(path.join(root, 'etc/initramfs-tools/hooks/blocker-adulte')), 'e2e:debian: uninstall removed initramfs hook');
        assert(!fs.existsSync(path.join(root, 'etc/initramfs-tools/scripts/init-bottom/blocker-adulte')), 'e2e:debian: uninstall removed init-bottom hook');
      } else if (fam === 'atomic') {
        assert(!fs.existsSync(path.join(root, 'etc/dracut.conf.d/99-blocker-adulte.conf')), 'e2e:atomic: uninstall removed dracut drop-in');
        assert(!fs.existsSync(path.join(root, 'usr/local/sbin/blocker-os-upgrade')), 'e2e:atomic: uninstall removed blocker-os-upgrade');
      } else {
        const mkAfter = fs.readFileSync(path.join(root, 'etc/mkinitcpio.conf'), 'utf8');
        assert(
          mkAfter ===
            'HOOKS=(base udev autodetect modconf block filesystems keyboard fsck blocker-adulte-extra my-blocker-adulte btrfs) # keep  two spaces and (paren ) intact\n# (default) HOOKS=(base udev)\n# commented HOOKS=(base)\n' &&
            !/(^|[\s(])blocker-adulte([\s)]|$)/m.test(mkAfter.replace(/^#.*$/gm, '')) &&
            !fs.existsSync(path.join(root, 'etc/mkinitcpio.conf.avant-blocker-adulte')),
          'e2e:arch: uninstall strips only the standalone blocker-adulte token, preserves prefix lookalikes, later changes & comments'
        );
        assert(!fs.existsSync(path.join(root, 'etc/initcpio/hooks/blocker-adulte')) && !fs.existsSync(path.join(root, 'etc/initcpio/install/blocker-adulte')), 'e2e:arch: uninstall removed initcpio hook files');
      }
      const nftAfter = fs.readFileSync(path.join(root, nftPersist), 'utf8');
      assert(nftAfter.includes('flush ruleset') && !nftAfter.includes('blocker-adulte'), `e2e:${fam}: nftPersistFile cleaned while keeping user rules`);
    }
  }

  // 4q-bis. ATOMIC first-pass layering: missing tools => rpm-ostree install, exit 0, NO rollback, NO files
  {
    const sbox = path.join(tmp, 'atomic-layering');
    const root = path.join(sbox, 'root');
    const minBin = path.join(root, 'min-bin');
    const sandboxTmp = path.join(sbox, 'tmp');
    fs.mkdirSync(minBin, { recursive: true });
    fs.mkdirSync(sandboxTmp, { recursive: true });
    fs.mkdirSync(path.join(root, 'etc'), { recursive: true });
    fs.mkdirSync(path.join(root, 'var/lib'), { recursive: true });
    fs.mkdirSync(path.join(root, 'run'), { recursive: true });
    const cmdLog = path.join(sbox, 'cmds.log');
    // Restricted PATH: only the utilities the installer needs before step 1,
    // deliberately WITHOUT dnsmasq/nft/dig/curl/chattr/auditctl.
    const keep = ['bash', 'env', 'id', 'flock', 'mkdir', 'dirname', 'mktemp', 'cp', 'grep', 'rm', 'cat'];
    for (const tool of keep) {
      const src = spawnSync('bash', ['-lc', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
      if (src) fs.symlinkSync(src, path.join(minBin, tool));
    }
    writeExec(path.join(minBin, 'rpm-ostree'), `#!/usr/bin/env bash\necho "rpm-ostree: $*" >> "${cmdLog}"\nexit 0\n`);

    const cfg = {
      ...rp.applyStrictnessProfile(rp.DEFAULT_CONFIG, 'strict'),
      osFamily: 'atomic',
      coolingOffHours: 0,
      partnerPasswordHash: '',
    };
    const instScript = rewritePaths(bg.buildSelfContainedInstaller(cfg, PERSONAL), root);
    const instPath = writeExec(path.join(sbox, 'install.sh'), instScript);
    const env = { ...process.env, PATH: minBin, TMPDIR: sandboxTmp };
    const r = spawnSync('bash', [instPath], { env, encoding: 'utf8' });
    const log = fs.existsSync(cmdLog) ? fs.readFileSync(cmdLog, 'utf8') : '';

    assert(r.status === 0, `atomic-layering: first pass exits 0 (${r.stderr.slice(0, 200).trim()})`);
    assert(r.stdout.includes('Layering missing packages via rpm-ostree'), 'atomic-layering: reports package layering');
    assert(r.stdout.includes('Reboot your Fedora Silverblue system, then re-run'), 'atomic-layering: instructs reboot + second pass');
    assert(!r.stderr.includes('[ROLLBACK]'), 'atomic-layering: no false rollback on clean layering exit');
    assert(log.includes('rpm-ostree: install --idempotent --allow-inactive'), 'atomic-layering: invokes rpm-ostree install');
    for (const pkg of ['dnsmasq', 'nftables', 'bind-utils', 'curl', 'e2fsprogs', 'diffutils', 'audit']) {
      assert(log.includes(pkg), `atomic-layering: layers missing package ${pkg}`);
    }
    assert(!fs.existsSync(path.join(root, 'etc/blocker-adulte')), 'atomic-layering: no blocker.conf written on first pass');
    assert(!fs.existsSync(path.join(root, 'etc/systemd/system/blocker-resolver.service')), 'atomic-layering: no systemd unit written on first pass');
    assert(fs.readdirSync(sandboxTmp).length === 0, 'atomic-layering: temporary staging dir cleaned up');
  }

  // 4r. ATOMIC ROLLBACK TESTS (either ALL installs, or NOTHING stays on disk!)
  for (const failMode of ['nft-check', 'dnsmasq-test', 'systemctl-enable']) {
    const sbox = path.join(tmp, `atomic-rb-${failMode}`);
    const root = path.join(sbox, 'root');
    const mockBin = path.join(root, 'mock-bin');
    fs.mkdirSync(mockBin, { recursive: true });
    fs.mkdirSync(path.join(root, 'run'), { recursive: true });
    fs.mkdirSync(path.join(root, 'etc/opensnitchd/rules'), { recursive: true });
    fs.mkdirSync(path.join(root, 'etc/NetworkManager/dispatcher.d'), { recursive: true });
    fs.mkdirSync(path.join(root, 'home'), { recursive: true });
    const origNftConf = '# original user nftables\nflush ruleset\n';
    fs.writeFileSync(path.join(root, 'etc/nftables.conf'), origNftConf);
    fs.writeFileSync(path.join(root, 'etc/hosts'), '127.0.0.1 localhost\n');

    const cmdLog = path.join(sbox, 'rb.log');
    for (const tool of ['apt-get', 'useradd', 'userdel', 'groupdel', 'deluser', 'augenrules', 'restorecon', 'update-initramfs', 'chattr', 'logger', 'NetworkManager']) {
      writeExec(path.join(mockBin, tool), `#!/usr/bin/env bash\necho "${tool}: $*" >> "${cmdLog}"\nexit 0\n`);
    }
    // Simulate blocker-adulte user NOT existing before install so rollback must remove it
    writeExec(path.join(mockBin, 'getent'), '#!/usr/bin/env bash\nexit 2\n');
    writeExec(
      path.join(mockBin, 'nft'),
      `#!/usr/bin/env bash\necho "nft: $*" >> "${cmdLog}"\n${failMode === 'nft-check' ? 'if [[ "$1" == "-c" ]]; then echo "simulated nft syntax error" >&2; exit 1; fi\n' : ''}exit 0\n`
    );
    writeExec(
      path.join(mockBin, 'dnsmasq'),
      `#!/usr/bin/env bash\necho "dnsmasq: $*" >> "${cmdLog}"\n${failMode === 'dnsmasq-test' ? 'if [[ "$1" == "--test" ]]; then echo "simulated dnsmasq error" >&2; exit 1; fi\n' : ''}exit 0\n`
    );
    writeExec(
      path.join(mockBin, 'systemctl'),
      `#!/usr/bin/env bash\necho "systemctl: $*" >> "${cmdLog}"\n${failMode === 'systemctl-enable' ? 'if [[ "$1" == "enable" && "$2" == "--now" ]]; then echo "simulated systemd failure" >&2; exit 1; fi\n' : ''}exit 0\n`
    );
    writeExec(path.join(mockBin, 'dig'), '#!/usr/bin/env bash\necho "0.0.0.0"\n');
    writeExec(path.join(mockBin, 'curl'), '#!/usr/bin/env bash\nexit 22\n');
    writeExec(path.join(mockBin, 'timeout'), '#!/usr/bin/env bash\nexit 1\n');
    writeExec(path.join(mockBin, 'auditctl'), '#!/usr/bin/env bash\nexit 0\n');

    const cfg = { ...rp.applyStrictnessProfile(rp.DEFAULT_CONFIG, 'strict'), osFamily: 'debian' };
    const instPath = writeExec(path.join(sbox, 'install.sh'), rewritePaths(bg.buildSelfContainedInstaller(cfg, PERSONAL), root));
    const env = { ...process.env, PATH: `${mockBin}:${process.env.PATH}` };
    const r = spawnSync('bash', [instPath], { env, encoding: 'utf8' });
    const log = fs.readFileSync(cmdLog, 'utf8');

    assert(r.status !== 0, `atomic-rb:${failMode}: exits non-zero on failure`);
    assert(r.stderr.includes('[ROLLBACK] Complete'), `atomic-rb:${failMode}: executes full rollback`);
    assert(fs.readFileSync(path.join(root, 'etc/nftables.conf'), 'utf8') === origNftConf, `atomic-rb:${failMode}: restored /etc/nftables.conf byte-for-byte`);
    assert(log.includes('deluser: --system blocker-adulte'), `atomic-rb:${failMode}: removed newly created blocker-adulte user`);
    assert(log.includes('systemctl: restart systemd-resolved'), `atomic-rb:${failMode}: restarted systemd-resolved`);
    if (failMode === 'nft-check') {
      assert(!log.includes('update-initramfs: -u'), 'atomic-rb:nft-check: did NOT run unnecessary initramfs rebuild');
    } else {
      assert(log.includes('update-initramfs: -u'), `atomic-rb:${failMode}: reverted initramfs after late failure`);
    }
    for (const gone of [
      'etc/blocker-adulte',
      'etc/nftables/blocker-adulte.nft',
      'etc/nftables/blocker-adulte-boot.nft',
      'etc/nftables/blocker-adulte-tunnels.nft',
      'etc/dnsmasq.d/blocker-adulte.conf',
      'etc/systemd/resolved.conf.d/blocker-adulte.conf',
      'etc/NetworkManager/dispatcher.d/90-blocker-adulte',
      'etc/opensnitchd/rules/sz-deny-tor-stack.json',
      'etc/audit/rules.d/blocker-adulte.rules',
      'etc/systemd/system/blocker-resolver.service',
      'etc/initramfs-tools/hooks/blocker-adulte',
      'var/lib/blocker-adulte',
      'run/blocker-adulte',
      'usr/lib/blocker-adulte',
      'usr/sbin/blocker-audit',
      'usr/sbin/blocker-edit',
      'usr/sbin/blocker-uninstall',
    ]) {
      assert(!fs.existsSync(path.join(root, gone)), `atomic-rb:${failMode}: zero leftover /${gone}`);
    }
  }

  // 4s. Anti-truncation guard in blocker-list-update (>50% shrink rejected unless forced)
  {
    const sbox = path.join(tmp, 'trunc-sbox');
    const mockBin = path.join(sbox, 'bin');
    const stateDir = path.join(sbox, 'state');
    const blDir = path.join(stateDir, 'blocklists');
    fs.mkdirSync(mockBin, { recursive: true });
    fs.mkdirSync(blDir, { recursive: true });
    const prevLines = Array.from({ length: 1200 }, (_, i) => `address=/old${i}.example.com/#`).join('\n') + '\n';
    fs.writeFileSync(path.join(blDir, '20-combined.conf'), prevLines);
    fs.writeFileSync(path.join(sbox, 'blocker.conf'), 'BLOCKER_LIST_SOURCES="hosts|https://mock.local/partial.txt"\n');
    writeExec(path.join(mockBin, 'blocker-safesearch'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(path.join(mockBin, 'dnsmasq'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(path.join(mockBin, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(path.join(mockBin, 'logger'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(
      path.join(mockBin, 'curl'),
      `#!/usr/bin/env bash\nout=""\nwhile [[ $# -gt 0 ]]; do [[ "$1" == "-o" ]] && { out="$2"; shift 2; } || shift; done\nawk 'BEGIN{for(i=1;i<=550;i++) print "0.0.0.0 partial" i ".example.com"}' > "$out"\n`
    );
    const f = writeExec(
      path.join(sbox, 'upd.sh'),
      bg
        .buildListUpdateScript(false)
        .replaceAll('/etc/blocker-adulte/blocker.conf', path.join(sbox, 'blocker.conf'))
        .replaceAll('/var/lib/blocker-adulte', stateDir)
        .replaceAll('/usr/lib/blocker-adulte/blocker-safesearch', path.join(mockBin, 'blocker-safesearch'))
    );
    const rShrink = spawnSync('bash', [f], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
    assert(rShrink.status === 1 && rShrink.stderr.includes('suspicious drop'), 'list-update rejects >50% shrink (1200 -> 550)');
    assert(fs.readFileSync(path.join(blDir, '20-combined.conf'), 'utf8').includes('old1199.example.com'), 'list-update keeps 1200-rule list intact');

    // Explicit force override allowed
    const rForce = spawnSync('bash', [f], { env: { ...process.env, BLOCKER_FORCE_LIST_UPDATE: '1', PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
    assert(rForce.status === 0 && rForce.stdout.includes('550 unique rules active'), 'list-update allows intentional shrink when BLOCKER_FORCE_LIST_UPDATE=1');
  }

  // 4t. Blocklist freshness check in blocker-audit
  {
    const sbox = path.join(tmp, 'fresh-sbox');
    const mockBin = path.join(sbox, 'bin');
    fs.mkdirSync(mockBin, { recursive: true });
    const combFile = path.join(sbox, '20-combined.conf');
    fs.writeFileSync(combFile, 'address=/a.example/#\naddress=/b.example/#\n');
    writeExec(path.join(mockBin, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(path.join(mockBin, 'nft'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(path.join(mockBin, 'timeout'), '#!/usr/bin/env bash\nexit 1\n');
    writeExec(path.join(mockBin, 'auditctl'), '#!/usr/bin/env bash\nexit 0\n');
    const f = writeExec(
      path.join(sbox, 'audit-fresh.sh'),
      bg
        .buildAuditScript(false)
        .replaceAll('/var/lib/blocker-adulte/blocklists/20-combined.conf', combFile)
        .replaceAll('/var/lib/blocker-adulte/list-update-status', path.join(sbox, 'list-update-status'))
    );
    const rFresh = spawnSync('bash', [f], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
    assert(rFresh.stdout.includes('Combined blocklist fresh: 2 rules'), 'blocker-audit reports fresh combined blocklist');
    assert(rFresh.stdout.includes('last success: 20'), 'blocker-audit displays last-success date (mtime fallback)');
    // Backdate mtime by 96h
    const oldTime = new Date(Date.now() - 96 * 3600 * 1000);
    fs.utimesSync(combFile, oldTime, oldTime);
    const rStale = spawnSync('bash', [f], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
    assert(rStale.stdout.includes('Combined blocklist stale'), 'blocker-audit warns on >72h stale combined blocklist');
  }

  // 4w. Section 5 list-update: source-loss signal, max download size, persistent status/last success
  {
    const sbox = path.join(tmp, 'list5-sbox');
    const mockBin = path.join(sbox, 'bin');
    const stateDir = path.join(sbox, 'state');
    const blDir = path.join(stateDir, 'blocklists');
    fs.mkdirSync(mockBin, { recursive: true });
    fs.mkdirSync(blDir, { recursive: true });
    fs.writeFileSync(
      path.join(sbox, 'blocker.conf'),
      'BLOCKER_LIST_SOURCES="hosts|https://good.example/list.txt\nhosts|https://down.example/list.txt"\n'
    );
    const curlLog = path.join(sbox, 'curl-args.log');
    writeExec(path.join(mockBin, 'blocker-safesearch'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(path.join(mockBin, 'dnsmasq'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(path.join(mockBin, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(path.join(mockBin, 'logger'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(
      path.join(mockBin, 'curl'),
      `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${curlLog}"
out=""; url=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    https://*) url="$1"; shift ;;
    *) shift ;;
  esac
done
if [[ "$url" == *down.example* ]]; then
  echo "curl: (22) simulated 503" >&2
  exit 22
fi
awk 'BEGIN{for(i=1;i<=600;i++) print "0.0.0.0 ok" i ".example.com"}' > "$out"
`
    );
    const fUpd = writeExec(
      path.join(sbox, 'upd5.sh'),
      bg
        .buildListUpdateScript(false)
        .replaceAll('/etc/blocker-adulte/blocker.conf', path.join(sbox, 'blocker.conf'))
        .replaceAll('/var/lib/blocker-adulte', stateDir)
        .replaceAll('/usr/lib/blocker-adulte/blocker-safesearch', path.join(mockBin, 'blocker-safesearch'))
    );
    const envUpd = {
      ...process.env,
      PATH: `${mockBin}:${process.env.PATH}`,
      // Caller env overrides must be ignored; limits come only from blocker.conf.
      BLOCKER_LIST_MAX_BYTES: '1000',
      BLOCKER_LIST_TIMEOUT: '1',
    };
    const rOneLost = spawnSync('bash', [fUpd], { env: envUpd, encoding: 'utf8' });
    const statusFile = path.join(stateDir, 'list-update-status');
    const status1 = fs.readFileSync(statusFile, 'utf8');
    assert(
      rOneLost.status === 0 && rOneLost.stdout.includes('600 unique rules active'),
      'list-update succeeds with remaining source when one source is lost'
    );
    assert(
      !fs.existsSync(path.join(stateDir, 'list-update-in-progress')),
      'list-update removes its in-progress lock on exit'
    );
    assert(
      rOneLost.stderr.includes('source lost https://down.example/list.txt') &&
        rOneLost.stderr.includes('1/2 source(s) lost'),
      'list-update signals a lost source even when total rules remain sufficient'
    );
    assert(
      status1.includes('LAST_RESULT="ok-degraded"') &&
        status1.includes('LAST_SOURCES_TOTAL="2"') &&
        status1.includes('LAST_SOURCES_FAILED="1"') &&
        status1.includes('LAST_FAILED_URLS="https://down.example/list.txt"') &&
        /LAST_SUCCESS="[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]+Z"/.test(status1),
      'list-update persists degraded result, failed URL count and last-success timestamp'
    );
    const argsLog = fs.readFileSync(curlLog, 'utf8');
    assert(
      argsLog.includes("--proto '=https'") || argsLog.includes('--proto =https'),
      'list-update restricts downloads to HTTPS'
    );
    assert(
      argsLog.includes('--max-filesize 52428800') && argsLog.includes('--max-time 60'),
      'list-update uses config defaults for download limits and ignores conflicting caller env'
    );

    // Audit displays last success date and warns about the lost source
    const mockAuditBin = path.join(sbox, 'audit-bin');
    fs.mkdirSync(mockAuditBin, { recursive: true });
    writeExec(path.join(mockAuditBin, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(path.join(mockAuditBin, 'nft'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(path.join(mockAuditBin, 'timeout'), '#!/usr/bin/env bash\nexit 1\n');
    writeExec(path.join(mockAuditBin, 'auditctl'), '#!/usr/bin/env bash\nexit 0\n');
    const fAudit = writeExec(
      path.join(sbox, 'audit5.sh'),
      bg
        .buildAuditScript(false)
        .replaceAll('/var/lib/blocker-adulte/blocklists/20-combined.conf', path.join(blDir, '20-combined.conf'))
        .replaceAll('/var/lib/blocker-adulte/list-update-status', statusFile)
    );
    const rAudit = spawnSync('bash', [fAudit], { env: { ...process.env, PATH: `${mockAuditBin}:${process.env.PATH}` }, encoding: 'utf8' });
    assert(
      rAudit.stdout.includes('List source loss: 1/2 source(s) failed') &&
        rAudit.stdout.includes('https://down.example/list.txt') &&
        rAudit.stdout.includes('last success: 20'),
      'blocker-audit warns on source loss and shows the last-success date'
    );

    // Failed update preserves the previous LAST_SUCCESS
    const prevSuccess = status1.match(/LAST_SUCCESS="([^"]+)"/)[1];
    writeExec(
      path.join(mockBin, 'curl'),
      `#!/usr/bin/env bash
out=""; while [[ $# -gt 0 ]]; do case "$1" in -o) out="$2"; shift 2 ;; *) shift ;; esac; done
: > "$out"; exit 22
`
    );
    const rAllFailed = spawnSync('bash', [fUpd], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
    const status2 = fs.readFileSync(statusFile, 'utf8');
    assert(rAllFailed.status === 1, 'list-update fails when all sources are lost');
    assert(
      status2.includes('LAST_RESULT="rejected-low-count"') && status2.includes(`LAST_SUCCESS="${prevSuccess}"`),
      'failed list-update keeps the previous last-success timestamp in status'
    );
    const rAuditFail = spawnSync('bash', [fAudit], { env: { ...process.env, PATH: `${mockAuditBin}:${process.env.PATH}` }, encoding: 'utf8' });
    assert(
      rAuditFail.stdout.includes('Last list-update failed (rejected-low-count'),
      'blocker-audit warns when the last list-update failed'
    );

    // Oversized download is rejected even when curl returns 0
    fs.writeFileSync(
      path.join(sbox, 'blocker.conf'),
      'BLOCKER_LIST_SOURCES="hosts|https://good.example/list.txt\nhosts|https://huge.example/list.txt"\nBLOCKER_LIST_MAX_BYTES="17000"\n'
    );
    writeExec(
      path.join(mockBin, 'curl'),
      `#!/usr/bin/env bash
out=""; url=""
while [[ $# -gt 0 ]]; do
  case "$1" in -o) out="$2"; shift 2 ;; https://*) url="$1"; shift ;; *) shift ;; esac
done
if [[ "$url" == *huge.example* ]]; then
  awk 'BEGIN{for(i=1;i<=600;i++) print "0.0.0.0 huge" i ".example.com"; for(i=0;i<80;i++) print "# padding padding padding padding"}' > "$out"
else
  awk 'BEGIN{for(i=1;i<=600;i++) print "0.0.0.0 ok" i ".example.com"}' > "$out"
fi
`
    );
    // Good feed is ~15.5 KB; huge feed adds padding to ~19.4 KB, over the config 17,000-byte cap.
    // The conflicting caller env (99999999) must NOT relax the config limit.
    const rHuge = spawnSync('bash', [fUpd], {
      env: { ...envUpd, BLOCKER_LIST_MAX_BYTES: '99999999' },
      encoding: 'utf8',
    });
    const status3 = fs.readFileSync(statusFile, 'utf8');
    assert(
      rHuge.status === 0 &&
        rHuge.stderr.includes('source lost https://huge.example/list.txt') &&
        rHuge.stderr.includes('exceeds limit 17000'),
      'list-update rejects a source whose download exceeds BLOCKER_LIST_MAX_BYTES'
    );
    assert(
      status3.includes('LAST_SOURCES_FAILED="1"') && status3.includes('LAST_FAILED_URLS="https://huge.example/list.txt"'),
      'oversized source loss is recorded in status'
    );
  }

  // 4u. dnsmasq/hosts parser normalization (HaGeZi variants) & WatchdogSec scaling
  {
    const sbox = path.join(tmp, 'fmt-sbox');
    const mockBin = path.join(sbox, 'bin');
    const stateDir = path.join(sbox, 'state');
    fs.mkdirSync(mockBin, { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true });
    const feedFile = path.join(sbox, 'hagezi.txt');
    const lines = [
      'local=/doh.example/\r',
      'address=/vpn.example/',
      'address=/proxy.example/0.0.0.0',
      'address=/TOR.EXAMPLE/#\r',
      'address=/bad..example/#',
      'address=/bad-.example/#',
    ];
    for (let i = 0; i < 510; i++) lines.push(`local=/sub${i}.bypass.test/`);
    fs.writeFileSync(feedFile, lines.join('\n') + '\n');
    const hostsFeed = path.join(sbox, 'hosts.txt');
    fs.writeFileSync(hostsFeed, '0.0.0.0 ok-host.example\n0.0.0.0 bad-.example\n0.0.0.0 localhost\n');
    fs.writeFileSync(path.join(sbox, 'blocker.conf'), 'BLOCKER_LIST_SOURCES="dnsmasq|https://mock/dm.txt\nhosts|https://mock/h.txt"\n');
    writeExec(path.join(mockBin, 'blocker-safesearch'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(path.join(mockBin, 'dnsmasq'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(path.join(mockBin, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(path.join(mockBin, 'logger'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(
      path.join(mockBin, 'curl'),
      `#!/usr/bin/env bash
out=""; url=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    https://*) url="$1"; shift ;;
    *) shift ;;
  esac
done
if [[ "$url" == *dm.txt ]]; then cp "${feedFile}" "$out"; else cp "${hostsFeed}" "$out"; fi
`
    );
    const f = writeExec(
      path.join(sbox, 'upd-fmt.sh'),
      bg
        .buildListUpdateScript(false)
        .replaceAll('/etc/blocker-adulte/blocker.conf', path.join(sbox, 'blocker.conf'))
        .replaceAll('/var/lib/blocker-adulte', stateDir)
        .replaceAll('/usr/lib/blocker-adulte/blocker-safesearch', path.join(mockBin, 'blocker-safesearch'))
    );
    const r = spawnSync('bash', [f], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
    assert(r.status === 0, 'list-update parses normalized dnsmasq & hosts feeds');
    const out = fs.readFileSync(path.join(stateDir, 'blocklists', '20-combined.conf'), 'utf8');
    assert(out.includes('address=/doh.example/#'), 'dnsmasq parser normalizes local=/domain/');
    assert(out.includes('address=/vpn.example/#'), 'dnsmasq parser normalizes address=/domain/');
    assert(out.includes('address=/proxy.example/#'), 'dnsmasq parser normalizes address=/domain/0.0.0.0');
    assert(out.includes('address=/tor.example/#'), 'dnsmasq parser lowercases and strips CRLF');
    assert(out.includes('address=/ok-host.example/#'), 'hosts parser accepts valid hyphenated domain');
    assert(!out.includes('bad..example') && !out.includes('bad-.example'), 'parsers reject malformed double-dot and trailing-hyphen domains');

    const inst30 = bg.buildSelfContainedInstaller({ ...rp.DEFAULT_CONFIG, guardInterval: 30 }, PERSONAL);
    assert(inst30.includes('WatchdogSec=90'), 'blocker-guard.service scales WatchdogSec to 3x guardInterval (30 -> 90)');
    const inst10 = bg.buildSelfContainedInstaller({ ...rp.DEFAULT_CONFIG, guardInterval: 10 }, PERSONAL);
    assert(inst10.includes('WatchdogSec=60'), 'blocker-guard.service floors WatchdogSec at 60 (10 -> 60)');
  }

  // 4v. Alpine/OpenRC fail-fast, unmanaged-browser OpenSnitch rule & vm-preflight-test.sh
  {
    // Alpine fail-fast when systemctl is missing (zero mutations, apk-get not called)
    const sboxAlp = path.join(tmp, 'alp-no-systemd');
    const emptyBin = path.join(sboxAlp, 'bin');
    fs.mkdirSync(emptyBin, { recursive: true });
    writeExec(path.join(emptyBin, 'apk'), `#!/usr/bin/env bash\ntouch "${sboxAlp}/apk_ran"\n`);
    writeExec(path.join(emptyBin, 'id'), '#!/bin/bash\necho 0\n');
    const alpRaw = bg
      .buildSelfContainedInstaller({ ...rp.DEFAULT_CONFIG, osFamily: 'alpine' }, PERSONAL)
      .replace('[[ "$(id -u)" -eq 0 ]] || { echo "Must be run as root (sudo)." >&2; exit 1; }', '# bypass root');
    assert(alpRaw.includes('[[ ! -d /run/systemd/system ]]'), 'alpine guard also requires a running systemd (/run/systemd/system)');
    const fakeSystemdAlp = path.join(sboxAlp, 'run-systemd');
    fs.mkdirSync(fakeSystemdAlp, { recursive: true });
    const alpScript = alpRaw.replaceAll('/run/systemd/system', fakeSystemdAlp);
    const alpFile = writeExec(path.join(sboxAlp, 'install-alpine.sh'), alpScript);
    const rAlp = spawnSync('/bin/bash', [alpFile], { env: { PATH: emptyBin }, encoding: 'utf8' });
    assert(rAlp.status === 1 && rAlp.stderr.includes('OpenRC without systemd'), 'alpine installer fails fast when systemctl is missing');
    assert(!fs.existsSync(path.join(sboxAlp, 'apk_ran')), 'alpine fail-fast aborts BEFORE running apk add');

    // Unmanaged-browser OpenSnitch rule: auto-deployed in maximum, opt-in in strict
    const strictInst = bg.buildSelfContainedInstaller(rp.applyStrictnessProfile(rp.DEFAULT_CONFIG, 'strict'), PERSONAL);
    const maxInst = bg.buildSelfContainedInstaller(rp.applyStrictnessProfile(rp.DEFAULT_CONFIG, 'maximum'), PERSONAL);
    assert(!strictInst.includes('install -m 0644 /usr/share/blocker-adulte/extras/sz-deny-unmanaged-browsers.json'), 'strict profile keeps unmanaged-browser OpenSnitch rule opt-in');
    const strictOsInst = bg.buildSelfContainedInstaller({ ...rp.applyStrictnessProfile(rp.DEFAULT_CONFIG, 'strict'), deployOpenSnitchRules: true }, PERSONAL);
    assert(
      strictOsInst.includes('install -m 0644 /usr/share/blocker-adulte/extras/sz-deny-unmanaged-browsers.json') &&
        strictOsInst.includes('sz-deny-proxies.json /etc/opensnitchd/rules/'),
      'strict profile deploys all 4 OpenSnitch rules when deployOpenSnitchRules is enabled'
    );
    assert(maxInst.includes('install -m 0644 /usr/share/blocker-adulte/extras/sz-deny-unmanaged-browsers.json'), 'maximum profile auto-deploys unmanaged-browser OpenSnitch rule');
    const unmgRule = gn.getOpenSnitchRuleFiles().find((f) => f.filename === 'sz-deny-unmanaged-browsers.json');
    assert(Boolean(unmgRule), 'sz-deny-unmanaged-browsers.json exists in getOpenSnitchRuleFiles()');
    const proxyRule = gn.getOpenSnitchRuleFiles().find((f) => f.filename === 'sz-deny-proxies.json');
    assert(Boolean(proxyRule), 'sz-deny-proxies.json exists in getOpenSnitchRuleFiles()');
    const proxyRx = new RegExp(JSON.parse(proxyRule.content).operator.data, 'i');
    for (const tool of ['/usr/bin/cloudflared', '/usr/bin/proxychains', '/usr/bin/proxychains4', '/usr/bin/autossh', '/usr/bin/sshuttle']) {
      assert(proxyRx.test(tool), `sz-deny-proxies regex blocks ${tool}`);
    }
    const auditSrcCheck = bg.buildAuditScript(false, 'debian');
    for (const fp of ['one.ablaze.floorp', 'org.kde.falkon', 'org.midori_browser.Midori', 'org.qutebrowser.qutebrowser', 'org.kde.konqueror']) {
      assert(auditSrcCheck.includes(fp), `blocker-audit checks unmanaged Flatpak ${fp}`);
    }
    assert(auditSrcCheck.includes('cloudflared') && auditSrcCheck.includes('sshuttle'), 'blocker-audit checks extra tunnel binaries');
    const unmgRx = new RegExp(JSON.parse(unmgRule.content).operator.data, 'i');
    for (const bad of ['/usr/bin/opera', '/usr/bin/vivaldi-stable', '/usr/bin/librewolf', '/usr/bin/waterfox', '/usr/bin/zen-browser', '/usr/bin/floorp', '/usr/bin/epiphany', '/usr/bin/qutebrowser', '/usr/bin/konqueror']) {
      assert(unmgRx.test(bad), `unmanaged-browser regex blocks ${bad}`);
    }
    for (const good of ['/usr/bin/firefox', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/brave', '/usr/bin/microsoft-edge']) {
      assert(!unmgRx.test(good), `unmanaged-browser regex allows managed browser ${good}`);
    }

    // vm-preflight-test.sh syntax + --pre + --post (healthy & degraded)
    const sboxVm = path.join(tmp, 'vm-pre-sbox');
    const vmBin = path.join(sboxVm, 'bin');
    fs.mkdirSync(vmBin, { recursive: true });
    writeExec(path.join(vmBin, 'systemctl'), `#!/usr/bin/env bash\nif [[ "$1" == "show" ]]; then echo "\${MOCK_GUARD_STATE:-running}"; fi\nexit 0\n`);
    writeExec(path.join(vmBin, 'nft'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(path.join(vmBin, 'dnsmasq'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(path.join(vmBin, 'systemd-analyze'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(
      path.join(vmBin, 'ss'),
      `#!/usr/bin/env bash
if [[ -n "\${MOCK_SS_53:-}" ]]; then
  printf 'udp UNCONN 0 0 %s 0.0.0.0:*\\n' "\${MOCK_SS_53}"
fi
exit 0
`
    );
    const fakeSystemd = path.join(sboxVm, 'run-systemd');
    fs.mkdirSync(fakeSystemd, { recursive: true });
    const mockAudit = writeExec(path.join(vmBin, 'blocker-audit'), '#!/usr/bin/env bash\necho "audit ok"\nexit 0\n');
    const mockDnsConf = path.join(sboxVm, 'dnsmasq.conf');
    fs.writeFileSync(mockDnsConf, '# test\n');
    const vmFile = writeExec(
      path.join(sboxVm, 'vm-preflight-test.sh'),
      bg
        .buildVmPreflightScript(false)
        .replaceAll('/usr/sbin/blocker-audit', mockAudit)
        .replaceAll('/etc/dnsmasq.d/blocker-adulte.conf', mockDnsConf)
        .replaceAll('/run/systemd/system', fakeSystemd)
    );
    assert(spawnSync('bash', ['-n', vmFile], { encoding: 'utf8' }).status === 0, 'vm-preflight-test.sh bash -n ok');
    const rPre = spawnSync('bash', [vmFile, '--pre'], { env: { ...process.env, PATH: `${vmBin}:${process.env.PATH}` }, encoding: 'utf8' });
    assert(
      rPre.status === 0 && rPre.stdout.includes('Pre-install summary') && rPre.stdout.includes('Port 53 appears free'),
      'vm-preflight-test.sh --pre exits 0 with systemd and reports port 53 free'
    );
    for (const addr of ['0.0.0.0:53', '[::]:53']) {
      const rPre53 = spawnSync('bash', [vmFile, '--pre'], {
        env: { ...process.env, MOCK_SS_53: addr, PATH: `${vmBin}:${process.env.PATH}` },
        encoding: 'utf8',
      });
      assert(
        rPre53.status === 0 &&
          rPre53.stdout.includes('Port 53 is already in use (any address)') &&
          !rPre53.stdout.includes('Port 53 appears free'),
        `vm-preflight-test.sh --pre detects port 53 on any address (${addr})`
      );
    }
    const rPost = spawnSync('bash', [vmFile, '--post'], { env: { ...process.env, PATH: `${vmBin}:${process.env.PATH}` }, encoding: 'utf8' });
    assert(rPost.status === 0 && rPost.stdout.includes('SubState=running'), 'vm-preflight-test.sh --post exits 0 on healthy VM');
    const rBadGuard = spawnSync('bash', [vmFile, '--post'], { env: { ...process.env, MOCK_GUARD_STATE: 'activating', PATH: `${vmBin}:${process.env.PATH}` }, encoding: 'utf8' });
    assert(rBadGuard.status === 1 && rBadGuard.stdout.includes('SubState=activating'), 'vm-preflight-test.sh --post catches stuck blocker-guard Type=notify');
  }

  // 4w. Regression tests: selfheal baseline fallback, audit baseline/DNS strictness,
  // apply-policies failures, manual uninstall completeness, snapshot abort & mkinitcpio rollback
  {
    // (1) selfheal verifies baseline via cmp when .sha256 is missing, regenerates hashes,
    // logs repair failures, and locks blocker.conf + baseline + 50-perso files with chattr.
    const sbox = path.join(tmp, 'sh-reg');
    const mockBin = path.join(sbox, 'bin');
    const runDir = path.join(sbox, 'run');
    const stateDir = path.join(sbox, 'state');
    const baseDir = path.join(stateDir, 'baseline');
    const blDir = path.join(stateDir, 'blocklists');
    fs.mkdirSync(mockBin, { recursive: true });
    fs.mkdirSync(runDir, { recursive: true });
    fs.mkdirSync(baseDir, { recursive: true });
    fs.mkdirSync(blDir, { recursive: true });
    const logFile = path.join(sbox, 'sh-reg.log');
    writeExec(path.join(mockBin, 'logger'), `#!/usr/bin/env bash\necho "LOG: $*" >> "${logFile}"\n`);
    writeExec(path.join(mockBin, 'systemctl'), `#!/usr/bin/env bash
case "$1" in
  is-enabled) echo enabled; exit 0 ;;
  is-active) exit 3 ;;
  start) exit 1 ;;
  restart) exit 0 ;;
esac
exit 0
`);
    writeExec(path.join(mockBin, 'nft'), `#!/usr/bin/env bash
if [[ "$1" == "list" ]]; then exit 1; fi
if [[ "$1" == "-f" ]]; then echo "NFT: $2" >> "${logFile}"; exit 1; fi
exit 0
`);
    writeExec(path.join(mockBin, 'chattr'), `#!/usr/bin/env bash\necho "CHATTR: $*" >> "${logFile}"\n`);
    writeExec(path.join(mockBin, 'apply-pol-mock'), '#!/usr/bin/env bash\nexit 1\n');
    const confPath = path.join(sbox, 'blocker.conf');
    const persoPath = path.join(blDir, '50-perso.conf');
    const cleanConf = 'BLOCKER_ATOMIC_OS="non"\nBLOCKER_BLOCK_TUNNELS="oui"\n';
    const cleanPerso = 'address=/reddit.com/#\n';
    fs.writeFileSync(path.join(baseDir, 'blocker.conf'), cleanConf);
    fs.writeFileSync(path.join(baseDir, '50-perso.conf'), cleanPerso);
    fs.writeFileSync(confPath, 'BLOCKER_ATOMIC_OS="non"\nBLOCKER_BLOCK_TUNNELS="non"\n');
    fs.writeFileSync(persoPath, '');
    const fSh = writeExec(
      path.join(sbox, 'selfheal-reg.sh'),
      bg
        .buildSelfHealScript(false)
        .replaceAll('/etc/blocker-adulte/blocker.conf', confPath)
        .replaceAll('/var/lib/blocker-adulte', stateDir)
        .replaceAll('/run/blocker-adulte', runDir)
        .replaceAll('/usr/lib/blocker-adulte/blocker-apply-policies', path.join(mockBin, 'apply-pol-mock'))
    );
    const rSh = spawnSync('bash', [fSh], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
    assert(rSh.status === 0, 'selfheal regression run exits 0 despite repair failures');
    assert(fs.readFileSync(confPath, 'utf8') === cleanConf, 'selfheal restores blocker.conf using baseline cmp when .sha256 is missing');
    assert(fs.readFileSync(persoPath, 'utf8') === cleanPerso, 'selfheal restores 50-perso.conf using baseline cmp when .sha256 is missing');
    const confHashFile = path.join(baseDir, 'blocker.conf.sha256');
    const persoHashFile = path.join(baseDir, '50-perso.conf.sha256');
    assert(
      fs.existsSync(confHashFile) &&
        fs.readFileSync(confHashFile, 'utf8').startsWith(crypto.createHash('sha256').update(cleanConf).digest('hex')),
      'selfheal regenerates blocker.conf.sha256 after restoring baseline'
    );
    assert(
      fs.existsSync(persoHashFile) &&
        fs.readFileSync(persoHashFile, 'utf8').startsWith(crypto.createHash('sha256').update(cleanPerso).digest('hex')),
      'selfheal regenerates 50-perso.conf.sha256 after restoring baseline'
    );
    const shLog = fs.readFileSync(logFile, 'utf8');
    assert(shLog.includes('REVERT: unauthorized change or deletion') && shLog.includes('blocker.conf'), 'selfheal logs REVERT for blocker.conf without hash');
    assert(shLog.includes('50-perso.conf'), 'selfheal logs REVERT for 50-perso.conf without hash');
    assert(shLog.includes('ERROR: blocker-apply-policies failed during self-heal'), 'selfheal logs blocker-apply-policies failure');
    assert(shLog.includes('ERROR: failed to reload /etc/nftables/blocker-adulte.nft'), 'selfheal logs nftables reload failure');
    assert(shLog.includes('ERROR: failed to start blocker-resolver.service'), 'selfheal logs systemd start failure');
    for (const locked of [
      confPath,
      persoPath,
      path.join(baseDir, 'blocker.conf'),
      path.join(baseDir, 'blocker.conf.sha256'),
      path.join(baseDir, '50-perso.conf'),
      path.join(baseDir, '50-perso.conf.sha256'),
    ]) {
      assert(shLog.includes(`CHATTR: +i ${locked}`), `selfheal re-applies chattr +i on ${locked}`);
    }
  }

  {
    // (2) blocker-audit: baseline without hash, missing baseline with hash, and empty/NXDOMAIN DNS
    const sbox = path.join(tmp, 'audit-reg2');
    const mbin = path.join(sbox, 'bin');
    const baseDir = path.join(sbox, 'baseline');
    fs.mkdirSync(mbin, { recursive: true });
    fs.mkdirSync(baseDir, { recursive: true });
    writeExec(path.join(mbin, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(
      path.join(mbin, 'nft'),
      `#!/usr/bin/env bash
case "$*" in
  *"ip blocker_adulte_nat"*) echo 'table ip blocker_adulte_nat { chain output { meta l4proto { tcp, udp } th dport 53 redirect to :53; } chain prerouting { iifname != "veth*" iifname != "virbr*" return; meta l4proto { tcp, udp } th dport 53 redirect to :53; } }' ;;
  *"inet blocker_adulte_tunnels"*) echo 'table inet blocker_adulte_tunnels { chain output { udp dport 51820 drop; } }' ;;
  *"inet blocker_adulte"*) echo 'table inet blocker_adulte { chain output { tcp dport 853 reject with tcp reset; } }' ;;
esac
exit 0
`
    );
    writeExec(path.join(mbin, 'timeout'), '#!/usr/bin/env bash\nexit 1\n');
    writeExec(path.join(mbin, 'auditctl'), '#!/usr/bin/env bash\nexit 0\n');
    writeMockStat(mbin);
    const confPath = path.join(sbox, 'blocker.conf');
    const confBody = 'BLOCKER_SAFESEARCH="non"\nBLOCKER_BLOCK_TUNNELS="non"\n';
    fs.writeFileSync(confPath, confBody);
    const baseConf = path.join(baseDir, 'blocker.conf');
    const baseHash = path.join(baseDir, 'blocker.conf.sha256');
    const persoTarget = path.join(sbox, '50-perso.conf');
    const persoBase = path.join(baseDir, '50-perso.conf');
    const persoHash = path.join(baseDir, '50-perso.conf.sha256');
    fs.writeFileSync(persoTarget, '');
    fs.writeFileSync(persoBase, '');
    const patchAudit = (script) =>
      script
        .replaceAll('/etc/blocker-adulte/blocker.conf', confPath)
        .replaceAll('/var/lib/blocker-adulte/baseline/blocker.conf.sha256', baseHash)
        .replaceAll('/var/lib/blocker-adulte/baseline/blocker.conf', baseConf)
        .replaceAll('/var/lib/blocker-adulte/baseline/50-perso.conf.sha256', persoHash)
        .replaceAll('/var/lib/blocker-adulte/baseline/50-perso.conf', persoBase)
        .replaceAll('/var/lib/blocker-adulte/blocklists/50-perso.conf', persoTarget);
    writeExec(
      path.join(mbin, 'dig'),
      `#!/usr/bin/env bash
if echo "$*" | grep -qE 'TYPE64|TYPE65'; then exit 0; fi
echo '0.0.0.0'
`
    );
    const auditScript = patchAudit(bg.buildAuditScript(false));
    const af = writeExec(path.join(sbox, 'audit-reg2.sh'), auditScript);
    const envA = { ...process.env, PATH: `${mbin}:${process.env.PATH}` };
    // Baseline present, hash missing, target tampered -> must fail via cmp
    fs.writeFileSync(baseConf, confBody);
    fs.writeFileSync(confPath, 'BLOCKER_SAFESEARCH="non"\nBLOCKER_BLOCK_TUNNELS="oui"\n');
    fs.rmSync(baseHash, { force: true });
    fs.rmSync(persoHash, { force: true });
    const rBaseTamper = spawnSync('bash', [af], { env: envA, encoding: 'utf8' });
    assert(
      rBaseTamper.status === 1 && rBaseTamper.stdout.includes('TAMPER: blocker.conf differs from baseline'),
      'blocker-audit fails on baseline mismatch even when .sha256 is absent'
    );
    // Matching baseline without hash -> healthy audit passes
    fs.writeFileSync(confPath, confBody);
    const rBaseOk = spawnSync('bash', [af], { env: envA, encoding: 'utf8' });
    assert(
      rBaseOk.status === 0 && rBaseOk.stdout.includes('blocker.conf integrity matches protected baseline'),
      'blocker-audit passes with matching baseline when .sha256 is absent'
    );
    // Hash exists but baseline missing -> explicit TAMPER failure
    fs.rmSync(baseConf, { force: true });
    fs.writeFileSync(baseHash, `${'0'.repeat(64)}  ${confPath}\n`);
    const rBaseMissing = spawnSync('bash', [af], { env: envA, encoding: 'utf8' });
    assert(
      rBaseMissing.status === 1 && rBaseMissing.stdout.includes('TAMPER: baseline blocker.conf is MISSING while its hash exists'),
      'blocker-audit fails when baseline copy is missing while its hash exists'
    );
    // Empty/NXDOMAIN answer must never be accepted as blocked
    fs.writeFileSync(baseConf, confBody);
    fs.rmSync(baseHash, { force: true });
    writeExec(
      path.join(mbin, 'dig'),
      `#!/usr/bin/env bash
if echo "$*" | grep -qE 'TYPE64|TYPE65'; then exit 0; fi
if echo "$*" | grep -q 'dns.google'; then exit 0; fi
echo '0.0.0.0'
`
    );
    const rNx = spawnSync('bash', [af], { env: envA, encoding: 'utf8' });
    assert(
      rNx.status === 1 &&
        rNx.stdout.includes('DNS LEAK: dns.google returned empty/NXDOMAIN answer') &&
        rNx.stdout.includes('systemd-resolved stub LEAK') &&
        rNx.stdout.includes('Port 53 bypass check'),
      'blocker-audit treats empty/NXDOMAIN DNS answers as leaks, not as blocked'
    );
    // Baseline copy AND hash both missing -> explicit TAMPER failure, never silent PASS
    writeExec(
      path.join(mbin, 'dig'),
      `#!/usr/bin/env bash
if echo "$*" | grep -qE 'TYPE64|TYPE65'; then exit 0; fi
echo '0.0.0.0'
`
    );
    fs.rmSync(baseConf, { force: true });
    fs.rmSync(baseHash, { force: true });
    const rNoBase = spawnSync('bash', [af], { env: envA, encoding: 'utf8' });
    assert(
      rNoBase.status === 1 && rNoBase.stdout.includes('TAMPER: baseline blocker.conf and its SHA-256 are MISSING'),
      'blocker-audit fails when both baseline copy and its SHA-256 are missing'
    );
  }

  {
    // (3) apply-policies fails loudly on missing template / uncreatable dir / install failure, logs REPAIR only on success
    const sbox = path.join(tmp, 'pol-fail');
    const root = path.join(sbox, 'root');
    const mockBin = path.join(sbox, 'bin');
    fs.mkdirSync(mockBin, { recursive: true });
    fs.mkdirSync(path.join(root, 'etc/blocker-adulte'), { recursive: true });
    const tplDir = path.join(root, 'usr/share/blocker-adulte/policies');
    fs.mkdirSync(tplDir, { recursive: true });
    fs.writeFileSync(path.join(root, 'etc/blocker-adulte/blocker.conf'), 'BLOCKER_BROWSERS="firefox"\n');
    const logFile = path.join(sbox, 'pol-fail.log');
    writeExec(path.join(mockBin, 'logger'), `#!/usr/bin/env bash\necho "LOG: $*" >> "${logFile}"\n`);
    const pf = writeExec(
      path.join(sbox, 'apply-fail.sh'),
      bg
        .buildApplyPoliciesScript(false)
        .replaceAll('/etc/blocker-adulte', path.join(root, 'etc/blocker-adulte'))
        .replaceAll('/usr/share/blocker-adulte', path.join(root, 'usr/share/blocker-adulte'))
        .replaceAll('/run/blocker-adulte', path.join(root, 'run/blocker-adulte'))
        .replaceAll('/etc/firefox', path.join(root, 'etc/firefox'))
        .replaceAll('/etc/opt/chrome', path.join(root, 'etc/opt/chrome'))
        .replaceAll('/etc/chromium', path.join(root, 'etc/chromium'))
        .replaceAll('/etc/opt/chromium', path.join(root, 'etc/opt/chromium'))
        .replaceAll('/etc/brave', path.join(root, 'etc/brave'))
        .replaceAll('/etc/opt/edge', path.join(root, 'etc/opt/edge'))
    );
    const envP = { ...process.env, PATH: `${mockBin}:${process.env.PATH}` };
    const rMissing = spawnSync('bash', [pf], { env: envP, encoding: 'utf8' });
    const logMissing = fs.readFileSync(logFile, 'utf8');
    assert(
      rMissing.status === 1 && logMissing.includes('ERROR: policy template missing or empty') && !logMissing.includes('REPAIR:'),
      'apply-policies exits 1 and logs ERROR (no REPAIR) when template is missing/empty'
    );
    // Destination parent exists as a regular file -> install -d must fail
    fs.writeFileSync(path.join(tplDir, 'firefox-policies.json'), '{"ok":true}\n');
    fs.mkdirSync(path.join(root, 'etc'), { recursive: true });
    fs.writeFileSync(path.join(root, 'etc/firefox'), 'not-a-directory\n');
    fs.writeFileSync(logFile, '');
    const rNoDir = spawnSync('bash', [pf], { env: envP, encoding: 'utf8' });
    const logNoDir = fs.readFileSync(logFile, 'utf8');
    assert(
      rNoDir.status === 1 && logNoDir.includes('ERROR: cannot create policy directory'),
      'apply-policies exits 1 when policy directory cannot be created'
    );
    fs.rmSync(path.join(root, 'etc/firefox'));
    // Simulate install -m 0644 failure (e.g. read-only / immutable policy destination)
    const failInstall = writeExec(
      path.join(mockBin, 'install'),
      `#!/usr/bin/env bash
if [[ "$1" == "-m" && "$2" == "0644" ]]; then echo "simulated install failure" >&2; exit 1; fi
exec /usr/bin/install "$@"
`
    );
    fs.writeFileSync(logFile, '');
    const rInstFail = spawnSync('bash', [pf], { env: envP, encoding: 'utf8' });
    const logInstFail = fs.readFileSync(logFile, 'utf8');
    assert(
      rInstFail.status === 1 && logInstFail.includes('ERROR: failed to install policy'),
      'apply-policies exits 1 when policy install fails'
    );
    fs.rmSync(failInstall);
    // Success path
    fs.writeFileSync(logFile, '');
    const rOk = spawnSync('bash', [pf], { env: envP, encoding: 'utf8' });
    const logOk = fs.readFileSync(logFile, 'utf8');
    assert(
      rOk.status === 0 &&
        fs.readFileSync(path.join(root, 'etc/firefox/policies/policies.json'), 'utf8') === '{"ok":true}\n' &&
        logOk.includes('REPAIR: restored policy'),
      'apply-policies deploys policy and logs REPAIR only on success'
    );
  }

  {
    // (4) Manual uninstall procedure completeness & mkinitcpio backup handling
    const manualArch = gn.buildManualUninstallProcedure({ ...rp.DEFAULT_CONFIG, osFamily: 'arch' }, 'fr');
    assert(
      manualArch.includes('# Phase 1') && manualArch.includes('# Phase 2') && manualArch.includes('# Phase 3') && manualArch.includes('# Phase 4'),
      'manual uninstall procedure contains all 4 phases'
    );
    assert(
      manualArch.includes('/etc/blocker-adulte/blocker.conf') &&
        manualArch.includes('/var/lib/blocker-adulte/baseline/blocker.conf') &&
        manualArch.includes('/var/lib/blocker-adulte/baseline/blocker.conf.sha256') &&
        manualArch.includes('/var/lib/blocker-adulte/baseline/50-perso.conf') &&
        manualArch.includes('/var/lib/blocker-adulte/baseline/50-perso.conf.sha256'),
      'manual uninstall lifts immutability on blocker.conf and baseline copies/hashes'
    );
    assert(
      manualArch.includes('/etc/initcpio/install/blocker-adulte') &&
        manualArch.includes('/etc/initcpio/hooks/blocker-adulte') &&
        manualArch.includes('Remove only the blocker-adulte token from HOOKS') &&
        manualArch.includes('sudo mkinitcpio -P') &&
        !manualArch.includes('cp -a /etc/mkinitcpio.conf.avant-blocker-adulte /etc/mkinitcpio.conf'),
      'manual arch uninstall strips only the SafeZone hook then rebuilds initramfs (no stale backup restore)'
    );
    const manualDeb = gn.buildManualUninstallProcedure({ ...rp.DEFAULT_CONFIG, osFamily: 'debian' }, 'en');
    assert(
      manualDeb.includes('/etc/initramfs-tools/hooks/blocker-adulte') &&
        manualDeb.includes('update-initramfs -u') &&
        manualDeb.includes('deluser --system blocker-adulte') &&
        manualDeb.includes("sed -i '/blocker-adulte/d' /etc/nftables.conf") &&
        manualDeb.includes('augenrules --load') &&
        manualDeb.includes('systemctl restart systemd-resolved'),
      'manual debian uninstall includes initramfs, nft persist, auditd, user and resolver cleanup'
    );
    assert(
      manualArch.includes('/etc/sudoers.d/zz-blocker-deny-*') &&
        manualArch.includes('/etc/polkit-1/rules.d/49-blocker-deny-*.rules') &&
        manualArch.includes('s/^([^)]*[^[:space:]])[[:space:]]+\\)/\\1)/') &&
        manualArch.includes('nft delete table ip blocker_adulte_nat 2>/dev/null || true') &&
        manualArch.includes('nft delete table inet blocker_adulte_tunnels 2>/dev/null || true'),
      'manual uninstall cleans lockdown drop-ins, uses tolerant nft delete and fixed Arch hook stripping'
    );
    {
      const manualSedMatch = manualArch.match(/sudo sed -i -E '([^']+)' \/etc\/mkinitcpio\.conf/);
      assert(Boolean(manualSedMatch), 'manual arch uninstall exposes its mkinitcpio sed expression');
      if (manualSedMatch) {
        const edgeMk = path.join(tmp, 'manual-mkinitcpio-edge.conf');
        fs.writeFileSync(
          edgeMk,
          [
            'HOOKS=(blocker-adulte base)',
            'HOOKS=(base blocker-adulte fsck)',
            'HOOKS=(blocker-adulte-extra my-blocker-adulte fsck)',
            'HOOKS=(base  blocker-adulte  fsck) # keep  two spaces',
            'HOOKS=(blocker-adultebase)',
            'HOOKS=(base blocker-adulte)',
          ].join('\n') + '\n'
        );
        const rMkSed = spawnSync('sed', ['-i', '-E', manualSedMatch[1], edgeMk], { encoding: 'utf8' });
        assert(
          rMkSed.status === 0 &&
            fs.readFileSync(edgeMk, 'utf8') ===
              [
                'HOOKS=(base)',
                'HOOKS=(base fsck)',
                'HOOKS=(blocker-adulte-extra my-blocker-adulte fsck)',
                'HOOKS=(base fsck) # keep  two spaces',
                'HOOKS=(blocker-adultebase)',
                'HOOKS=(base)',
              ].join('\n') + '\n',
          'manual arch sed removes only standalone blocker-adulte tokens and preserves prefix lookalikes/comment spacing'
        );
      }
    }
    const manualAlp = gn.buildManualUninstallProcedure({ ...rp.DEFAULT_CONFIG, osFamily: 'alpine' }, 'en');
    assert(
      manualAlp.includes('No initramfs generator on Alpine') &&
        !manualAlp.includes('update-initramfs') &&
        !manualAlp.includes('dracut') &&
        !manualAlp.includes('mkinitcpio') &&
        manualAlp.includes('deluser --system blocker-adulte') &&
        manualAlp.includes('/etc/sudoers.d/zz-blocker-deny-*'),
      'manual alpine uninstall performs no dracut/initramfs rebuild and removes Alpine user + drop-ins'
    );
    const unArch = bg.buildHardenedUninstallScript({ ...rp.DEFAULT_CONFIG, osFamily: 'atomic' });
    const unDeb = bg.buildHardenedUninstallScript({ ...rp.DEFAULT_CONFIG, osFamily: 'debian' });
    const unAlp = bg.buildHardenedUninstallScript({ ...rp.DEFAULT_CONFIG, osFamily: 'alpine' });
    const unRhel = bg.buildHardenedUninstallScript({ ...rp.DEFAULT_CONFIG, osFamily: 'rhel' });
    const unSuse = bg.buildHardenedUninstallScript({ ...rp.DEFAULT_CONFIG, osFamily: 'suse' });
    assert(
      unDeb.includes('if command -v update-initramfs >/dev/null 2>&1; then') &&
        unDeb.includes('if ! update-initramfs -u; then') &&
        unDeb.includes('[uninstall] ERROR: initramfs rebuild (update-initramfs -u) failed') &&
        unDeb.includes('[uninstall] WARN: update-initramfs not found; skipping initramfs rebuild') &&
        unDeb.includes('UNINSTALL_RC=1'),
      'debian uninstall reports initramfs rebuild failure via UNINSTALL_RC and skips with WARN when tool is absent'
    );
    assert(
      unRhel.includes('if command -v dracut >/dev/null 2>&1; then') &&
        unRhel.includes('if ! dracut --force --regenerate-all; then') &&
        unRhel.includes('[uninstall] WARN: dracut not found; skipping initramfs rebuild') &&
        unSuse.includes('if command -v dracut >/dev/null 2>&1; then') &&
        unSuse.includes('if ! dracut --force --regenerate-all; then') &&
        unSuse.includes('[uninstall] WARN: dracut not found; skipping initramfs rebuild'),
      'rhel/suse uninstall guard dracut with command -v and skip with WARN when absent'
    );
    assert(
      unAlp.includes('# Alpine has no dracut/initramfs generator; nothing to rebuild.') &&
        !unAlp.includes('update-initramfs -u') &&
        unAlp.includes('deluser --system blocker-adulte'),
      'alpine uninstall skips dracut/initramfs rebuild and uses adduser-compatible deluser'
    );
    assert(
      !unDeb.includes('nft delete table ${t} 2>/dev/null\n') &&
        unDeb.includes('nft delete table ${t} 2>/dev/null || true'),
      'uninstall tolerates nft delete on already-absent tables'
    );
    assert(
      unArch.includes('/etc/blocker-adulte/blocker.conf') &&
        unArch.includes('/var/lib/blocker-adulte/baseline/blocker.conf.sha256') &&
        unArch.includes('/var/lib/blocker-adulte/baseline/50-perso.conf.sha256'),
      'blocker-uninstall phase 2 lifts immutability on blocker.conf and baseline hashes'
    );
  }

  {
    // (5) Installer aborts BEFORE any mutation when the pre-install snapshot fails (non-root only)
    if (typeof process.getuid === 'function' && process.getuid() !== 0) {
      const sbox = path.join(tmp, 'snapfail');
      const root = path.join(sbox, 'root');
      const mockBin = path.join(root, 'mock-bin');
      fs.mkdirSync(mockBin, { recursive: true });
      fs.mkdirSync(path.join(root, 'run'), { recursive: true });
      fs.mkdirSync(path.join(root, 'etc/NetworkManager/dispatcher.d'), { recursive: true });
      fs.mkdirSync(path.join(root, 'etc/opensnitchd/rules'), { recursive: true });
      fs.mkdirSync(path.join(root, 'home'), { recursive: true });
      const hostsPath = path.join(root, 'etc/hosts');
      fs.writeFileSync(hostsPath, '127.0.0.1 localhost\n');
      fs.writeFileSync(path.join(root, 'etc/nftables.conf'), 'flush ruleset\n');
      const cmdLog = path.join(sbox, 'cmds.log');
      for (const tool of ['apt-get', 'useradd', 'userdel', 'groupdel', 'deluser', 'augenrules', 'restorecon', 'update-initramfs', 'chattr', 'logger', 'NetworkManager']) {
        writeExec(path.join(mockBin, tool), `#!/usr/bin/env bash\necho "${tool}: $*" >> "${cmdLog}"\nexit 0\n`);
      }
      writeExec(path.join(mockBin, 'dnsmasq'), `#!/usr/bin/env bash\necho "dnsmasq: $*" >> "${cmdLog}"\nexit 0\n`);
      writeExec(path.join(mockBin, 'nft'), `#!/usr/bin/env bash\necho "nft: $*" >> "${cmdLog}"\nexit 0\n`);
      writeExec(path.join(mockBin, 'systemctl'), `#!/usr/bin/env bash\necho "systemctl: $*" >> "${cmdLog}"\nexit 0\n`);
      writeExec(path.join(mockBin, 'getent'), '#!/usr/bin/env bash\nexit 0\n');
      writeExec(path.join(mockBin, 'dig'), '#!/usr/bin/env bash\necho "0.0.0.0"\n');
      writeExec(path.join(mockBin, 'curl'), '#!/usr/bin/env bash\nexit 22\n');
      writeExec(path.join(mockBin, 'timeout'), '#!/usr/bin/env bash\nexit 1\n');
      writeExec(path.join(mockBin, 'auditctl'), '#!/usr/bin/env bash\nexit 0\n');
      fs.chmodSync(hostsPath, 0o000);
      const cfg = { ...rp.applyStrictnessProfile(rp.DEFAULT_CONFIG, 'strict'), osFamily: 'debian', coolingOffHours: 0, partnerPasswordHash: '' };
      const instPath = writeExec(path.join(sbox, 'install.sh'), rewritePaths(bg.buildSelfContainedInstaller(cfg, PERSONAL), root));
      const r = spawnSync('bash', [instPath], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
      fs.chmodSync(hostsPath, 0o644);
      assert(r.status !== 0, 'snapshot failure: installer exits non-zero');
      assert(
        r.stderr.includes('failed to snapshot') && r.stderr.includes('aborting before any change'),
        'snapshot failure: explicit abort message before mutations'
      );
      assert(!fs.existsSync(cmdLog) || !fs.readFileSync(cmdLog, 'utf8').includes('apt-get:'), 'snapshot failure: package manager never invoked');
      assert(!fs.existsSync(path.join(root, 'etc/blocker-adulte')), 'snapshot failure: no SafeZone files created');
      assert(fs.readFileSync(path.join(root, 'etc/nftables.conf'), 'utf8') === 'flush ruleset\n', 'snapshot failure: user nftables.conf untouched');
      assert(!r.stderr.includes('[ROLLBACK] Complete') && !r.stderr.includes('Installation failed'), 'snapshot failure: rollback not triggered because nothing mutated');
    }
  }

  {
    // (6) Arch mkinitcpio failure restores /etc/mkinitcpio.conf, removes its backup and triggers rollback
    const sbox = path.join(tmp, 'arch-mkfail');
    const root = path.join(sbox, 'root');
    const mockBin = path.join(root, 'mock-bin');
    fs.mkdirSync(mockBin, { recursive: true });
    fs.mkdirSync(path.join(root, 'run'), { recursive: true });
    fs.mkdirSync(path.join(root, 'etc/NetworkManager/dispatcher.d'), { recursive: true });
    fs.mkdirSync(path.join(root, 'etc/opensnitchd/rules'), { recursive: true });
    fs.mkdirSync(path.join(root, 'home'), { recursive: true });
    fs.writeFileSync(path.join(root, 'etc/hosts'), '127.0.0.1 localhost\n');
    fs.writeFileSync(path.join(root, 'etc/nftables.conf'), 'flush ruleset\n');
    const origMk = 'HOOKS=(base udev autodetect modconf block filesystems keyboard fsck)\n';
    fs.writeFileSync(path.join(root, 'etc/mkinitcpio.conf'), origMk);
    const cmdLog = path.join(sbox, 'cmds.log');
    for (const tool of ['pacman', 'useradd', 'userdel', 'groupdel', 'deluser', 'augenrules', 'restorecon', 'update-initramfs', 'dracut', 'chattr', 'logger', 'NetworkManager']) {
      writeExec(path.join(mockBin, tool), `#!/usr/bin/env bash\necho "${tool}: $*" >> "${cmdLog}"\nexit 0\n`);
    }
    writeExec(path.join(mockBin, 'mkinitcpio'), `#!/usr/bin/env bash\necho "mkinitcpio: $*" >> "${cmdLog}"\nexit 1\n`);
    writeExec(path.join(mockBin, 'dnsmasq'), `#!/usr/bin/env bash\necho "dnsmasq: $*" >> "${cmdLog}"\nexit 0\n`);
    writeExec(path.join(mockBin, 'nft'), `#!/usr/bin/env bash\necho "nft: $*" >> "${cmdLog}"\nexit 0\n`);
    writeExec(path.join(mockBin, 'systemctl'), `#!/usr/bin/env bash\necho "systemctl: $*" >> "${cmdLog}"\nexit 0\n`);
    writeExec(path.join(mockBin, 'getent'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(path.join(mockBin, 'dig'), '#!/usr/bin/env bash\necho "0.0.0.0"\n');
    writeExec(path.join(mockBin, 'curl'), '#!/usr/bin/env bash\nexit 22\n');
    writeExec(path.join(mockBin, 'timeout'), '#!/usr/bin/env bash\nexit 1\n');
    writeExec(path.join(mockBin, 'auditctl'), '#!/usr/bin/env bash\nexit 0\n');
    const cfg = {
      ...rp.applyStrictnessProfile(rp.DEFAULT_CONFIG, 'strict'),
      osFamily: 'arch',
      mkinitcpioHook: true,
      coolingOffHours: 0,
      partnerPasswordHash: '',
    };
    const instPath = writeExec(path.join(sbox, 'install.sh'), rewritePaths(bg.buildSelfContainedInstaller(cfg, PERSONAL), root));
    const r = spawnSync('bash', [instPath], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
    assert(r.status !== 0, 'arch mkinitcpio failure: installer exits non-zero');
    assert(r.stderr.includes('[initramfs] ERROR: mkinitcpio -P failed'), 'arch mkinitcpio failure: explicit initramfs error');
    assert(r.stderr.includes('[ROLLBACK] Complete'), 'arch mkinitcpio failure: full rollback executed');
    assert(fs.readFileSync(path.join(root, 'etc/mkinitcpio.conf'), 'utf8') === origMk, 'arch mkinitcpio failure: mkinitcpio.conf restored byte-for-byte');
    assert(!fs.existsSync(path.join(root, 'etc/mkinitcpio.conf.avant-blocker-adulte')), 'arch mkinitcpio failure: newly-created mkinitcpio backup removed');
    assert(!fs.existsSync(path.join(root, 'etc/initcpio/install/blocker-adulte')), 'arch mkinitcpio failure: initcpio hook removed on rollback');
    assert(!fs.existsSync(path.join(root, 'etc/blocker-adulte')), 'arch mkinitcpio failure: blocker config removed on rollback');
    assert(fs.readFileSync(path.join(root, 'etc/nftables.conf'), 'utf8') === 'flush ruleset\n', 'arch mkinitcpio failure: nftables.conf restored');
  }

  {
    // (7) Reinstall rollback with pre-existing immutable nested files: recursive unlock, clean restore, re-lock
    const sbox = path.join(tmp, 'immut-rollback');
    const root = path.join(sbox, 'root');
    const mockBin = path.join(root, 'mock-bin');
    const markDir = path.join(sbox, 'imm-marks');
    fs.mkdirSync(mockBin, { recursive: true });
    fs.mkdirSync(markDir, { recursive: true });
    fs.mkdirSync(path.join(root, 'run'), { recursive: true });
    fs.mkdirSync(path.join(root, 'etc/NetworkManager/dispatcher.d'), { recursive: true });
    fs.mkdirSync(path.join(root, 'etc/opensnitchd/rules'), { recursive: true });
    fs.mkdirSync(path.join(root, 'home'), { recursive: true });
    fs.mkdirSync(path.join(root, 'etc/blocker-adulte'), { recursive: true });
    fs.writeFileSync(path.join(root, 'etc/hosts'), '127.0.0.1 localhost\n');
    fs.writeFileSync(path.join(root, 'etc/nftables.conf'), 'flush ruleset\n');
    const origConf = 'BLOCKER_PROFILE="strict"\n';
    const origConfPath = path.join(root, 'etc/blocker-adulte/blocker.conf');
    fs.writeFileSync(origConfPath, origConf);
    const keyOf = (p) => p.split('/').join('_');
    const immMarker = path.join(markDir, keyOf(origConfPath));
    fs.writeFileSync(immMarker, '');
    const cmdLog = path.join(sbox, 'cmds.log');
    writeExec(
      path.join(mockBin, 'lsattr'),
      `#!/usr/bin/env bash
p="\${@: -1}"
key="$(printf '%s' "$p" | tr '/' '_')"
if [[ -e "${markDir}/$key" ]]; then
  printf '%s %s\\n' '----i---------e-------' "$p"
else
  printf '%s %s\\n' '----------------------' "$p"
fi
`
    );
    writeExec(
      path.join(mockBin, 'chattr'),
      `#!/usr/bin/env bash
mode="$1"; p="$2"
key="$(printf '%s' "$p" | tr '/' '_')"
if [[ "$mode" == "-i" ]]; then /usr/bin/rm -f "${markDir}/$key"; exit 0; fi
if [[ "$mode" == "+i" ]]; then : > "${markDir}/$key"; exit 0; fi
exit 0
`
    );
    writeExec(
      path.join(mockBin, 'rm'),
      `#!/usr/bin/env bash
for a in "$@"; do
  [[ "$a" == -* ]] && continue
  target="$a"
  while IFS= read -r p; do
    [[ -n "$p" ]] || continue
    key="$(printf '%s' "$p" | tr '/' '_')"
    if [[ -e "${markDir}/$key" ]]; then
      echo "rm: cannot remove '$p': Operation not permitted" >&2
      exit 1
    fi
  done < <( { printf '%s\\n' "$target"; [[ -d "$target" ]] && find "$target" -mindepth 1 -print 2>/dev/null; } )
done
exec /usr/bin/rm "$@"
`
    );
    for (const tool of ['systemctl', 'nft', 'logger', 'restorecon']) {
      writeExec(path.join(mockBin, tool), `#!/usr/bin/env bash\necho "${tool}: $*" >> "${cmdLog}"\nexit 0\n`);
    }
    writeExec(path.join(mockBin, 'apt-get'), `#!/usr/bin/env bash\necho "apt-get: $*" >> "${cmdLog}"\nexit 1\n`);
    const cfg = { ...rp.applyStrictnessProfile(rp.DEFAULT_CONFIG, 'strict'), osFamily: 'debian', coolingOffHours: 0, partnerPasswordHash: '' };
    const instPath = writeExec(path.join(sbox, 'install.sh'), rewritePaths(bg.buildSelfContainedInstaller(cfg, PERSONAL), root));
    const r = spawnSync('bash', [instPath], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
    assert(
      r.status !== 0 && fs.readFileSync(cmdLog, 'utf8').includes('apt-get:'),
      'immutable rollback: package failure aborts install'
    );
    assert(
      r.stderr.includes('[ROLLBACK] Complete'),
      'immutable rollback: rollback completes after recursively unlocking pre-existing immutable files'
    );
    assert(
      fs.existsSync(origConfPath) && fs.readFileSync(origConfPath, 'utf8') === origConf,
      'immutable rollback: pre-existing config restored byte-for-byte'
    );
    assert(
      !fs.existsSync(path.join(root, 'etc/blocker-adulte/blocker-adulte')),
      'immutable rollback: no nested duplicate when restoring snapshot directory'
    );
    assert(fs.existsSync(immMarker), 'immutable rollback: original immutable flag restored on nested file');
  }

  {
    // Uninstall phase 4 must FAIL (non-zero + explicit [uninstall] ERROR) when
    // the initramfs rebuild fails, while still tolerating absent nft tables.
    const sbox = path.join(tmp, 'uninit-fail');
    const root = path.join(sbox, 'root');
    const mockBin = path.join(root, 'mock-bin');
    const cmdLog = path.join(sbox, 'cmds.log');
    fs.mkdirSync(mockBin, { recursive: true });
    fs.mkdirSync(path.join(root, 'etc'), { recursive: true });
    fs.mkdirSync(path.join(root, 'run'), { recursive: true });
    fs.mkdirSync(path.join(root, 'var/lib'), { recursive: true });
    for (const tool of ['systemctl', 'augenrules', 'userdel', 'groupdel', 'deluser', 'semanage', 'restorecon', 'chattr']) {
      writeExec(path.join(mockBin, tool), `#!/usr/bin/env bash\necho "${tool}: $*" >> "${cmdLog}"\nexit 0\n`);
    }
    writeExec(path.join(mockBin, 'nft'), `#!/usr/bin/env bash\necho "nft: $*" >> "${cmdLog}"\nexit 1\n`);
    writeExec(path.join(mockBin, 'update-initramfs'), `#!/usr/bin/env bash\necho "update-initramfs: $*" >> "${cmdLog}"\necho "simulated initramfs failure" >&2\nexit 1\n`);
    const cfg = {
      ...rp.applyStrictnessProfile(rp.DEFAULT_CONFIG, 'strict'),
      osFamily: 'debian',
      coolingOffHours: 0,
      partnerPasswordHash: '',
    };
    const uf = writeExec(
      path.join(sbox, 'uninst.sh'),
      rewritePaths(bg.buildHardenedUninstallScript(cfg), root)
    );
    const env = { ...process.env, PATH: `${mockBin}:${process.env.PATH}` };
    const rTok = spawnSync('bash', [uf, '4'], { env, encoding: 'utf8' });
    const tm = rTok.stdout.match(/Phase 4 token: ([A-Z2-9]{6})/);
    assert(rTok.status === 0 && Boolean(tm), 'uninstall phase 4 initramfs-fail: token issued');
    const rDo = spawnSync('bash', [uf, '4', tm[1]], { env, encoding: 'utf8' });
    assert(
      rDo.status === 1 &&
        rDo.stderr.includes('[uninstall] ERROR: initramfs rebuild (update-initramfs -u) failed') &&
        rDo.stderr.includes('Phase 4 finished with errors'),
      'uninstall phase 4 exits 1 and surfaces initramfs rebuild failure (never masked)'
    );
    const ulog = fs.readFileSync(cmdLog, 'utf8');
    assert(
      ulog.includes('update-initramfs: -u') && ulog.includes('nft: delete table ip blocker_adulte_nat'),
      'uninstall phase 4 ran initramfs rebuild and attempted tolerant nft table deletes'
    );
  }

  {
    // Uninstall phase 4 must skip initramfs rebuild with an explicit WARN when
    // the distribution tool is absent (e.g. minimal/custom image), not exit 1.
    const sbox = path.join(tmp, 'uninit-missing');
    const root = path.join(sbox, 'root');
    const mockBin = path.join(root, 'mock-bin');
    const cmdLog = path.join(sbox, 'cmds.log');
    fs.mkdirSync(mockBin, { recursive: true });
    fs.mkdirSync(path.join(root, 'etc'), { recursive: true });
    fs.mkdirSync(path.join(root, 'run'), { recursive: true });
    fs.mkdirSync(path.join(root, 'var/lib'), { recursive: true });
    for (const tool of ['systemctl', 'augenrules', 'userdel', 'groupdel', 'deluser', 'semanage', 'restorecon', 'chattr']) {
      writeExec(path.join(mockBin, tool), `#!/usr/bin/env bash\necho "${tool}: $*" >> "${cmdLog}"\nexit 0\n`);
    }
    writeExec(path.join(mockBin, 'nft'), `#!/usr/bin/env bash\necho "nft: $*" >> "${cmdLog}"\nexit 1\n`);
    const cfg = {
      ...rp.applyStrictnessProfile(rp.DEFAULT_CONFIG, 'strict'),
      osFamily: 'debian',
      coolingOffHours: 0,
      partnerPasswordHash: '',
    };
    const um = writeExec(
      path.join(sbox, 'uninst.sh'),
      rewritePaths(bg.buildHardenedUninstallScript(cfg), root).replaceAll(
        'command -v update-initramfs',
        'command -v sz-missing-initramfs-tool'
      )
    );
    const env = { ...process.env, PATH: `${mockBin}:${process.env.PATH}` };
    const rTok = spawnSync('bash', [um, '4'], { env, encoding: 'utf8' });
    const tm = rTok.stdout.match(/Phase 4 token: ([A-Z2-9]{6})/);
    assert(rTok.status === 0 && Boolean(tm), 'uninstall phase 4 initramfs-missing: token issued');
    const rDo = spawnSync('bash', [um, '4', tm[1]], { env, encoding: 'utf8' });
    assert(
      rDo.status === 0 &&
        rDo.stdout.includes('Phase 4 done') &&
        rDo.stderr.includes('[uninstall] WARN: update-initramfs not found; skipping initramfs rebuild') &&
        !fs.readFileSync(cmdLog, 'utf8').includes('update-initramfs:'),
      'uninstall phase 4 skips initramfs rebuild with WARN and succeeds when update-initramfs is absent'
    );
  }
}

// ---------------------------------------------------------------------------
// 5. Evaluator & validation helper unit tests
// ---------------------------------------------------------------------------
section('5. Evaluator & validator unit tests');
{
  assert(rp.sanitizeDomain('  HTTPS://WWW.Example.COM/foo/bar ') === 'example.com', 'sanitizeDomain strips scheme/www/path');
  assert(rp.isValidDomain('sub.example.com') && !rp.isValidDomain('bad domain'), 'isValidDomain works');
  assert(
    rp.isValidDomain(`${'a'.repeat(63)}.com`) &&
      !rp.isValidDomain(`${'a'.repeat(64)}.com`) &&
      !rp.isValidDomain(`${'a'.repeat(60)}.${'b'.repeat(64)}.com`) &&
      rp.isValidDomain('example.xn--p1ai') &&
      !rp.isValidDomain('example.xn--abc-'),
    'isValidDomain enforces the 63-character DNS label limit and punycode TLD format'
  );
  assert(rp.isValidIpAddress('94.140.14.15') && !rp.isValidIpAddress('999.0.0.1'), 'isValidIpAddress validates IPv4 octets');
  assert(
    rp.isValidIpAddress('::1') &&
      rp.isValidIpAddress('2001:4860:4860::8888') &&
      !rp.isValidIpAddress(':::') &&
      !rp.isValidIpAddress('99999::1') &&
      !rp.isValidIpAddress('1::2::3') &&
      !rp.isValidIpAddress('1:2:3:4:5:6:7:8:9'),
    'isValidIpAddress strictly validates IPv6 syntax'
  );
  assert(
    rp.isUnspecifiedIpAddress('0.0.0.0') &&
      rp.isUnspecifiedIpAddress('::') &&
      rp.isUnspecifiedIpAddress('0:0:0:0:0:0:0:0') &&
      !rp.isUnspecifiedIpAddress('::1') &&
      !rp.isUnspecifiedIpAddress('1.1.1.1'),
    'isUnspecifiedIpAddress detects unspecified IPv4/IPv6 addresses'
  );
  assert(
    rp.isLoopbackIpAddress('127.0.0.1') &&
      rp.isLoopbackIpAddress('127.42.0.9') &&
      rp.isLoopbackIpAddress('::1') &&
      rp.isLoopbackIpAddress('0:0:0:0:0:0:0:1') &&
      rp.isLoopbackIpAddress('::0:1') &&
      !rp.isLoopbackIpAddress('1::') &&
      !rp.isLoopbackIpAddress('1.1.1.1'),
    'isLoopbackIpAddress detects loopback IPv4/IPv6 addresses only'
  );
  assert(
    rp.isValidUpstreamIpAddress('94.140.14.15') &&
      rp.isValidUpstreamIpAddress('2606:4700:4700::1111') &&
      !rp.isValidUpstreamIpAddress('0.0.0.0') &&
      !rp.isValidUpstreamIpAddress('::') &&
      !rp.isValidUpstreamIpAddress('127.0.0.1') &&
      !rp.isValidUpstreamIpAddress('::1') &&
      !rp.isValidUpstreamIpAddress('999.1.1.1'),
    'isValidUpstreamIpAddress rejects invalid, unspecified and loopback upstreams'
  );
  // Shell-escaping test for buildBlockerConf
  const injConf = gn.buildBlockerConf({
    ...rp.DEFAULT_CONFIG,
    customListUrls: ['https://example.com/$(touch_/tmp/sz_should_not_exist)"`id`'],
  });
  const injFile = path.join(tmp, 'inj.conf');
  fs.writeFileSync(injFile, injConf);
  const rInj = spawnSync('bash', ['-c', `source "${injFile}" && printf '%s' "$BLOCKER_LIST_SOURCES"`], { encoding: 'utf8' });
  assert(rInj.status === 0 && rInj.stdout.includes('$(touch_/tmp/sz_should_not_exist)'), 'buildBlockerConf escapes $() / quotes / backticks safely');
  assert(rp.isValidHttpsUrl('https://nsfw.oisd.nl/domainswild2') && !rp.isValidHttpsUrl('http://x.com'), 'isValidHttpsUrl requires https');
  assert(rp.domainMatchesRule('old.reddit.com', 'reddit.com') && !rp.domainMatchesRule('myreddit.com', 'reddit.com'), 'domainMatchesRule exact/subdomain boundary');

  const probes = ev.runLiveProbes(rp.DEFAULT_CONFIG, PERSONAL, rp.INITIAL_UNINSTALL_STATE);
  assert(probes.filter((p) => p.category === 'bypass').every((p) => p.outcome === 'blocked'), 'all bypass probes blocked by default');
  assert(probes.filter((p) => p.category === 'safesearch').every((p) => p.outcome === 'enforced'), 'all safesearch probes enforced by default');
  assert(probes.filter((p) => p.category === 'legitimate').every((p) => p.outcome === 'reachable'), 'all legit probes reachable by default');
  const probesStopped = ev.runLiveProbes(rp.DEFAULT_CONFIG, PERSONAL, { ...rp.INITIAL_UNINSTALL_STATE, phase1Done: true });
  assert(
    probesStopped
      .filter((p) => p.category === 'legitimate')
      .every((p) => p.outcome === 'unfiltered' && p.detailFr === 'résolveur arrêté'),
    'legit probes report resolver stopped instead of reachable when filtering is disabled'
  );
  const probesBlockedLegit = ev.runLiveProbes(rp.DEFAULT_CONFIG, [...PERSONAL, 'github.com'], rp.INITIAL_UNINSTALL_STATE);
  const githubProbe = probesBlockedLegit.find((p) => p.domain === 'github.com' && p.category === 'legitimate');
  assert(
    Boolean(githubProbe) && githubProbe.outcome === 'bypassed' && githubProbe.detailFr === 'BLOQUÉ À TORT',
    'legit probe flags a legitimately reachable domain blocked by personal list'
  );
  const probesSafeSearchLegit = ev.runLiveProbes(rp.DEFAULT_CONFIG, PERSONAL, rp.INITIAL_UNINSTALL_STATE, ['www.google.com']);
  const safesearchLegitProbe = probesSafeSearchLegit.find((p) => p.domain === 'www.google.com' && p.category === 'legitimate');
  assert(
    Boolean(safesearchLegitProbe) &&
      safesearchLegitProbe.outcome === 'bypassed' &&
      safesearchLegitProbe.detailFr === 'redirigé SafeSearch',
    'legit probe treats an unexpected SafeSearch redirect as a failure instead of reachable'
  );
  const fLoopback = ev.evaluateHardeningAudit({ ...rp.DEFAULT_CONFIG, upstream1: '127.0.0.1', upstream2: '::1' }, PERSONAL);
  assert(
    fLoopback.filter((f) => f.id.startsWith('non-routable-upstream-') && f.severity === 'critical').length === 2,
    'hardening audit flags loopback upstreams as critical findings'
  );
  const fWebhook = ev.evaluateHardeningAudit({ ...rp.DEFAULT_CONFIG, alertWebhookUrl: 'http://ntfy.example/topic' }, PERSONAL);
  assert(
    fWebhook.some((f) => f.id === 'bad-alert-webhook' && f.severity === 'warning'),
    'hardening audit warns on non-HTTPS alert webhook URL'
  );
  const fricBase = ev.evaluateFrictionMatrix(rp.DEFAULT_CONFIG);
  const fricMax = ev.evaluateFrictionMatrix({
    ...rp.applyStrictnessProfile(rp.DEFAULT_CONFIG, 'maximum'),
    partnerPasswordHash: makePartnerHash('partner-secret-42'),
    alertWebhookUrl: 'https://ntfy.example/topic',
  });
  assert(
    fricMax.overallScore > fricBase.overallScore && fricMax.items.length === 6,
    'evaluateFrictionMatrix scores hardened config above default'
  );

  const st = ev.evaluateComponents(rp.DEFAULT_CONFIG, PERSONAL, rp.INITIAL_UNINSTALL_STATE);
  assert(st.counts.down === 0 && st.counts.degraded === 0, 'all components ok under default strict config');
  const stDown = ev.evaluateComponents(rp.DEFAULT_CONFIG, PERSONAL, { ...rp.INITIAL_UNINSTALL_STATE, phase1Done: true });
  assert(stDown.counts.down >= 2, 'stopping phase 1 marks resolver/guard/timers down');

  // Regression assertions for hardened v3 fixes
  assert(rp.sanitizeDomain('https://WWW.Example.COM:8443/foo.') === 'example.com', 'sanitizeDomain strips port');
  assert(rp.sanitizeDomain('example.com.') === 'example.com', 'sanitizeDomain strips trailing dot');
  assert(!rp.isValidDomain('1.2.3.4') && !rp.isValidDomain('example.123'), 'isValidDomain rejects numeric TLDs/IPv4');
  assert(rp.isValidDomain('site.xn--p1ai'), 'isValidDomain accepts punycode TLDs');
  assert(!rp.isValidIpAddress('010.0.0.1'), 'isValidIpAddress rejects leading-zero IPv4');
  assert(
    !rp.isValidHttpsUrl('https://evil.com/a\n__SZ_EOF__\nrm') &&
      !rp.isValidHttpsUrl('https://evil.com/a\rb') &&
      !rp.isValidHttpsUrl('https://evil.com/a\tb') &&
      !rp.isValidHttpsUrl('https://evil.com/a b'),
    'isValidHttpsUrl rejects newlines, tabs, and spaces'
  );
  const ytSub = ev.evaluateDomainQuery('studio.youtube.com', rp.DEFAULT_CONFIG, PERSONAL, rp.INITIAL_UNINSTALL_STATE);
  assert(ytSub.status === 'safesearch', 'evaluateDomainQuery matches SafeSearch subdomains like dnsmasq');
  for (const d of ['mail.google.com', 'drive.google.com', 'google.com']) {
    assert(
      ev.evaluateDomainQuery(d, rp.DEFAULT_CONFIG, PERSONAL, rp.INITIAL_UNINSTALL_STATE).status === 'allowed',
      `evaluateDomainQuery leaves ${d} reachable (Google apex/subdomains never hijacked)`
    );
  }
  for (const d of ['www.google.com', 'www.google.cm']) {
    assert(
      ev.evaluateDomainQuery(d, rp.DEFAULT_CONFIG, PERSONAL, rp.INITIAL_UNINSTALL_STATE).status === 'safesearch',
      `evaluateDomainQuery enforces SafeSearch on ${d}`
    );
  }
  const googleSsEntry = rp.SAFESEARCH_ENTRIES.find((e) => e.engine === 'Google');
  assert(
    Boolean(googleSsEntry) && googleSsEntry.domains.every((d) => d.startsWith('www.google.')),
    'SAFESEARCH_ENTRIES Google only covers www.google.* (never apex google.com/google.<tld>)'
  );
  const stRhel = ev.evaluateComponents({ ...rp.DEFAULT_CONFIG, osFamily: 'rhel' }, PERSONAL, rp.INITIAL_UNINSTALL_STATE);
  const stAtomic8 = ev.evaluateComponents({ ...rp.DEFAULT_CONFIG, osFamily: 'atomic' }, PERSONAL, rp.INITIAL_UNINSTALL_STATE);
  const stDebian8 = ev.evaluateComponents({ ...rp.DEFAULT_CONFIG, osFamily: 'debian' }, PERSONAL, rp.INITIAL_UNINSTALL_STATE);
  assert(
    stRhel.components.find((c) => c.id === '8').summaryFr.includes('35 watches configurés') &&
      stAtomic8.components.find((c) => c.id === '8').summaryFr.includes('35 watches configurés') &&
      stDebian8.components.find((c) => c.id === '8').summaryFr.includes('34 watches configurés'),
    'evaluator auditd component reports 35 watches for rhel/atomic and 34 otherwise'
  );
  const comp6 = st.components.find((c) => c.id === '6');
  assert(
    comp6.summaryFr.includes('garde non vérifiée en direct'),
    'evaluator component 6 does not claim the guard is live-verified'
  );
  assert(
    comp6.detailFr.includes('blocker-guard → blocker-resolver + nftables') &&
      comp6.detailEn.includes('blocker-guard → blocker-resolver + nftables') &&
      !comp6.detailFr.includes('↔') &&
      comp6.recoveredBy === 'systemd, 7',
    'evaluator component 6 reports unidirectional guard monitoring without false bidirectional claim'
  );
  const stCustomOnly = ev.evaluateComponents(
    { ...rp.DEFAULT_CONFIG, enabledSourceIds: [], customListUrls: ['https://example.org/list.txt'] },
    PERSONAL,
    rp.INITIAL_UNINSTALL_STATE
  );
  assert(stCustomOnly.components[0].state === 'ok', 'component 1 ok when customListUrls is non-empty');
  {
    // 4.7: forwarded DNS from containers/VMs is redirected in PREROUTING, restricted to virtual interfaces
    const nftVirt = gn.buildNftablesMain(rp.DEFAULT_CONFIG);
    assert(nftVirt.includes('chain prerouting {'), 'nftables main intercepts forwarded virtual-interface DNS in prerouting');
    for (const pat of ['veth*', 'vnet*', 'docker*', 'br-*', 'virbr*', 'lxdbr*', 'podman*', 'cni*']) {
      assert(nftVirt.includes(`iifname != "${pat}"`), `prerouting virtual-interface filter covers ${pat}`);
    }
    const prStart = nftVirt.indexOf('chain prerouting {');
    const prBody = nftVirt.slice(prStart, nftVirt.indexOf('\n    }', prStart));
    assert(prBody.includes('type nat hook prerouting priority dstnat'), 'prerouting chain is a dstnat nat hook');
    assert(
      prBody.includes(`iifname != "veth*"`) && prBody.includes('return') && prBody.indexOf('return') < prBody.indexOf('redirect to :53'),
      'prerouting returns for non-virtual interfaces before any redirect'
    );
    assert(prBody.includes('th dport 53 redirect to :53') && prBody.includes('Forwarded virtual-interface DNS'), 'prerouting redirects forwarded DNS port 53');
    assert(prBody.includes('1053, 5053, 5300, 5335, 5353, 5453, 8053, 15353'), 'prerouting redirects alternate forwarded DNS ports');
    assert(!/ip daddr @reseaux_locaux return/.test(prBody), 'prerouting does not exempt LAN destinations from virtual-interface DNS hijack');
    validateNftRuleset('4.7:nftables-main-prerouting', nftVirt);
    const dnsVirt = gn.buildDnsmasqConf(rp.DEFAULT_CONFIG);
    assert(dnsVirt.includes('bind-dynamic') && !dnsVirt.includes('bind-interfaces'), 'dnsmasq uses bind-dynamic for container bridges created after boot');
    assert(dnsVirt.includes('interface=docker*') && dnsVirt.includes('interface=br-*'), 'dnsmasq serves DNS dynamically on Docker bridges');
    assert(!dnsVirt.includes('interface=virbr*'), 'dnsmasq leaves libvirt virbr* DNS socket to libvirt own dnsmasq instance');
  }
  const manualAtom = gn.buildManualUninstallProcedure({ ...rp.DEFAULT_CONFIG, osFamily: 'atomic' }, 'en');
  assert(manualAtom.includes('rpm-ostree initramfs --disable') && !manualAtom.includes('rpm-ostree initramfs --enable'), 'manual atomic uninstall uses --disable');
  const debInst = bg.buildSelfContainedInstaller({ ...rp.DEFAULT_CONFIG, osFamily: 'debian' }, PERSONAL);
  assert(debInst.includes('DEBIAN_FRONTEND=noninteractive apt-get install'), 'debian installer sets DEBIAN_FRONTEND on apt-get install');
  assert(
    debInst.includes('Dpkg::Options::="--force-confdef"') && debInst.includes('Dpkg::Options::="--force-confold"'),
    'debian installer forces non-interactive dpkg conffile handling'
  );
  assert(
    gn.buildResolvedDropIn().includes('DNSSEC=no'),
    'resolved drop-in disables DNSSEC validation so synthetic block answers are returned instead of SERVFAIL'
  );
  const listUpdInst = bg.buildListUpdateScript(false);
  assert(
    listUpdInst.includes('@127.0.0.1 dns.google') && listUpdInst.includes('did not answer within 30s'),
    'list-update waits for blocker-resolver readiness after restart'
  );
  assert(!debInst.includes('cp -a "${TX_BACKUP}/." /'), 'rollback restores files individually without overwriting parent dir modes');
  assert(
    debInst.includes('sz_record_immutable_tree()') &&
      debInst.includes('sz_clear_immutable_tree()') &&
      debInst.includes('failed to remove ${p} before restore') &&
      debInst.includes('children before parents'),
    'rollback snapshots/clears nested immutable flags recursively and aborts restore on failed removal'
  );
  assert(
    debInst.includes('TX_STATE_FILE=') &&
      debInst.includes('TX_TABLE_DUMP=') &&
      debInst.includes('sz_verify_unit_state()') &&
      debInst.includes("printf 'unit %s %s %s") &&
      debInst.includes("printf 'table %s %s present") &&
      debInst.includes('nft list table "${tf}" "${tn}" > "${TX_TABLE_DUMP}/${tf}_${tn}.nft"') &&
      debInst.includes('not restored (enabled=') &&
      debInst.includes('nft table ${a} ${b} not restored'),
    'rollback snapshots, restores and verifies blocker-* units and nftables tables for existing installs (C2)'
  );
  const archInst = bg.buildSelfContainedInstaller({ ...rp.DEFAULT_CONFIG, osFamily: 'arch', mkinitcpioHook: true }, PERSONAL);
  assert(
    archInst.includes('run_latehook()') &&
      archInst.includes('${TX_STAGE}/mkinitcpio.conf.orig') &&
      !archInst.includes('cp -a /etc/mkinitcpio.conf /etc/mkinitcpio.conf.avant-blocker-adulte'),
    'arch installer edits mkinitcpio.conf with staged backup (no persistent backup file) and uses run_latehook'
  );
  // Execute the installer's actual mkinitcpio sed expression on a realistic file
  {
    const sedLine = archInst.split('\n').find((l) => l.includes('sed -i -E') && l.includes('blocker-adulte'));
    const sedExpr = sedLine ? sedLine.match(/sed -i -E '([^']+)'/)?.[1] : '';
    assert(
      Boolean(sedExpr) && sedExpr === 's/^(HOOKS=\\([^)]*)\\)/\\1 blocker-adulte)/',
      'arch installer mkinitcpio sed regex is well-formed and anchored to active HOOKS='
    );
    if (sedExpr) {
      const mkFile = path.join(tmp, 'mkinitcpio-conf-test.conf');
      fs.writeFileSync(
        mkFile,
        'HOOKS=(base udev autodetect)\n# (default) HOOKS=(base udev)\n# HOOKS=(old)\n'
      );
      const rSed = spawnSync('sed', ['-i', '-E', sedExpr, mkFile], { encoding: 'utf8' });
      assert(
        rSed.status === 0 &&
          fs.readFileSync(mkFile, 'utf8') ===
            'HOOKS=(base udev autodetect blocker-adulte)\n# (default) HOOKS=(base udev)\n# HOOKS=(old)\n',
        'arch installer mkinitcpio sed appends blocker-adulte only to the active HOOKS line'
      );
    }
  }
  assert(
    debInst.includes('if command -v update-initramfs >/dev/null 2>&1; then TX_INITRAMFS_TOUCHED=1; fi'),
    'debian installer marks initramfs touched only when update-initramfs is available'
  );
  const rhelInst = bg.buildSelfContainedInstaller({ ...rp.DEFAULT_CONFIG, osFamily: 'rhel' }, PERSONAL);
  assert(
    rhelInst.includes('if command -v dracut >/dev/null 2>&1; then TX_INITRAMFS_TOUCHED=1; fi'),
    'rhel installer marks initramfs touched only when dracut is available'
  );
  const archNoHookInst = bg.buildSelfContainedInstaller({ ...rp.DEFAULT_CONFIG, osFamily: 'arch', mkinitcpioHook: false }, PERSONAL);
  assert(
    !archNoHookInst.includes('TX_INITRAMFS_TOUCHED=1'),
    'arch installer without mkinitcpio hook never marks initramfs touched'
  );

  // Regression: convert_to_dnsmasq rejects bad.. / bad-. / bad.- across ALL 4 formats + supports punycode
  {
    const fnMatch2 = bg.buildListUpdateScript(false).match(/convert_to_dnsmasq\(\) \{[\s\S]*?\n\}/);
    const fx2 = path.join(tmp, 'fixtures-reg');
    fs.mkdirSync(fx2, { recursive: true });
    fs.writeFileSync(path.join(fx2, 'ad.txt'), '||bad..example.com^\n||bad-.example.com^\n||bad.-example.com^\n||ads.foo.com^$third-party\n||good.xn--p1ai^\n||imp.example.com^$important\n');
    fs.writeFileSync(path.join(fx2, 'wl.txt'), '*.bad..example.com\n*.bad-.example.com\n*.bad.-example.com\n*.ok.xn--p1ai\n');
    fs.writeFileSync(path.join(fx2, 'ho.txt'), '0.0.0.0 localhost.localdomain\n0.0.0.0 h.xn--p1ai\n');
    const runner2 = writeExec(
      path.join(tmp, 'test_conv_reg.sh'),
      `#!/usr/bin/env bash\nset -euo pipefail\n${fnMatch2[0]}\nconvert_to_dnsmasq adblock "${fx2}/ad.txt"\nconvert_to_dnsmasq domainswild2 "${fx2}/wl.txt"\nconvert_to_dnsmasq hosts "${fx2}/ho.txt"\n`
    );
    const rr = spawnSync('bash', [runner2], { encoding: 'utf8' });
    assert(rr.status === 0, 'convert_to_dnsmasq regression script exits 0');
    const out2 = rr.stdout.trim().split('\n');
    assert(!out2.some((l) => l.includes('..') || l.includes('-.') || l.includes('.-')), 'all parsers reject malformed dots/hyphens');
    assert(!out2.some((l) => l.includes('ads.foo.com') || l.includes('localhost.localdomain')), 'parsers skip $third-party and localhost.localdomain');
    assert(out2.includes('address=/good.xn--p1ai/#') && out2.includes('address=/ok.xn--p1ai/#') && out2.includes('address=/h.xn--p1ai/#') && out2.includes('address=/imp.example.com/#'), 'parsers accept punycode TLDs and $important');
  }

  // Regression: blocker-audit fails (never false-PASS) on dig timeout AND flushed nftables chain
  {
    const sbox2 = path.join(tmp, 'audit-reg');
    const mbin = path.join(sbox2, 'bin');
    fs.mkdirSync(mbin, { recursive: true });
    writeExec(path.join(mbin, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(path.join(mbin, 'timeout'), '#!/usr/bin/env bash\nexit 1\n');
    writeExec(path.join(mbin, 'auditctl'), '#!/usr/bin/env bash\nexit 0\n');
    writeExec(path.join(mbin, 'dig'), '#!/usr/bin/env bash\nexit 9\n');
    writeExec(path.join(mbin, 'nft'), '#!/usr/bin/env bash\necho "table inet blocker_adulte { chain output { type filter hook output priority filter; policy accept; } }"\nexit 0\n');
    const af = writeExec(path.join(sbox2, 'audit.sh'), bg.buildAuditScript(false));
    const ra = spawnSync('bash', [af], { env: { ...process.env, PATH: `${mbin}:${process.env.PATH}` }, encoding: 'utf8' });
    assert(ra.status === 1 && ra.stdout.includes('DNS ERROR (@127.0.0.1 dns.google)'), 'blocker-audit fails on dig timeout instead of false PASS');
    assert(ra.stdout.includes('RR TYPE64 query FAILED'), 'blocker-audit fails on RR TYPE64 dig timeout');
    assert(ra.stdout.includes('nftables table MISSING: inet blocker_adulte'), 'blocker-audit catches flushed nftables chain');
  }

  // Regression: blocker-uninstall validates phase, enforces order, and honors explicitly cleared BLOCKER_PARTNER_SHA256=""
  {
    const sbox3 = path.join(tmp, 'un-reg');
    const runDir3 = path.join(sbox3, 'run');
    const stateDir3 = path.join(sbox3, 'state');
    const libDir3 = path.join(sbox3, 'lib');
    const etcDir3 = path.join(sbox3, 'etc-blocker');
    fs.mkdirSync(runDir3, { recursive: true });
    fs.mkdirSync(stateDir3, { recursive: true });
    fs.mkdirSync(libDir3, { recursive: true });
    fs.mkdirSync(etcDir3, { recursive: true });
    const conf3 = path.join(etcDir3, 'blocker.conf');
    fs.writeFileSync(conf3, 'BLOCKER_COOLING_OFF_HOURS="0"\nBLOCKER_PARTNER_SHA256=""\n');
    const bakedHash = makePartnerHash('old-secret');
    const unCfg = { ...rp.DEFAULT_CONFIG, coolingOffHours: 24, partnerPasswordHash: bakedHash };
    const uf = writeExec(
      path.join(sbox3, 'un.sh'),
      bg.buildHardenedUninstallScript(unCfg)
        .replace('[[ "$(id -u)" -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }', '# bypass root')
        .replaceAll('/etc/blocker-adulte/blocker.conf', conf3)
        .replaceAll('/etc/blocker-adulte', etcDir3)
        .replaceAll('/usr/lib/blocker-adulte', libDir3)
        .replaceAll('/var/lib/blocker-adulte', stateDir3)
        .replaceAll('/run/blocker-adulte', runDir3)
    );
    assert(spawnSync('bash', [uf, 'foo'], { encoding: 'utf8' }).status === 1, 'uninstall rejects invalid phase name');
    assert(spawnSync('bash', [uf, '2'], { encoding: 'utf8' }).status === 1, 'uninstall blocks phase 2 before phase 1');
    const r4 = spawnSync('bash', [uf, '4'], { encoding: 'utf8' });
    assert(r4.status === 1 && r4.stderr.includes('Run phase 3 before phase 4'), 'uninstall blocks phase 4 before phase 3');
    const r1 = spawnSync('bash', [uf, '1'], { encoding: 'utf8' });
    assert(r1.status === 0 && r1.stdout.includes('Phase 1 token:'), 'uninstall honors explicitly cleared BLOCKER_PARTNER_SHA256="" and COOLING_OFF_HOURS="0"');
    // Environment overrides MUST be ignored: baseline 72h + partner hash stay authoritative.
    const base3 = path.join(stateDir3, 'baseline');
    fs.mkdirSync(base3, { recursive: true });
    fs.writeFileSync(path.join(base3, 'blocker.conf'), `BLOCKER_COOLING_OFF_HOURS="72"\nBLOCKER_PARTNER_HASH="${bakedHash}"\n`);
    fs.rmSync(path.join(runDir3, 'tokens'), { recursive: true, force: true });
    fs.rmSync(path.join(stateDir3, 'unlock-request'), { force: true });
    const r1env = spawnSync('bash', [uf, '1'], {
      input: 'wrong\n',
      env: { ...process.env, BLOCKER_COOLING_OFF_HOURS: '0', BLOCKER_PARTNER_HASH: '', BLOCKER_PARTNER_SHA256: '' },
      encoding: 'utf8',
    });
    assert(
      r1env.status === 1 && r1env.stderr.includes('Invalid partner passphrase') && !r1env.stdout.includes('Phase 1 token'),
      'uninstall ignores BLOCKER_COOLING_OFF_HOURS / BLOCKER_PARTNER_HASH from environment'
    );
  }

  // Regression: blocker-edit also ignores environment lock overrides
  {
    const sboxEnv = path.join(tmp, 'edit-env-reg');
    const stateEnv = path.join(sboxEnv, 'state');
    const baseEnv = path.join(stateEnv, 'baseline');
    const blEnv = path.join(stateEnv, 'blocklists');
    const runEnv = path.join(sboxEnv, 'run');
    fs.mkdirSync(baseEnv, { recursive: true });
    fs.mkdirSync(blEnv, { recursive: true });
    fs.mkdirSync(runEnv, { recursive: true });
    const confEnv = path.join(sboxEnv, 'blocker.conf');
    const hashEnv = makePartnerHash('env-secret');
    const bodyEnv = `BLOCKER_COOLING_OFF_HOURS="24"\nBLOCKER_PARTNER_HASH="${hashEnv}"\n`;
    fs.writeFileSync(confEnv, bodyEnv);
    fs.writeFileSync(path.join(baseEnv, 'blocker.conf'), bodyEnv);
    fs.writeFileSync(path.join(blEnv, '50-perso.conf'), 'address=/example.org/#\n');
    fs.writeFileSync(path.join(baseEnv, '50-perso.conf'), 'address=/example.org/#\n');
    const ef = writeExec(
      path.join(sboxEnv, 'edit.sh'),
      bg
        .buildBlockerEditScript(false)
        .replace('[[ "$(id -u)" -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }', '# bypass root')
        .replaceAll('/etc/blocker-adulte/blocker.conf', confEnv)
        .replaceAll('/var/lib/blocker-adulte', stateEnv)
        .replaceAll('/run/blocker-adulte', runEnv)
    );
    const renv = spawnSync('bash', [ef, 'remove-domain', 'example.org'], {
      input: 'env-secret\n',
      env: { ...process.env, BLOCKER_COOLING_OFF_HOURS: '0', BLOCKER_PARTNER_HASH: '', BLOCKER_PARTNER_SHA256: '' },
      encoding: 'utf8',
    });
    assert(
      renv.status === 1 && renv.stdout.includes('Edit cooling-off started (24h)') && renv.stdout.includes('started') === true,
      'blocker-edit ignores BLOCKER_COOLING_OFF_HOURS / BLOCKER_PARTNER_HASH from environment'
    );
    assert(
      fs.readFileSync(path.join(blEnv, '50-perso.conf'), 'utf8').includes('example.org'),
      'blocker-edit did not remove domain under env override attempt'
    );
  }

  // Regression: blocker-apply-policies honors BLOCKER_BROWSERS
  {
    const sbox4 = path.join(tmp, 'pol-reg');
    const root4 = path.join(sbox4, 'root');
    const tpl4 = path.join(root4, 'usr/share/blocker-adulte/policies');
    fs.mkdirSync(tpl4, { recursive: true });
    fs.mkdirSync(path.join(root4, 'etc/blocker-adulte'), { recursive: true });
    for (const b of ['firefox', 'chrome', 'chromium', 'brave', 'edge']) {
      fs.writeFileSync(path.join(tpl4, `${b}-policies.json`), '{"ok":true}\n');
    }
    fs.writeFileSync(path.join(root4, 'etc/blocker-adulte/blocker.conf'), 'BLOCKER_ATOMIC_OS="oui"\nBLOCKER_BROWSERS="firefox,brave"\n');
    const pf4 = writeExec(
      path.join(sbox4, 'apply.sh'),
      bg.buildApplyPoliciesScript(false)
        .replaceAll('/etc/blocker-adulte', path.join(root4, 'etc/blocker-adulte'))
        .replaceAll('/usr/share/blocker-adulte', path.join(root4, 'usr/share/blocker-adulte'))
        .replaceAll('/run/blocker-adulte', path.join(root4, 'run/blocker-adulte'))
        .replaceAll('/etc/firefox', path.join(root4, 'etc/firefox'))
        .replaceAll('/etc/opt/chrome', path.join(root4, 'etc/opt/chrome'))
        .replaceAll('/etc/chromium', path.join(root4, 'etc/chromium'))
        .replaceAll('/etc/opt/chromium', path.join(root4, 'etc/opt/chromium'))
        .replaceAll('/etc/brave', path.join(root4, 'etc/brave'))
        .replaceAll('/etc/opt/edge', path.join(root4, 'etc/opt/edge'))
        .replaceAll('/home/*', `${path.join(root4, 'home')}/*`)
    );
    const rp4 = spawnSync('bash', [pf4], { encoding: 'utf8' });
    assert(rp4.status === 0, 'apply-policies subset run exits 0');
    assert(fs.existsSync(path.join(root4, 'etc/firefox/policies/policies.json')), 'apply-policies deploys enabled firefox');
    assert(fs.existsSync(path.join(root4, 'etc/brave/policies/managed/blocker-adulte.json')), 'apply-policies deploys enabled brave');
    assert(!fs.existsSync(path.join(root4, 'etc/opt/chrome/policies/managed/blocker-adulte.json')), 'apply-policies skips disabled chrome');
    assert(!fs.existsSync(path.join(root4, 'etc/opt/edge/policies/managed/blocker-adulte.json')), 'apply-policies skips disabled edge');
  }
}

// ---------------------------------------------------------------------------
// 6. Optional artifact export for CI (real shellcheck / nft -c / dnsmasq --test)
// ---------------------------------------------------------------------------
if (exportDir) {
  section(`6. Exporting artifacts to ${exportDir} for real CI tools`);
  fs.mkdirSync(exportDir, { recursive: true });
  const cfgStd = rp.applyStrictnessProfile(rp.DEFAULT_CONFIG, 'strict');
  const cfgAtom = { ...cfgStd, osFamily: 'atomic' };
  writeExec(path.join(exportDir, 'install-debian-strict.sh'), bg.buildSelfContainedInstaller(cfgStd, PERSONAL));
  writeExec(path.join(exportDir, 'install-atomic-strict.sh'), bg.buildSelfContainedInstaller(cfgAtom, PERSONAL));
  writeExec(path.join(exportDir, 'blocker-audit'), bg.buildAuditScript(false));
  writeExec(path.join(exportDir, 'blocker-edit'), bg.buildBlockerEditScript(false));
  writeExec(path.join(exportDir, 'blocker-list-update'), bg.buildListUpdateScript(false));
  writeExec(path.join(exportDir, 'blocker-safesearch'), bg.buildSafeSearchScript(false));
  writeExec(path.join(exportDir, 'blocker-guard'), bg.buildGuardScript(false));
  writeExec(path.join(exportDir, 'blocker-selfheal'), bg.buildSelfHealScript(false));
  writeExec(path.join(exportDir, 'blocker-apply-policies'), bg.buildApplyPoliciesScript(false));
  writeExec(path.join(exportDir, 'blocker-lockdown-user'), bg.buildLockdownUserScript(false));
  writeExec(path.join(exportDir, 'blocker-os-upgrade'), bg.buildAtomicUpgradeWrapper());
  writeExec(path.join(exportDir, 'blocker-uninstall'), bg.buildHardenedUninstallScript(cfgStd));
  writeExec(path.join(exportDir, 'vm-preflight-test.sh'), bg.buildVmPreflightScript(false));
  writeExec(path.join(exportDir, '90-blocker-adulte'), gn.buildNetworkManagerDispatcher());
  fs.writeFileSync(path.join(exportDir, 'blocker-adulte.nft'), gn.buildNftablesMain(cfgStd));
  fs.writeFileSync(path.join(exportDir, 'blocker-adulte-boot.nft'), gn.buildNftablesBoot(cfgStd));
  fs.writeFileSync(path.join(exportDir, 'blocker-adulte-tunnels.nft'), gn.buildNftablesTunnels(cfgStd));
  fs.writeFileSync(path.join(exportDir, 'dnsmasq-blocker-adulte.conf'), gn.buildDnsmasqConf(cfgStd));
  const osnFiles = gn.getOpenSnitchRuleFiles();
  for (const rf of osnFiles) {
    fs.writeFileSync(path.join(exportDir, rf.filename), rf.content);
  }
  console.log(`  Exported ${18 + osnFiles.length} artifacts to ${exportDir}`);
}

// ---------------------------------------------------------------------------
// 7. Optional export of all 7 VM families x 3 profile installers for VM CI
// ---------------------------------------------------------------------------
if (exportVmDir) {
  section(`7. Exporting VM installers to ${exportVmDir}`);
  fs.mkdirSync(exportVmDir, { recursive: true });
  let vmCount = 0;
  for (const { family: fam, osFamily } of VM_FAMILIES) {
    for (const prof of PROFILES) {
      const cfg = {
        ...rp.applyStrictnessProfile(rp.DEFAULT_CONFIG, prof),
        osFamily,
        mkinitcpioHook: osFamily === 'arch' && prof === 'maximum',
        ...VM_EXPORT_LOCK_OVERRIDES,
      };
      writeExec(
        path.join(exportVmDir, `install-${fam}-${prof}.sh`),
        bg.buildSelfContainedInstaller(cfg, PERSONAL)
      );
      vmCount += 1;
    }
  }
  console.log(`  Exported ${vmCount} VM installers to ${exportVmDir}`);
}

// ---------------------------------------------------------------------------
// 8. Real VM harness & workflow structural checks
// ---------------------------------------------------------------------------
{
  section('8. Real VM harness & workflow');
  const vmDir = path.join(rootDir, 'tests/vm');
  const guestPath = path.join(vmDir, 'guest-test.sh');
  const runPath = path.join(vmDir, 'run-vm-test.sh');
  const wfPath = path.join(rootDir, '.github/workflows/vm-tests.yml');
  assert(fs.existsSync(guestPath), 'tests/vm/guest-test.sh exists');
  assert(fs.existsSync(runPath), 'tests/vm/run-vm-test.sh exists');
  assert(fs.existsSync(wfPath), '.github/workflows/vm-tests.yml exists');
  if (fs.existsSync(guestPath) && fs.existsSync(runPath) && fs.existsSync(wfPath)) {
    const guest = fs.readFileSync(guestPath, 'utf8');
    const runner = fs.readFileSync(runPath, 'utf8');
    const wf = fs.readFileSync(wfPath, 'utf8');
    assert(spawnSync('bash', ['-n', guestPath]).status === 0, 'guest-test.sh passes bash -n');
    assert(spawnSync('bash', ['-n', runPath]).status === 0, 'run-vm-test.sh passes bash -n');
    for (const marker of [
      'cloud-localds',
      'qemu-img create',
      'qemu-system-x86_64',
      'hostfwd=tcp:',
      'opt/com.coreos/config',
      'sha256sum',
      'sha512sum',
      'wait_for_ssh_down',
      'apk add --no-cache bash',
      'data:text/plain;charset=utf-8;base64,',
    ]) {
      assert(runner.includes(marker), `VM harness includes ${marker}`);
    }
    for (const { family: fam, experimental } of VM_FAMILIES) {
      assert(runner.includes(`    ${fam})`), `VM harness configures image for ${fam}`);
      assert(wf.includes(`{"family": "${fam}"`), `VM workflow matrix includes ${fam}`);
      assert(
        wf.includes(`{"family": "${fam}", "experimental": ${experimental ? 'True' : 'False'}}`),
        `VM workflow experimental flag for ${fam} is ${experimental ? 'True' : 'False'}`
      );
    }
    for (const marker of [
      'uninstall_all_phases',
      'check_rollback_existing',
      'NOT restored (enabled=',
      'vm-preflight-test.sh',
      'blocker-audit',
      'exit 42',
      'INJECTED',
      'Alpine/OpenRC without systemd detected',
      '[ROLLBACK] Complete',
      'Reboot your Fedora Silverblue system',
      'Phase ${phase} token',
      'check_virtual_dns',
      'forwarded DNS from virtual bridge hijacked in prerouting',
      'check_guard_list_lock',
      'list-update-in-progress',
      'guard did not restart dnsmasq while fresh list-update lock held',
      'guard repairs unresponsive dnsmasq once list-update lock is stale',
      'check_list_status_audit',
      'last success: 2026-01-02T03:04:05Z',
      'List source loss: 1/2 source(s) failed during update',
      'Last list-update failed (rejected-shrink',
      'check_blocklist_quarantine',
      'unexpected blocklist file quarantined by self-heal',
      'blocklist-quarantine event missing from events.log',
    ]) {
      assert(guest.includes(marker), `guest-test.sh includes ${marker}`);
    }
    assert(runner.includes('VM_GUEST_SCRIPT') && runner.includes('VM_EXTRA_PACKAGES'), 'VM harness supports custom guest scripts and cloud-init packages');
    const containerPath = path.join(vmDir, 'container-test.sh');
    const containerWfPath = path.join(rootDir, '.github/workflows/vm-container-tests.yml');
    assert(fs.existsSync(containerPath), 'tests/vm/container-test.sh exists');
    assert(fs.existsSync(containerWfPath), '.github/workflows/vm-container-tests.yml exists');
    if (fs.existsSync(containerPath) && fs.existsSync(containerWfPath)) {
      const containerScript = fs.readFileSync(containerPath, 'utf8');
      const containerWf = fs.readFileSync(containerWfPath, 'utf8');
      assert(spawnSync('bash', ['-n', containerPath]).status === 0, 'container-test.sh passes bash -n');
      for (const marker of ['docker run --rm --dns 8.8.8.8', 'virsh net-start default', 'virbr0', 'dig +short', 'blocker-audit']) {
        assert(containerScript.includes(marker), `container-test.sh includes ${marker}`);
      }
      for (const marker of ['workflow_dispatch', 'container-test.sh', 'docker.io libvirt-daemon-system', 'run-vm-test.sh debian', 'schedule:', 'cron: "43 4 * * 0"']) {
        assert(containerWf.includes(marker), `vm-container-tests workflow includes ${marker}`);
      }
    }
    for (const marker of [
      'workflow_dispatch',
      'schedule:',
      'cron: "17 3 * * 0"',
      '--export-vm-dir',
      'qemu-system-x86',
      'cloud-image-utils',
      'ovmf',
      'timeout-minutes: 90',
      'continue-on-error',
      '[experimental, non-blocking]',
      '/dev/kvm',
      'INPUT_PROFILE',
    ]) {
      assert(wf.includes(marker), `VM workflow includes ${marker}`);
    }
  }
}

// ---------------------------------------------------------------------------
// 9. Maintenance: standalone Bash templates, managed registry, CI & docs (section 5)
// ---------------------------------------------------------------------------
{
  section('9. Script templates, managed-file registry, CI & documentation');
  const scriptsDir = path.join(rootDir, 'src/data/scripts');
  const expectedScripts = [
    'blocker-apply-policies.sh',
    'blocker-audit.sh',
    'blocker-edit.sh',
    'blocker-guard.sh',
    'blocker-list-update.sh',
    'blocker-lockdown-user.sh',
    'blocker-os-upgrade.sh',
    'blocker-safesearch.sh',
    'blocker-selfheal.sh',
    'blocker-uninstall.sh',
    'install-safezone-hardened.sh',
    'vm-preflight-test.sh',
  ];
  assert(fs.existsSync(scriptsDir), 'src/data/scripts directory exists');
  const actualScripts = fs.existsSync(scriptsDir)
    ? fs.readdirSync(scriptsDir).filter((f) => f.endsWith('.sh')).sort()
    : [];
  assert(
    actualScripts.length === expectedScripts.length &&
      expectedScripts.every((name) => actualScripts.includes(name)),
    'src/data/scripts contains exactly the 12 expected Bash templates'
  );
  const templatesTsPath = path.join(rootDir, 'src/data/scriptTemplates.ts');
  const templatesTs = fs.existsSync(templatesTsPath) ? fs.readFileSync(templatesTsPath, 'utf8') : '';
  assert(templatesTs.includes('AUTO-GENERATED FILE'), 'scriptTemplates.ts is marked auto-generated');
  for (const name of expectedScripts) {
    const p = path.join(scriptsDir, name);
    assert(fs.existsSync(p), `script template exists: ${name}`);
    if (!fs.existsSync(p)) continue;
    const content = fs.readFileSync(p, 'utf8');
    assert(content.startsWith('#!/usr/bin/env bash'), `${name} starts with bash shebang`);
    assert(spawnSync('bash', ['-n', p], { encoding: 'utf8' }).status === 0, `${name} passes bash -n directly`);
    assert(
      templatesTs.includes(`${JSON.stringify(name)}: ${JSON.stringify(content)}`),
      `scriptTemplates.ts embeds current ${name}`
    );
  }
  const syncScript = path.join(rootDir, 'scripts/sync-scripts.mjs');
  assert(fs.existsSync(syncScript), 'scripts/sync-scripts.mjs exists');
  if (fs.existsSync(syncScript)) {
    const syncCheck = spawnSync(process.execPath, [syncScript, '--check'], { cwd: rootDir, encoding: 'utf8' });
    assert(
      syncCheck.status === 0,
      `sync-scripts.mjs --check passes (${(syncCheck.stderr || syncCheck.stdout || '').trim()})`
    );
  }

  const vmMaxInstaller = bg.buildSelfContainedInstaller(
    {
      ...rp.applyStrictnessProfile(rp.DEFAULT_CONFIG, 'maximum'),
      osFamily: 'debian',
      ...VM_EXPORT_LOCK_OVERRIDES,
    },
    PERSONAL
  );
  assert(
    vmMaxInstaller.includes('BLOCKER_COOLING_OFF_HOURS="0"') &&
      vmMaxInstaller.includes('BLOCKER_UNINSTALL_PHASE_GAP_MIN="0"') &&
      vmMaxInstaller.includes('BLOCKER_PARTNER_HASH=""'),
    'VM maximum installer resets cooling-off, phase gap and partner hash for end-to-end uninstall'
  );

  const bundleSrc = fs.readFileSync(path.join(rootDir, 'src/data/bundleGenerator.ts'), 'utf8');
  const bundleLines = bundleSrc.split('\n').length;
  assert(bundleLines < 500, `bundleGenerator.ts stays lean (${bundleLines} lines)`);
  assert(bundleSrc.includes("from './scriptRenderer'"), 'bundleGenerator.ts imports scriptRenderer');
  assert(
    (bundleSrc.match(/renderScript\(/g) || []).length === expectedScripts.length,
    'bundleGenerator.ts renders all 12 scripts through renderScript()'
  );

  const managedSrc = fs.readFileSync(path.join(rootDir, 'src/data/managedFiles.ts'), 'utf8');
  for (const symbol of [
    'MANAGED_POLICY_ENTRIES',
    'MANAGED_POLICY_FILES',
    'MANAGED_TOP_LEVEL_PATHS',
    'MANAGED_UNIT_FILES',
    'MANAGED_OPENSNITCH_FILES',
    'MANAGED_IMMUTABLE_FILES',
    'MANAGED_IMMUTABLE_FILES_WITH_HOSTS',
    'MANAGED_SNAPSHOT_STATIC_PATHS',
    'MANAGED_BLOCKLIST_FILES',
  ]) {
    assert(managedSrc.includes(`export const ${symbol}`), `managedFiles.ts exports ${symbol}`);
  }
  assert(
    managedSrc.includes("'/etc/chromium-browser/policies/managed/blocker-adulte.json'"),
    'managedFiles.ts includes Ubuntu Chromium policy path'
  );

  const auditTpl = fs.readFileSync(path.join(scriptsDir, 'blocker-audit.sh'), 'utf8');
  const uninstallTpl = fs.readFileSync(path.join(scriptsDir, 'blocker-uninstall.sh'), 'utf8');
  const selfhealTpl = fs.readFileSync(path.join(scriptsDir, 'blocker-selfheal.sh'), 'utf8');
  const installTpl = fs.readFileSync(path.join(scriptsDir, 'install-safezone-hardened.sh'), 'utf8');
  const upgradeTpl = fs.readFileSync(path.join(scriptsDir, 'blocker-os-upgrade.sh'), 'utf8');
  assert(
    auditTpl.includes('@@SZ_MANAGED_POLICY_ENTRIES@@') &&
      !auditTpl.includes('"chrome|/etc/opt/chrome/policies/managed/blocker-adulte.json"'),
    'blocker-audit template uses centralized policy entries placeholder'
  );
  assert(
    uninstallTpl.includes('@@SZ_MANAGED_IMMUTABLE_FILES_WITH_HOSTS@@') &&
      uninstallTpl.includes('@@SZ_MANAGED_POLICY_FILES@@') &&
      uninstallTpl.includes('@@SZ_MANAGED_TOP_LEVEL_PATHS@@') &&
      uninstallTpl.includes('@@SZ_MANAGED_OPENSNITCH_FILES@@'),
    'blocker-uninstall template uses centralized managed-file placeholders'
  );
  assert(
    selfhealTpl.includes('@@SZ_MANAGED_IMMUTABLE_FILES@@') &&
      selfhealTpl.includes('@@SZ_MANAGED_BLOCKLIST_FILES@@'),
    'blocker-selfheal template uses centralized immutable-files and blocklist-files placeholders'
  );
  assert(
    auditTpl.includes('@@SZ_MANAGED_BLOCKLIST_FILES@@'),
    'blocker-audit template uses centralized blocklist-files placeholder'
  );
  assert(
    installTpl.includes('@@SZ_MANAGED_SNAPSHOT_STATIC_PATHS@@') &&
      installTpl.includes('@@SZ_MANAGED_IMMUTABLE_FILES@@'),
    'installer template uses centralized snapshot/immutable-file placeholders'
  );
  assert(
    upgradeTpl.includes('@@SZ_MANAGED_IMMUTABLE_FILES_WITH_HOSTS@@'),
    'blocker-os-upgrade template uses centralized immutable-files placeholder'
  );

  const renderedScripts = {
    installer: bg.buildSelfContainedInstaller({ ...rp.DEFAULT_CONFIG, osFamily: 'debian' }, PERSONAL),
    audit: bg.buildAuditScript(false),
    uninstall: bg.buildHardenedUninstallScript(rp.DEFAULT_CONFIG),
    selfheal: bg.buildSelfHealScript(false),
    upgrade: bg.buildAtomicUpgradeWrapper(),
  };
  const managedPolicyPaths = [
    '/etc/firefox/policies/policies.json',
    '/etc/opt/chrome/policies/managed/blocker-adulte.json',
    '/etc/chromium/policies/managed/blocker-adulte.json',
    '/etc/chromium-browser/policies/managed/blocker-adulte.json',
    '/etc/opt/chromium/policies/managed/blocker-adulte.json',
    '/etc/brave/policies/managed/blocker-adulte.json',
    '/etc/opt/edge/policies/managed/blocker-adulte.json',
  ];
  for (const [name, script] of Object.entries(renderedScripts)) {
    assert(!/@@SZ_[A-Z0-9_]+@@/.test(script), `rendered ${name} script has no unresolved placeholder`);
  }
  for (const p of managedPolicyPaths) {
    assert(renderedScripts.installer.includes(p), `rendered installer manages policy ${p}`);
    assert(renderedScripts.selfheal.includes(p), `rendered self-heal protects policy ${p}`);
    assert(renderedScripts.uninstall.includes(p), `rendered uninstall handles policy ${p}`);
  }
  assert(
    renderedScripts.audit.includes('"firefox|/etc/firefox/policies/policies.json"') &&
      renderedScripts.audit.includes('"chromium|/etc/chromium-browser/policies/managed/blocker-adulte.json"'),
    'rendered audit receives centralized browser policy entries'
  );
  assert(
    renderedScripts.uninstall.includes('/etc/opensnitchd/rules/sz-deny-unmanaged-browsers.json') &&
      renderedScripts.uninstall.includes('/etc/nftables/blocker-adulte-tunnels.nft'),
    'rendered uninstall receives centralized OpenSnitch and nftables paths'
  );
  const expectedBlocklistRegistry = '00-base.conf 01-upstream.conf 05-safesearch.conf 20-combined.conf 50-perso.conf';
  assert(
    renderedScripts.selfheal.includes(expectedBlocklistRegistry) &&
      renderedScripts.audit.includes(expectedBlocklistRegistry),
    'rendered self-heal and audit receive the centralized managed blocklist file registry'
  );
  assert(
    !gn.buildBlockerConf(rp.DEFAULT_CONFIG).includes('BLOCKER_LANG') &&
      !bg.buildBlockerEditScript(false).includes('BLOCKER_LANG'),
    'BLOCKER_LANG is not written to blocker.conf nor validated by blocker-edit (dead setting removed)'
  );

  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  assert(
    pkg.scripts['sync:scripts'] === 'node scripts/sync-scripts.mjs' &&
      pkg.scripts['check:scripts'] === 'node scripts/sync-scripts.mjs --check',
    'package.json exposes sync:scripts and check:scripts'
  );
  const lockPath = path.join(rootDir, 'package-lock.json');
  assert(fs.existsSync(lockPath), 'package-lock.json exists (reproducible npm ci)');
  if (fs.existsSync(lockPath)) {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    assert(lock.lockfileVersion >= 3, 'package-lock.json uses lockfileVersion 3+');
    const rootPkg = lock.packages && lock.packages[''];
    assert(
      rootPkg &&
        rootPkg.name === pkg.name &&
        JSON.stringify(Object.keys(rootPkg.dependencies || {}).sort()) ===
          JSON.stringify(Object.keys(pkg.dependencies).sort()) &&
        JSON.stringify(Object.keys(rootPkg.devDependencies || {}).sort()) ===
          JSON.stringify(Object.keys(pkg.devDependencies).sort()),
      'package-lock.json root dependencies match package.json'
    );
  }

  const licensePath = path.join(rootDir, 'LICENSE');
  assert(fs.existsSync(licensePath), 'LICENSE file exists');
  if (fs.existsSync(licensePath)) {
    const license = fs.readFileSync(licensePath, 'utf8');
    assert(
      license.includes('CC0 1.0 Universal') && license.includes('Creative Commons Legal Code'),
      'LICENSE contains the official CC0 1.0 Universal text'
    );
  }
  const readmeFr = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf8');
  const readmeEn = fs.readFileSync(path.join(rootDir, 'README.en.md'), 'utf8');
  assert(
    !readmeFr.includes('Baseline infalsifiable') && readmeFr.includes('tamper-evident'),
    'README FR uses tamper-evident baseline wording'
  );
  assert(
    !readmeFr.includes('blocklists/99-exceptions.conf') && !readmeEn.includes('blocklists/99-exceptions.conf'),
    'README FR/EN no longer documents 99-exceptions.conf as a bypass path'
  );
  for (const token of [
    'AdGuard DNS Family',
    'quarantaine',
    'Séparation des comptes',
    'blocklist-quarantine',
    'fail-closed',
    'CAP_DAC_OVERRIDE',
    'CAP_LINUX_IMMUTABLE',
    'npm ci',
    'package-lock.json',
    'npm run check:scripts',
    'src/data/scripts/*.sh',
    'list-update-status',
    'last success',
    'BLOCKER_LIST_MAX_BYTES',
    'BLOCKER_LIST_TIMEOUT',
    'list-update-in-progress',
    'PBKDF2-SHA256',
    'blockWebRtc',
    'blockGreEsp',
    'schedule',
    'vm-container-tests.yml',
  ]) {
    assert(readmeFr.includes(token), `README FR documents ${token}`);
  }
  for (const token of [
    'AdGuard DNS Family',
    'quarantine',
    'Account separation',
    'blocklist-quarantine',
    'fail-closed',
    'Tamper-evident baseline',
    'CAP_DAC_OVERRIDE',
    'CAP_LINUX_IMMUTABLE',
    'npm ci',
    'package-lock.json',
    'npm run check:scripts',
    'src/data/scripts/*.sh',
    'list-update-status',
    'last success',
    'BLOCKER_LIST_MAX_BYTES',
    'BLOCKER_LIST_TIMEOUT',
    'list-update-in-progress',
    'PBKDF2-SHA256',
    'blockWebRtc',
    'blockGreEsp',
    'schedule',
    'vm-container-tests.yml',
  ]) {
    assert(readmeEn.includes(token), `README EN documents ${token}`);
  }

  const ciWf = fs.readFileSync(path.join(rootDir, '.github/workflows/ci.yml'), 'utf8');
  assert(ciWf.includes('npm run check:scripts'), 'CI runs npm run check:scripts');
  assert(ciWf.includes('shellcheck -S warning src/data/scripts/*.sh'), 'CI shellchecks Bash templates directly');
  assert(ciWf.includes('npm ci'), 'CI uses npm ci');
  assert(
    ciWf.includes('with open(f, encoding=') && !ciWf.includes('json.load(open(f))'),
    'CI OpenSnitch JSON validation closes file handles'
  );
}

cleanupAndExit();
