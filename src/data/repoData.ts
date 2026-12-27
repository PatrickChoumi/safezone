import type {
  BlockerConfig,
  BlocklistSource,
  Lang,
  OsFamily,
  OsProfile,
  RiskPlatformPreset,
  SafeSearchEntry,
  StrictnessProfile,
  UninstallState,
} from '../types';

export function m(lang: Lang, fr: string, en: string): string {
  return lang === 'en' ? en : fr;
}

export const BLOCKLIST_SOURCES: BlocklistSource[] = [
  {
    id: 'stevenblack-porn',
    name: 'StevenBlack porn-only',
    url: 'https://raw.githubusercontent.com/StevenBlack/hosts/master/alternates/porn-only/hosts',
    format: 'hosts',
    descriptionFr: 'Base historique des domaines adultes dédiés (format hosts).',
    descriptionEn: 'Established baseline of dedicated adult domains (hosts format).',
    enabledByDefault: true,
  },
  {
    id: 'hagezi-nsfw',
    name: 'HaGeZi NSFW',
    url: 'https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/nsfw.txt',
    format: 'adblock',
    descriptionFr: 'Liste adulte moderne à fort taux de couverture et faibles faux positifs.',
    descriptionEn: 'Modern high-coverage adult list with low false positives.',
    enabledByDefault: true,
  },
  {
    id: 'oisd-nsfw',
    name: 'OISD NSFW (domainswild2)',
    url: 'https://nsfw.oisd.nl/domainswild2',
    format: 'domainswild2',
    descriptionFr: 'Liste agrégée maintenue quotidiennement avec déduplication de sous-domaines.',
    descriptionEn: 'Daily-maintained aggregated list with subdomain deduplication.',
    enabledByDefault: true,
  },
  {
    id: 'hagezi-bypass',
    name: 'HaGeZi DoH/VPN/Proxy Bypass',
    url: 'https://raw.githubusercontent.com/hagezi/dns-blocklists/main/dnsmasq/doh-vpn-proxy-bypass.txt',
    format: 'dnsmasq',
    descriptionFr: 'Ferme les résolveurs DoH, proxys web et domaines VPN grand public.',
    descriptionEn: 'Blocks public DoH resolvers, web proxies, and consumer VPN domains.',
    enabledByDefault: true,
  },
];

export const NO_SAFESEARCH_SEARCH_ENGINES = [
  'yandex.com',
  'yandex.ru',
  'search.brave.com',
];

export const RISK_PLATFORM_PRESETS: RiskPlatformPreset[] = [
  {
    id: 'reddit',
    label: 'Reddit',
    domains: ['reddit.com', 'redd.it', 'redditmedia.com', 'redditstatic.com'],
    noteFr: 'Plateforme contenant de nombreux contenus NSFW non filtrables par chemin URL.',
    noteEn: 'Platform hosting extensive NSFW content not filterable by URL path.',
  },
  {
    id: 'x',
    label: 'X / Twitter',
    domains: ['x.com', 'twitter.com', 't.co', 'twimg.com'],
    noteFr: 'Contenu adulte accessible sans compte vérifié sur des sous-domaines partagés.',
    noteEn: 'Adult content served over shared domains not separable by DNS.',
  },
  {
    id: 'tumblr',
    label: 'Tumblr',
    domains: ['tumblr.com'],
    noteFr: 'Blogs mixtes avec contournement courant via liens externes.',
    noteEn: 'Mixed-content blogs with frequent adult spillover.',
  },
  {
    id: 'telegram',
    label: 'Telegram Web',
    domains: ['web.telegram.org', 't.me'],
    noteFr: 'Canaux publics accessibles dans le navigateur sans blocage DNS possible par canal.',
    noteEn: 'Public channels reachable in browser; per-channel DNS filtering impossible.',
  },
  {
    id: 'deviantart-pixiv',
    label: 'DeviantArt / Pixiv',
    domains: ['deviantart.com', 'pixiv.net'],
    noteFr: 'Galeries d’illustrations avec contenu explicite.',
    noteEn: 'Illustration galleries hosting explicit content.',
  },
  {
    id: 'discord',
    label: 'Discord',
    domains: ['discord.com', 'discord.gg', 'discordapp.com'],
    noteFr: 'Serveurs communautaires non filtrables par salon via DNS.',
    noteEn: 'Community servers not filterable per channel via DNS.',
  },
];

// 4.9: the personal blocklist starts empty (no surprise social-platform block).
// Older console versions pre-filled these domains; migrate that legacy default to [].
export const DEFAULT_PERSONAL_DOMAINS: string[] = [];
export const LEGACY_DEFAULT_PERSONAL_DOMAINS = [
  'reddit.com',
  'redd.it',
  'x.com',
  'twitter.com',
  'tumblr.com',
];

