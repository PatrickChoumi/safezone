import { useEffect, useState } from 'react';
import {
  Activity,
  Download,
  FileCode2,
  ListFilter,
  Settings2,
  Shield,
  ShieldOff,
} from 'lucide-react';
import type { BlockerConfig, Lang, NavTab, RepairLogEntry, UninstallState } from './types';
import {
  DEFAULT_CONFIG,
  DEFAULT_PERSONAL_DOMAINS,
  INITIAL_UNINSTALL_STATE,
  generateToken,
  m,
  migrateLegacyPersonalDomains,
} from './data/repoData';
import { StatusView } from './components/StatusView';
import { BlocklistView } from './components/BlocklistView';
import { ConfigView } from './components/ConfigView';
import { PoliciesView } from './components/PoliciesView';
import { ExportAuditView } from './components/ExportAuditView';
import { UninstallView } from './components/UninstallView';

const STORAGE_KEY = 'safezone_blocker_adulte_v2';

interface PersistedState {
  lang: Lang;
  config: BlockerConfig;
  personalDomains: string[];
  uninstall: UninstallState;
  repairLog: RepairLogEntry[];
}

function nowStamp(): string {
  return new Date().toTimeString().slice(0, 8);
}

const DEFAULT_REPAIR_LOG: RepairLogEntry[] = [
  {
    id: 'init-1',
    timestamp: '08:12:04',
    unit: 'blocker-selfheal',
    messageFr: 'REPARATION: nftables v4+v6 (DoH non filtrants + dizum x2 + maatuska v6) chargés',
    messageEn: 'REPAIR: symmetric nftables v4+v6 (unfiltered DoH + dizum x2 + maatuska v6) loaded',
  },
  {
    id: 'init-2',
    timestamp: '08:12:05',
    unit: 'blocker-resolver',
    messageFr: 'dnsmasq actif sur 127.0.0.1:53 · RR 64/65 (SVCB/HTTPS) supprimés · SafeSearch VIP vérifié',
    messageEn: 'dnsmasq active on 127.0.0.1:53 · RR 64/65 (SVCB/HTTPS) suppressed · verified SafeSearch VIPs',
  },
];

function loadState(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      return {
        lang: parsed.lang === 'en' ? 'en' : 'fr',
        config: {
          ...DEFAULT_CONFIG,
          ...(parsed.config ?? {}),
          browsers: { ...DEFAULT_CONFIG.browsers, ...(parsed.config?.browsers ?? {}) },
        },
        personalDomains: Array.isArray(parsed.personalDomains)
          ? migrateLegacyPersonalDomains(parsed.personalDomains)
          : [...DEFAULT_PERSONAL_DOMAINS],
        uninstall: { ...INITIAL_UNINSTALL_STATE, ...(parsed.uninstall ?? {}) },
        repairLog: Array.isArray(parsed.repairLog) ? parsed.repairLog : DEFAULT_REPAIR_LOG,
      };
    }
  } catch {
    // ignore storage errors
  }
  return {
    lang: 'fr',
    config: DEFAULT_CONFIG,
    personalDomains: [...DEFAULT_PERSONAL_DOMAINS],
    uninstall: INITIAL_UNINSTALL_STATE,
    repairLog: DEFAULT_REPAIR_LOG,
  };
}

