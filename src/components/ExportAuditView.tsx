import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, ShieldAlert, Terminal } from 'lucide-react';
import type { BlockerConfig, Lang } from '../types';
import {
  buildAtomicUpgradeWrapper,
  buildAuditScript,
  buildBlockerEditScript,
  buildHardenedUninstallScript,
  buildListUpdateScript,
  buildLockdownUserScript,
  buildSafeSearchScript,
  buildSelfContainedInstaller,
  buildVmPreflightScript,
} from '../data/bundleGenerator';
import {
  buildE2GuardianBannedUrls,
  buildNetworkManagerDispatcher,
  buildNftablesMain,
  buildNftablesTunnels,
  buildOpenSnitchRules,
  buildSquidSslBumpConf,
} from '../data/generators';
import { OS_PROFILES, downloadTextFile, m } from '../data/repoData';
import { evaluateHardeningAudit } from '../lib/evaluator';
import { CopyButton } from './CopyButton';

interface ExportAuditViewProps {
  lang: Lang;
  config: BlockerConfig;
  personalDomains: string[];
}

export function ExportAuditView({ lang, config, personalDomains }: ExportAuditViewProps) {
  const [previewId, setPreviewId] = useState<string>('installer');

  const profile = OS_PROFILES[config.osFamily];
  const isAtomic = config.osFamily === 'atomic';
  const findings = evaluateHardeningAudit(config, personalDomains);
  const criticalCount = findings.filter((f) => f.severity === 'critical').length;

  const artifacts: Record<string, { filename: string; label: string; content: string }> = {
    installer: {
      filename: 'install-safezone-hardened.sh',
      label: m(lang, 'Installateur complet v3 (8 composants + initramfs)', 'Full v3 installer (8 components + initramfs)'),
      content: buildSelfContainedInstaller(config, personalDomains),
    },
    audit: {
      filename: 'blocker-audit',
      label: m(lang, 'Suite d’audit active v3', 'Active bypass audit suite v3'),
      content: buildAuditScript(isAtomic),
    },
    lockdown: {
      filename: 'blocker-lockdown-user',
      label: m(lang, 'Assistant double compte (anti-sudo)', 'Two-account privilege split helper'),
      content: buildLockdownUserScript(isAtomic),
    },
    ...(isAtomic
      ? {
          osupgrade: {
            filename: 'blocker-os-upgrade',
            label: m(lang, 'Wrapper sûr rpm-ostree upgrade (Silverblue)', 'Safe rpm-ostree upgrade wrapper (Silverblue)'),
            content: buildAtomicUpgradeWrapper(),
          },
        }
      : {}),
    updater: {
      filename: 'blocker-list-update',
      label: m(lang, 'Mise à jour atomique multi-sources', 'Atomic multi-source list updater'),
      content: buildListUpdateScript(isAtomic),
    },
    safesearch: {
      filename: 'blocker-safesearch',
      label: m(lang, 'Résolveur SafeSearch VIP vérifiés', 'Verified SafeSearch VIP resolver'),
      content: buildSafeSearchScript(isAtomic),
    },
    uninstall: {
      filename: 'blocker-uninstall',
      label: m(lang, 'Désinstallation durcie (4 phases + verrous)', 'Hardened 4-phase uninstall'),
      content: buildHardenedUninstallScript(config),
    },
    nft: {
      filename: 'blocker-adulte.nft',
      label: 'nftables DNS/DoH/DoT/QUIC (v4+v6)',
      content: buildNftablesMain(config),
    },
    tunnels: {
      filename: 'blocker-adulte-tunnels.nft',
      label: 'nftables Tor/VPN (v4+v6)',
      content: buildNftablesTunnels(config),
    },
    edit: {
      filename: 'blocker-edit',
      label: m(lang, 'Éditeur asymétrique (ajout instantané, retrait verrouillé)', 'Asymmetric editor (instant add, locked remove)'),
      content: buildBlockerEditScript(isAtomic),
    },
    nmdispatcher: {
      filename: '90-blocker-adulte',
      label: m(lang, 'Dispatcher NetworkManager (verrou DNS DHCP/Wi-Fi)', 'NetworkManager dispatcher (DHCP/Wi-Fi DNS lock)'),
      content: buildNetworkManagerDispatcher(),
    },
    opensnitch: {
      filename: 'sz-deny-preview.json',
      label: m(lang, 'Règles OpenSnitch (4 fichiers /etc/opensnitchd/rules/sz-deny-*.json)', 'OpenSnitch per-process rules (4 individual /etc/opensnitchd/rules/sz-deny-*.json files)'),
      content: buildOpenSnitchRules(),
    },
    preflight: {
      filename: 'vm-preflight-test.sh',
      label: m(lang, 'Script de vérification VM pré/post-installation', 'Standalone VM pre/post-install verification script'),
      content: buildVmPreflightScript(isAtomic),
    },
    squid: {
      filename: 'squid-ssl-bump.conf',
      label: m(lang, 'Proxy HTTPS optionnel (Squid SSL Bump)', 'Optional HTTPS inspect proxy (Squid SSL Bump)'),
      content: buildSquidSslBumpConf(),
    },
    e2guardian: {
      filename: 'e2guardian-bannedurllist',
      label: m(lang, 'Chemins URL NSFW (e2guardian)', 'NSFW URL paths (e2guardian)'),
      content: buildE2GuardianBannedUrls(),
    },
  };

  const current = artifacts[previewId] ?? artifacts.installer;

  return (
    <div className="space-y-6">
      {/* Primary export banner */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-white p-5">
        <div className="max-w-2xl">
          <h2 className="text-base font-semibold text-slate-900">
            {m(
              lang,
              'Bundle Linux autonome durci v3 — prêt à déployer',
              'Hardened standalone Linux bundle v3 — ready to deploy'
            )}
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            {m(
              lang,
              `Script Bash intégralement en clair (zéro binaire, zéro base64 opaque) ciblant ${profile.name}. Déploie les 8 composants : dnsmasq (RR 64/65), nftables IPv4+IPv6 symétriques (filtre QUIC/DoH/DoT/Tor/VPN), hooks initramfs, policies Firefox/Chrome/Chromium/Brave/Edge (incl. Flatpak), watchdogs croisés, self-heal 5 min, auditd, blocker-audit, blocker-lockdown-user, blocker-uninstall et extras OpenSnitch/Squid/e2guardian.`,
              `Plain-text auditable Bash script (zero binaries, zero opaque base64) targeting ${profile.name}. Deploys all 8 components: dnsmasq (RR 64/65), symmetric IPv4+IPv6 nftables (QUIC/DoH/DoT/Tor/VPN), initramfs hooks, Firefox/Chrome/Chromium/Brave/Edge policies (incl. Flatpak), cross-monitoring watchdogs, 5-min self-heal, auditd, blocker-audit, blocker-lockdown-user, blocker-uninstall, and OpenSnitch/Squid/e2guardian extras.`
            )}
          </p>
          <div className="mt-2 font-mono text-xs text-slate-500">
            chmod +x install-safezone-hardened.sh &amp;&amp; sudo bash install-safezone-hardened.sh
          </div>
        </div>

        <button
          type="button"
          onClick={() => downloadTextFile('install-safezone-hardened.sh', artifacts.installer.content)}
          className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="h-4 w-4" />
          <span>{m(lang, 'Télécharger install-safezone-hardened.sh', 'Download install-safezone-hardened.sh')}</span>
        </button>
      </section>

      {/* Pre-flight consistency & weakness check */}
      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex items-center justify-between gap-4">
          <h3 className="text-sm font-semibold text-slate-900">
            {m(lang, 'Contrôle de cohérence avant déploiement', 'Pre-deployment hardening check')}
          </h3>
          <span
            className={`text-xs font-semibold ${
              criticalCount > 0 ? 'text-red-700' : 'text-emerald-700'
            }`}
          >
            {criticalCount > 0
              ? `${criticalCount} ${m(lang, 'point(s) critique(s)', 'critical issue(s)')}`
              : m(lang, 'Aucun blocant critique', 'No critical blockers')}
          </span>
        </div>

        <div className="mt-3 divide-y divide-slate-100">
          {findings.map((f) => (
            <div key={f.id} className="flex items-start gap-2.5 py-2.5 text-xs">
              {f.severity === 'critical' ? (
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
              ) : f.severity === 'warning' ? (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              ) : (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
              )}
              <div>
                <div className="font-semibold text-slate-900">{m(lang, f.titleFr, f.titleEn)}</div>
                <div className="text-slate-600">{m(lang, f.detailFr, f.detailEn)}</div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Automated verification & CI coverage */}
      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900">
            {m(lang, 'Suite de tests automatique & CI', 'Automated test suite & CI')}
          </h3>
          <code className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-800">
            npm run check
          </code>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
          <div className="rounded-md border border-slate-100 bg-slate-50 p-3">
            <div className="font-semibold text-slate-900">
              {m(lang, 'Exécuté localement (tests/verify_all.mjs)', 'Executed locally (tests/verify_all.mjs)')}
            </div>
            <p className="mt-1 text-slate-600 leading-relaxed">
              {m(
                lang,
                'Valide les 6 profils OS × 3 niveaux : bash -n, POSIX sh -n (hooks initramfs), JSON navigateurs/OpenSnitch, règles nftables/CIDR/sets/nat, unités systemd, règles auditd, et tests fonctionnels sandboxés (rollback atomic, mawk, SafeSearch, guard, selfheal, os-upgrade, lockdown-user, uninstall, audit).',
                'Validates all 6 OS profiles × 3 tiers: bash -n, POSIX sh -n (initramfs hooks), browser/OpenSnitch JSON, nftables/CIDR/set/nat rules, systemd units, auditd watches, and sandboxed functional tests (atomic rollback, mawk, SafeSearch, guard, selfheal, os-upgrade, lockdown-user, uninstall, audit).'
              )}
            </p>
          </div>
          <div className="rounded-md border border-slate-100 bg-slate-50 p-3">
            <div className="font-semibold text-slate-900">
              {m(lang, 'Exécuté en CI GitHub Actions (.github/workflows/ci.yml)', 'Executed in GitHub Actions CI (.github/workflows/ci.yml)')}
            </div>
            <p className="mt-1 text-slate-600 leading-relaxed">
              {m(
                lang,
                'À chaque push/PR : TypeScript, npm test, build, plus vérifications réelles avec shellcheck, nft -c -f et dnsmasq --test sur runner Ubuntu.',
                'On every push/PR: TypeScript, npm test, build, plus real shellcheck, nft -c -f, and dnsmasq --test checks on Ubuntu.'
              )}
            </p>
          </div>
        </div>
      </section>

      {/* File picker & code viewer */}
      <section className="rounded-lg border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3">
          <div className="flex flex-wrap items-center gap-1 rounded-md bg-slate-100 p-1">
            {(Object.keys(artifacts) as (keyof typeof artifacts)[]).map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => setPreviewId(id)}
                className={`rounded px-2.5 py-1 font-mono text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  previewId === id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {artifacts[id].filename}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => downloadTextFile(current.filename, current.content)}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <Terminal className="h-3.5 w-3.5" />
              <span>{m(lang, 'Télécharger', 'Download')}</span>
            </button>
            <CopyButton text={current.content} lang={lang} />
          </div>
        </div>

        <div className="border-b border-slate-100 bg-slate-50 px-5 py-2 text-xs text-slate-600">
          {current.label} ·{' '}
          <span className="font-mono tabular-nums">
            {current.content.split('\n').length} {m(lang, 'lignes', 'lines')}
          </span>
        </div>

        <pre className="max-h-[560px] overflow-auto p-5 font-mono text-xs leading-relaxed text-slate-800">
          {current.content}
        </pre>
      </section>
    </div>
  );
}