export function migrateLegacyPersonalDomains(list: string[]): string[] {
  const normalized = list.map((d) => d.trim().toLowerCase());
  if (
    normalized.length === LEGACY_DEFAULT_PERSONAL_DOMAINS.length &&
    LEGACY_DEFAULT_PERSONAL_DOMAINS.every((d) => normalized.includes(d))
  ) {
    return [...DEFAULT_PERSONAL_DOMAINS];
  }
  return list;
}

export const DEFAULT_CONFIG: BlockerConfig = {
  lang: 'auto',
  profile: 'strict',
  upstream1: '94.140.14.15',
  upstream2: '94.140.15.16',
  guardInterval: 15,
  lockHosts: 'auto',
  safesearch: true,
  blockNoSafeSearchEngines: true,
  blockTunnels: true,
  blockWebRtc: true,
  blockPublicProxyPorts: true,
  blockGreEsp: true,
  blockTailscalePort: false,
  blockIpv6DnsStrict: true,
  blockEchAndSvcb: true,
  blockQuicGlobal: true,
  disableDevTools: false,
  blockGuestAndProfiles: true,
  mkinitcpioHook: false,
  enabledSourceIds: BLOCKLIST_SOURCES.map((s) => s.id),
  customListUrls: [],
  osFamily: 'debian',
  browsers: {
    firefox: true,
    chrome: true,
    chromium: true,
    brave: true,
    edge: true,
  },
  listsLastUpdatedDaysAgo: 0,
  dockerDetected: false,
  coolingOffHours: 72,
  uninstallPhaseGapMin: 0,
  deployOpenSnitchRules: false,
  partnerPasswordHash: '',
  alertWebhookUrl: '',
};

export function applyStrictnessProfile(
  current: BlockerConfig,
  profile: StrictnessProfile
): BlockerConfig {
  if (profile === 'standard') {
    return {
      ...current,
      profile,
      safesearch: true,
      blockNoSafeSearchEngines: false,
      blockTunnels: true,
      blockWebRtc: true,
      blockPublicProxyPorts: true,
      blockGreEsp: true,
      blockTailscalePort: false,
      blockIpv6DnsStrict: true,
      blockEchAndSvcb: true,
      blockQuicGlobal: false,
      disableDevTools: false,
      blockGuestAndProfiles: true,
      coolingOffHours: 0,
      uninstallPhaseGapMin: 0,
      deployOpenSnitchRules: false,
    };
  }
  if (profile === 'strict') {
    return {
      ...current,
      profile,
      safesearch: true,
      blockNoSafeSearchEngines: true,
      blockTunnels: true,
      blockWebRtc: true,
      blockPublicProxyPorts: true,
      blockGreEsp: true,
      blockTailscalePort: false,
      blockIpv6DnsStrict: true,
      blockEchAndSvcb: true,
      blockQuicGlobal: true,
      disableDevTools: false,
      blockGuestAndProfiles: true,
      enabledSourceIds: BLOCKLIST_SOURCES.map((s) => s.id),
      coolingOffHours: current.coolingOffHours > 0 ? current.coolingOffHours : 72,
      uninstallPhaseGapMin: current.uninstallPhaseGapMin,
      deployOpenSnitchRules: current.deployOpenSnitchRules,
    };
  }
  // maximum
  return {
    ...current,
    profile,
    upstream1: '185.228.168.168',
    upstream2: '185.228.169.168',
    safesearch: true,
    blockNoSafeSearchEngines: true,
    blockTunnels: true,
    blockWebRtc: true,
    blockPublicProxyPorts: true,
    blockGreEsp: true,
    blockTailscalePort: true,
    blockIpv6DnsStrict: true,
    blockEchAndSvcb: true,
    blockQuicGlobal: true,
    disableDevTools: true,
    blockGuestAndProfiles: true,
    enabledSourceIds: BLOCKLIST_SOURCES.map((s) => s.id),
    coolingOffHours: 168,
    uninstallPhaseGapMin: 15,
    deployOpenSnitchRules: true,
  };
}

export const INITIAL_UNINSTALL_STATE: UninstallState = {
  optoutFlag: false,
  optoutTimestamp: null,
  unlockRequestedAt: null,
  partnerVerified: false,
  phase1Done: false,
  phase2Done: false,
  phase3Done: false,
  phase4Done: false,
  tokens: {},
};

