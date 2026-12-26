import type { BlockerConfig, ComponentStatus, HardeningFinding, UninstallState } from '../types';
import {
  BASE_DOH_DOMAINS,
  BASE_VPN_PROXY_DOMAINS,
  NO_SAFESEARCH_SEARCH_ENGINES,
  OS_PROFILES,
  SAFESEARCH_ENTRIES,
  domainMatchesRule,
  isValidHttpsUrl,
  isValidIpAddress,
  isValidUpstreamIpAddress,
} from '../data/repoData';

export interface ProbeResult {
  domain: string;
  category: 'bypass' | 'safesearch' | 'legitimate';
  outcome: 'blocked' | 'enforced' | 'reachable' | 'bypassed' | 'unfiltered';
  detailFr: string;
  detailEn: string;
  answer: string;
}

export function evaluateDomainQuery(
  rawDomain: string,
  config: BlockerConfig,
  personalDomains: string[],
  uninstall: UninstallState
): {
  status: 'blocked' | 'safesearch' | 'allowed' | 'disabled';
  answer: string;
  reasonFr: string;
  reasonEn: string;
} {
  const q = rawDomain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');

  const resolverRunning = !uninstall.phase1Done && !uninstall.phase3Done;
  if (!resolverRunning) {
    return {
      status: 'disabled',
      answer: 'bypassed (resolver stopped)',
      reasonFr: 'blocker-resolver.service est arrêté — aucun filtrage DNS actif.',
      reasonEn: 'blocker-resolver.service is stopped — no active DNS filtering.',
    };
  }

  for (const rule of personalDomains) {
    if (domainMatchesRule(q, rule)) {
      return {
        status: 'blocked',
        answer: 'NXDOMAIN (0.0.0.0)',
        reasonFr: `Couvert par la liste personnelle 50-perso.conf (address=/${rule}/#).`,
        reasonEn: `Matched personal blocklist 50-perso.conf (address=/${rule}/#).`,
      };
    }
  }

  for (const rule of BASE_DOH_DOMAINS) {
    if (domainMatchesRule(q, rule)) {
      return {
        status: 'blocked',
        answer: 'NXDOMAIN (0.0.0.0)',
        reasonFr: `Résolveur DoH bloqué par 00-base.conf (address=/${rule}/#).`,
        reasonEn: `DoH resolver blocked by 00-base.conf (address=/${rule}/#).`,
      };
    }
  }

  for (const rule of BASE_VPN_PROXY_DOMAINS) {
    if (domainMatchesRule(q, rule)) {
      return {
        status: 'blocked',
        answer: 'NXDOMAIN (0.0.0.0)',
        reasonFr: `VPN/Tor/proxy bloqué par 00-base.conf (address=/${rule}/#).`,
        reasonEn: `VPN/Tor/proxy blocked by 00-base.conf (address=/${rule}/#).`,
      };
    }
  }

  if (config.blockNoSafeSearchEngines) {
    for (const rule of NO_SAFESEARCH_SEARCH_ENGINES) {
      if (domainMatchesRule(q, rule)) {
        return {
          status: 'blocked',
          answer: 'NXDOMAIN (0.0.0.0)',
          reasonFr: `Moteur sans SafeSearch DNS garanti bloqué (${rule}).`,
          reasonEn: `Search engine without guaranteed DNS SafeSearch blocked (${rule}).`,
        };
      }
    }
  }

  if (config.safesearch) {
    for (const entry of SAFESEARCH_ENTRIES) {
      if (entry.domains.some((d) => domainMatchesRule(q, d))) {
        return {
          status: 'safesearch',
          answer: `${entry.sampleIpv4} (${entry.strictHost})`,
          reasonFr: `Redirigé vers VIP strict vérifié via 05-safesearch.conf (${entry.engine}).`,
          reasonEn: `Redirected to verified strict VIP via 05-safesearch.conf (${entry.engine}).`,
        };
      }
    }
  }

  return {
    status: 'allowed',
    answer: `forwarded -> ${config.upstream1}`,
    reasonFr: `Transmis au résolveur amont filtrant (${config.upstream1}).`,
    reasonEn: `Forwarded to filtering upstream resolver (${config.upstream1}).`,
  };
}

