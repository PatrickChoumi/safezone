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

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const args = process.argv.slice(2);
const exportIdx = args.indexOf('--export-dir');
const exportDir = exportIdx >= 0 && args[exportIdx + 1] ? path.resolve(args[exportIdx + 1]) : null;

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
const esbuildBin = require.resolve('esbuild/bin/esbuild');
function compileTs(entry, outName) {
  const outFile = path.join(tmp, outName);
  execFileSync(
    process.execPath,
    [
      esbuildBin,
      path.join(rootDir, entry),
      '--bundle',
      '--platform=node',
      '--format=cjs',
      `--outfile=${outFile}`,
    ],
    { stdio: 'pipe' }
  );
  return require(outFile);
}

const bg = compileTs('src/data/bundleGenerator.ts', 'bundleGenerator.cjs');
const gn = compileTs('src/data/generators.ts', 'generators.cjs');
const rp = compileTs('src/data/repoData.ts', 'repoData.cjs');
const ev = compileTs('src/lib/evaluator.ts', 'evaluator.cjs');

const FAMILIES = ['debian', 'rhel', 'atomic', 'arch', 'suse', 'alpine'];
const PROFILES = ['standard', 'strict', 'maximum'];
const PERSONAL = ['reddit.com', 'x.com', 'tumblr.com'];