// Base DoH resolvers from 00-base.conf + expanded coverage
export const BASE_DOH_DOMAINS: string[] = [
  'dns.google',
  'dns.google.com',
  'cloudflare-dns.com',
  'mozilla.cloudflare-dns.com',
  'chrome.cloudflare-dns.com',
  'one.one.one.one',
  'dns.quad9.net',
  'dns10.quad9.net',
  'dns11.quad9.net',
  'dns.adguard.com',
  'dns.adguard-dns.com',
  'unfiltered.adguard-dns.com',
  'dns.nextdns.io',
  'doh.opendns.com',
  'doh.cleanbrowsing.org',
  'dns.controld.com',
  'freedns.controld.com',
  'doh.mullvad.net',
  'dns.mullvad.net',
  'base.dns.mullvad.net',
  'dns.sb',
  'doh.dns.sb',
  'dns.libredns.gr',
  'doh.libredns.gr',
  'odoh.cloudflare-dns.com',
  'security.cloudflare-dns.com',
  'dns.digitale-gesellschaft.ch',
  'dnsforge.de',
  'doh.ffmuc.net',
  'dns.twnic.tw',
  'doh.360.cn',
  'dns.alidns.com',
  'sky.rethinkdns.com',
  'doh.wikimedia.org',
];

export const BASE_VPN_PROXY_DOMAINS: string[] = [
  'nordvpn.com',
  'expressvpn.com',
  'surfshark.com',
  'protonvpn.com',
  'cyberghostvpn.com',
  'privateinternetaccess.com',
  'windscribe.com',
  'tunnelbear.com',
  'hide.me',
  'hidemyass.com',
  'mullvad.net',
  'ivpn.net',
  'psiphon.ca',
  'getlantern.org',
  'ultrasurf.us',
  'torproject.org',
  'snowflake.torproject.org',
  'hola.org',
  'browsec.com',
  'zenmate.com',
  'urban-vpn.com',
  'setupvpn.com',
  'touchvpn.net',
  'croxyproxy.com',
  'proxysite.com',
  'kproxy.com',
  'hidester.com',
  '4everproxy.com',
  'blockaway.net',
  'plainproxies.com',
  'hideproxy.me',
  'vpnbook.com',
  'zerotier.com',
  'ngrok.com',
  'ngrok-free.app',
  'opera-api.com',
  'sec-tunnel.com',
  'urban-vpn.net',
  'veepn.com',
  'hotspotshield.com',
  'betternet.co',
  'zenmate.io',
  'x-vpn.io',
  'adguard-vpn.com',
  'brightvpn.com',
  'privadovpn.com',
  'atlasvpn.com',
  'purevpn.com',
  'ipvanish.com',
  'cyberghost.com',
  'tor.eff.org',
  'bridges.torproject.org',
];

// Hardened DoH bootstrap IPv4 & IPv6 sets (including unfiltered variants omitted in v1!)
export const DOH_IPV4_LIST: string[] = [
  '1.1.1.1', '1.0.0.1', '1.1.1.2', '1.0.0.2', // Cloudflare standard & malware-only
  '8.8.8.8', '8.8.4.4', // Google
  '9.9.9.9', '149.112.112.112', '9.9.9.10', '149.112.112.10', '9.9.9.11', '149.112.112.11', // Quad9 + unfiltered
  '94.140.14.14', '94.140.15.15', '94.140.14.140', '94.140.14.141', // AdGuard default + non-filtering
  '45.90.28.0/24', '45.90.30.0/24', // NextDNS
  '76.76.2.0/24', '76.76.10.0/24', // ControlD
  '185.228.168.9', '185.228.169.9', '185.228.168.10', '185.228.169.11', // CleanBrowsing security/adult-unfiltered
  '208.67.222.222', '208.67.220.220', // OpenDNS standard
  '194.242.2.2', '194.242.2.3', '194.242.2.4', '194.242.2.5', '194.242.2.9', // Mullvad DNS
  '185.222.222.222', '45.11.45.11', // DNS.SB
];

export const DOH_IPV6_LIST: string[] = [
  '2606:4700:4700::1111', '2606:4700:4700::1001', '2606:4700:4700::1112', '2606:4700:4700::1002', // Cloudflare
  '2001:4860:4860::8888', '2001:4860:4860::8844', // Google
  '2620:fe::fe', '2620:fe::9', '2620:fe::10', '2620:fe::11', // Quad9 + unfiltered
  '2a10:50c0::ad1:ff', '2a10:50c0::ad2:ff', '2a10:50c0::1:ff', '2a10:50c0::2:ff', // AdGuard + non-filtering
  '2a07:a8c0::/32', '2a07:a8c1::/32', // NextDNS
  '2606:1a40::/32', // ControlD
  '2a0d:2a00:1::', '2a0d:2a00:2::', // CleanBrowsing
  '2620:119:35::35', '2620:119:53::53', // OpenDNS
  '2a07:e340::2', '2a07:e340::3', // Mullvad
  '2a09::', '2a11::', // DNS.SB
];

