import { useState } from 'react';
import { Lock, Users } from 'lucide-react';
import type { BlockerConfig, Lang, OsFamily, StrictnessProfile } from '../types';
import {
  OS_PROFILES,
  PARTNER_MIN_PASSPHRASE_LENGTH,
  PARTNER_PBKDF2_ITERATIONS,
  SAFESEARCH_ENTRIES,
  UPSTREAM_PRESETS,
  applyStrictnessProfile,
  derivePartnerPasswordHash,
  isValidHttpsUrl,
  isValidPartnerPasswordHash,
  isValidUpstreamIpAddress,
  m,
  normalizePartnerPassphrase,
} from '../data/repoData';
import {
  buildBlockerConf,
  buildSafeSearchConf,
  buildUpstreamConf,
} from '../data/generators';
import { CopyButton } from './CopyButton';

interface ConfigViewProps {
  lang: Lang;
  config: BlockerConfig;
  onChange: (next: BlockerConfig) => void;
}

export function ConfigView({ lang, config, onChange }: ConfigViewProps) {
  const [previewTab, setPreviewTab] = useState<'blocker' | 'upstream' | 'safesearch'>('blocker');
  const [partnerPw, setPartnerPw] = useState('');
  const [hashFeedback, setHashFeedback] = useState('');
  const profile = OS_PROFILES[config.osFamily];

  const upstream1Valid = isValidUpstreamIpAddress(config.upstream1);
  const upstream2Valid = !config.upstream2.trim() || isValidUpstreamIpAddress(config.upstream2);

  const previewText =
    previewTab === 'blocker'
      ? buildBlockerConf(config)
      : previewTab === 'upstream'
      ? buildUpstreamConf(config)
      : buildSafeSearchConf(config.safesearch);

  const update = (patch: Partial<BlockerConfig>) => {
    onChange({ ...config, ...patch });
  };

  const handleSetPartnerPassphrase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (normalizePartnerPassphrase(partnerPw).length < PARTNER_MIN_PASSPHRASE_LENGTH) {
      setHashFeedback(
        m(
          lang,
          `Minimum ${PARTNER_MIN_PASSPHRASE_LENGTH} caractères requis (espaces de début/fin ignorés).`,
          `Minimum ${PARTNER_MIN_PASSPHRASE_LENGTH} characters required (leading/trailing spaces ignored).`
        )
      );
      return;
    }
    try {
      const digest = await derivePartnerPasswordHash(partnerPw);
      update({ partnerPasswordHash: digest });
      setPartnerPw('');
      setHashFeedback(
        m(
          lang,
          `Empreinte PBKDF2-SHA256 (${PARTNER_PBKDF2_ITERATIONS.toLocaleString('fr-FR')} itérations, sel aléatoire) enregistrée ; la phrase en clair n’est jamais stockée.`,
          `PBKDF2-SHA256 digest (${PARTNER_PBKDF2_ITERATIONS.toLocaleString('en-US')} iterations, random salt) saved; plaintext passphrase is never stored.`
        )
      );
    } catch {
      setHashFeedback(
        m(
          lang,
          'PBKDF2-SHA256 indisponible hors HTTPS/localhost. Ouvrez la console via localhost ou HTTPS.',
          'PBKDF2-SHA256 requires HTTPS or localhost. Open the console over localhost or HTTPS.'
        )
      );
    }
  };

  const profiles: { id: StrictnessProfile; labelFr: string; labelEn: string; descFr: string; descEn: string }[] = [
    {
      id: 'standard',
      labelFr: 'Standard',
      labelEn: 'Standard',
      descFr: 'IPv6 strict, ECH coupé, DoH/Tor bloqués, retrait sans délai.',
      descEn: 'Strict IPv6, ECH off, DoH/Tor blocked, no cooling-off delay.',
    },
    {
      id: 'strict',
      labelFr: 'Strict (Recommandé)',
      labelEn: 'Strict (Recommended)',
      descFr: 'Ajoute blocage Yandex/Brave Search, toutes listes NSFW + délai 72 h.',
      descEn: 'Adds Yandex/Brave Search block, all NSFW feeds + 72 h delay.',
    },
    {
      id: 'maximum',
      labelFr: 'Maximum sans VPN',
      labelEn: 'Maximum (no VPN)',
      descFr: 'CleanBrowsing Family, Tailscale bloqué, DevTools OFF, délai 7 jours.',
      descEn: 'CleanBrowsing Family, Tailscale blocked, DevTools OFF, 7-day delay.',
    },
  ];

  return (
    <div className="space-y-6">
      {/* Strictness profile bar */}
      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-base font-semibold text-slate-900">
          {m(lang, 'Profil de rigueur', 'Strictness profile')}
        </h2>
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
          {profiles.map((p) => {
            const active = config.profile === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => onChange(applyStrictnessProfile(config, p.id))}
                className={`rounded-md border p-3.5 text-left transition-colors cursor-pointer ${
                  active
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50'
                }`}
              >
                <div className="text-sm font-semibold">{m(lang, p.labelFr, p.labelEn)}</div>
                <p className={`mt-1 text-xs ${active ? 'text-slate-300' : 'text-slate-500'}`}>
                  {m(lang, p.descFr, p.descEn)}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        <div className="space-y-6 lg:col-span-7">
          {/* Upstream filtering resolvers */}
          <section className="rounded-lg border border-slate-200 bg-white p-5">
            <h2 className="text-base font-semibold text-slate-900">
              {m(lang, 'Résolveurs amont filtrants', 'Upstream filtering resolvers')}
            </h2>

            <div className="mt-4 flex flex-wrap gap-2">
              {UPSTREAM_PRESETS.map((preset) => {
                const active =
                  config.upstream1 === preset.primary && config.upstream2 === preset.secondary;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() =>
                      update({ upstream1: preset.primary, upstream2: preset.secondary })
                    }
                    className={`rounded-md border px-3 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                      active
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <div className="font-medium whitespace-nowrap">{preset.name}</div>
                  </button>
                );
              })}
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700">BLOCKER_UPSTREAM_1</label>
                <input
                  type="text"
                  value={config.upstream1}
                  onChange={(e) => update({ upstream1: e.target.value })}
                  className={`mt-1 w-full rounded-md border px-3 py-2 font-mono text-sm focus:outline-none ${
                    upstream1Valid ? 'border-slate-300 focus:border-slate-900' : 'border-red-400 bg-red-50/40'
                  }`}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">BLOCKER_UPSTREAM_2</label>
                <input
                  type="text"
                  value={config.upstream2}
                  onChange={(e) => update({ upstream2: e.target.value })}
                  className={`mt-1 w-full rounded-md border px-3 py-2 font-mono text-sm focus:outline-none ${
                    upstream2Valid ? 'border-slate-300 focus:border-slate-900' : 'border-red-400 bg-red-50/40'
                  }`}
                />
              </div>
            </div>
          </section>

          {/* Upstream resolver privacy note */}
          {(config.upstream1.trim() === '94.140.14.15' ||
            config.upstream2.trim() === '94.140.15.16') && (
            <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">
              {m(
                lang,
                'AdGuard DNS Family (94.140.14.15 / 94.140.15.16) est un second filet côté fournisseur, mais toutes les requêtes DNS non bloquées localement transitent par ces serveurs : ils voient les domaines visités et l’adresse IP de la machine, et peuvent bloquer des sites légitimes de façon inattendue. Choisissez un autre résolveur amont pour la confidentialité.',
                'AdGuard DNS Family (94.140.14.15 / 94.140.15.16) is a provider-side second layer, but every DNS query not blocked locally is sent to these servers: they see visited domains and the machine’s IP address, and may unexpectedly block legitimate sites. Choose another upstream resolver for privacy.'
              )}
            </p>
          )}

          {/* Network & browser hardening controls */}
          <section className="rounded-lg border border-slate-200 bg-white p-5">
            <h2 className="text-base font-semibold text-slate-900">
              {m(lang, 'Durcissement réseau et navigateurs', 'Network & browser hardening')}
            </h2>

            <div className="mt-3 divide-y divide-slate-100">
              {[
                {
                  checked: config.blockIpv6DnsStrict,
                  onChange: (v: boolean) => update({ blockIpv6DnsStrict: v }),
                  titleFr: 'Blocage strict DNS IPv6 & ports alternatifs v6',
                  titleEn: 'Strict IPv6 DNS & alt-port drop',
                  descFr: 'Force toute résolution via 127.0.0.1:53 et couvre IPv6 output/forward.',
                  descEn: 'Forces all DNS through 127.0.0.1:53 and mirrors IPv6 output/forward rules.',
                },
                {
                  checked: config.blockEchAndSvcb,
                  onChange: (v: boolean) => update({ blockEchAndSvcb: v }),
                  titleFr: 'Supprimer ECH / SVCB / HTTPS (RR types 64 & 65)',
                  titleEn: 'Suppress ECH / SVCB / HTTPS (RR types 64 & 65)',
                  descFr: 'Empêche la découverte automatique de DoH et l’Encrypted Client Hello.',
                  descEn: 'Prevents automatic DoH discovery and Encrypted Client Hello hints.',
                },
                {
                  checked: config.blockQuicGlobal,
                  onChange: (v: boolean) => update({ blockQuicGlobal: v }),
                  titleFr: 'Bloquer QUIC / HTTP3 (UDP 443) globalement',
                  titleEn: 'Block QUIC / HTTP3 (UDP 443) globally',
                  descFr: 'Force le repli vers TCP/443 pour un filtrage SNI, proxy HTTPS et navigateur fiable.',
                  descEn: 'Forces fallback to TCP/443 for reliable SNI, HTTPS proxy, and browser filtering.',
                },
                {
                  checked: config.safesearch,
                  onChange: (v: boolean) => update({ safesearch: v }),
                  titleFr: 'SafeSearch forcé (VIP officiels uniquement)',
                  titleEn: 'Enforced SafeSearch (verified DNS VIPs only)',
                  descFr: `Google, YouTube, Bing (incl. www2/www3), DuckDuckGo · ${SAFESEARCH_ENTRIES.reduce((a, e) => a + e.domains.length, 0)} domaines.`,
                  descEn: `Google, YouTube, Bing (incl. www2/www3), DuckDuckGo · ${SAFESEARCH_ENTRIES.reduce((a, e) => a + e.domains.length, 0)} domains.`,
                },
                {
                  checked: config.blockNoSafeSearchEngines,
                  onChange: (v: boolean) => update({ blockNoSafeSearchEngines: v }),
                  titleFr: 'Bloquer Yandex et Brave Search',
                  titleEn: 'Block Yandex & Brave Search',
                  descFr: 'Aucun VIP DNS SafeSearch universel garanti : les bloquer évite un contournement facile.',
                  descEn: 'No guaranteed universal DNS SafeSearch VIP; blocking prevents easy bypass.',
                },
                {
                  checked: config.blockTunnels,
                  onChange: (v: boolean) => update({ blockTunnels: v }),
                  titleFr: 'Blocage Tor (v4+v6) et VPN par défaut',
                  titleEn: 'Block Tor (v4+v6) & default VPN ports',
                  descFr: 'Couvre dizum (x2), maatuska v6, WireGuard, OpenVPN, L2TP, PPTP et proxys. GRE/ESP/IPsec et 3128/8080 sont réglables ci-dessous.',
                  descEn: 'Covers dizum (x2), maatuska v6, WireGuard, OpenVPN, L2TP, PPTP and proxies. GRE/ESP/IPsec and 3128/8080 are tunable below.',
                },
                {
                  checked: config.blockWebRtc,
                  onChange: (v: boolean) => update({ blockWebRtc: v }),
                  titleFr: 'Bloquer WebRTC dans Firefox (désactive les appels vidéo)',
                  titleEn: 'Block WebRTC in Firefox (disables video calls)',
                  descFr: config.blockWebRtc
                    ? 'Conséquence : media.peerconnection.enabled=false — les appels vidéo dans le navigateur (Meet, Teams web, etc.) ne fonctionnent pas. Décochez pour les autoriser (fuite d’IP possible).'
                    : 'WebRTC autorisé : les appels vidéo fonctionnent dans le navigateur. Risque : WebRTC peut révéler votre IP locale/publique hors DNS.',
                  descEn: config.blockWebRtc
                    ? 'Consequence: media.peerconnection.enabled=false — in-browser video calls (Meet, Teams web, etc.) will not work. Uncheck to allow them (possible IP leak).'
                    : 'WebRTC allowed: in-browser video calls work. Risk: WebRTC may expose your local/public IP outside DNS filtering.',
                },
                {
                  checked: config.blockPublicProxyPorts,
                  onChange: (v: boolean) => update({ blockPublicProxyPorts: v }),
                  titleFr: 'Bloquer les ports proxy publics 3128 et 8080',
                  titleEn: 'Block public proxy ports 3128 and 8080',
                  descFr: config.blockPublicProxyPorts
                    ? 'Conséquence : 3128/8080 fermés (proxys publics bloqués) ; peut gêner le développement local ou un proxy d’entreprise. Les autres ports proxy (1080/8118/9040) restent fermés.'
                    : '3128 et 8080 ouverts : le développement local et les proxys d’entreprise fonctionnent, mais un proxy public peut contourner le filtrage DNS.',
                  descEn: config.blockPublicProxyPorts
                    ? 'Consequence: 3128/8080 closed (public proxies blocked); may hinder local development or corporate proxies. Other proxy ports (1080/8118/9040) stay closed.'
                    : '3128 and 8080 open: local development and corporate proxies work, but a public proxy can bypass DNS filtering.',
                },
                {
                  checked: config.blockGreEsp,
                  onChange: (v: boolean) => update({ blockGreEsp: v }),
                  titleFr: 'Bloquer GRE/ESP et IKE (UDP 500/4500)',
                  titleEn: 'Block GRE/ESP and IKE (UDP 500/4500)',
                  descFr: config.blockGreEsp
                    ? 'Conséquence : les VPN IPsec et tunnels GRE professionnels ne peuvent pas se connecter. WireGuard/OpenVPN/L2TP/PPTP restent bloqués.'
                    : 'GRE/ESP et IKE (500/4500) ouverts pour les VPN professionnels ; ces tunnels peuvent contourner le filtrage DNS.',
                  descEn: config.blockGreEsp
                    ? 'Consequence: professional IPsec VPNs and GRE tunnels cannot connect. WireGuard/OpenVPN/L2TP/PPTP remain blocked.'
                    : 'GRE/ESP and IKE (500/4500) allowed for professional VPNs; these tunnels can bypass DNS filtering.',
                },
                {
                  checked: config.blockTailscalePort,
                  onChange: (v: boolean) => update({ blockTailscalePort: v }),
                  titleFr: 'Bloquer Tailscale / UDP 41641',
                  titleEn: 'Block Tailscale / UDP 41641',
                  descFr: 'Option stricte si aucun réseau maillé légitime n’est requis.',
                  descEn: 'Strict option when no legitimate mesh VPN is needed.',
                },
                {
                  checked: config.blockGuestAndProfiles,
                  onChange: (v: boolean) => update({ blockGuestAndProfiles: v }),
                  titleFr: 'Désactiver mode Invité, ajout de profil et Sync Firefox',
                  titleEn: 'Disable Guest mode, adding profiles & Firefox Sync',
                  descFr: 'Empêche de contourner les extensions/préférences via un second profil vierge.',
                  descEn: 'Prevents bypassing restrictions with a fresh secondary profile.',
                },
                {
                  checked: config.disableDevTools,
                  onChange: (v: boolean) => update({ disableDevTools: v }),
                  titleFr: 'Désactiver les DevTools navigateur',
                  titleEn: 'Disable browser DevTools',
                  descFr: 'À activer seulement si vous ne développez pas sur cette machine.',
                  descEn: 'Enable only if you do not do web development on this machine.',
                },
                {
                  checked: config.deployOpenSnitchRules,
                  onChange: (v: boolean) => update({ deployOpenSnitchRules: v }),
                  titleFr: 'Déployer les règles OpenSnitch (VPN, proxys, navigateurs non gérés)',
                  titleEn: 'Deploy OpenSnitch rules (VPN, proxies, unmanaged browsers)',
                  descFr: 'Déploie automatiquement les 4 règles dans /etc/opensnitchd/rules/ (incl. cloudflared, autossh, sshuttle et navigateurs non gérés). À éviter si vous utilisez un VPN pro.',
                  descEn: 'Auto-deploys all 4 rules to /etc/opensnitchd/rules/ (incl. cloudflared, autossh, sshuttle & unmanaged browsers). Avoid if you rely on a work VPN.',
                },
              ].map((row) => (
                <label
                  key={row.titleEn}
                  className="flex items-start justify-between gap-4 py-3 cursor-pointer"
                >
                  <div>
                    <div className="text-sm font-medium text-slate-900">
                      {m(lang, row.titleFr, row.titleEn)}
                    </div>
                    <div className="text-xs text-slate-500">
                      {m(lang, row.descFr, row.descEn)}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={row.checked}
                    onChange={(e) => row.onChange(e.target.checked)}
                    className="mt-1 h-4 w-4 accent-slate-900 shrink-0"
                  />
                </label>
              ))}

              <div className="flex items-center justify-between gap-4 py-3">
                <div>
                  <div className="text-sm font-medium text-slate-900">
                    {m(lang, 'Verrouillage de /etc/hosts', 'Lock /etc/hosts (chattr +i)')}
                  </div>
                  <div className="text-xs text-slate-500">
                    {m(lang, 'auto évite de casser Docker, podman ou cloud-init.', 'auto skips locking if Docker, podman, or cloud-init is present.')}
                  </div>
                </div>
                <select
                  value={config.lockHosts}
                  onChange={(e) => update({ lockHosts: e.target.value as BlockerConfig['lockHosts'] })}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                >
                  <option value="auto">auto</option>
                  <option value="oui">oui</option>
                  <option value="non">non</option>
                </select>
              </div>
            </div>

            <div className="mt-4 border-t border-slate-100 pt-4">
              <div className="text-xs font-semibold text-slate-700">
                {m(lang, 'Navigateurs couverts (inclut Edge)', 'Managed browsers (includes Edge)')}
              </div>
              <div className="mt-2.5 flex flex-wrap gap-4">
                {(['firefox', 'chrome', 'chromium', 'brave', 'edge'] as const).map((b) => (
                  <label key={b} className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config.browsers[b]}
                      onChange={(e) =>
                        update({ browsers: { ...config.browsers, [b]: e.target.checked } })
                      }
                      className="h-3.5 w-3.5 accent-slate-900"
                    />
                    <span className="capitalize">{b}</span>
                  </label>
                ))}
              </div>
            </div>
          </section>

          {/* Anti-impulse lock: cooling-off + salted PBKDF2-SHA256 partner passphrase */}
          <section className="rounded-lg border border-slate-200 bg-white p-5">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-slate-700" />
              <h2 className="text-base font-semibold text-slate-900">
                {m(lang, 'Verrous anti-impulsion au retrait', 'Anti-impulse removal locks')}
              </h2>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <div className="text-sm font-medium text-slate-900">
                  {m(lang, 'Délai de réflexion (cooling-off)', 'Cooling-off delay')}
                </div>
                <div className="text-xs text-slate-500">
                  {m(
                    lang,
                    'Enregistre l’horodatage dans /var/lib/blocker-adulte/unlock-request avant toute phase. Après un redémarrage, l’horloge doit être vérifiable (NTP ou HTTPS) sinon la demande est réinitialisée.',
                    'Records timestamp in /var/lib/blocker-adulte/unlock-request before allowing any phase. After a reboot the clock must be verifiable (NTP or HTTPS), otherwise the request is reset.'
                  )}
                </div>
              </div>
              <select
                value={config.coolingOffHours}
                onChange={(e) =>
                  update({ coolingOffHours: Number(e.target.value) as BlockerConfig['coolingOffHours'] })
                }
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
              >
                <option value={0}>{m(lang, 'Aucun (0 h)', 'None (0 h)')}</option>
                <option value={24}>24 h</option>
                <option value={72}>72 h</option>
                <option value={168}>{m(lang, '7 jours (168 h)', '7 days (168 h)')}</option>
              </select>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <div className="text-sm font-medium text-slate-900">
                  {m(lang, 'Pause asymétrique entre Phase 1 et Phase 3', 'Asymmetric pause between Phase 1 and Phase 3')}
                </div>
                <div className="text-xs text-slate-500">
                  {m(
                    lang,
                    'Empêche d’enchaîner arrêt des watchdogs (Phase 1) et suppression complète (Phase 3) dans la même minute.',
                    'Prevents chaining watchdog stop (Phase 1) and full file removal (Phase 3) in the same minute.'
                  )}
                </div>
              </div>
              <select
                value={config.uninstallPhaseGapMin}
                onChange={(e) =>
                  update({ uninstallPhaseGapMin: Number(e.target.value) as BlockerConfig['uninstallPhaseGapMin'] })
                }
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
              >
                <option value={0}>{m(lang, 'Aucune (0 min)', 'None (0 min)')}</option>
                <option value={15}>15 min</option>
                <option value={60}>60 min</option>
              </select>
            </div>

            <div className="mt-4">
              <div className="text-sm font-medium text-slate-900">
                {m(
                  lang,
                  'Mot de passe tiers (dérivation lente salée PBKDF2-SHA256)',
                  'Partner passphrase (slow salted PBKDF2-SHA256 derivation)'
                )}
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                {m(
                  lang,
                  `Dérivé localement dans votre navigateur (${PARTNER_PBKDF2_ITERATIONS.toLocaleString('fr-FR')} itérations, sel aléatoire, min. ${PARTNER_MIN_PASSPHRASE_LENGTH} caractères). blocker.conf est écrit en 0600 root. Confiez la phrase à une personne de confiance.`,
                  `Derived locally in your browser (${PARTNER_PBKDF2_ITERATIONS.toLocaleString('en-US')} iterations, random salt, min ${PARTNER_MIN_PASSPHRASE_LENGTH} chars). blocker.conf is written root-only 0600. Give the passphrase to a trusted person.`
                )}
              </p>

              <form onSubmit={handleSetPartnerPassphrase} className="mt-3 flex flex-col gap-2 sm:flex-row">
                <input
                  type="password"
                  value={partnerPw}
                  maxLength={256}
                  onChange={(e) => setPartnerPw(e.target.value)}
                  placeholder={m(lang, `Phrase secrète (min. ${PARTNER_MIN_PASSPHRASE_LENGTH} car.)`, `Passphrase (min ${PARTNER_MIN_PASSPHRASE_LENGTH} chars)`)}
                  className="flex-1 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
                <button
                  type="submit"
                  className="rounded-md bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {m(lang, 'Définir le verrou', 'Set PBKDF2 lock')}
                </button>
                {config.partnerPasswordHash && (
                  <button
                    type="button"
                    onClick={() => {
                      update({ partnerPasswordHash: '' });
                      setHashFeedback(m(lang, 'Verrou tiers retiré.', 'Partner lock cleared.'));
                    }}
                    className="rounded-md border border-red-200 px-3 py-2 text-xs font-medium text-red-700 hover:bg-red-50 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {m(lang, 'Effacer', 'Clear')}
                  </button>
                )}
              </form>
              {config.partnerPasswordHash && isValidPartnerPasswordHash(config.partnerPasswordHash) && (
                <div className="mt-2 break-all font-mono text-[11px] text-emerald-700">
                  PBKDF2-SHA256: {config.partnerPasswordHash}
                </div>
              )}
              {config.partnerPasswordHash && !isValidPartnerPasswordHash(config.partnerPasswordHash) && (
                <div className="mt-2 break-all font-mono text-[11px] text-amber-700">
                  {m(
                    lang,
                    'Ancien format SHA-256 non salé détecté : effacez-le puis définissez une nouvelle phrase (min. 12 caractères).',
                    'Legacy unsalted SHA-256 format detected: clear it and set a new passphrase (min 12 chars).'
                  )}
                </div>
              )}
              {hashFeedback && <p className="mt-1.5 text-xs text-slate-600">{hashFeedback}</p>}
            </div>

            <div className="mt-4 border-t border-slate-100 pt-4">
              <label className="block text-sm font-medium text-slate-900">
                {m(lang, 'Webhook d’alerte optionnel (HTTPS)', 'Optional alert webhook (HTTPS)')}
              </label>
              <p className="mt-0.5 text-xs text-slate-500">
                {m(
                  lang,
                  'Envoie un POST HTTPS non bloquant (ex. ntfy.sh / Gotify) sur démarrage de cooling-off, échec de phrase partenaire, saut d’horloge, altération ou fichier de blocklist non géré détecté par self-heal.',
                  'Sends a non-blocking HTTPS POST (e.g. ntfy.sh / Gotify) on cooling-off start, partner passphrase failure, clock jump, tamper revert, or unmanaged blocklist file detected by self-heal.'
                )}
              </p>
              <input
                type="url"
                value={config.alertWebhookUrl}
                onChange={(e) => update({ alertWebhookUrl: e.target.value })}
                placeholder="https://ntfy.sh/mon-sujet-prive"
                className={`mt-2 w-full rounded-md border px-3 py-2 font-mono text-xs focus:outline-none ${
                  !config.alertWebhookUrl.trim() || isValidHttpsUrl(config.alertWebhookUrl.trim())
                    ? 'border-slate-300 bg-white focus:border-slate-900'
                    : 'border-red-400 bg-red-50/40'
                }`}
              />
            </div>
          </section>

          {/* Two-account separation (static guidance; lockdown state lives on the machine) */}
          <section className="rounded-lg border border-slate-200 bg-white p-5">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-slate-700" />
              <h2 className="text-base font-semibold text-slate-900">
                {m(lang, 'Séparation des comptes (recommandée)', 'Account separation (recommended)')}
              </h2>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              {m(
                lang,
                'Le compte root reste en place comme soupape de récupération : SafeZone ne le supprime pas. La posture recommandée est un compte administrateur (sudo) distinct du compte quotidien, ce dernier sans sudo/wheel/docker/lxd, avec mot de passe root verrouillé. Un simple sudo sur le compte quotidien suffirait sinon à désactiver tout le filtrage.',
                'Root stays in place as the recovery path: SafeZone does not remove it. The recommended posture is a dedicated administrator account (sudo) separate from the daily account, with the daily account stripped of sudo/wheel/docker/lxd and the root password locked. Otherwise a plain sudo on the daily account would disable all filtering.'
              )}
            </p>
            <div className="mt-3 rounded-md bg-slate-50 p-3 font-mono text-xs text-slate-800">
              sudo /usr/sbin/blocker-lockdown-user &lt;admin&gt; &lt;daily&gt;
            </div>
            <p className="mt-2 text-xs leading-relaxed text-slate-500">
              {m(
                lang,
                'L’installateur propose cette séparation en mode interactif et blocker-audit contrôle l’état (groupes, règles sudoers explicites, verrouillage de root). L’état réel vit sur la machine (/var/lib/blocker-adulte/lockdown-state) : cette console ne peut pas le lire.',
                'The installer offers this split in interactive mode and blocker-audit checks the resulting state (groups, explicit sudoers rules, root lock). The actual state lives on the machine (/var/lib/blocker-adulte/lockdown-state): this console cannot read it.'
              )}
            </p>
          </section>

          {/* OS Adaptation Layer */}
          <section className="rounded-lg border border-slate-200 bg-white p-5">
            <h2 className="text-base font-semibold text-slate-900">
              {m(lang, 'Distribution Linux cible (profil OS)', 'Target Linux distribution (OS profile)')}
            </h2>

            <div className="mt-4 flex flex-wrap gap-1.5 rounded-md bg-slate-100 p-1">
              {(Object.keys(OS_PROFILES) as OsFamily[]).map((fam) => (
                <button
                  key={fam}
                  type="button"
                  onClick={() => update({ osFamily: fam })}
                  className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    config.osFamily === fam ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {OS_PROFILES[fam].name.split(' / ')[0]}
                </button>
              ))}
            </div>

            {config.osFamily === 'arch' && (
              <div className="mt-4 flex items-center justify-between gap-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <div>
                  <div className="font-semibold">BLOCKER_MKINITCPIO_HOOK</div>
                  <div className="mt-0.5 text-amber-800">
                    {m(lang, 'Active le hook dans /etc/mkinitcpio.conf avec sauvegarde.', 'Adds hook to /etc/mkinitcpio.conf with backup.')}
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={config.mkinitcpioHook}
                  onChange={(e) => update({ mkinitcpioHook: e.target.checked })}
                  className="h-4 w-4 accent-slate-900 shrink-0 cursor-pointer"
                />
              </div>
            )}

            {config.osFamily === 'atomic' && (
              <div className="mt-4 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                <div className="font-semibold text-slate-900">
                  {m(lang, 'Mode atomique (Fedora Silverblue 45 / Kinoite / Bazzite)', 'Atomic mode (Fedora Silverblue 45 / Kinoite / Bazzite)')}
                </div>
                <p className="mt-1 leading-relaxed">
                  {m(
                    lang,
                    'Installe tous les binaires sous /usr/local/{lib,sbin} (lien persistant /var/usrlocal), utilise rpm-ostree au lieu de dnf, ajoute des overrides Flatpak pour Firefox/Chrome/Chromium/Brave/Edge, applique restorecon SELinux et fournit sudo blocker-os-upgrade pour les mises à jour atomiques sans casser /etc.',
                    'Installs all binaries under /usr/local/{lib,sbin} (persistent /var/usrlocal symlink), uses rpm-ostree instead of dnf, applies Flatpak overrides for Firefox/Chrome/Chromium/Brave/Edge, runs SELinux restorecon, and ships sudo blocker-os-upgrade for safe atomic upgrades.'
                  )}
                </p>
              </div>
            )}

            <div className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
              <div className="rounded-md border border-slate-100 bg-slate-50 p-3">
                <div className="text-slate-500">{m(lang, 'Gestionnaire', 'Package manager')}</div>
                <div className="mt-0.5 font-mono font-medium text-slate-900">{profile.pkgMgr}</div>
              </div>
              <div className="rounded-md border border-slate-100 bg-slate-50 p-3">
                <div className="text-slate-500">Initramfs</div>
                <div className="mt-0.5 font-mono font-medium text-slate-900">{profile.initramfs}</div>
              </div>
              <div className="rounded-md border border-slate-100 bg-slate-50 p-3">
                <div className="text-slate-500">{m(lang, 'Fichier nftables', 'nftables persist file')}</div>
                <div className="mt-0.5 font-mono font-medium text-slate-900">{profile.nftPersistFile}</div>
              </div>
              <div className="rounded-md border border-slate-100 bg-slate-50 p-3">
                <div className="text-slate-500">{m(lang, 'Statut de test', 'Verification')}</div>
                <div className="mt-0.5 font-medium text-slate-900">
                  {m(lang, profile.testedStatusFr, profile.testedStatusEn)}
                </div>
              </div>
            </div>
          </section>
        </div>

        {/* Live config preview */}
        <section className="rounded-lg border border-slate-200 bg-white lg:col-span-5 lg:sticky lg:top-20">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
            <div className="flex items-center gap-1 rounded-md bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setPreviewTab('blocker')}
                className={`rounded px-2.5 py-1 text-xs font-medium cursor-pointer ${
                  previewTab === 'blocker' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                blocker.conf
              </button>
              <button
                type="button"
                onClick={() => setPreviewTab('upstream')}
                className={`rounded px-2.5 py-1 text-xs font-medium cursor-pointer ${
                  previewTab === 'upstream' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                01-upstream
              </button>
              <button
                type="button"
                onClick={() => setPreviewTab('safesearch')}
                className={`rounded px-2.5 py-1 text-xs font-medium cursor-pointer ${
                  previewTab === 'safesearch' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                05-safesearch
              </button>
            </div>
            <CopyButton text={previewText} lang={lang} />
          </div>
          <pre className="max-h-[580px] overflow-auto p-4 font-mono text-xs leading-relaxed text-slate-800">
            {previewText}
          </pre>
        </section>
      </div>
    </div>
  );
}
