import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Play, Search, XCircle } from 'lucide-react';
import type { BlockerConfig, Lang, RepairLogEntry, UninstallState } from '../types';
import { OS_PROFILES, PERMANENT_LIMITS, m } from '../data/repoData';
import { evaluateComponents, evaluateDomainQuery, evaluateFrictionMatrix, runLiveProbes } from '../lib/evaluator';

interface StatusViewProps {
  lang: Lang;
  config: BlockerConfig;
  personalDomains: string[];
  uninstall: UninstallState;
  repairLog: RepairLogEntry[];
  onRunSelfHeal: () => void;
  onRefreshLists: () => void;
}

export function StatusView({
  lang,
  config,
  personalDomains,
  uninstall,
  repairLog,
  onRunSelfHeal,
  onRefreshLists,
}: StatusViewProps) {
  const [query, setQuery] = useState('www.google.com');
  const [probeRan, setProbeRan] = useState(false);

  const profile = OS_PROFILES[config.osFamily];
  const { components, gaps, counts } = evaluateComponents(config, personalDomains, uninstall);
  const friction = evaluateFrictionMatrix(config);
  const probes = runLiveProbes(config, personalDomains, uninstall);
  const testResult = query.trim()
    ? evaluateDomainQuery(query, config, personalDomains, uninstall)
    : null;

  const stateBadge = (state: 'ok' | 'degraded' | 'down', label: string) => {
    if (state === 'ok') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          <span>{label}</span>
        </span>
      );
    }
    if (state === 'degraded') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{label}</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700">
        <XCircle className="h-3.5 w-3.5 shrink-0" />
        <span>{label}</span>
      </span>
    );
  };

  return (
    <div className="space-y-8">
      {/* Top summary strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">
            {m(lang, 'Composants actifs', 'Operational')}
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold tabular-nums text-emerald-700">
            {counts.ok}
            <span className="text-base font-normal text-slate-400">/{components.length}</span>
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {profile.name}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">
            {m(lang, 'En mode dégradé', 'Degraded')}
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold tabular-nums text-amber-700">
            {counts.degraded}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {m(lang, 'Initramfs', 'Initramfs')} · {profile.initramfs}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">
            {m(lang, 'Hors service', 'Down')}
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold tabular-nums text-red-700">
            {counts.down}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {gaps.length} {m(lang, 'trou(s) ouvert(s)', 'gap(s) reported')}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="text-xs font-medium text-slate-500">
            {m(lang, 'Liste personnelle', 'Personal blocklist')}
          </div>
          <div className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-900">
            {personalDomains.length}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {m(lang, 'Amont', 'Upstream')} · {config.upstream1}
          </div>
        </div>
      </div>

      {/* Nine components table */}
      <section className="rounded-lg border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {m(lang, 'Les neuf composants', 'The nine components')}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {m(
                lang,
                'Simulation locale (aucune sonde réelle) · l’état reflète la configuration et les phases de retrait.',
                'Local simulation (no live probes) · state reflects current config and uninstall phases.'
              )}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onRefreshLists}
              className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {m(lang, 'Actualiser les listes', 'Refresh lists')}
            </button>
            <button
              type="button"
              onClick={onRunSelfHeal}
              disabled={uninstall.optoutFlag || uninstall.phase1Done || uninstall.phase3Done}
              className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
            >
              {m(lang, 'Lancer self-heal', 'Run self-heal pass')}
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="px-5 py-2.5">{m(lang, 'Composant', 'Component')}</th>
                <th className="px-5 py-2.5">{m(lang, 'État', 'State')}</th>
                <th className="px-5 py-2.5">{m(lang, 'Détails', 'Details')}</th>
                <th className="px-5 py-2.5 text-right">{m(lang, 'Reprise par', 'Recovered by')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {components.map((comp) => (
                <tr key={comp.id} className="hover:bg-slate-50/60">
                  <td className="px-5 py-3 font-medium text-slate-900 whitespace-nowrap">
                    {m(lang, comp.labelFr, comp.labelEn)}
                  </td>
                  <td className="px-5 py-3 whitespace-nowrap">
                    {stateBadge(comp.state, m(lang, comp.summaryFr, comp.summaryEn))}
                  </td>
                  <td className="px-5 py-3 text-xs text-slate-600">
                    {comp.detailFr || comp.detailEn ? m(lang, comp.detailFr ?? '', comp.detailEn ?? '') : '—'}
                  </td>
                  <td className="px-5 py-3 text-right font-mono text-xs tabular-nums text-slate-500 whitespace-nowrap">
                    {comp.recoveredBy}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Two-column row: DNS Probe & Domain Tester */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 items-stretch">
        <section className="flex flex-col rounded-lg border border-slate-200 bg-white">
          <div className="flex items-center justify-between gap-4 border-b border-slate-200 px-5 py-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {m(lang, 'Sondes DNS simulées', 'Simulated DNS probes')}
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                {m(
                  lang,
                  'Évaluation locale contre 00-base.conf, 05-safesearch.conf et 50-perso.conf.',
                  'Evaluated against 00-base.conf, 05-safesearch.conf, and 50-perso.conf.'
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setProbeRan(true)}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{m(lang, 'Exécuter', 'Run probes')}</span>
            </button>
          </div>

          <div className="divide-y divide-slate-100 text-xs">
            {probes.map((p) => {
              const isGood =
                p.outcome === 'blocked' || p.outcome === 'enforced' || p.outcome === 'reachable';
              return (
                <div
                  key={p.domain}
                  className="flex items-center justify-between gap-4 px-5 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="font-mono font-medium text-slate-900 truncate">{p.domain}</div>
                    <div className="text-slate-500">
                      {p.category === 'bypass'
                        ? m(lang, 'Contournement', 'Bypass domain')
                        : p.category === 'safesearch'
                        ? 'SafeSearch'
                        : m(lang, 'Service légitime', 'Legitimate service')}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    {probeRan ? (
                      <>
                        <div className={`font-semibold ${isGood ? 'text-emerald-700' : 'text-red-700'}`}>
                          {m(lang, p.detailFr, p.detailEn)}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">{p.answer}</div>
                      </>
                    ) : (
                      <div className="font-mono text-[11px] text-slate-400">
                        {m(lang, 'en attente', 'pending')}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="flex flex-col rounded-lg border border-slate-200 bg-white p-5">
          <h2 className="text-base font-semibold text-slate-900">
            {m(lang, 'Tester un domaine', 'Query tester')}
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            {m(
              lang,
              'Vérifiez comment dnsmasq traiterait une requête (sous-domaines inclus).',
              'Check how dnsmasq evaluates a query (subdomain matching included).'
            )}
          </p>

          <div className="mt-4 flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="ex: sub.reddit.com, www.google.fr, dns.google"
                className="w-full rounded-md border border-slate-300 bg-white py-2 pl-9 pr-3 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>
          </div>

          <div className="mt-3 flex flex-wrap gap-2 text-xs">
            {['dns.google', 'sub.nordvpn.com', 'www.google.fr', 'www.youtube.com', 'mail.google.com', 'reddit.com'].map(
              (sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => setQuery(sample)}
                  className="font-mono text-slate-600 underline decoration-slate-300 underline-offset-2 hover:text-slate-900 cursor-pointer"
                >
                  {sample}
                </button>
              )
            )}
          </div>

          {testResult && (
            <div className="mt-5 rounded-md border border-slate-200 bg-slate-50 p-4">
              <div className="flex items-center justify-between gap-3">
                <span className="font-mono text-sm font-semibold text-slate-900">
                  {query.trim().toLowerCase()}
                </span>
                <span
                  className={`text-xs font-semibold ${
                    testResult.status === 'blocked'
                      ? 'text-emerald-700'
                      : testResult.status === 'safesearch'
                      ? 'text-blue-700'
                      : testResult.status === 'disabled'
                      ? 'text-red-700'
                      : 'text-slate-700'
                  }`}
                >
                  {testResult.status === 'blocked'
                    ? m(lang, 'BLOQUÉ', 'BLOCKED')
                    : testResult.status === 'safesearch'
                    ? m(lang, 'SAFESEARCH FORCÉ', 'SAFESEARCH ENFORCED')
                    : testResult.status === 'disabled'
                    ? m(lang, 'NON FILTRÉ (ARRÊTÉ)', 'BYPASSED (STOPPED)')
                    : m(lang, 'AUTORISÉ (AMONT)', 'ALLOWED (UPSTREAM)')}
                </span>
              </div>
              <div className="mt-2 font-mono text-xs text-slate-700">{testResult.answer}</div>
              <p className="mt-1.5 text-xs text-slate-600">
                {m(lang, testResult.reasonFr, testResult.reasonEn)}
              </p>
            </div>
          )}

          {/* Recent repairs log */}
          <div className="mt-6 border-t border-slate-100 pt-4">
            <h3 className="text-xs font-semibold text-slate-700">
              {m(lang, 'Journal des réparations (REPAIR)', 'Recent repair entries')}
            </h3>
            <div className="mt-2 space-y-1.5">
              {repairLog.slice(0, 4).map((entry) => (
                <div key={entry.id} className="text-xs text-slate-600">
                  <span className="font-mono text-[11px] text-slate-400">{entry.timestamp}</span>
                  <span className="mx-1.5 text-slate-300">·</span>
                  <span className="font-mono text-[11px] font-medium text-slate-700">{entry.unit}</span>
                  <span className="mx-1.5 text-slate-300">·</span>
                  <span>{m(lang, entry.messageFr, entry.messageEn)}</span>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>

      {/* Friction matrix */}
      <section className="rounded-lg border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {m(lang, 'Coût réel d’un contournement (friction)', 'Real-world bypass friction')}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {m(
                lang,
                'Évalue la difficulté pratique de chaque raccourci impulsif selon votre configuration.',
                'Estimates how inconvenient each impulsive bypass path is under your current configuration.'
              )}
            </p>
          </div>
          <div className="font-mono text-sm font-semibold tabular-nums text-slate-900">
            {friction.overallScore}/100
          </div>
        </div>
        <div className="divide-y divide-slate-100 text-xs">
          {friction.items.map((item) => {
            const badgeClass =
              item.level === 'very-high'
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : item.level === 'high'
                ? 'bg-sky-50 text-sky-700 border-sky-200'
                : item.level === 'medium'
                ? 'bg-amber-50 text-amber-700 border-amber-200'
                : 'bg-red-50 text-red-700 border-red-200';
            const badgeLabel =
              item.level === 'very-high'
                ? m(lang, 'Très élevé', 'Very high')
                : item.level === 'high'
                ? m(lang, 'Élevé', 'High')
                : item.level === 'medium'
                ? m(lang, 'Moyen', 'Medium')
                : m(lang, 'Faible', 'Low');
            return (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                <div className="min-w-0">
                  <div className="font-medium text-slate-900">{m(lang, item.scenarioFr, item.scenarioEn)}</div>
                  <div className="text-slate-500">{m(lang, item.detailFr, item.detailEn)}</div>
                </div>
                <span className={`inline-flex items-center rounded border px-2 py-0.5 font-semibold whitespace-nowrap shrink-0 ${badgeClass}`}>
                  {badgeLabel} · {item.score}
                </span>
              </div>
            );
          })}
        </div>
      </section>

      {/* Gaps & Permanent limits */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-slate-200 bg-white p-5">
          <h2 className="text-base font-semibold text-slate-900">
            {m(lang, 'Ce qui ne protège pas', 'What does not protect you')}
          </h2>
          {counts.ok === components.length ? (
            <p className="mt-3 text-sm text-emerald-700">
              {m(
                lang,
                'Rien à signaler : les neuf composants sont opérationnels.',
                'Nothing to report: all nine components are operational.'
              )}
            </p>
          ) : gaps.length === 0 ? (
            <p className="mt-3 text-sm text-amber-800">
              {m(
                lang,
                `${counts.degraded} composant(s) dégradé(s) et ${counts.down} hors service : consultez le tableau ci-dessus.`,
                `${counts.degraded} degraded and ${counts.down} down component(s): see the table above.`
              )}
            </p>
          ) : (
            <ul className="mt-3 space-y-2 text-sm text-amber-800">
              {gaps.map((g, i) => (
                <li key={i} className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <span>{m(lang, g.fr, g.en)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-5">
          <h2 className="text-base font-semibold text-slate-900">
            {m(
              lang,
              'Limites permanentes (par conception)',
              'Permanent limits (by design)'
            )}
          </h2>
          <ul className="mt-3 space-y-1.5 text-xs text-slate-600">
            {PERMANENT_LIMITS.map((lim, i) => (
              <li key={i} className="flex items-start gap-2">
                <span className="mt-0.5 text-slate-400">–</span>
                <span>{m(lang, lim.fr, lim.en)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