export function App() {
  const [state, setState] = useState<PersistedState>(loadState);
  const [activeTab, setActiveTab] = useState<NavTab>('export');

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage errors
    }
  }, [state]);

  const { lang, config, personalDomains, uninstall, repairLog } = state;

  const pushLog = (
    unit: RepairLogEntry['unit'],
    messageFr: string,
    messageEn: string
  ): RepairLogEntry => ({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: nowStamp(),
    unit,
    messageFr,
    messageEn,
  });

  const handleSetLang = (nextLang: Lang) => {
    setState((prev) => ({ ...prev, lang: nextLang }));
  };

  const handleAddDomains = (domains: string[]) => {
    setState((prev) => {
      const merged = Array.from(new Set([...prev.personalDomains, ...domains]));
      const entry = pushLog(
        'blocker-resolver',
        `Liste personnelle : +${domains.join(', ')} (résolveur redémarré)`,
        `Personal blocklist: +${domains.join(', ')} (resolver restarted)`
      );
      return { ...prev, personalDomains: merged, repairLog: [entry, ...prev.repairLog].slice(0, 20) };
    });
  };

  const handleRemoveDomain = (domain: string) => {
    setState((prev) => {
      const entry = pushLog(
        'blocker-resolver',
        `Liste personnelle : -${domain} (résolveur redémarré)`,
        `Personal blocklist: -${domain} (resolver restarted)`
      );
      return {
        ...prev,
        personalDomains: prev.personalDomains.filter((d) => d !== domain),
        repairLog: [entry, ...prev.repairLog].slice(0, 20),
      };
    });
  };

  const handleUpdateConfig = (nextConfig: BlockerConfig) => {
    setState((prev) => ({ ...prev, config: nextConfig }));
  };

  const handleRunSelfHeal = () => {
    setState((prev) => {
      const entry = pushLog(
        'blocker-selfheal',
        'REPARATION: chattr +i, policies (incl. Edge), nftables v4+v6 et watchdogs vérifiés',
        'REPAIR: chattr +i, policies (incl. Edge), nftables v4+v6, and watchdogs verified'
      );
      return { ...prev, repairLog: [entry, ...prev.repairLog].slice(0, 20) };
    });
  };

  const handleRefreshLists = () => {
    setState((prev) => {
      const entry = pushLog(
        'blocker-resolver',
        `Listes (${prev.config.enabledSourceIds.length} feeds) actualisées · validation dnsmasq OK`,
        `Refreshed ${prev.config.enabledSourceIds.length} blocklist feed(s) · dnsmasq validation OK`
      );
      return {
        ...prev,
        config: { ...prev.config, listsLastUpdatedDaysAgo: 0 },
        repairLog: [entry, ...prev.repairLog].slice(0, 20),
      };
    });
  };

  const handleStartCoolingOff = () => {
    setState((prev) => {
      const entry = pushLog(
        'blocker-uninstall',
        `Demande de retrait horodatée (délai ${prev.config.coolingOffHours} h)`,
        `Unlock request timestamped (${prev.config.coolingOffHours} h delay)`
      );
      return {
        ...prev,
        uninstall: { ...prev.uninstall, unlockRequestedAt: new Date().toISOString() },
        repairLog: [entry, ...prev.repairLog].slice(0, 20),
      };
    });
  };

  const handleVerifyPartner = () => {
    setState((prev) => ({
      ...prev,
      uninstall: { ...prev.uninstall, partnerVerified: true },
    }));
  };

  const handleRequestToken = (phase: number) => {
    const token = generateToken();
    setState((prev) => ({
      ...prev,
      uninstall: { ...prev.uninstall, tokens: { ...prev.uninstall.tokens, [phase]: token } },
    }));
  };

  const handleExecutePhase = (phase: number, suppliedToken: string): boolean => {
    const expected = state.uninstall.tokens[phase];
    if (!expected || suppliedToken !== expected) return false;

    setState((prev) => {
      const nextTokens = { ...prev.uninstall.tokens };
      delete nextTokens[phase];

      const nextUninstall: UninstallState = {
        ...prev.uninstall,
        optoutFlag: true,
        optoutTimestamp: prev.uninstall.optoutTimestamp ?? new Date().toISOString(),
        tokens: nextTokens,
        phase1Done: phase === 1 ? true : prev.uninstall.phase1Done,
        phase2Done: phase === 2 ? true : prev.uninstall.phase2Done,
        phase3Done: phase === 3 ? true : prev.uninstall.phase3Done,
        phase4Done: phase === 4 ? true : prev.uninstall.phase4Done,
      };

      const entry = pushLog(
        'blocker-uninstall',
        `Phase ${phase} exécutée (drapeau de retrait volontaire actif)`,
        `Phase ${phase} completed (voluntary-removal flag active)`
      );
      return { ...prev, uninstall: nextUninstall, repairLog: [entry, ...prev.repairLog].slice(0, 20) };
    });

    return true;
  };

  const handleRestoreSystem = () => {
    setState((prev) => {
      const entry = pushLog(
        'blocker-selfheal',
        'Simulation restaurée : les neuf composants sont réactivés',
        'Simulation restored: all nine components re-enabled'
      );
      return { ...prev, uninstall: INITIAL_UNINSTALL_STATE, repairLog: [entry, ...prev.repairLog].slice(0, 20) };
    });
  };

  const navItems: { id: NavTab; labelFr: string; labelEn: string; icon: typeof Activity }[] = [
    { id: 'export', labelFr: 'Bundle Linux & Audit', labelEn: 'Linux Bundle & Audit', icon: Download },
    { id: 'config', labelFr: 'Durcissement & OS', labelEn: 'Hardening & OS', icon: Settings2 },
    { id: 'blocklist', labelFr: 'Listes (NSFW / Perso)', labelEn: 'Blocklists', icon: ListFilter },
    { id: 'policies', labelFr: 'Policies & nftables', labelEn: 'Policies & nftables', icon: FileCode2 },
    { id: 'status', labelFr: 'État & Sondes DNS', labelEn: 'Status & Probes', icon: Activity },
    { id: 'uninstall', labelFr: 'Désinstallation', labelEn: 'Uninstall', icon: ShieldOff },
  ];

  const currentNav = navItems.find((i) => i.id === activeTab) ?? navItems[0];

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="flex h-14 items-center gap-2.5 border-b border-slate-200 px-5">
          <Shield className="h-5 w-5 text-slate-900 shrink-0" />
          <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            blocker-adulte
          </span>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  active ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{m(lang, item.labelFr, item.labelEn)}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-4 text-xs text-slate-500">
          <div className="font-semibold text-slate-700">
            {m(lang, 'Profil actif', 'Active profile')} · <span className="uppercase">{config.profile}</span>
          </div>
          <p className="mt-1 leading-relaxed">
            {m(
              lang,
              'Génère un installateur Bash complet en clair à exécuter en root sur votre machine Linux.',
              'Generates a plain-text full Bash installer to run with sudo on your Linux machine.'
            )}
          </p>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-14 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex items-center gap-2 font-bold text-slate-900 lg:hidden whitespace-nowrap shrink-0">
              <Shield className="h-4 w-4" />
              <span>blocker-adulte</span>
            </span>
            <span className="text-slate-300 lg:hidden">/</span>
            <h1 className="truncate text-sm font-semibold text-slate-900 sm:text-base">
              {m(lang, currentNav.labelFr, currentNav.labelEn)}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="flex items-center rounded-md bg-slate-100 p-0.5 text-xs font-medium">
              <button
                type="button"
                onClick={() => handleSetLang('fr')}
                className={`rounded px-2.5 py-1 transition-colors cursor-pointer ${
                  lang === 'fr' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                FR
              </button>
              <button
                type="button"
                onClick={() => handleSetLang('en')}
                className={`rounded px-2.5 py-1 transition-colors cursor-pointer ${
                  lang === 'en' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                EN
              </button>
            </div>
          </div>
        </header>

        <div className="flex gap-1 overflow-x-auto border-b border-slate-200 bg-white px-3 py-2 lg:hidden">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  active ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {m(lang, item.labelFr, item.labelEn)}
              </button>
            );
          })}
        </div>

        <main className="mx-auto w-full max-w-6xl flex-1 p-4 sm:p-6 lg:p-8">
          {activeTab === 'export' && (
            <ExportAuditView lang={lang} config={config} personalDomains={personalDomains} />
          )}
          {activeTab === 'status' && (
            <StatusView
              lang={lang}
              config={config}
              personalDomains={personalDomains}
              uninstall={uninstall}
              repairLog={repairLog}
              onRunSelfHeal={handleRunSelfHeal}
              onRefreshLists={handleRefreshLists}
            />
          )}
          {activeTab === 'blocklist' && (
            <BlocklistView
              lang={lang}
              config={config}
              personalDomains={personalDomains}
              onAddDomains={handleAddDomains}
              onRemoveDomain={handleRemoveDomain}
              onChangeConfig={handleUpdateConfig}
            />
          )}
          {activeTab === 'config' && (
            <ConfigView lang={lang} config={config} onChange={handleUpdateConfig} />
          )}
          {activeTab === 'policies' && <PoliciesView lang={lang} config={config} />}
          {activeTab === 'uninstall' && (
            <UninstallView
              lang={lang}
              config={config}
              uninstall={uninstall}
              onStartCoolingOff={handleStartCoolingOff}
              onVerifyPartner={handleVerifyPartner}
              onRequestToken={handleRequestToken}
              onExecutePhase={handleExecutePhase}
              onRestoreSystem={handleRestoreSystem}
            />
          )}
        </main>
      </div>
    </div>
  );
}

export default App;