export function runLiveProbes(
  config: BlockerConfig,
  personalDomains: string[],
  uninstall: UninstallState,
  legitTargetsOverride?: string[]
): ProbeResult[] {
  const bypassTargets = [
    'dns.google',
    'unfiltered.adguard-dns.com',
    'nordvpn.com',
    'torproject.org',
    ...(config.blockNoSafeSearchEngines ? ['yandex.com', 'search.brave.com'] : []),
  ];
  const safesearchTargets = ['www.google.com', 'www.youtube.com', 'www2.bing.com', 'duckduckgo.com'];
  const legitTargets =
    legitTargetsOverride ?? ['mail.google.com', 'drive.google.com', 'wikipedia.org', 'github.com'];

  const results: ProbeResult[] = [];

  for (const domain of bypassTargets) {
    const res = evaluateDomainQuery(domain, config, personalDomains, uninstall);
    results.push({
      domain,
      category: 'bypass',
      outcome: res.status === 'blocked' ? 'blocked' : 'bypassed',
      detailFr: res.status === 'blocked' ? 'bloqué' : 'RÉSOUT',
      detailEn: res.status === 'blocked' ? 'blocked' : 'RESOLVES',
      answer: res.answer,
    });
  }

  for (const domain of safesearchTargets) {
    const res = evaluateDomainQuery(domain, config, personalDomains, uninstall);
    results.push({
      domain,
      category: 'safesearch',
      outcome: res.status === 'safesearch' ? 'enforced' : 'unfiltered',
      detailFr: res.status === 'safesearch' ? 'forcé' : 'NON forcé',
      detailEn: res.status === 'safesearch' ? 'enforced' : 'NOT enforced',
      answer: res.answer,
    });
  }

  for (const domain of legitTargets) {
    const res = evaluateDomainQuery(domain, config, personalDomains, uninstall);
    const wronglyBlocked = res.status === 'blocked';
    const resolverStopped = res.status === 'disabled';
    const safesearchRedirect = res.status === 'safesearch';
    const legitFailure = wronglyBlocked || safesearchRedirect;
    results.push({
      domain,
      category: 'legitimate',
      outcome: legitFailure ? 'bypassed' : resolverStopped ? 'unfiltered' : 'reachable',
      detailFr: wronglyBlocked
        ? 'BLOQUÉ À TORT'
        : resolverStopped
        ? 'résolveur arrêté'
        : safesearchRedirect
        ? 'redirigé SafeSearch'
        : 'accessible',
      detailEn: wronglyBlocked
        ? 'WRONGLY BLOCKED'
        : resolverStopped
        ? 'resolver stopped'
        : safesearchRedirect
        ? 'SafeSearch redirect'
        : 'reachable',
      answer: res.answer,
    });
  }

  return results;
}