function writeExec(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, { mode: 0o755 });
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

  // Strict elements = { ... } comma & IP/CIDR validation
  const elemRegex = /elements\s*=\s*\{([^}]*)\}/g;
  let elemCount = 0;
  while ((cm = elemRegex.exec(text)) !== null) {
    elemCount += 1;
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
  for (const line of content.split('\n')) {
    if (line.startsWith('ExecStart=') || line.startsWith('ExecStartPre=')) {
      const bin = line.split('=')[1].trim().split(/\s+/)[0];
      if (bin.startsWith('${DNSMASQ_BIN}')) continue;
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
      } else if (file.content.startsWith('#!/bin/sh')) {
        const r = spawnSync('sh', ['-n', fOut], { encoding: 'utf8' });
        assert(r.status === 0, `${tag}: POSIX sh -n ok${r.stderr ? ` (${r.stderr.trim()})` : ''}`);
      } else if (file.target.startsWith('/etc/systemd/system/blocker-')) {
        validateSystemdUnit(tag, file.content, expectedLib, installedPaths);
      } else if (file.target === '/etc/audit/rules.d/blocker-adulte.rules') {
        const ruleLines = file.content.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
        assert(ruleLines.length >= 22, `${tag}: >=22 audit watches (${ruleLines.length})`);
        for (const rl of ruleLines) {
          assert(/^-w\s+\/\S+\s+-p\s+[rwxa]+\s+-k\s+blocker-adulte/.test(rl), `${tag}: valid watch (${rl})`);
        }
        assert(file.content.includes(`${expectedSbin}/blocker-edit`), `${tag}: watches ${expectedSbin}/blocker-edit`);
        assert(file.content.includes('/var/lib/blocker-adulte/baseline'), `${tag}: watches baseline dir`);
        if (isAtomic) {
          assert(!file.content.includes('/usr/lib/blocker-adulte'), `${tag}: no /usr/lib watch on atomic`);
          assert(file.content.includes(`${expectedLib}`), `${tag}: watches ${expectedLib}`);
          assert(file.content.includes(`${expectedSbin}/blocker-uninstall`), `${tag}: watches ${expectedSbin}/blocker-uninstall`);
        }
      } else if (file.target === '/etc/dnsmasq.d/blocker-adulte.conf') {
        for (const req of ['no-resolv', 'no-poll', 'listen-address=127.0.0.1', 'port=53', 'bind-interfaces', 'user=blocker-adulte', 'stop-dns-rebind', 'filter-rr=65']) {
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
  assert(Array.isArray(osnFiles) && osnFiles.length === 3, 'OpenSnitch exports 3 individual rule files');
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
  assert(!ssOut.includes('yandex'), 'blocker-safesearch excludes Yandex');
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

// 4f. blocker-lockdown-user full anti-lockout matrix
{
  const sbox = path.join(tmp, 'lock-sbox');
  const mockBin = path.join(sbox, 'bin');
  fs.mkdirSync(mockBin, { recursive: true });
  const logFile = path.join(sbox, 'gpasswd.log');
  writeExec(
    path.join(mockBin, 'id'),
    `#!/usr/bin/env bash
if [[ "$1" == "-nG" ]]; then
  case "$2" in
    guardian|lockedadmin) echo "$2 wheel" ;;
    alice) echo "alice wheel" ;;
    nosudo) echo "nosudo users" ;;
    *) exit 1 ;;
  esac
  exit 0
fi
case "$1" in
  guardian|lockedadmin|alice|nosudo) exit 0 ;;
  *) exit 1 ;;
esac
`
  );
  writeExec(path.join(mockBin, 'getent'), '#!/usr/bin/env bash\n[[ "$2" == "wheel" || "$2" == "sudo" ]] && exit 0\nexit 2\n');
  writeExec(path.join(mockBin, 'passwd'), `#!/usr/bin/env bash\n[[ "$2" == "lockedadmin" ]] && echo "lockedadmin L 2026-01-01" || echo "$2 P 2026-01-01"\n`);
  writeExec(path.join(mockBin, 'gpasswd'), `#!/usr/bin/env bash\necho "$*" >> "${logFile}"\nexit 0\n`);
  const patched = bg
    .buildLockdownUserScript(false)
    .replace('[[ "$(id -u)" -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }', '# bypass root');
  const f = writeExec(path.join(sbox, 'lockdown.sh'), patched);
  const env = { ...process.env, PATH: `${mockBin}:${process.env.PATH}` };

  assert(spawnSync('bash', [f], { env, encoding: 'utf8' }).status === 1, 'lockdown-user rejects missing args');
  assert(spawnSync('bash', [f, 'alice', 'alice'], { env, encoding: 'utf8' }).status === 1, 'lockdown-user rejects identical users');
  assert(spawnSync('bash', [f, 'ghost', 'alice'], { env, encoding: 'utf8' }).status === 1, 'lockdown-user rejects missing admin');
  assert(spawnSync('bash', [f, 'nosudo', 'alice'], { env, encoding: 'utf8' }).status === 1, 'lockdown-user aborts if admin lacks sudo/wheel');
  assert(spawnSync('bash', [f, 'lockedadmin', 'alice'], { env, encoding: 'utf8' }).status === 1, 'lockdown-user aborts if admin password is locked');
  const okRun = spawnSync('bash', [f, 'guardian', 'alice'], { env, encoding: 'utf8' });
  assert(okRun.status === 0, 'lockdown-user succeeds with valid guardian admin');
  const gpLog = fs.readFileSync(logFile, 'utf8');
  assert(gpLog.includes('-d alice wheel') && !gpLog.includes('guardian'), 'lockdown-user removes alice only, never guardian');
}

// 4g. blocker-uninstall complete gate + token lifecycle test
{
  const sbox = path.join(tmp, 'uninst-sbox');
  fs.mkdirSync(sbox, { recursive: true });
  const hash = crypto.createHash('sha256').update('partner-secret-42').digest('hex');
  const cfg = { ...rp.DEFAULT_CONFIG, osFamily: 'atomic', coolingOffHours: 24, partnerPasswordHash: hash };
  const patched = bg
    .buildHardenedUninstallScript(cfg)
    .replace('[[ "$(id -u)" -eq 0 ]] || { echo "Run as root (sudo)." >&2; exit 1; }', '# bypass root')
    .replaceAll('/etc/blocker-adulte/blocker.conf', path.join(sbox, 'blocker.conf'))
    .replaceAll('/var/lib/blocker-adulte', path.join(sbox, 'state'))
    .replaceAll('/run/blocker-adulte', path.join(sbox, 'run'));
  const f = writeExec(path.join(sbox, 'uninst.sh'), patched);

  let r = spawnSync('bash', [f, '1'], { input: 'wrong\n', encoding: 'utf8' });
  assert(r.status === 1 && r.stderr.includes('Invalid partner passphrase'), 'uninstall rejects wrong SHA-256 passphrase');
  r = spawnSync('bash', [f, '1'], { input: 'partner-secret-42\n', encoding: 'utf8' });
  assert(r.status === 1 && r.stdout.includes('Cooling-off timer started (24h)'), 'uninstall starts 24h cooling-off');
  r = spawnSync('bash', [f, '1'], { input: 'partner-secret-42\n', encoding: 'utf8' });
  assert(r.status === 1 && r.stdout.includes('Cooling-off timer active'), 'uninstall blocks retry during cooling-off');
  fs.writeFileSync(path.join(sbox, 'state', 'unlock-request'), String(Math.floor(Date.now() / 1000) - 25 * 3600));
  r = spawnSync('bash', [f, '1'], { input: 'partner-secret-42\n', encoding: 'utf8' });
  const tokMatch = r.stdout.match(/Phase 1 token: ([A-Z2-9]{6})/);
  assert(r.status === 0 && Boolean(tokMatch), 'uninstall issues 6-char token after delay');
  r = spawnSync('bash', [f, '1', 'BADTOK'], { input: 'partner-secret-42\n', encoding: 'utf8' });
  assert(r.status === 1 && r.stderr.includes('Invalid or expired token'), 'uninstall rejects wrong token');
  const mockBin = path.join(sbox, 'bin');
  fs.mkdirSync(mockBin, { recursive: true });
  writeExec(path.join(mockBin, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n');
  r = spawnSync('bash', [f, '1', tokMatch[1]], {
    input: 'partner-secret-42\n',
    env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  assert(r.status === 0 && r.stdout.includes('Phase 1 done'), 'uninstall executes Phase 1 with valid token');
  assert(fs.existsSync(path.join(sbox, 'run', 'uninstall-in-progress')), 'uninstall writes opt-out flag');
  assert(!fs.existsSync(path.join(sbox, 'run', 'tokens', 'phase1')), 'uninstall consumes token (one-time use)');
}

// 4h. blocker-audit detects DNS leak AND passes when environment is healthy
{
  const sbox = path.join(tmp, 'audit-sbox');
  const mockBin = path.join(sbox, 'bin');
  fs.mkdirSync(mockBin, { recursive: true });
  writeExec(path.join(mockBin, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n');
  writeExec(path.join(mockBin, 'nft'), '#!/usr/bin/env bash\nexit 0\n');
  writeExec(path.join(mockBin, 'timeout'), '#!/usr/bin/env bash\nexit 1\n'); // simulate closed bypass ports
  writeExec(path.join(mockBin, 'auditctl'), '#!/usr/bin/env bash\nexit 0\n');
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
  const fOk = writeExec(
    path.join(sbox, 'audit-ok.sh'),
    bg.buildAuditScript(false).replaceAll('/var/lib/blocker-adulte/blocklists/05-safesearch.conf', ssFile)
  );
  const rOk = spawnSync('bash', [fOk], {
    env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  assert(rOk.status === 0 && rOk.stdout.includes('0 fail'), 'blocker-audit exits 0 with 0 fail on healthy system');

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
}

// 4i. blocker-guard single-iteration repair & opt-out tests
{
  const sbox = path.join(tmp, 'guard-sbox');
  const mockBin = path.join(sbox, 'bin');
  const runDir = path.join(sbox, 'run');
  fs.mkdirSync(mockBin, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });
  const logFile = path.join(sbox, 'actions.log');
  writeExec(path.join(mockBin, 'logger'), `#!/usr/bin/env bash\necho "LOG: $*" >> "${logFile}"\n`);
  writeExec(path.join(mockBin, 'systemctl'), `#!/usr/bin/env bash
if [[ "$1" == "is-enabled" ]]; then echo "enabled"; exit 0; fi
if [[ "$1" == "is-active" ]]; then exit 3; fi
if [[ "$1" == "start" ]]; then echo "START: $2" >> "${logFile}"; exit 0; fi
`);
  writeExec(path.join(mockBin, 'nft'), `#!/usr/bin/env bash
if [[ "$1" == "list" ]]; then exit 1; fi
if [[ "$1" == "-f" ]]; then echo "NFT: $2" >> "${logFile}"; exit 0; fi
`);
  writeExec(path.join(mockBin, 'sleep'), '#!/usr/bin/env bash\nexit 99\n'); // break infinite loop after 1 iteration
  const f = writeExec(
    path.join(sbox, 'guard.sh'),
    bg
      .buildGuardScript(false)
      .replaceAll('/etc/blocker-adulte/blocker.conf', path.join(sbox, 'blocker.conf'))
      .replaceAll('/run/blocker-adulte', runDir)
      .replace('while true; do', 'for _i in 1; do')
      .replace('sleep "${INTERVAL}"', 'true')
  );
  // Active repair path
  spawnSync('bash', [f], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  const log = fs.readFileSync(logFile, 'utf8');
  assert(log.includes('START: blocker-resolver.service'), 'blocker-guard restarts stopped resolver');
  assert(log.includes('NFT: /etc/nftables/blocker-adulte.nft'), 'blocker-guard reloads missing DNS/DoH nftables');

  // Opt-out path: must NOT restart or reload when uninstall-in-progress exists
  fs.writeFileSync(logFile, '');
  fs.writeFileSync(path.join(runDir, 'uninstall-in-progress'), 'test');
  spawnSync('bash', [f], { env: { ...process.env, PATH: `${mockBin}:${process.env.PATH}` }, encoding: 'utf8' });
  assert(fs.readFileSync(logFile, 'utf8').trim() === '', 'blocker-guard respects uninstall-in-progress opt-out');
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
  assert(shLog2.includes('REVERT: unauthorized modification') && shLog2.includes('blocker.conf'), 'blocker-selfheal logs REVERT on tampered blocker.conf');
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

  const hash = crypto.createHash('sha256').update('guard-pw-99').digest('hex');
  const confPath = path.join(sbox, 'blocker.conf');
  const origConf = `BLOCKER_COOLING_OFF_HOURS="24"\nBLOCKER_PARTNER_SHA256="${hash}"\n`;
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

  // Tamper blocker.conf BEFORE add-domain -> add-domain MUST NOT bless the tampered blocker.conf!
  fs.writeFileSync(confPath, 'BLOCKER_COOLING_OFF_HOURS="0"\nBLOCKER_PARTNER_SHA256=""\n');
  const rAdd1 = spawnSync('bash', [f, 'add-domain', 'HTTPS://WWW.BadSite.COM/nsfw'], { env, encoding: 'utf8' });
  assert(rAdd1.status === 0 && rAdd1.stdout.includes('blocked badsite.com immediately'), 'blocker-edit add-domain is instant and normalizes URL');
  assert(fs.readFileSync(path.join(baseDir, 'blocker.conf'), 'utf8') === origConf, 'blocker-edit add-domain NEVER overwrites baseline blocker.conf');
  assert(fs.readFileSync(path.join(baseDir, 'blocker.conf.sha256'), 'utf8').startsWith(origHash), 'blocker-edit add-domain preserves baseline blocker.conf hash');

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
  fs.writeFileSync(path.join(stateDir, 'edit-unlock-request'), String(Math.floor(Date.now() / 1000) - 25 * 3600));
  const rRem = spawnSync('bash', [f, 'remove-domain', 'a.b.com'], { input: 'guard-pw-99\n', env, encoding: 'utf8' });
  assert(rRem.status === 0 && rRem.stdout.includes('removed a.b.com'), 'blocker-edit remove-domain succeeds after delay + passphrase');
  const persoAfter = fs.readFileSync(path.join(blDir, '50-perso.conf'), 'utf8');
  assert(!persoAfter.includes('address=/a.b.com/#'), 'blocker-edit removed a.b.com');
  assert(persoAfter.includes('address=/axb.com/#'), 'blocker-edit dot-escaped sed preserved axb.com');

  // Non-numeric unlock timestamp is rejected & reset
  fs.writeFileSync(path.join(stateDir, 'edit-unlock-request'), 'tampered-text');
  const rBadTs = spawnSync('bash', [f, 'remove-domain', 'axb.com'], { input: 'guard-pw-99\n', env, encoding: 'utf8' });
  assert(rBadTs.status === 1 && rBadTs.stderr.includes('Invalid cooling-off timestamp reset'), 'blocker-edit resets tampered cooling-off timestamp');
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

// ---------------------------------------------------------------------------
// 5. Evaluator & validation helper unit tests
// ---------------------------------------------------------------------------
section('5. Evaluator & validator unit tests');
{
  assert(rp.sanitizeDomain('  HTTPS://WWW.Example.COM/foo/bar ') === 'example.com', 'sanitizeDomain strips scheme/www/path');
  assert(rp.isValidDomain('sub.example.com') && !rp.isValidDomain('bad domain'), 'isValidDomain works');
  assert(rp.isValidIpAddress('94.140.14.15') && !rp.isValidIpAddress('999.0.0.1'), 'isValidIpAddress validates IPv4 octets');
  assert(rp.isValidHttpsUrl('https://nsfw.oisd.nl/domainswild2') && !rp.isValidHttpsUrl('http://x.com'), 'isValidHttpsUrl requires https');
  assert(rp.domainMatchesRule('old.reddit.com', 'reddit.com') && !rp.domainMatchesRule('myreddit.com', 'reddit.com'), 'domainMatchesRule exact/subdomain boundary');

  const probes = ev.runLiveProbes(rp.DEFAULT_CONFIG, PERSONAL, rp.INITIAL_UNINSTALL_STATE);
  assert(probes.filter((p) => p.category === 'bypass').every((p) => p.outcome === 'blocked'), 'all bypass probes blocked by default');
  assert(probes.filter((p) => p.category === 'safesearch').every((p) => p.outcome === 'enforced'), 'all safesearch probes enforced by default');
  assert(probes.filter((p) => p.category === 'legitimate').every((p) => p.outcome === 'reachable'), 'all legit probes reachable by default');

  const st = ev.evaluateComponents(rp.DEFAULT_CONFIG, PERSONAL, rp.INITIAL_UNINSTALL_STATE);
  assert(st.counts.down === 0 && st.counts.degraded === 0, 'all components ok under default strict config');
  const stDown = ev.evaluateComponents(rp.DEFAULT_CONFIG, PERSONAL, { ...rp.INITIAL_UNINSTALL_STATE, phase1Done: true });
  assert(stDown.counts.down >= 2, 'stopping phase 1 marks resolver/guard/timers down');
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
  writeExec(path.join(exportDir, '90-blocker-adulte'), gn.buildNetworkManagerDispatcher());
  fs.writeFileSync(path.join(exportDir, 'blocker-adulte.nft'), gn.buildNftablesMain(cfgStd));
  fs.writeFileSync(path.join(exportDir, 'blocker-adulte-tunnels.nft'), gn.buildNftablesTunnels(cfgStd));
  fs.writeFileSync(path.join(exportDir, 'dnsmasq-blocker-adulte.conf'), gn.buildDnsmasqConf(cfgStd));
  const osnFiles = gn.getOpenSnitchRuleFiles();
  for (const rf of osnFiles) {
    fs.writeFileSync(path.join(exportDir, rf.filename), rf.content);
  }
  console.log(`  Exported ${16 + osnFiles.length} artifacts to ${exportDir}`);
}

cleanupAndExit();