// Tor Directory Authorities (includes BOTH dizum IPs and previously missing maatuska IPv6!)
export const TOR_AUTHORITIES_IPV4: { ip: string; name: string }[] = [
  { ip: '128.31.0.39', name: 'moria1' },
  { ip: '86.59.21.38', name: 'tor26' },
  { ip: '45.66.33.45', name: 'dizum (current)' },
  { ip: '194.109.206.212', name: 'dizum (historical)' },
  { ip: '66.111.2.131', name: 'Serge (bridge authority)' },
  { ip: '131.188.40.189', name: 'gabelmoo' },
  { ip: '193.23.244.244', name: 'dannenberg' },
  { ip: '171.25.193.9', name: 'maatuska' },
  { ip: '154.35.175.225', name: 'Faravahar' },
  { ip: '199.58.81.140', name: 'longclaw' },
  { ip: '204.13.164.118', name: 'bastet' },
];

export const TOR_AUTHORITIES_IPV6: { ip: string; name: string }[] = [
  { ip: '2001:858:2:2:aabb:0:563b:1526', name: 'tor26' },
  { ip: '2001:678:558:1000::244', name: 'dannenberg' },
  { ip: '2001:638:a000:4140::ffff:189', name: 'gabelmoo' },
  { ip: '2001:67c:289c::9', name: 'maatuska (added)' },
  { ip: '2a07:1c44:5800::4d', name: 'dizum (added)' },
  { ip: '2620:13:4000:6000::1000:118', name: 'bastet' },
];

// Upstream presets
export interface UpstreamPreset {
  id: string;
  name: string;
  primary: string;
  secondary: string;
  noteFr: string;
  noteEn: string;
}

export const UPSTREAM_PRESETS: UpstreamPreset[] = [
  {
    id: 'adguard',
    name: 'AdGuard DNS Family',
    primary: '94.140.14.15',
    secondary: '94.140.15.16',
    noteFr: 'Défaut · adulte, publicités, traqueurs + SafeSearch serveur',
    noteEn: 'Default · adult, ads, trackers + server-side SafeSearch',
  },
  {
    id: 'cleanbrowsing',
    name: 'CleanBrowsing Family',
    primary: '185.228.168.168',
    secondary: '185.228.169.168',
    noteFr: 'Très strict · bloque adulte, proxys/VPN et force SafeSearch',
    noteEn: 'Very strict · blocks adult, proxies/VPNs, and enforces SafeSearch',
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare for Families',
    primary: '1.1.1.3',
    secondary: '1.0.0.3',
    noteFr: 'Adulte + malware seulement, sans blocage publicitaire',
    noteEn: 'Adult + malware only, no ad blocking',
  },
  {
    id: 'opendns',
    name: 'OpenDNS FamilyShield',
    primary: '208.67.222.123',
    secondary: '208.67.220.123',
    noteFr: 'Blocage adulte préconfiguré sans compte',
    noteEn: 'Pre-configured adult filtering without account',
  },
];

// Official Google country/region domains (https://www.google.com/supported_domains)
const GOOGLE_SAFESEARCH_TLDS = [
  'ad', 'ae', 'com.af', 'com.ag', 'com.ai', 'al', 'am', 'co.ao', 'com.ar', 'as', 'at', 'com.au',
  'az', 'ba', 'com.bd', 'be', 'bf', 'bg', 'com.bh', 'bi', 'bj', 'com.bn', 'com.bo', 'com.br', 'bs',
  'bt', 'co.bw', 'by', 'com.bz', 'ca', 'cd', 'cf', 'cg', 'ch', 'ci', 'co.ck', 'cl', 'cm', 'com.co',
  'co.cr', 'com.cu', 'cv', 'com.cy', 'cz', 'de', 'dj', 'dk', 'dm', 'com.do', 'dz', 'com.ec', 'ee',
  'com.eg', 'es', 'com.et', 'fi', 'com.fj', 'fm', 'fr', 'ga', 'ge', 'gg', 'com.gh', 'com.gi', 'gl',
  'gm', 'gr', 'com.gt', 'gy', 'com.hk', 'hn', 'hr', 'ht', 'hu', 'co.id', 'ie', 'co.il', 'im',
  'co.in', 'iq', 'is', 'it', 'je', 'com.jm', 'jo', 'co.jp', 'co.ke', 'com.kh', 'ki', 'kg', 'co.kr',
  'com.kw', 'kz', 'la', 'com.lb', 'li', 'lk', 'co.ls', 'lt', 'lu', 'lv', 'com.ly', 'co.ma', 'md',
  'me', 'mg', 'mk', 'ml', 'com.mm', 'mn', 'ms', 'com.mt', 'mu', 'mv', 'mw', 'com.mx', 'com.my',
  'co.mz', 'com.na', 'com.ng', 'com.ni', 'ne', 'nl', 'no', 'com.np', 'nr', 'nu', 'co.nz', 'com.om',
  'com.pa', 'com.pe', 'com.pg', 'com.ph', 'com.pk', 'pl', 'pn', 'com.pr', 'ps', 'pt', 'com.py',
  'com.qa', 'ro', 'ru', 'rw', 'com.sa', 'com.sb', 'sc', 'se', 'com.sg', 'sh', 'si', 'sk', 'com.sl',
  'sn', 'so', 'sm', 'sr', 'st', 'com.sv', 'td', 'tg', 'co.th', 'com.tj', 'tl', 'tm', 'tn', 'to',
  'com.tr', 'tt', 'com.tw', 'co.tz', 'com.ua', 'co.ug', 'co.uk', 'com.uy', 'co.uz', 'com.vc',
  'co.ve', 'co.vi', 'com.vn', 'vu', 'ws', 'rs', 'co.za', 'co.zm', 'co.zw',
];