export function evaluateHardeningAudit(
  config: BlockerConfig,
  personalDomains: string[]
): HardeningFinding[] {
  const findings: HardeningFinding[] = [];
  const profile = OS_PROFILES[config.osFamily];

  if (!isValidIpAddress(config.upstream1)) {
    findings.push({
      id: 'bad-upstream-1',
      severity: 'critical',
      titleFr: 'Adresse BLOCKER_UPSTREAM_1 invalide',
      titleEn: 'Invalid BLOCKER_UPSTREAM_1 address',
      detailFr: 'dnsmasq refuserait de démarrer sans IPv4/IPv6 valide.',
      detailEn: 'dnsmasq would refuse to start without a valid IPv4/IPv6 address.',
    });
  }

  if (config.upstream2.trim() && !isValidIpAddress(config.upstream2)) {
    findings.push({
      id: 'bad-upstream-2',
      severity: 'critical',
      titleFr: 'Adresse BLOCKER_UPSTREAM_2 invalide',
      titleEn: 'Invalid BLOCKER_UPSTREAM_2 address',
      detailFr: 'Corrigez ou videz l’amont secondaire avant export.',
      detailEn: 'Fix or clear the secondary upstream before exporting.',
    });
  }

  for (const [idx, upstream] of [
    [1, config.upstream1],
    [2, config.upstream2],
  ] as const) {
    if (isValidIpAddress(upstream) && !isValidUpstreamIpAddress(upstream)) {
      findings.push({
        id: `non-routable-upstream-${idx}`,
        severity: 'critical',
        titleFr: `Adresse BLOCKER_UPSTREAM_${idx} non utilisable`,
        titleEn: `Unusable BLOCKER_UPSTREAM_${idx} address`,
        detailFr: 'L’amont ne doit être ni une adresse non spécifiée (0.0.0.0/::) ni une boucle locale (127.0.0.0/8, ::1).',
        detailEn: 'The upstream must not be unspecified (0.0.0.0/::) or loopback (127.0.0.0/8, ::1).',
      });
    }
  }

  for (const u of config.customListUrls) {
    if (!isValidHttpsUrl(u)) {
      findings.push({
        id: `bad-url-${u}`,
        severity: 'warning',
        titleFr: `URL de liste non HTTPS ignorée`,
        titleEn: `Non-HTTPS list URL ignored`,
        detailFr: `blocker-list-update exige https:// (${u}).`,
        detailEn: `blocker-list-update requires https:// (${u}).`,
      });
    }
  }

  if (config.alertWebhookUrl.trim() && !isValidHttpsUrl(config.alertWebhookUrl.trim())) {
    findings.push({
      id: 'bad-alert-webhook',
      severity: 'warning',
      titleFr: 'URL de webhook d’alerte invalide',
      titleEn: 'Invalid alert webhook URL',
      detailFr: 'Le webhook d’alerte doit être une URL https:// valide (sinon les alertes sont ignorées).',
      detailEn: 'The alert webhook must be a valid https:// URL (otherwise alerts are skipped).',
    });
  }

  if (!config.blockIpv6DnsStrict) {
    findings.push({
      id: 'ipv6-leak',
      severity: 'critical',
      titleFr: 'Fuite DNS IPv6 ouverte',
      titleEn: 'IPv6 DNS leak open',
      detailFr: 'Activez le blocage strict DNS IPv6 pour empêcher le contournement hors de 127.0.0.1:53.',
      detailEn: 'Enable strict IPv6 DNS drop to prevent bypassing 127.0.0.1:53.',
    });
  }

  if (!config.blockEchAndSvcb) {
    findings.push({
      id: 'ech-open',
      severity: 'warning',
      titleFr: 'ECH / SVCB (type 64) non désactivé',
      titleEn: 'ECH / SVCB (type 64) not suppressed',
      detailFr: 'Les navigateurs peuvent découvrir des endpoints DoH alternatifs via les enregistrements SVCB.',
      detailEn: 'Browsers may discover alternate DoH endpoints via SVCB records.',
    });
  }

  if (!config.blockQuicGlobal) {
    findings.push({
      id: 'quic-open',
      severity: 'warning',
      titleFr: 'QUIC / HTTP3 (UDP 443) non bloqué globalement',
      titleEn: 'Global QUIC / HTTP3 (UDP 443) not blocked',
      detailFr: 'Le bloquer force le repli TCP/443 pour un filtrage SNI/proxy/navigateur plus prévisible.',
      detailEn: 'Blocking it forces TCP/443 fallback for more predictable SNI/proxy/browser filtering.',
    });
  }

  if (!config.blockNoSafeSearchEngines) {
    findings.push({
      id: 'non-vip-engines',
      severity: 'warning',
      titleFr: 'Yandex et Brave Search non bloqués',
      titleEn: 'Yandex & Brave Search allowed',
      detailFr: 'Ces moteurs n’offrent pas de VIP DNS SafeSearch universel et peuvent retourner du contenu explicite.',
      detailEn: 'These engines lack guaranteed universal DNS SafeSearch VIPs and may return explicit results.',
    });
  }

  if (!config.blockTunnels) {
    findings.push({
      id: 'tunnels-open',
      severity: 'critical',
      titleFr: 'Blocage Tor & VPN désactivé',
      titleEn: 'Tor & VPN blocking disabled',
      detailFr: 'Tor Browser, WireGuard et OpenVPN contournent intégralement le résolveur local.',
      detailEn: 'Tor Browser, WireGuard, and OpenVPN completely bypass the local resolver.',
    });
  }

  // 4.9: surface the explicit side effects of each tunable choice.
  if (config.blockWebRtc) {
    findings.push({
      id: 'webrtc-blocked',
      severity: 'warning',
      titleFr: 'WebRTC bloqué dans Firefox : appels vidéo navigateur indisponibles',
      titleEn: 'WebRTC blocked in Firefox: in-browser video calls unavailable',
      detailFr: 'media.peerconnection.enabled=false. Décochez « Bloquer WebRTC » pour utiliser Meet/Teams web (fuite d’IP possible).',
      detailEn: 'media.peerconnection.enabled=false. Uncheck "Block WebRTC" to use Meet/Teams web (possible IP leak).',
    });
  } else {
    findings.push({
      id: 'webrtc-allowed',
      severity: 'warning',
      titleFr: 'WebRTC autorisé : appels vidéo possibles, fuite d’IP potentielle',
      titleEn: 'WebRTC allowed: video calls work, potential IP leak',
      detailFr: 'WebRTC peut révéler l’IP locale/publique hors filtrage DNS ; gardez-le bloqué si aucun appel navigateur n’est nécessaire.',
      detailEn: 'WebRTC may expose local/public IP outside DNS filtering; keep it blocked if browser calls are unnecessary.',
    });
  }
  if (config.blockPublicProxyPorts) {
    findings.push({
      id: 'proxy-ports-blocked',
      severity: 'warning',
      titleFr: 'Ports proxy publics 3128 et 8080 bloqués',
      titleEn: 'Public proxy ports 3128 and 8080 blocked',
      detailFr: 'Choisi par défaut contre les proxys publics ; décochez si le développement local ou un proxy d’entreprise en a besoin.',
      detailEn: 'Default choice against public proxies; uncheck if local development or a corporate proxy needs them.',
    });
  } else {
    findings.push({
      id: 'proxy-ports-open',
      severity: 'warning',
      titleFr: 'Ports proxy publics 3128 et 8080 autorisés',
      titleEn: 'Public proxy ports 3128 and 8080 allowed',
      detailFr: 'Un proxy HTTP public sur 3128/8080 peut contourner le filtrage DNS ; gardez ces ports bloqués si inutiles.',
      detailEn: 'A public HTTP proxy on 3128/8080 can bypass DNS filtering; keep these ports blocked if unused.',
    });
  }
  if (config.blockGreEsp) {
    findings.push({
      id: 'gre-esp-blocked',
      severity: 'warning',
      titleFr: 'GRE/ESP et IKE (UDP 500/4500) bloqués',
      titleEn: 'GRE/ESP and IKE (UDP 500/4500) blocked',
      detailFr: 'Les VPN IPsec et tunnels GRE professionnels ne se connecteront pas ; décochez si un VPN d’entreprise en dépend.',
      detailEn: 'Professional IPsec VPNs and GRE tunnels cannot connect; uncheck if a corporate VPN depends on them.',
    });
  } else {
    findings.push({
      id: 'gre-esp-open',
      severity: 'warning',
      titleFr: 'GRE/ESP et IKE (UDP 500/4500) autorisés',
      titleEn: 'GRE/ESP and IKE (UDP 500/4500) allowed',
      detailFr: 'Les VPN IPsec/GRE peuvent contourner le filtrage DNS ; à réserver aux VPN professionnels maîtrisés.',
      detailEn: 'IPsec/GRE VPNs can bypass DNS filtering; reserve this for trusted corporate VPNs.',
    });
  }

  if (!config.safesearch) {
    findings.push({
      id: 'safesearch-off',
      severity: 'critical',
      titleFr: 'SafeSearch désactivé',
      titleEn: 'SafeSearch disabled',
      detailFr: 'Google Images, YouTube et Bing servent du contenu adulte sans restriction.',
      detailEn: 'Google Images, YouTube, and Bing serve unrestricted adult content.',
    });
  }

  if (config.enabledSourceIds.length === 0 && config.customListUrls.length === 0) {
    findings.push({
      id: 'no-sources',
      severity: 'critical',
      titleFr: 'Aucune source de liste adulte active',
      titleEn: 'No adult blocklist sources enabled',
      detailFr: 'Activez au moins HaGeZi NSFW, OISD NSFW ou StevenBlack porn-only.',
      detailEn: 'Enable at least HaGeZi NSFW, OISD NSFW, or StevenBlack porn-only.',
    });
  }

  if (config.dockerDetected && config.lockHosts === 'oui') {
    findings.push({
      id: 'docker-hosts',
      severity: 'warning',
      titleFr: 'Conflit potentiel Docker + chattr +i /etc/hosts',
      titleEn: 'Potential Docker + chattr +i /etc/hosts conflict',
      detailFr: 'Utilisez BLOCKER_LOCK_HOSTS="auto" si Docker/podman doit modifier /etc/hosts.',
      detailEn: 'Use BLOCKER_LOCK_HOSTS="auto" if Docker/podman updates /etc/hosts.',
    });
  }

  if (profile.family === 'atomic' && config.lockHosts === 'oui') {
    findings.push({
      id: 'atomic-hosts-lock',
      severity: 'warning',
      titleFr: 'Silverblue / Atomic : chattr +i ignoré par self-heal',
      titleEn: 'Silverblue / Atomic: chattr +i skipped by self-heal',
      detailFr: 'En mode atomique, blocker-selfheal ignore volontairement chattr +i afin de ne pas bloquer rpm-ostree upgrade. Utilisez BLOCKER_LOCK_HOSTS="auto".',
      detailEn: 'On atomic hosts, blocker-selfheal intentionally skips chattr +i to avoid breaking rpm-ostree upgrade. Use BLOCKER_LOCK_HOSTS="auto".',
    });
  }

  if (profile.family === 'arch' && !config.mkinitcpioHook) {
    findings.push({
      id: 'arch-mkinitcpio',
      severity: 'warning',
      titleFr: 'Arch Linux : hook mkinitcpio non activé dans HOOKS',
      titleEn: 'Arch Linux: mkinitcpio hook not added to HOOKS',
      detailFr: 'La protection pré-démarrage (mode recovery) ne s’exécutera pas sans BLOCKER_MKINITCPIO_HOOK="oui".',
      detailEn: 'Pre-boot recovery protection will not execute without BLOCKER_MKINITCPIO_HOOK="oui".',
    });
  }

  if (config.coolingOffHours === 0 && !config.partnerPasswordHash) {
    findings.push({
      id: 'no-impulse-lock',
      severity: 'warning',
      titleFr: 'Aucun délai ni mot de passe tiers au retrait',
      titleEn: 'No cooling-off delay or partner lock configured',
      detailFr: 'Sans délai (24–168 h) ni mot de passe tiers PBKDF2-SHA256, les 4 phases peuvent être enchaînées en quelques minutes.',
      detailEn: 'Without a delay (24–168 h) or PBKDF2-SHA256 partner passphrase, all 4 phases can be run back-to-back.',
    });
  }

  if (personalDomains.length === 0) {
    findings.push({
      id: 'no-social-blocks',
      severity: 'warning',
      titleFr: 'Liste personnelle vide (choix par défaut) : Reddit / X / Tumblr accessibles',
      titleEn: 'Personal blocklist empty (default choice): Reddit / X / Tumblr reachable',
      detailFr: 'Le DNS ne filtre pas les chemins URL ; ajoutez explicitement les plateformes mixtes à risque dans Listes si nécessaire.',
      detailEn: 'DNS cannot filter URL paths; explicitly add high-risk mixed platforms in Blocklists if needed.',
    });
  }

  if (findings.length === 0) {
    findings.push({
      id: 'all-clean',
      severity: 'ok',
      titleFr: 'Configuration durcie cohérente',
      titleEn: 'Hardened configuration verified',
      detailFr: 'IPv4/IPv6, DoH/DoT/DoQ, Tor, ECH/SVCB, SafeSearch et verrous anti-impulsion sont actifs.',
      detailEn: 'IPv4/IPv6, DoH/DoT/DoQ, Tor, ECH/SVCB, SafeSearch, and anti-impulse locks are enabled.',
    });
  }

  return findings;
}

