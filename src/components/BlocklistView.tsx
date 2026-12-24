import { useState } from 'react';
import { Plus, Search, Trash2 } from 'lucide-react';
import type { BlockerConfig, Lang } from '../types';
import {
  BASE_DOH_DOMAINS,
  BASE_VPN_PROXY_DOMAINS,
  BLOCKLIST_SOURCES,
  NO_SAFESEARCH_SEARCH_ENGINES,
  RISK_PLATFORM_PRESETS,
  isValidDomain,
  isValidHttpsUrl,
  m,
  sanitizeDomain,
} from '../data/repoData';
import { buildBaseBlocklistConf, buildPersonalBlocklistConf } from '../data/generators';
import { CopyButton } from './CopyButton';

interface BlocklistViewProps {
  lang: Lang;
  config: BlockerConfig;
  personalDomains: string[];
  onAddDomains: (domains: string[]) => void;
  onRemoveDomain: (domain: string) => void;
  onChangeConfig: (next: BlockerConfig) => void;
}

export function BlocklistView({
  lang,
  config,
  personalDomains,
  onAddDomains,
  onRemoveDomain,
  onChangeConfig,
}: BlocklistViewProps) {
  const [input, setInput] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [urlFeedback, setUrlFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [search, setSearch] = useState('');
  const [activeList, setActiveList] = useState<'personal' | 'base-doh' | 'base-vpn'>('personal');
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const parts = input
      .split(/[\s,]+/)
      .map((s) => sanitizeDomain(s))
      .filter(Boolean);

    if (parts.length === 0) {
      setFeedback({ type: 'err', text: m(lang, 'Aucun domaine indiqué.', 'No domain given.') });
      return;
    }

    const validToAdd: string[] = [];
    const invalid: string[] = [];
    const dupes: string[] = [];

    for (const d of parts) {
      if (!isValidDomain(d)) invalid.push(d);
      else if (personalDomains.includes(d) || validToAdd.includes(d)) dupes.push(d);
      else validToAdd.push(d);
    }

    if (validToAdd.length > 0) {
      onAddDomains(validToAdd);
      setInput('');
      setFeedback({
        type: 'ok',
        text: `${validToAdd.join(', ')} — ${m(
          lang,
          'ajouté(s) et sous-domaines bloqués.',
          'blocked (and all subdomains).'
        )}${invalid.length ? ` · ${m(lang, 'ignorés', 'skipped')}: ${invalid.join(', ')}` : ''}`,
      });
    } else if (invalid.length > 0) {
      setFeedback({
        type: 'err',
        text: `${m(lang, 'Domaine invalide, ignoré', 'Invalid domain, skipped')}: ${invalid.join(', ')}`,
      });
    } else if (dupes.length > 0) {
      setFeedback({
        type: 'err',
        text: `${dupes.join(', ')} — ${m(lang, 'déjà bloqué.', 'already blocked.')}`,
      });
    }
  };

  const handleAddCustomUrl = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!isValidHttpsUrl(trimmed)) {
      setUrlFeedback({
        type: 'err',
        text: m(
          lang,
          'URL invalide : https:// obligatoire, sans espace ni retour à la ligne.',
          'Invalid URL: https:// is required, with no spaces or newlines.'
        ),
      });
      return;
    }
    if (config.customListUrls.includes(trimmed)) {
      setUrlFeedback({
        type: 'err',
        text: m(lang, 'Source déjà ajoutée.', 'Source already added.'),
      });
      return;
    }
    onChangeConfig({ ...config, customListUrls: [...config.customListUrls, trimmed] });
    setUrlInput('');
    setUrlFeedback({
      type: 'ok',
      text: m(lang, 'Source HTTPS ajoutée au script de mise à jour atomique.', 'HTTPS source added to atomic updater.'),
    });
  };

  const toggleSource = (id: string) => {
    const exists = config.enabledSourceIds.includes(id);
    const next = exists
      ? config.enabledSourceIds.filter((s) => s !== id)
      : [...config.enabledSourceIds, id];
    onChangeConfig({ ...config, enabledSourceIds: next });
  };

  const baseDohAndNoSs = config.blockNoSafeSearchEngines
    ? [...BASE_DOH_DOMAINS, ...NO_SAFESEARCH_SEARCH_ENGINES]
    : BASE_DOH_DOMAINS;

  const shownDomains = (
    activeList === 'personal'
      ? personalDomains
      : activeList === 'base-doh'
      ? baseDohAndNoSs
      : BASE_VPN_PROXY_DOMAINS
  )
    .filter((d) => d.toLowerCase().includes(search.trim().toLowerCase()))
    .sort();

  const generatedConf =
    activeList === 'personal'
      ? buildPersonalBlocklistConf(personalDomains, lang)
      : buildBaseBlocklistConf(config);

  return (
    <div className="space-y-6">
      {/* Remote curated multi-source lists */}
      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {m(lang, 'Sources de listes distantes (multi-format)', 'Remote blocklist feeds (multi-format)')}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {m(
                lang,
                'blocker-list-update convertit hosts, adblock (||domaine^) et domainswild2 (*.domaine) puis valide avec dnsmasq --test et rollback automatique.',
                'blocker-list-update converts hosts, adblock (||domain^), and domainswild2 (*.domain), validates with dnsmasq --test, and rolls back automatically on error.'
              )}
            </p>
          </div>
          <span className="font-mono text-xs tabular-nums text-slate-500">
            {config.enabledSourceIds.length + config.customListUrls.length}{' '}
            {m(lang, 'source(s) active(s)', 'active feed(s)')}
          </span>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
          {BLOCKLIST_SOURCES.map((src) => {
            const enabled = config.enabledSourceIds.includes(src.id);
            return (
              <label
                key={src.id}
                className={`flex items-start gap-3 rounded-md border p-3.5 transition-colors cursor-pointer ${
                  enabled ? 'border-slate-900 bg-slate-50/70' : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={() => toggleSource(src.id)}
                  className="mt-0.5 h-4 w-4 accent-slate-900 shrink-0"
                />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-slate-900">{src.name}</span>
                    <span className="font-mono text-[11px] text-slate-500">· {src.format}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-600">
                    {m(lang, src.descriptionFr, src.descriptionEn)}
                  </p>
                  <p className="mt-1 truncate font-mono text-[10px] text-slate-400">{src.url}</p>
                </div>
              </label>
            );
          })}
        </div>

        <form onSubmit={handleAddCustomUrl} className="mt-4 flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="https://example.org/custom-blocklist.txt"
            className="flex-1 rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {m(lang, 'Ajouter source HTTPS', 'Add HTTPS feed')}
          </button>
        </form>
        {urlFeedback && (
          <p
            className={`mt-2 text-xs font-medium ${
              urlFeedback.type === 'ok' ? 'text-emerald-700' : 'text-red-700'
            }`}
          >
            {urlFeedback.text}
          </p>
        )}
        {config.customListUrls.length > 0 && (
          <ul className="mt-3 divide-y divide-slate-100 rounded-md border border-slate-200 text-xs">
            {config.customListUrls.map((u) => (
              <li key={u} className="flex items-center justify-between gap-2 px-3 py-2">
                <span className="truncate font-mono text-slate-700">{u}</span>
                <button
                  type="button"
                  onClick={() =>
                    onChangeConfig({
                      ...config,
                      customListUrls: config.customListUrls.filter((x) => x !== u),
                    })
                  }
                  className="text-red-700 hover:underline shrink-0 cursor-pointer"
                >
                  {m(lang, 'Retirer', 'Remove')}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Add personal domains + high-risk platform presets */}
      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-base font-semibold text-slate-900">
          {m(lang, 'Ajouter des domaines personnels (blocker-edit)', 'Add personal domains (blocker-edit)')}
        </h2>
        <p className="mt-1 text-xs text-slate-500">
          {m(
            lang,
            'Le DNS ne filtre pas les URL : bloquez ici les plateformes mixtes exposant du contenu adulte.',
            'DNS cannot filter URL paths: block high-risk mixed platforms here.'
          )}
        </p>

        <form onSubmit={handleAdd} className="mt-4 flex flex-col gap-3 sm:flex-row">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={m(lang, 'exemple.com https://www.exemple.org/', 'example.com https://www.example.org/')}
            className="flex-1 rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
          />
          <button
            type="submit"
            className="inline-flex items-center justify-center gap-1.5 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            <span>{m(lang, 'Bloquer', 'Block domain')}</span>
          </button>
        </form>

        <div className="mt-4 border-t border-slate-100 pt-3">
          <div className="text-xs font-medium text-slate-600">
            {m(lang, 'Préréglages plateformes à risque NSFW :', 'High-risk NSFW platform presets:')}
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            {RISK_PLATFORM_PRESETS.map((preset) => {
              const allPresent = preset.domains.every((d) => personalDomains.includes(d));
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={allPresent}
                  title={m(lang, preset.noteFr, preset.noteEn)}
                  onClick={() => {
                    const missing = preset.domains.filter((d) => !personalDomains.includes(d));
                    if (missing.length > 0) onAddDomains(missing);
                  }}
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    allPresent
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800 cursor-default'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100 cursor-pointer'
                  }`}
                >
                  {allPresent ? `✓ ${preset.label}` : `+ ${preset.label}`}
                </button>
              );
            })}
          </div>
        </div>

        {feedback && (
          <p
            className={`mt-3 text-xs font-medium ${
              feedback.type === 'ok' ? 'text-emerald-700' : 'text-red-700'
            }`}
          >
            {feedback.text}
          </p>
        )}
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        <section className="rounded-lg border border-slate-200 bg-white lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
            <div className="flex items-center gap-1 rounded-md bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setActiveList('personal')}
                className={`rounded px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeList === 'personal'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {m(lang, 'Personnelle', 'Personal')} ({personalDomains.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveList('base-doh')}
                className={`rounded px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeList === 'base-doh'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                DoH ({baseDohAndNoSs.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveList('base-vpn')}
                className={`rounded px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeList === 'base-vpn'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                VPN / Tor ({BASE_VPN_PROXY_DOMAINS.length})
              </button>
            </div>

            <div className="relative w-full sm:w-52">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={m(lang, 'Filtrer…', 'Filter…')}
                className="w-full rounded-md border border-slate-200 bg-white py-1.5 pl-8 pr-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>
          </div>

          {shownDomains.length === 0 ? (
            <div className="px-5 py-10 text-center text-sm text-slate-500">
              {m(lang, 'Aucun domaine dans cette vue.', 'No domains in this view.')}
            </div>
          ) : (
            <ul className="max-h-[440px] divide-y divide-slate-100 overflow-y-auto">
              {shownDomains.map((d) => (
                <li
                  key={d}
                  className="flex items-center justify-between gap-4 px-5 py-2.5 hover:bg-slate-50/70"
                >
                  <div className="min-w-0">
                    <span className="font-mono text-sm text-slate-900">{d}</span>
                    <span className="ml-2 text-xs text-slate-400">
                      {m(lang, '+ sous-domaines', '+ subdomains')}
                    </span>
                  </div>

                  {activeList === 'personal' && (
                    <div className="flex items-center gap-2 shrink-0">
                      {pendingDelete === d ? (
                        <>
                          <span className="text-xs text-slate-600">{m(lang, 'Retirer ?', 'Remove?')}</span>
                          <button
                            type="button"
                            onClick={() => {
                              onRemoveDomain(d);
                              setPendingDelete(null);
                            }}
                            className="rounded border border-red-200 bg-red-50 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-100 cursor-pointer"
                          >
                            {m(lang, 'Oui', 'Yes')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingDelete(null)}
                            className="rounded border border-slate-200 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 cursor-pointer"
                          >
                            {m(lang, 'Non', 'No')}
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setPendingDelete(d)}
                          className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-slate-500 hover:bg-red-50 hover:text-red-700 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>{m(lang, 'Retirer', 'Remove')}</span>
                        </button>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-lg border border-slate-200 bg-white lg:col-span-5">
          <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-slate-900">
                {activeList === 'personal' ? '50-perso.conf' : '00-base.conf'}
              </h3>
              <p className="truncate font-mono text-[11px] text-slate-500">
                /var/lib/blocker-adulte/blocklists/
                {activeList === 'personal' ? '50-perso.conf' : '00-base.conf'}
              </p>
            </div>
            <CopyButton text={generatedConf} lang={lang} />
          </div>
          <pre className="max-h-[440px] overflow-auto p-4 font-mono text-xs leading-relaxed text-slate-800">
            {generatedConf}
          </pre>
        </section>
      </div>
    </div>
  );
}