// Verified official DNS VIP SafeSearch entries ONLY (removed Yandex — no universal DNS VIP guarantee)
export const SAFESEARCH_ENTRIES: SafeSearchEntry[] = [
  {
    engine: 'Google',
    strictHost: 'forcesafesearch.google.com',
    sampleIpv4: '216.239.38.120',
    // Never include the google.com apex (or google.<tld>): dnsmasq address=/domain/
    // matches every subdomain, so the apex would hijack Gmail, Drive, Docs, etc.
    // Only www.google.* is redirected; apex google.com redirects to www/country by Google.
    domains: [
      'www.google.com',
      ...GOOGLE_SAFESEARCH_TLDS.map((tld) => `www.google.${tld}`),
    ],
  },
  {
    engine: 'YouTube',
    strictHost: 'restrict.youtube.com',
    sampleIpv4: '216.239.38.120',
    domains: [
      'www.youtube.com',
      'm.youtube.com',
      'youtube.com',
      'youtubei.googleapis.com',
      'youtube.googleapis.com',
      'www.youtube-nocookie.com',
    ],
  },
  {
    engine: 'Bing',
    strictHost: 'strict.bing.com',
    sampleIpv4: '204.79.197.220',
    domains: ['www.bing.com', 'bing.com', 'www2.bing.com', 'www3.bing.com', 'cn.bing.com'],
  },
  {
    engine: 'DuckDuckGo',
    strictHost: 'safe.duckduckgo.com',
    sampleIpv4: '52.142.124.215',
    domains: [
      'duckduckgo.com',
      'www.duckduckgo.com',
      'start.duckduckgo.com',
      'html.duckduckgo.com',
      'lite.duckduckgo.com',
    ],
  },
];