export function evaluateComponents(
  config: BlockerConfig,
  personalDomains: string[],
  uninstall: UninstallState
): {
  components: ComponentStatus[];
  gaps: { fr: string; en: string }[];
  counts: { ok: number; degraded: number; down: number };
} {
  const profile = OS_PROFILES[config.osFamily];
  const totalBaseDomains =
    BASE_DOH_DOMAINS.length +
    BASE_VPN_PROXY_DOMAINS.length +
    (config.blockNoSafeSearchEngines ? NO_SAFESEARCH_SEARCH_ENGINES.length : 0);
  const totalSafeSearchDomains = config.safesearch
    ? SAFESEARCH_ENTRIES.reduce((acc, e) => acc + e.domains.length, 0)
    : 0;
  const totalDomains = totalBaseDomains + totalSafeSearchDomains + personalDomains.length;

  const detectedBrowsers = Object.values(config.browsers).filter(Boolean).length;
  const hostsLocked =
    config.lockHosts === 'oui' || (config.lockHosts === 'auto' && !config.dockerDetected);

  const resolverRunning = !uninstall.phase1Done && !uninstall.phase3Done;
  const nftLoaded = !uninstall.phase4Done;
  const policiesInPlace = !uninstall.phase3Done;
  const initramfsInstalled = profile.initramfs !== 'none' && !uninstall.phase4Done;
  const timersArmed = !uninstall.phase1Done && !uninstall.phase3Done;
  const auditInstalled = !uninstall.phase4Done;

  const gaps: { fr: string; en: string }[] = [];
  const components: ComponentStatus[] = [];

  if (!resolverRunning) {
    components.push({
      id: '1',
      labelFr: '1. Résolveur DNS local',
      labelEn: '1. Local DNS resolver',
      state: 'down',
      summaryFr: 'ARRÊTÉ',
      summaryEn: 'STOPPED',
      detailFr: 'dnsmasq arrêté sur 127.0.0.1:53',
      detailEn: 'dnsmasq stopped on 127.0.0.1:53',
      recoveredBy: '6, 7',
    });
    gaps.push({
      fr: 'Le résolveur est arrêté : plus aucun filtrage DNS.',
      en: 'The resolver is stopped: no DNS filtering at all.',
    });
  } else {
    const remoteFeedCount = config.enabledSourceIds.length + config.customListUrls.length;
    components.push({
      id: '1',
      labelFr: '1. Résolveur DNS local',
      labelEn: '1. Local DNS resolver',
      state: remoteFeedCount === 0 ? 'degraded' : 'ok',
      summaryFr: remoteFeedCount === 0 ? 'sources distantes vides' : 'actif, filtre',
      summaryEn: remoteFeedCount === 0 ? 'no remote lists' : 'running, filtering',
      detailFr: `${totalDomains} règles locales + ${remoteFeedCount} source(s) distante(s) · RR ${config.blockEchAndSvcb ? '64/65' : '65'} filtrés`,
      detailEn: `${totalDomains} local rules + ${remoteFeedCount} remote feed(s) · RR ${config.blockEchAndSvcb ? '64/65' : '65'} filtered`,
      recoveredBy: '6, 7',
    });
  }

  if (nftLoaded) {
    components.push({
      id: '2',
      labelFr: '2. Redirection DNS & DoH (v4+v6)',
      labelEn: '2. DNS & DoH firewall (v4+v6)',
      state: config.blockIpv6DnsStrict ? 'ok' : 'degraded',
      summaryFr: config.blockIpv6DnsStrict ? 'symétrique v4+v6' : 'IPv6 permissif',
      summaryEn: config.blockIpv6DnsStrict ? 'symmetric v4+v6' : 'IPv6 permissive',
      detailFr: 'DoT 853, DoQ 784/8853, DoH filtrants & non filtrants (AdGuard .140, Cloudflare .2, Quad9 .10)',
      detailEn: 'DoT 853, DoQ 784/8853, filtering & unfiltered DoH (AdGuard .140, Cloudflare .2, Quad9 .10)',
      recoveredBy: '4, 6, 7',
    });
  } else {
    components.push({
      id: '2',
      labelFr: '2. Redirection DNS & DoH (v4+v6)',
      labelEn: '2. DNS & DoH firewall (v4+v6)',
      state: 'down',
      summaryFr: 'ABSENTE',
      summaryEn: 'MISSING',
      recoveredBy: '4, 6, 7',
    });
    gaps.push({
      fr: 'Règles nftables absentes : le DNS peut sortir vers n’importe quel serveur.',
      en: 'No nftables rules: DNS can reach any server.',
    });
  }

  if (!config.blockTunnels) {
    components.push({
      id: '2b',
      labelFr: '2 bis. Blocage Tor et VPN',
      labelEn: '2b. Tor and VPN blocking',
      state: 'degraded',
      summaryFr: 'désactivé par configuration',
      summaryEn: 'disabled by configuration',
      recoveredBy: '7',
    });
    gaps.push({
      fr: 'Tor et les VPN par défaut ne sont pas bloqués.',
      en: 'Tor and default VPNs are not blocked.',
    });
  } else if (nftLoaded) {
    components.push({
      id: '2b',
      labelFr: '2 bis. Blocage Tor et VPN',
      labelEn: '2b. Tor and VPN blocking',
      state: 'ok',
      summaryFr: 'actif (v4+v6)',
      summaryEn: 'active (v4+v6)',
      detailFr: `Tor (dizum x2, maatuska v6), WireGuard${config.blockTailscalePort ? '+Tailscale' : ''}, OpenVPN, IPsec, L2TP, PPTP`,
      detailEn: `Tor (dizum x2, maatuska v6), WireGuard${config.blockTailscalePort ? '+Tailscale' : ''}, OpenVPN, IPsec, L2TP, PPTP`,
      recoveredBy: '7',
    });
  } else {
    components.push({
      id: '2b',
      labelFr: '2 bis. Blocage Tor et VPN',
      labelEn: '2b. Tor and VPN blocking',
      state: 'down',
      summaryFr: 'ABSENT',
      summaryEn: 'MISSING',
      recoveredBy: '7',
    });
  }

  if (detectedBrowsers === 0) {
    components.push({
      id: '3',
      labelFr: '3. Policies navigateur',
      labelEn: '3. Browser policies',
      state: 'degraded',
      summaryFr: 'aucun navigateur sélectionné',
      summaryEn: 'no browser selected',
      recoveredBy: '5, 6, 7',
    });
    gaps.push({
      fr: 'Aucun navigateur n’est sélectionné : aucune policy n’est déployée.',
      en: 'No browser is selected: no policy is deployed.',
    });
  } else if (policiesInPlace) {
    components.push({
      id: '3',
      labelFr: '3. Policies navigateur',
      labelEn: '3. Browser policies',
      state: 'ok',
      summaryFr: `${detectedBrowsers}/${detectedBrowsers} durcies`,
      summaryEn: `${detectedBrowsers}/${detectedBrowsers} hardened`,
      detailFr:
        Object.entries(config.browsers)
          .filter(([, v]) => v)
          .map(([k]) => k)
          .join(', ') + (config.disableDevTools ? ' · DevTools OFF' : ''),
      detailEn:
        Object.entries(config.browsers)
          .filter(([, v]) => v)
          .map(([k]) => k)
          .join(', ') + (config.disableDevTools ? ' · DevTools OFF' : ''),
      recoveredBy: '5, 6, 7',
    });
  } else {
    components.push({
      id: '3',
      labelFr: '3. Policies navigateur',
      labelEn: '3. Browser policies',
      state: 'down',
      summaryFr: `0/${detectedBrowsers} en place`,
      summaryEn: `0/${detectedBrowsers} in place`,
      recoveredBy: '5, 6, 7',
    });
    gaps.push({
      fr: 'Les policies navigateur ne sont pas en place.',
      en: 'Browser policies are not in place.',
    });
  }

  if (profile.initramfs === 'none') {
    components.push({
      id: '4',
      labelFr: '4. Hook initramfs',
      labelEn: '4. Initramfs hook',
      state: 'degraded',
      summaryFr: 'aucun générateur',
      summaryEn: 'no generator',
      recoveredBy: '—',
    });
    gaps.push({
      fr: 'Aucun générateur initramfs : pas de blocage pré-démarrage sur cette distribution.',
      en: 'No initramfs generator: no pre-boot blocking on this distribution.',
    });
  } else if (initramfsInstalled) {
    const archMissingHook = profile.family === 'arch' && !config.mkinitcpioHook;
    const atomicStagedOnly = profile.family === 'atomic';
    components.push({
      id: '4',
      labelFr: '4. Hook initramfs',
      labelEn: '4. Initramfs hook',
      state: archMissingHook || atomicStagedOnly ? 'degraded' : 'ok',
      summaryFr: archMissingHook
        ? `${profile.initramfs} — absent de HOOKS`
        : atomicStagedOnly
        ? `${profile.initramfs} — drop-in seul`
        : `${profile.initramfs} — prêt`,
      summaryEn: archMissingHook
        ? `${profile.initramfs} — missing from HOOKS`
        : atomicStagedOnly
        ? `${profile.initramfs} — drop-in only`
        : `${profile.initramfs} — ready`,
      detailFr: profile.initramfsRebuild,
      detailEn: profile.initramfsRebuild,
      recoveredBy: '—',
    });
    if (atomicStagedOnly) {
      gaps.push({
        fr: 'Silverblue/Atomic : le drop-in dracut est posé, mais l’exécution nft pré-pivot nécessite un module dracut personnalisé et `rpm-ostree initramfs --enable`.',
        en: 'Silverblue/Atomic: the dracut drop-in is staged, but pre-pivot nft execution needs a custom dracut module and `rpm-ostree initramfs --enable`.',
      });
    } else if (archMissingHook) {
      gaps.push({
        fr: 'Arch : le hook mkinitcpio n’est pas ajouté à HOOKS.',
        en: 'Arch: the mkinitcpio hook is not added to HOOKS.',
      });
    }
  } else {
    components.push({
      id: '4',
      labelFr: '4. Hook initramfs',
      labelEn: '4. Initramfs hook',
      state: 'down',
      summaryFr: 'ABSENT',
      summaryEn: 'MISSING',
      recoveredBy: '—',
    });
  }

  components.push({
    id: '5',
    labelFr: '5. Réaction à la réinstallation',
    labelEn: '5. Reaction to reinstallation',
    state: !uninstall.phase3Done && !uninstall.phase1Done ? 'ok' : 'down',
    summaryFr: !uninstall.phase3Done && !uninstall.phase1Done ? 'path unit active' : 'inactif',
    summaryEn: !uninstall.phase3Done && !uninstall.phase1Done ? 'path unit active' : 'inactive',
    detailFr: profile.pkgHook,
    detailEn: profile.pkgHook,
    recoveredBy: '7',
  });

  components.push({
    id: '6',
    labelFr: '6. Surveillance du résolveur',
    labelEn: '6. Resolver watchdog',
    state: resolverRunning ? 'ok' : 'down',
    summaryFr: resolverRunning ? 'résolveur actif — garde non vérifiée en direct' : 'arrêtés',
    summaryEn: resolverRunning ? 'resolver running — guard not live-checked' : 'stopped',
    detailFr: `blocker-guard → blocker-resolver + nftables (${config.guardInterval}s / WatchdogSec=${Math.max(60, config.guardInterval * 3)}s)`,
    detailEn: `blocker-guard → blocker-resolver + nftables (${config.guardInterval}s / WatchdogSec=${Math.max(60, config.guardInterval * 3)}s)`,
    recoveredBy: 'systemd, 7',
  });

  components.push({
    id: '7',
    labelFr: '7. Timer de self-heal',
    labelEn: '7. Self-heal timer',
    state: timersArmed ? 'ok' : 'down',
    summaryFr: timersArmed ? 'armé (5 min)' : 'DÉSARMÉ',
    summaryEn: timersArmed ? 'armed (5 min)' : 'DISARMED',
    detailFr: uninstall.optoutFlag
      ? 'en veille : retrait volontaire actif'
      : 'chattr +i, policies Edge/Brave/Chrome/Firefox, nftables v4+v6',
    detailEn: uninstall.optoutFlag
      ? 'paused: voluntary removal active'
      : 'chattr +i, Edge/Brave/Chrome/Firefox policies, nftables v4+v6',
    recoveredBy: 'systemd',
  });

  const auditWatchCount = profile.family === 'rhel' || profile.family === 'atomic' ? 35 : 34;
  components.push({
    id: '8',
    labelFr: '8. Journalisation auditd',
    labelEn: '8. auditd logging',
    state: auditInstalled ? 'ok' : 'degraded',
    summaryFr: auditInstalled ? `${auditWatchCount} watches configurés` : 'retiré',
    summaryEn: auditInstalled ? `${auditWatchCount} watches configured` : 'removed',
    detailFr:
      profile.family === 'rhel' || profile.family === 'atomic'
        ? '/etc/audit/rules.d/blocker-adulte.rules (incl. sysconfig/nftables, blocker.conf & unlock-request)'
        : '/etc/audit/rules.d/blocker-adulte.rules (incl. blocker.conf, 50-perso & edit-unlock-request)',
    detailEn:
      profile.family === 'rhel' || profile.family === 'atomic'
        ? '/etc/audit/rules.d/blocker-adulte.rules (incl. sysconfig/nftables, blocker.conf & unlock-request)'
        : '/etc/audit/rules.d/blocker-adulte.rules (incl. blocker.conf, 50-perso & edit-unlock-request)',
    recoveredBy: '—',
  });

  for (const f of evaluateHardeningAudit(config, personalDomains)) {
    if (f.severity !== 'ok') {
      gaps.push({ fr: `${f.titleFr} — ${f.detailFr}`, en: `${f.titleEn} — ${f.detailEn}` });
    }
  }
  if (!hostsLocked) {
    gaps.push({
      fr: '/etc/hosts non verrouillé (chattr +i ignoré).',
      en: '/etc/hosts unlocked (chattr +i skipped).',
    });
  }

  const counts = components.reduce(
    (acc, c) => {
      acc[c.state] += 1;
      return acc;
    },
    { ok: 0, degraded: 0, down: 0 }
  );

  return { components, gaps, counts };
}

