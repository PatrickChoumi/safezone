import { useState } from 'react';
import { Download } from 'lucide-react';
import type { BlockerConfig, Lang } from '../types';
import { getPolicyTemplates } from '../data/generators';
import { downloadTextFile, m } from '../data/repoData';
import { CopyButton } from './CopyButton';

interface PoliciesViewProps {
  lang: Lang;
  config: BlockerConfig;
}

export function PoliciesView({ lang, config }: PoliciesViewProps) {
  const templates = getPolicyTemplates(config);
  const [selectedId, setSelectedId] = useState(templates[0].id);
  const selected = templates.find((t) => t.id === selectedId) ?? templates[0];
  const categories = Array.from(new Set(templates.map((t) => t.category)));

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
      <nav className="rounded-lg border border-slate-200 bg-white lg:col-span-4">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">
            {m(lang, 'Modèles durcis (dynamiques)', 'Hardened templates (live)')}
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            {m(
              lang,
              'Générés en direct selon votre configuration (inclut Edge, IPv6 symétrique, RR 64/65 et ECH off).',
              'Live output reflecting your settings (includes Edge, symmetric IPv6, RR 64/65, and ECH off).'
            )}
          </p>
        </div>

        <div className="divide-y divide-slate-100">
          {categories.map((cat) => (
            <div key={cat} className="p-2">
              <div className="px-3 py-1.5 text-[11px] font-semibold text-slate-400">{cat}</div>
              <div className="space-y-0.5">
                {templates
                  .filter((t) => t.category === cat)
                  .map((item) => {
                    const active = item.id === selected.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setSelectedId(item.id)}
                        className={`w-full rounded-md px-3 py-2 text-left transition-colors cursor-pointer ${
                          active ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <div className="text-sm font-medium">{item.title}</div>
                        <div
                          className={`mt-0.5 truncate font-mono text-[11px] ${
                            active ? 'text-slate-300' : 'text-slate-500'
                          }`}
                        >
                          {item.path}
                        </div>
                      </button>
                    );
                  })}
              </div>
            </div>
          ))}
        </div>
      </nav>

      <section className="rounded-lg border border-slate-200 bg-white lg:col-span-8">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-slate-900">{selected.title}</h3>
            <p className="mt-0.5 truncate font-mono text-xs text-slate-500">{selected.path}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() =>
                downloadTextFile(selected.path.split('/').pop() || 'config.txt', selected.content)
              }
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{m(lang, 'Télécharger', 'Download')}</span>
            </button>
            <CopyButton text={selected.content} lang={lang} />
          </div>
        </div>
        <pre className="max-h-[600px] overflow-auto p-5 font-mono text-xs leading-relaxed text-slate-800">
          {selected.content}
        </pre>
      </section>
    </div>
  );
}