export const OS_PROFILES: Record<OsFamily, OsProfile> = {
  debian: {
    family: 'debian',
    name: 'Debian / Ubuntu / Mint',
    pkgMgr: 'apt',
    initramfs: 'initramfs-tools',
    initramfsRebuild: 'update-initramfs -u',
    initramfsPaths: [
      '/etc/initramfs-tools/hooks/blocker-adulte',
      '/etc/initramfs-tools/scripts/init-bottom/blocker-adulte',
    ],
    pkgHook: 'systemd path unit (blocker-policies.path)',
    nftPersistFile: '/etc/nftables.conf',
    purgeCommand: 'apt purge blocker-adulte',
    userdelCommand: 'deluser --system blocker-adulte',
    testedStatusFr: 'Vérifié sur matériel réel (Ubuntu 26.04)',
    testedStatusEn: 'Verified on real hardware (Ubuntu 26.04)',
    packages: [
      { role: 'dnsmasq', names: 'dnsmasq-base, dnsmasq' },
      { role: 'nftables', names: 'nftables' },
      { role: 'resolved', names: 'systemd-resolved' },
      { role: 'auditd', names: 'auditd' },
      { role: 'dig', names: 'bind9-dnsutils, dnsutils' },
      { role: 'chattr', names: 'e2fsprogs' },
    ],
  },
  rhel: {
    family: 'rhel',
    name: 'Fedora / RHEL / Rocky / Alma',
    pkgMgr: 'dnf / yum',
    initramfs: 'dracut',
    initramfsRebuild: 'dracut --force --regenerate-all',
    initramfsPaths: [
      '/usr/lib/dracut/modules.d/99blocker-adulte/module-setup.sh',
      '/usr/lib/dracut/modules.d/99blocker-adulte/blocker-adulte-prepivot.sh',
    ],
    pkgHook: 'systemd path unit (blocker-policies.path)',
    nftPersistFile: '/etc/sysconfig/nftables.conf',
    purgeCommand: 'dnf remove blocker-adulte',
    userdelCommand: 'userdel blocker-adulte 2>/dev/null || true; groupdel blocker-adulte 2>/dev/null || true',
    testedStatusFr: 'Scripts couverts par les tests sandbox (verify_all.mjs)',
    testedStatusEn: 'Scripts covered by sandbox tests (verify_all.mjs)',
    packages: [
      { role: 'dnsmasq', names: 'dnsmasq' },
      { role: 'nftables', names: 'nftables' },
      { role: 'resolved', names: 'systemd-resolved' },
      { role: 'auditd', names: 'audit' },
      { role: 'dig', names: 'bind-utils' },
      { role: 'chattr', names: 'e2fsprogs' },
    ],
  },
  atomic: {
    family: 'atomic',
    name: 'Silverblue 45 / Atomic (rpm-ostree)',
    pkgMgr: 'rpm-ostree',
    initramfs: 'dracut',
    initramfsRebuild: 'rpm-ostree initramfs --enable',
    initramfsPaths: [
      '/etc/dracut.conf.d/99-blocker-adulte.conf',
    ],
    pkgHook: 'systemd path unit + flatpak overrides (/var/usrlocal)',
    nftPersistFile: '/etc/sysconfig/nftables.conf',
    purgeCommand: 'sudo blocker-uninstall  # uses /usr/local/sbin',
    userdelCommand: 'userdel blocker-adulte 2>/dev/null || true; groupdel blocker-adulte 2>/dev/null || true',
    testedStatusFr: 'Scripts sandbox (dont layering rpm-ostree) · harnais VM expérimental : échec GRUB/démarrage connu du harnais, non bloquant',
    testedStatusEn: 'Sandbox scripts (incl. rpm-ostree layering) · experimental VM harness: known GRUB/boot failure of the harness, non-blocking',
    packages: [
      { role: 'dnsmasq', names: 'dnsmasq (rpm-ostree install)' },
      { role: 'nftables', names: 'nftables (pré-installé ou layered)' },
      { role: 'resolved', names: 'systemd-resolved (inclus)' },
      { role: 'auditd', names: 'audit (pré-installé)' },
      { role: 'dig', names: 'bind-utils (rpm-ostree install)' },
      { role: 'chattr', names: 'e2fsprogs (inclus)' },
    ],
  },
  arch: {
    family: 'arch',
    name: 'Arch / Manjaro',
    pkgMgr: 'pacman',
    initramfs: 'mkinitcpio',
    initramfsRebuild: 'mkinitcpio -P',
    initramfsPaths: [
      '/etc/initcpio/install/blocker-adulte',
      '/etc/initcpio/hooks/blocker-adulte',
    ],
    pkgHook: 'systemd path unit (blocker-policies.path)',
    nftPersistFile: '/etc/nftables.conf',
    purgeCommand: 'pacman -Rns blocker-adulte',
    userdelCommand: 'userdel blocker-adulte 2>/dev/null || true; groupdel blocker-adulte 2>/dev/null || true',
    testedStatusFr: 'Scripts couverts par les tests sandbox (verify_all.mjs)',
    testedStatusEn: 'Scripts covered by sandbox tests (verify_all.mjs)',
    packages: [
      { role: 'dnsmasq', names: 'dnsmasq' },
      { role: 'nftables', names: 'nftables' },
      { role: 'resolved', names: '(bundled in systemd)' },
      { role: 'auditd', names: 'audit' },
      { role: 'dig', names: 'bind, bind-tools' },
      { role: 'chattr', names: 'e2fsprogs' },
    ],
  },
  suse: {
    family: 'suse',
    name: 'openSUSE / SLES',
    pkgMgr: 'zypper',
    initramfs: 'dracut',
    initramfsRebuild: 'dracut --force --regenerate-all',
    initramfsPaths: [
      '/usr/lib/dracut/modules.d/99blocker-adulte/module-setup.sh',
      '/usr/lib/dracut/modules.d/99blocker-adulte/blocker-adulte-prepivot.sh',
    ],
    pkgHook: 'systemd path unit (blocker-policies.path)',
    nftPersistFile: '/etc/nftables.conf',
    purgeCommand: 'zypper remove blocker-adulte',
    userdelCommand: 'userdel blocker-adulte 2>/dev/null || true; groupdel blocker-adulte 2>/dev/null || true',
    testedStatusFr: 'Scripts couverts par les tests sandbox (verify_all.mjs)',
    testedStatusEn: 'Scripts covered by sandbox tests (verify_all.mjs)',
    packages: [
      { role: 'dnsmasq', names: 'dnsmasq' },
      { role: 'nftables', names: 'nftables' },
      { role: 'resolved', names: 'systemd-network' },
      { role: 'auditd', names: 'audit' },
      { role: 'dig', names: 'bind-utils' },
      { role: 'chattr', names: 'e2fsprogs' },
    ],
  },
  alpine: {
    family: 'alpine',
    name: 'Alpine Linux',
    pkgMgr: 'apk',
    initramfs: 'none',
    initramfsRebuild: 'true   # no initramfs generator',
    initramfsPaths: [],
    pkgHook: 'systemd path unit (blocker-policies.path)',
    nftPersistFile: '/etc/nftables.conf',
    purgeCommand: 'apk del blocker-adulte',
    userdelCommand: 'deluser --system blocker-adulte 2>/dev/null || deluser blocker-adulte 2>/dev/null || true; delgroup blocker-adulte 2>/dev/null || true',
    testedStatusFr: 'Scripts sandbox (verify_all.mjs) · harnais VM expérimental : échec démarrage/SSH de l’image cloud connu du harnais, non bloquant',
    testedStatusEn: 'Sandbox scripts (verify_all.mjs) · experimental VM harness: known cloud image boot/SSH failure of the harness, non-blocking',
    packages: [
      { role: 'dnsmasq', names: 'dnsmasq' },
      { role: 'nftables', names: 'nftables' },
      { role: 'resolved', names: '—' },
      { role: 'auditd', names: 'audit' },
      { role: 'dig', names: 'bind-tools' },
      { role: 'chattr', names: 'e2fsprogs' },
    ],
  },
};