export interface FrictionItem {
  id: string;
  level: 'very-high' | 'high' | 'medium' | 'low';
  score: number; // 0..100
  scenarioFr: string;
  scenarioEn: string;
  detailFr: string;
  detailEn: string;
}

export function evaluateFrictionMatrix(config: BlockerConfig): {
  overallScore: number;
  items: FrictionItem[];
} {
  const managedCount = Object.values(config.browsers).filter(Boolean).length;
  const openSnitchOn = config.deployOpenSnitchRules || config.profile === 'maximum';
  const hasPartner = Boolean(config.partnerPasswordHash.trim());
  const hasWebhook = Boolean(config.alertWebhookUrl.trim() && isValidHttpsUrl(config.alertWebhookUrl.trim()));

  const items: FrictionItem[] = [
    {
      id: 'private-mode',
      level: config.blockGuestAndProfiles && managedCount >= 3 ? 'very-high' : managedCount > 0 ? 'high' : 'low',
      score: config.blockGuestAndProfiles && managedCount >= 3 ? 95 : managedCount > 0 ? 65 : 20,
      scenarioFr: 'Navigation privée / nouveau profil',
      scenarioEn: 'Incognito / fresh browser profile',
      detailFr: config.blockGuestAndProfiles
        ? `${managedCount}/5 navigateurs verrouillés (invité & ajout de profil coupés).`
        : `${managedCount}/5 navigateurs gérés, mais mode invité/profil encore ouverts.`,
      detailEn: config.blockGuestAndProfiles
        ? `${managedCount}/5 browsers locked (guest & new profiles disabled).`
        : `${managedCount}/5 browsers managed, but guest/profiles remain open.`,
    },
    {
      id: 'doh-dot-quic',
      level: config.blockIpv6DnsStrict && config.blockEchAndSvcb && config.blockQuicGlobal ? 'very-high' : config.blockIpv6DnsStrict ? 'high' : 'low',
      score: config.blockIpv6DnsStrict && config.blockEchAndSvcb && config.blockQuicGlobal ? 95 : config.blockIpv6DnsStrict ? 75 : 30,
      scenarioFr: 'DoH / DoT / QUIC / DNS IPv6',
      scenarioEn: 'DoH / DoT / QUIC / IPv6 DNS',
      detailFr:
        config.blockIpv6DnsStrict && config.blockEchAndSvcb && config.blockQuicGlobal
          ? 'DNS forcé sur 127.0.0.1:53, RR 64/65 filtrés, UDP/443 bloqué.'
          : 'Un ou plusieurs verrous DNS/QUIC/ECH sont désactivés.',
      detailEn:
        config.blockIpv6DnsStrict && config.blockEchAndSvcb && config.blockQuicGlobal
          ? 'DNS forced to 127.0.0.1:53, RR 64/65 stripped, UDP/443 dropped.'
          : 'One or more DNS/QUIC/ECH locks are disabled.',
    },
    {
      id: 'unmanaged-browser',
      level: openSnitchOn ? 'high' : 'low',
      score: openSnitchOn ? 85 : 30,
      scenarioFr: 'Installer un autre navigateur',
      scenarioEn: 'Install an unmanaged browser',
      detailFr: openSnitchOn
        ? 'Règles OpenSnitch déployées (binaires alternatifs & Tor bloqués).'
        : 'Détecté par blocker-audit, mais non bloqué sans OpenSnitch.',
      detailEn: openSnitchOn
        ? 'OpenSnitch rules deployed (alternative browsers & Tor blocked).'
        : 'Warned by blocker-audit, but not blocked unless OpenSnitch is enabled.',
    },
    {
      id: 'vpn-tcp-443',
      level: openSnitchOn && config.blockTunnels ? 'high' : config.blockTunnels ? 'medium' : 'low',
      score: openSnitchOn && config.blockTunnels ? 80 : config.blockTunnels ? 55 : 15,
      scenarioFr: 'VPN / proxy chiffré sur TCP 443',
      scenarioEn: 'Encrypted VPN / proxy on TCP 443',
      detailFr: openSnitchOn
        ? 'Ports tunnels coupés + binaires VPN/cloudflared/autossh bloqués.'
        : config.blockTunnels
        ? 'Ports classiques coupés ; VPN sur TCP 443 reste possible sans OpenSnitch.'
        : 'Blocage des tunnels désactivé.',
      detailEn: openSnitchOn
        ? 'Tunnel ports blocked + VPN/cloudflared/autossh binaries denied.'
        : config.blockTunnels
        ? 'Standard ports blocked; TCP/443 VPN remains possible without OpenSnitch.'
        : 'Tunnel blocking disabled.',
    },
    {
      id: 'impulse-uninstall',
      level:
        config.coolingOffHours >= 72 && hasPartner && (hasWebhook || config.uninstallPhaseGapMin > 0)
          ? 'very-high'
          : config.coolingOffHours >= 24 || hasPartner
          ? 'high'
          : 'low',
      score:
        (config.coolingOffHours >= 72 ? 35 : config.coolingOffHours >= 24 ? 25 : 0) +
        (hasPartner ? 35 : 0) +
        (hasWebhook ? 15 : 0) +
        (config.uninstallPhaseGapMin > 0 ? 15 : 0),
      scenarioFr: 'Retrait impulsif / horloge BIOS / essais répétés',
      scenarioEn: 'Impulsive removal / BIOS clock / repeated guesses',
      detailFr: `Délai ${config.coolingOffHours} h · phrase partenaire ${hasPartner ? 'oui' : 'non'} · pause P1→P3 ${config.uninstallPhaseGapMin} min · alerte ${hasWebhook ? 'active' : 'off'}.`,
      detailEn: `Delay ${config.coolingOffHours} h · partner lock ${hasPartner ? 'on' : 'off'} · P1→P3 gap ${config.uninstallPhaseGapMin} min · webhook ${hasWebhook ? 'on' : 'off'}.`,
    },
    {
      id: 'root-live-usb',
      level: hasPartner && hasWebhook ? 'medium' : 'low',
      score: hasPartner && hasWebhook ? 50 : 25,
      scenarioFr: 'Accès root / Live USB',
      scenarioEn: 'Root access / Live USB',
      detailFr: 'Compléter avec blocker-lockdown-user (compte quotidien sans sudo/docker/lxd) + mot de passe UEFI.',
      detailEn: 'Pair with blocker-lockdown-user (daily account without sudo/docker/lxd) + UEFI password.',
    },
  ];

  const overallScore = Math.round(items.reduce((sum, item) => sum + item.score, 0) / items.length);
  return { overallScore, items };
}
