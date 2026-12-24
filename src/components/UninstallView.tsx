import { useState } from 'react';
import { CheckCircle2, Clock, Lock, RotateCcw, ShieldOff, Terminal } from 'lucide-react';
import type { BlockerConfig, Lang, UninstallState } from '../types';
import { m, verifyPartnerPassphrase } from '../data/repoData';
import { buildManualUninstallProcedure } from '../data/generators';
import { CopyButton } from './CopyButton';

interface UninstallViewProps {
  lang: Lang;
  config: BlockerConfig;
  uninstall: UninstallState;
  onStartCoolingOff: () => void;
  onVerifyPartner: () => void;
  onRequestToken: (phase: number) => void;
  onExecutePhase: (phase: number, token: string) => boolean;
  onRestoreSystem: () => void;
}

export function UninstallView({
  lang,
  config,
  uninstall,
  onStartCoolingOff,
  onVerifyPartner,
  onRequestToken,
  onExecutePhase,
  onRestoreSystem,
}: UninstallViewProps) {
  const [tokenInputs, setTokenInputs] = useState<Record<number, string>>({});
  const [phaseError, setPhaseError] = useState<Record<number, string>>({});
  const [showManual, setShowManual] = useState(false);
  const [partnerAttempt, setPartnerAttempt] = useState('');
  const [partnerError, setPartnerError] = useState('');

  const partnerRequired = Boolean(config.partnerPasswordHash) && !uninstall.partnerVerified;
  const coolingRequired = config.coolingOffHours > 0;

  let coolingElapsedHours = 0;
  let coolingRemainingHours = 0;
  let coolingSatisfied = !coolingRequired;
  if (coolingRequired && uninstall.unlockRequestedAt) {
    const ms = Date.now() - new Date(uninstall.unlockRequestedAt).getTime();
    coolingElapsedHours = Math.max(0, ms / 3600000);
    coolingRemainingHours = Math.max(0, config.coolingOffHours - coolingElapsedHours);
    coolingSatisfied = coolingElapsedHours >= config.coolingOffHours;
  }

  const locksSatisfied = !partnerRequired && coolingSatisfied;

  const handleCheckPartner = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const valid = await verifyPartnerPassphrase(partnerAttempt, config.partnerPasswordHash);
      if (valid) {
        setPartnerError('');
        setPartnerAttempt('');
        onVerifyPartner();
      } else {
        setPartnerError(
          m(lang, 'Phrase tierce invalide (PBKDF2-SHA256 différent).', 'Invalid partner passphrase (PBKDF2-SHA256 mismatch).')
        );
      }
    } catch {
      setPartnerError(
        m(
          lang,
          'PBKDF2-SHA256 indisponible hors HTTPS/localhost.',
          'PBKDF2-SHA256 requires HTTPS or localhost.'
        )
      );
    }
  };

  const phases = [
    {
      num: 1,
      done: uninstall.phase1Done,
      titleFr: 'Phase 1 — arrêt des watchdogs et des timers',
      titleEn: 'Phase 1 — stop the watchdogs and timers',
      descFr:
        'Pose le drapeau /run/blocker-adulte/uninstall-in-progress, puis désactive et arrête blocker-guard.service, blocker-resolver.service, blocker-policies.path et les timers.',
      descEn:
        'Sets /run/blocker-adulte/uninstall-in-progress, then disables and stops blocker-guard.service, blocker-resolver.service, blocker-policies.path, and timers.',
      noteFr:
        'Après cette phase, la résolution DNS est coupée jusqu’à la phase 4.',
      noteEn: 'After this phase, DNS resolution is broken until phase 4.',
    },
    {
      num: 2,
      done: uninstall.phase2Done,
      titleFr: 'Phase 2 — levée de l’immuabilité des fichiers',
      titleEn: 'Phase 2 — lift file immutability',
      descFr:
        'Retire chattr +i des fichiers protégés (policies, nftables, blocker.conf et copies baseline, inclut Edge & tunnels). /etc/hosts n’est jamais supprimé.',
      descEn:
        'Removes chattr +i from protected files (policies, nftables, blocker.conf, and baseline copies; incl. Edge & tunnels). /etc/hosts is never deleted.',
      noteFr: 'Sans cette phase, ni le gestionnaire de paquets ni rm ne peuvent supprimer ces fichiers.',
      noteEn: 'Without this phase, neither the package manager nor rm can delete these files.',
    },
    {
      num: 3,
      done: uninstall.phase3Done,
      titleFr: 'Phase 3 — fichiers, unités et policies navigateur',
      titleEn: 'Phase 3 — files, units, and browser policies',
      descFr:
        'Retire les policies Firefox/Chrome/Chromium/Brave/Edge, les binaires, les unités systemd, les règles OpenSnitch et les liens pendants.',
      descEn:
        'Removes Firefox/Chrome/Chromium/Brave/Edge policies, binaries, systemd units, OpenSnitch rules, and dangling enablement links.',
      noteFr: 'Les répertoires de policies appartiennent aux navigateurs.',
      noteEn: 'Policy directories belong to the browsers themselves.',
    },
    {
      num: 4,
      done: uninstall.phase4Done,
      titleFr: 'Phase 4 — initramfs, nftables (v4+v6), auditd, utilisateur',
      titleEn: 'Phase 4 — initramfs, nftables (v4+v6), auditd, user',
      descFr:
        'Retire le hook initramfs et reconstruit l’image, supprime les 6 tables nftables, la ligne d’inclusion, auditd et l’utilisateur blocker-adulte.',
      descEn:
        'Removes the initramfs hook and rebuilds the image, deletes all 6 nftables tables, include line, auditd rules, and blocker-adulte user.',
      noteFr: 'Après cette phase, la résolution DNS redevient normale.',
      noteEn: 'After this phase, DNS resolution returns to normal.',
    },
  ];

  const isUnlocked = (num: number) => {
    if (!locksSatisfied) return false;
    if (num === 1) return true;
    if (num === 2) return uninstall.phase1Done;
    if (num === 3) return uninstall.phase2Done;
    return uninstall.phase3Done;
  };

  const completedCount = phases.filter((p) => p.done).length;
  const manualText = buildManualUninstallProcedure(config, lang);

  return (
    <div className="space-y-6">
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-white p-5">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            {m(lang, 'Désinstallation durcie (4 phases + verrous)', 'Hardened uninstall (4 phases + locks)')}
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            {m(
              lang,
              'Vérifie le mot de passe tiers (PBKDF2-SHA256 salé, dérivation lente), le délai de réflexion puis les 4 jetons aléatoires à 6 caractères.',
              'Enforces partner passphrase (salted slow PBKDF2-SHA256), cooling-off delay, then 4 sequential random 6-character tokens.'
            )}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span className="font-mono font-semibold tabular-nums">
              {completedCount}/4 {m(lang, 'terminées', 'completed')}
            </span>
            <span className="text-slate-300">·</span>
            <span>
              {m(lang, 'Délai', 'Delay')}: {config.coolingOffHours} h
            </span>
            <span className="text-slate-300">·</span>
            <span>
              {config.partnerPasswordHash
                ? m(lang, 'Verrou tiers PBKDF2-SHA256 actif', 'PBKDF2-SHA256 partner lock active')
                : m(lang, 'Pas de clé tierce', 'No partner lock')}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowManual((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <Terminal className="h-3.5 w-3.5" />
            <span>{showManual ? m(lang, 'Masquer la procédure manuelle', 'Hide manual procedure') : m(lang, 'Voir la procédure manuelle', 'View manual procedure')}</span>
          </button>
          {(uninstall.optoutFlag || uninstall.unlockRequestedAt || uninstall.partnerVerified || completedCount > 0) && (
            <button
              type="button"
              onClick={() => {
                setTokenInputs({});
                setPhaseError({});
                onRestoreSystem();
              }}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{m(lang, 'Réinstaller la simulation', 'Restore simulated system')}</span>
            </button>
          )}
        </div>
      </section>

      {/* Anti-impulse gates */}
      {(partnerRequired || coolingRequired) && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {config.partnerPasswordHash && (
            <section className="rounded-lg border border-slate-200 bg-white p-5">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Lock className="h-4 w-4 text-slate-700" />
                <span>{m(lang, '1. Phrase tierce PBKDF2-SHA256', '1. PBKDF2-SHA256 partner passphrase')}</span>
              </div>
              {uninstall.partnerVerified ? (
                <p className="mt-2 text-xs font-medium text-emerald-700">
                  {m(lang, 'Phrase vérifiée.', 'Passphrase verified.')}
                </p>
              ) : (
                <form onSubmit={handleCheckPartner} className="mt-3 flex gap-2">
                  <input
                    type="password"
                    value={partnerAttempt}
                    onChange={(e) => setPartnerAttempt(e.target.value)}
                    placeholder={m(lang, 'Saisir la phrase tierce', 'Enter partner passphrase')}
                    className="flex-1 rounded-md border border-slate-300 px-3 py-1.5 text-xs focus:border-slate-900 focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                  >
                    {m(lang, 'Vérifier', 'Verify')}
                  </button>
                </form>
              )}
              {partnerError && <p className="mt-2 text-xs text-red-700">{partnerError}</p>}
            </section>
          )}

          {coolingRequired && (
            <section className="rounded-lg border border-slate-200 bg-white p-5">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Clock className="h-4 w-4 text-slate-700" />
                <span>
                  {m(lang, `Délai de réflexion (${config.coolingOffHours} h)`, `Cooling-off delay (${config.coolingOffHours} h)`)}
                </span>
              </div>
              {!uninstall.unlockRequestedAt ? (
                <div className="mt-3">
                  <p className="text-xs text-slate-600">
                    {m(
                      lang,
                      'Sur Linux, la première commande crée /var/lib/blocker-adulte/unlock-request et bloque tout retrait pendant le délai configuré.',
                      'On Linux, the first command writes /var/lib/blocker-adulte/unlock-request and blocks removal until the delay elapses.'
                    )}
                  </p>
                  <button
                    type="button"
                    onClick={onStartCoolingOff}
                    className="mt-3 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 cursor-pointer"
                  >
                    {m(lang, 'Démarrer la demande de retrait', 'Start unlock request timer')}
                  </button>
                </div>
              ) : (
                <p className="mt-2 text-xs text-amber-800">
                  {coolingSatisfied
                    ? m(lang, 'Délai écoulé : les phases peuvent être exécutées.', 'Delay elapsed: phases are unlocked.')
                    : m(
                        lang,
                        `Demande enregistrée : environ ${coolingRemainingHours.toFixed(1)} h restante(s) (désactivez le délai dans « Durcissement & OS » pour tester les 4 phases immédiatement).`,
                        `Request recorded: ~${coolingRemainingHours.toFixed(1)} h remaining (set delay to 0 h in "Hardening & OS" to test all 4 phases immediately).`
                      )}
                </p>
              )}
            </section>
          )}
        </div>
      )}

      {showManual && (
        <section className="rounded-lg border border-slate-200 bg-white">
          <div className="flex items-center justify-between gap-4 border-b border-slate-200 px-5 py-3">
            <div className="text-sm font-semibold text-slate-900">
              {m(lang, 'Procédure manuelle équivalente (sans blocker-uninstall)', 'Equivalent manual procedure (without blocker-uninstall)')}
            </div>
            <CopyButton text={manualText} lang={lang} />
          </div>
          <pre className="max-h-[420px] overflow-auto p-5 font-mono text-xs leading-relaxed text-slate-800">
            {manualText}
          </pre>
        </section>
      )}

      <div className="space-y-4">
        {phases.map((phase) => {
          const unlocked = isUnlocked(phase.num);
          const issuedToken = uninstall.tokens[phase.num];
          const err = phaseError[phase.num];

          return (
            <section
              key={phase.num}
              className={`rounded-lg border bg-white p-5 ${
                phase.done
                  ? 'border-emerald-200'
                  : unlocked
                  ? 'border-slate-200'
                  : 'border-slate-100 opacity-70'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="max-w-3xl">
                  <div className="flex items-center gap-2">
                    {phase.done ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                    ) : (
                      <ShieldOff className="h-4 w-4 text-slate-400 shrink-0" />
                    )}
                    <h3 className="text-sm font-semibold text-slate-900">
                      {m(lang, phase.titleFr, phase.titleEn)}
                    </h3>
                  </div>
                  <p className="mt-1.5 text-xs text-slate-600">
                    {m(lang, phase.descFr, phase.descEn)}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    {m(lang, phase.noteFr, phase.noteEn)}
                  </p>
                </div>

                <div className="shrink-0 text-xs font-semibold">
                  {phase.done ? (
                    <span className="text-emerald-700">{m(lang, 'Terminée', 'Completed')}</span>
                  ) : !locksSatisfied ? (
                    <span className="text-amber-700">{m(lang, 'Verrouillée', 'Locked')}</span>
                  ) : unlocked ? (
                    <span className="text-slate-700">{m(lang, 'Prête', 'Ready')}</span>
                  ) : (
                    <span className="text-slate-400">
                      {m(lang, `Requiert phase ${phase.num - 1}`, `Requires phase ${phase.num - 1}`)}
                    </span>
                  )}
                </div>
              </div>

              {!phase.done && unlocked && (
                <div className="mt-4 border-t border-slate-100 pt-4">
                  {!issuedToken ? (
                    <button
                      type="button"
                      onClick={() => {
                        setPhaseError((prev) => ({ ...prev, [phase.num]: '' }));
                        onRequestToken(phase.num);
                      }}
                      className="rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs font-medium text-slate-800 hover:bg-slate-50 cursor-pointer"
                    >
                      sudo blocker-uninstall {phase.num}
                    </button>
                  ) : (
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="text-xs text-slate-700">
                        {m(lang, 'Jeton délivré :', 'Issued token:')}{' '}
                        <code className="ml-1 rounded bg-slate-100 px-2 py-0.5 font-mono text-sm font-semibold tracking-wider text-slate-900">
                          {issuedToken}
                        </code>
                        <button
                          type="button"
                          onClick={() => onRequestToken(phase.num)}
                          className="ml-3 text-slate-500 underline hover:text-slate-900 cursor-pointer"
                        >
                          {m(lang, 'Nouveau jeton', 'Regenerate')}
                        </button>
                      </div>

                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const ok = onExecutePhase(phase.num, (tokenInputs[phase.num] ?? '').trim().toUpperCase());
                          if (!ok) {
                            setPhaseError((prev) => ({
                              ...prev,
                              [phase.num]: m(lang, 'Jeton invalide.', 'Invalid token.'),
                            }));
                          } else {
                            setPhaseError((prev) => ({ ...prev, [phase.num]: '' }));
                          }
                        }}
                        className="flex items-center gap-2"
                      >
                        <input
                          type="text"
                          value={tokenInputs[phase.num] ?? ''}
                          onChange={(e) =>
                            setTokenInputs((prev) => ({
                              ...prev,
                              [phase.num]: e.target.value.toUpperCase(),
                            }))
                          }
                          placeholder={m(lang, 'Saisir le jeton', 'Enter token')}
                          maxLength={6}
                          className="w-32 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs tracking-wider text-slate-900 uppercase focus:border-slate-900 focus:outline-none"
                        />
                        <button
                          type="submit"
                          className="rounded-md bg-red-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-800 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          {m(lang, 'Exécuter', 'Run phase')}
                        </button>
                      </form>
                    </div>
                  )}
                  {err && <p className="mt-2 text-xs font-medium text-red-700">{err}</p>}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