export const PERMANENT_LIMITS = [
  {
    fr: 'un accès root + Live USB ou un autre OS contourne physiquement tout filtre local',
    en: 'root access + Live USB or another OS physically bypasses any local filter',
  },
  {
    fr: 'l’accès direct par adresse IP échappe à tout filtrage DNS',
    en: 'direct access by IP address escapes any DNS filtering',
  },
  {
    fr: 'un endpoint DoH privé sur une IP inconnue passerait',
    en: 'a private DoH endpoint on an unknown IP would get through',
  },
  {
    fr: 'un VPN ou proxy chiffré sur le port TCP 443 est indiscernable d’un HTTPS normal',
    en: 'an encrypted VPN or proxy on TCP port 443 is indistinguishable from normal HTTPS',
  },
  {
    fr: 'Tor via des bridges obfs4 / Snowflake saisis à la main contourne les autorités publiques',
    en: 'Tor via manually entered obfs4 / Snowflake bridges bypasses public authorities',
  },
  {
    fr: 'un autre appareil (téléphone, partage 4G) est hors de portée de la machine Linux',
    en: 'another device (phone, 4G hotspot) is out of reach of the Linux machine',
  },
];

export const PROTECTED_FILES = [
  '/etc/hosts',
  '/etc/nftables/blocker-adulte.nft',
  '/etc/nftables/blocker-adulte-boot.nft',
  '/etc/nftables/blocker-adulte-tunnels.nft',
  '/etc/dnsmasq.d/blocker-adulte.conf',
  '/etc/systemd/resolved.conf.d/blocker-adulte.conf',
  '/etc/NetworkManager/dispatcher.d/90-blocker-adulte',
  '/etc/firefox/policies/policies.json',
  '/etc/opt/chrome/policies/managed/blocker-adulte.json',
  '/etc/chromium/policies/managed/blocker-adulte.json',
  '/etc/chromium-browser/policies/managed/blocker-adulte.json',
  '/etc/opt/chromium/policies/managed/blocker-adulte.json',
  '/etc/brave/policies/managed/blocker-adulte.json',
  '/etc/opt/edge/policies/managed/blocker-adulte.json',
];

const DOMAIN_REGEX =
  /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*\.(xn--[a-zA-Z0-9-]{0,58}[a-zA-Z0-9]|[a-zA-Z]{2,63})$/;

export function sanitizeDomain(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
    .replace(/\.+$/, '')
    .replace(/^www\./, '');
}

export function isValidDomain(domain: string): boolean {
  const d = domain.trim();
  if (d.length > 253) return false;
  return DOMAIN_REGEX.test(d);
}

const IPV4_REGEX = /^([0-9]{1,3}\.){3}[0-9]{1,3}$/;

export function isValidIpAddress(addr: string): boolean {
  const trimmed = addr.trim();
  if (IPV4_REGEX.test(trimmed)) {
    return trimmed.split('.').every((part) => {
      if (part.length > 1 && part.startsWith('0')) return false;
      const n = Number(part);
      return Number.isInteger(n) && n >= 0 && n <= 255;
    });
  }
  if (!trimmed.includes(':') || /[^0-9a-fA-F:]/.test(trimmed) || /:::/.test(trimmed)) {
    return false;
  }
  const halves = trimmed.split('::');
  if (halves.length > 2) return false;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const validGroup = (g: string) => /^[0-9a-fA-F]{1,4}$/.test(g);
  if (!left.every(validGroup) || !right.every(validGroup)) return false;
  return halves.length === 2 ? left.length + right.length < 8 : left.length === 8;
}

export function isUnspecifiedIpAddress(addr: string): boolean {
  if (!isValidIpAddress(addr)) return false;
  const t = addr.trim();
  if (IPV4_REGEX.test(t)) return t === '0.0.0.0';
  return t.split(':').every((g) => g === '' || /^0+$/.test(g));
}

export function isLoopbackIpAddress(addr: string): boolean {
  if (!isValidIpAddress(addr)) return false;
  const t = addr.trim();
  if (IPV4_REGEX.test(t)) return t.startsWith('127.');
  const halves = t.split('::');
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const groups = halves.length === 2 ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return groups.length === 8 && groups.slice(0, 7).every((g) => /^0+$/.test(g)) && /^0*1$/.test(groups[7]);
}

export function isValidUpstreamIpAddress(addr: string): boolean {
  return isValidIpAddress(addr) && !isUnspecifiedIpAddress(addr) && !isLoopbackIpAddress(addr);
}

export function isValidHttpsUrl(url: string): boolean {
  if (/[\s\x00-\x1f\x7f]/.test(url)) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && Boolean(u.hostname);
  } catch {
    return false;
  }
}

export function domainMatchesRule(query: string, ruleDomain: string): boolean {
  const q = query.trim().toLowerCase();
  const r = ruleDomain.trim().toLowerCase();
  return q === r || q.endsWith(`.${r}`);
}

export function generateToken(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const array = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(array);
  } else {
    for (let i = 0; i < 6; i++) array[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars[array[i] % chars.length];
  }
  return out;
}

export async function sha256Hex(text: string): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('SHA-256 requires a secure context (HTTPS or localhost).');
  }
  const enc = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', enc);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// 4.5: partner passphrase hardening — slow salted PBKDF2-SHA256 (never plaintext).
export const PARTNER_MIN_PASSPHRASE_LENGTH = 12;
export const PARTNER_PBKDF2_ITERATIONS = 600000;
export const PARTNER_PBKDF2_MIN_ITERATIONS = 100000;
export const PARTNER_PBKDF2_MAX_ITERATIONS = 5000000;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

// Same normalization as the generated Bash scripts: trim leading/trailing whitespace.
export function normalizePartnerPassphrase(input: string): string {
  return input.trim();
}

export function isValidPartnerPasswordHash(stored: string): boolean {
  return /^pbkdf2-sha256:\d+:[0-9a-f]{32}:[0-9a-f]{64}$/.test(stored.trim());
}

async function derivePbkdf2Sha256(
  passphrase: string,
  salt: Uint8Array,
  iterations: number
): Promise<Uint8Array> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('PBKDF2-SHA256 requires a secure context (HTTPS or localhost).');
  }
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: new Uint8Array(salt), iterations, hash: 'SHA-256' },
    key,
    256
  );
  return new Uint8Array(bits);
}

export async function derivePartnerPasswordHash(
  passphrase: string,
  iterations = PARTNER_PBKDF2_ITERATIONS
): Promise<string> {
  const normalized = normalizePartnerPassphrase(passphrase);
  if (normalized.length < PARTNER_MIN_PASSPHRASE_LENGTH) {
    throw new Error(`Partner passphrase must be at least ${PARTNER_MIN_PASSPHRASE_LENGTH} characters.`);
  }
  if (normalized.length > 1024) {
    throw new Error('Partner passphrase is too long (max 1024 characters).');
  }
  if (
    !Number.isInteger(iterations) ||
    iterations < PARTNER_PBKDF2_MIN_ITERATIONS ||
    iterations > PARTNER_PBKDF2_MAX_ITERATIONS
  ) {
    throw new Error('Invalid PBKDF2 iteration count.');
  }
  if (typeof crypto === 'undefined' || !crypto.getRandomValues) {
    throw new Error('Secure random generator unavailable (HTTPS or localhost required).');
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const derived = await derivePbkdf2Sha256(normalized, salt, iterations);
  return `pbkdf2-sha256:${iterations}:${bytesToHex(salt)}:${bytesToHex(derived)}`;
}

export async function verifyPartnerPassphrase(
  passphrase: string,
  stored: string
): Promise<boolean> {
  const match = /^pbkdf2-sha256:(\d+):([0-9a-f]{32}):([0-9a-f]{64})$/.exec(stored.trim());
  if (!match) return false;
  const iterations = Number(match[1]);
  if (
    !Number.isInteger(iterations) ||
    iterations < PARTNER_PBKDF2_MIN_ITERATIONS ||
    iterations > PARTNER_PBKDF2_MAX_ITERATIONS
  ) {
    return false;
  }
  const normalized = normalizePartnerPassphrase(passphrase);
  if (normalized.length === 0 || normalized.length > 1024) return false;
  const derived = await derivePbkdf2Sha256(normalized, hexToBytes(match[2]), iterations);
  const actual = bytesToHex(derived);
  const expected = match[3];
  let diff = actual.length ^ expected.length;
  for (let i = 0; i < Math.min(actual.length, expected.length); i++) {
    diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

export function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
