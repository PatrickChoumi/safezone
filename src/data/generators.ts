import type { BlockerConfig, Lang } from '../types';
import {
  BASE_DOH_DOMAINS,
  BASE_VPN_PROXY_DOMAINS,
  BLOCKLIST_SOURCES,
  DOH_IPV4_LIST,
  DOH_IPV6_LIST,
  NO_SAFESEARCH_SEARCH_ENGINES,
  OS_PROFILES,
  PROTECTED_FILES,
  SAFESEARCH_ENTRIES,
  TOR_AUTHORITIES_IPV4,
  TOR_AUTHORITIES_IPV6,
} from './repoData';

export function buildBlockerConf(config: BlockerConfig): string {
  const sourceUrls = [
    ...BLOCKLIST_SOURCES.filter((s) => config.enabledSourceIds.includes(s.id)).map(
      (s) => `${s.format}|${s.url}`
    ),
    ...config.customListUrls.map((u) => `auto|${u}`),
  ];

  return [
    '# /etc/blocker-adulte/blocker.conf (SafeZone Hardened v2)',
    `BLOCKER_LANG="${config.lang}"`,
    `BLOCKER_PROFILE="${config.profile}"`,
    `BLOCKER_MKINITCPIO_HOOK="${config.mkinitcpioHook ? 'oui' : 'non'}"`,
    `BLOCKER_UPSTREAM_1="${config.upstream1.trim()}"`,
    `BLOCKER_UPSTREAM_2="${config.upstream2.trim()}"`,
    `BLOCKER_GUARD_INTERVAL="${config.guardInterval}"`,
    `BLOCKER_LOCK_HOSTS="${config.lockHosts}"`,
    `BLOCKER_SAFESEARCH="${config.safesearch ? 'oui' : 'non'}"`,
    `BLOCKER_BLOCK_NO_SAFESEARCH_ENGINES="${config.blockNoSafeSearchEngines ? 'oui' : 'non'}"`,
    `BLOCKER_BLOCK_TUNNELS="${config.blockTunnels ? 'oui' : 'non'}"`,
    `BLOCKER_BLOCK_TAILSCALE_PORT="${config.blockTailscalePort ? 'oui' : 'non'}"`,
    `BLOCKER_BLOCK_IPV6_DNS_STRICT="${config.blockIpv6DnsStrict ? 'oui' : 'non'}"`,
    `BLOCKER_BLOCK_ECH_SVCB="${config.blockEchAndSvcb ? 'oui' : 'non'}"`,
    `BLOCKER_DISABLE_DEVTOOLS="${config.disableDevTools ? 'oui' : 'non'}"`,
    `BLOCKER_COOLING_OFF_HOURS="${config.coolingOffHours}"`,
    `BLOCKER_PARTNER_SHA256="${config.partnerPasswordHash}"`,
    `BLOCKER_LIST_SOURCES="${sourceUrls.join('\n')}"`,
  ].join('\n');
}

export function buildUpstreamConf(config: BlockerConfig): string {
  const lines = [
    '# /var/lib/blocker-adulte/blocklists/01-upstream.conf',
    '# Generated from BLOCKER_UPSTREAM_1 / BLOCKER_UPSTREAM_2',
    '',
  ];
  if (config.upstream1.trim()) lines.push(`server=${config.upstream1.trim()}`);
  if (config.upstream2.trim()) lines.push(`server=${config.upstream2.trim()}`);
  return lines.join('\n');
}

export function buildDnsmasqConf(config: BlockerConfig): string {
  const lines = [
    '# /etc/dnsmasq.d/blocker-adulte.conf (Hardened)',
    'no-resolv',
    'no-poll',
    'no-hosts',
    'listen-address=127.0.0.1',
    'port=53',
    'bind-interfaces',
    'user=blocker-adulte',
    'group=blocker-adulte',
    'pid-file=/run/blocker-adulte/dnsmasq.pid',
    'conf-dir=/var/lib/blocker-adulte/blocklists,*.conf',
    'domain-needed',
    'bogus-priv',
    'stop-dns-rebind',
    'rebind-localhost-ok',
  ];
  if (config.blockEchAndSvcb) {
    lines.push('# Block SVCB (64) and HTTPS (65) records used for DoH auto-upgrade & ECH');
    lines.push('filter-rr=64');
    lines.push('filter-rr=65');
  } else {
    lines.push('filter-rr=65');
  }
  lines.push('log-facility=-', 'quiet-dhcp', 'cache-size=10000');
  return lines.join('\n');
}

export function buildResolvedDropIn(): string {
  return `# /etc/systemd/resolved.conf.d/blocker-adulte.conf (Hardened)
[Resolve]
DNS=127.0.0.1
Domains=~.
FallbackDNS=
DNSOverTLS=no
DNSSEC=allow-downgrade
DNSStubListener=yes
LLMNR=no
MulticastDNS=no
Cache=no`;
}

export function buildPersonalBlocklistConf(domains: string[], lang: Lang): string {
  const header =
    lang === 'en'
      ? [
          '# blocker-adulte — personal blocklist',
          '# Maintained by blocker-block. Never overwritten by list updates or self-heal.',
          '# Format: address=/domain/# blocks the domain AND all its subdomains.',
          '',
        ]
      : [
          '# blocker-adulte — liste de blocage personnelle',
          '# Tenue par blocker-block. Jamais écrasée par les mises à jour ou le self-heal.',
          '# Format : address=/domaine/# couvre le domaine ET tous ses sous-domaines.',
          '',
        ];
  const entries = [...domains].sort().map((d) => `address=/${d}/#`);
  return [...header, ...entries].join('\n');
}

export function buildBaseBlocklistConf(config: BlockerConfig): string {
  const lines = [
    '# /var/lib/blocker-adulte/blocklists/00-base.conf (Hardened)',
    '# Public DoH / DoT / ODoH resolvers',
    ...BASE_DOH_DOMAINS.map((d) => `address=/${d}/#`),
    '',
    '# Consumer VPNs, Tor, and web proxy gateways',
    ...BASE_VPN_PROXY_DOMAINS.map((d) => `address=/${d}/#`),
  ];

  if (config.blockNoSafeSearchEngines) {
    lines.push(
      '',
      '# Search engines without guaranteed universal DNS SafeSearch VIP',
      ...NO_SAFESEARCH_SEARCH_ENGINES.map((d) => `address=/${d}/#`)
    );
  }
  return lines.join('\n');
}

export function buildSafeSearchConf(enabled: boolean): string {
  if (!enabled) {
    return '# BLOCKER_SAFESEARCH="non"\n# 05-safesearch.conf is removed when SafeSearch is disabled.';
  }
  const lines = [
    '# /var/lib/blocker-adulte/blocklists/05-safesearch.conf',
    '# Verified official DNS VIP SafeSearch endpoints only.',
    '# Yandex & Brave Search are omitted (no universal DNS VIP guarantee);',
    '# use BLOCKER_BLOCK_NO_SAFESEARCH_ENGINES="oui" to block them cleanly.',
    '',
  ];
  for (const entry of SAFESEARCH_ENTRIES) {
    lines.push(`# --- ${entry.strictHost} (example IPv4: ${entry.sampleIpv4}) ---`);
    for (const domain of entry.domains) {
      lines.push(`address=/${domain}/${entry.sampleIpv4}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function buildNftablesMain(config: BlockerConfig): string {
  const ipv4Elements = DOH_IPV4_LIST.map((ip) => `            ${ip},`).join('\n').replace(/,$/, '');
  const ipv6Elements = DOH_IPV6_LIST.map((ip) => `            ${ip},`).join('\n').replace(/,$/, '');

  return `#!/usr/sbin/nft -f
# blocker-adulte — forced DNS enforcement (Hardened IPv4 + IPv6 symmetric)
# Installs to: /etc/nftables/blocker-adulte.nft

table ip blocker_adulte_nat
delete table ip blocker_adulte_nat
table ip blocker_adulte_nat {
    set reseaux_locaux {
        type ipv4_addr
        flags interval
        elements = {
            10.0.0.0/8,
            172.16.0.0/12,
            192.168.0.0/16,
            169.254.0.0/16,
            224.0.0.0/4
        }
    }

    chain output {
        type nat hook output priority dstnat; policy accept;
        meta skuid "blocker-adulte" return
        ip daddr 127.0.0.0/8 return
        meta l4proto { tcp, udp } th dport 53 redirect to :53 comment "DNS -> local resolver"
        ip daddr @reseaux_locaux return
        meta l4proto { tcp, udp } th dport { 1053, 5053, 5300, 5335, 5353, 5453, 8053, 15353 } redirect to :53 comment "Alt DNS -> local resolver"
    }

    chain prerouting {
        type nat hook prerouting priority dstnat; policy accept;
        ip daddr 127.0.0.0/8 return
        meta l4proto { tcp, udp } th dport 53 redirect to :53 comment "Forwarded DNS -> local resolver"
        ip daddr @reseaux_locaux return
        meta l4proto { tcp, udp } th dport { 1053, 5053, 5300, 5335, 5353, 5453, 8053, 15353 } redirect to :53 comment "Forwarded alt DNS -> local resolver"
    }
}

table ip6 blocker_adulte_nat
delete table ip6 blocker_adulte_nat
table ip6 blocker_adulte_nat {
    set reseaux_locaux_v6 {
        type ipv6_addr
        flags interval
        elements = {
            ::1,
            fc00::/7,
            fe80::/10,
            ff00::/8
        }
    }

    chain output {
        type nat hook output priority dstnat; policy accept;
        meta skuid "blocker-adulte" return
        ip6 daddr ::1 return
        ${
          config.blockIpv6DnsStrict
            ? 'meta l4proto { tcp, udp } th dport 53 drop comment "IPv6 plaintext DNS dropped -> force IPv4 local resolver"'
            : '# IPv6 strict drop disabled'
        }
        ip6 daddr @reseaux_locaux_v6 return
        meta l4proto { tcp, udp } th dport { 1053, 5053, 5300, 5335, 5353, 5453, 8053, 15353 } drop comment "IPv6 alt DNS dropped"
    }
}

table ip blocker_adulte_base_nat
delete table ip blocker_adulte_base_nat
table ip blocker_adulte_base_nat {
    chain output {
        type nat hook output priority dstnat; policy accept;
        meta skuid "blocker-adulte" return
        ip daddr 127.0.0.0/8 return
        meta l4proto { tcp, udp } th dport 53 redirect to :53
    }
}

table inet blocker_adulte_base
delete table inet blocker_adulte_base
table inet blocker_adulte_base {
    chain output {
        type filter hook output priority filter; policy accept;
        meta skuid "blocker-adulte" accept
        ip daddr 127.0.0.0/8 accept
        ip6 daddr ::1 accept
        tcp dport 853 reject with tcp reset
        udp dport { 853, 784, 8853 } drop
    }
}

table inet blocker_adulte
delete table inet blocker_adulte
table inet blocker_adulte {
    set doh_ipv4 {
        type ipv4_addr
        flags interval
        elements = {
${ipv4Elements}
        }
    }

    set doh_ipv6 {
        type ipv6_addr
        flags interval
        elements = {
${ipv6Elements}
        }
    }

    chain output {
        type filter hook output priority filter; policy accept;
        meta skuid "blocker-adulte" accept
        ip daddr 127.0.0.0/8 accept
        ip6 daddr ::1 accept

        # DoT & DoQ (IPv4 + IPv6 via inet family)
        tcp dport 853 reject with tcp reset comment "DoT blocked"
        udp dport { 853, 784, 8853 } drop comment "DoQ blocked"

        # Known public DoH endpoints (including unfiltered variants)
        tcp dport 443 ip daddr @doh_ipv4 reject with tcp reset comment "DoH v4 blocked"
        tcp dport 443 ip6 daddr @doh_ipv6 reject with tcp reset comment "DoH v6 blocked"
        udp dport 443 ip daddr @doh_ipv4 drop comment "DoH/QUIC v4 blocked"
        udp dport 443 ip6 daddr @doh_ipv6 drop comment "DoH/QUIC v6 blocked"
    }

    chain forward {
        type filter hook forward priority filter; policy accept;
        tcp dport 853 reject with tcp reset
        udp dport { 853, 784, 8853 } drop
        meta l4proto { tcp, udp } th dport 53 ip6 daddr != ::1 drop comment "Forwarded IPv6 DNS dropped"
        tcp dport 443 ip daddr @doh_ipv4 reject with tcp reset
        tcp dport 443 ip6 daddr @doh_ipv6 reject with tcp reset
        udp dport 443 ip daddr @doh_ipv4 drop
        udp dport 443 ip6 daddr @doh_ipv6 drop
    }
}`;
}

export function buildNftablesTunnels(config: BlockerConfig): string {
  const torV4 = TOR_AUTHORITIES_IPV4.map((t) => `            ${t.ip},  # ${t.name}`).join('\n').replace(/,(\s+#)/, '$1');
  const torV6 = TOR_AUTHORITIES_IPV6.map((t) => `            ${t.ip},  # ${t.name}`).join('\n').replace(/,(\s+#)/, '$1');
  const tailscaleRule = config.blockTailscalePort
    ? '        udp dport 41641 drop comment "Tailscale / WireGuard mesh default port"\n'
    : '';

  return `#!/usr/sbin/nft -f
# blocker-adulte — Tor, VPN & proxy tunnel blocking (Hardened IPv4 + IPv6)
# Installs to: /etc/nftables/blocker-adulte-tunnels.nft
# Loaded when BLOCKER_BLOCK_TUNNELS="oui"

table inet blocker_adulte_tunnels
delete table inet blocker_adulte_tunnels
table inet blocker_adulte_tunnels {
    set tor_autorites_v4 {
        type ipv4_addr
        elements = {
${torV4}
        }
    }

    set tor_autorites_v6 {
        type ipv6_addr
        elements = {
${torV6}
        }
    }

    chain output {
        type filter hook output priority filter; policy accept;
        meta skuid "blocker-adulte" accept
        ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16, 127.0.0.0/8 } accept
        ip6 daddr { ::1, fc00::/7, fe80::/10 } accept

        # Tor directory authorities (IPv4 + IPv6, includes both dizum IPs & maatuska v6)
        ip daddr @tor_autorites_v4 reject with tcp reset comment "Tor directory authority v4"
        ip6 daddr @tor_autorites_v6 reject with tcp reset comment "Tor directory authority v6"
        tcp dport { 9001, 9030, 9050, 9051, 9150, 9151 } reject with tcp reset comment "Tor relay/SOCKS ports"

        # Default VPN protocols
        udp dport 51820 drop comment "WireGuard default"
${tailscaleRule}        udp dport 1194 drop comment "OpenVPN UDP"
        tcp dport 1194 reject with tcp reset comment "OpenVPN TCP"
        udp dport { 500, 4500 } drop comment "IPsec IKE / NAT-T"
        meta l4proto { esp, ah } drop comment "IPsec ESP / AH"
        udp dport 1701 drop comment "L2TP"
        tcp dport 1723 reject with tcp reset comment "PPTP"
        meta l4proto gre drop comment "GRE"

        # Public SOCKS / HTTP proxy ports
        tcp dport { 1080, 3128, 8080, 8118, 9040 } reject with tcp reset comment "SOCKS / HTTP proxy"
    }

    chain forward {
        type filter hook forward priority filter; policy accept;
        ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16 } accept
        ip6 daddr { ::1, fc00::/7, fe80::/10 } accept

        ip daddr @tor_autorites_v4 reject with tcp reset
        ip6 daddr @tor_autorites_v6 reject with tcp reset
        udp dport { 51820, 1194, 500, 4500, 1701 } drop
${tailscaleRule}        tcp dport { 1194, 1723, 9001, 9030, 9050, 9150, 1080, 3128, 8080, 8118, 9040 } reject with tcp reset
        meta l4proto { esp, ah, gre } drop
    }
}`;
}

export function buildFirefoxPolicy(config: BlockerConfig): string {
  const prefs: Record<string, { Value: boolean | number; Status: 'locked' }> = {
    'network.trr.mode': { Value: 5, Status: 'locked' },
    'network.dns.disablePrefetch': { Value: true, Status: 'locked' },
    'media.peerconnection.enabled': { Value: false, Status: 'locked' },
  };
  if (config.blockEchAndSvcb) {
    prefs['network.dns.echconfig.enabled'] = { Value: false, Status: 'locked' };
    prefs['network.dns.use_https_rr_as_altsvc'] = { Value: false, Status: 'locked' };
  }

  const obj = {
    policies: {
      DNSOverHTTPS: { Enabled: false, Locked: true, ExcludedDomains: [] },
      DisablePrivateBrowsing: true,
      BlockAboutConfig: true,
      BlockAboutProfiles: config.blockGuestAndProfiles,
      BlockAboutAddons: true,
      DisableFirefoxAccounts: config.blockGuestAndProfiles,
      DisableDeveloperTools: config.disableDevTools,
      CaptivePortal: false,
      NetworkPrediction: false,
      Preferences: prefs,
      Proxy: { Mode: 'system', Locked: true },
      UserMessaging: { ExtensionRecommendations: false },
      InstallAddonsPermission: { Allow: [], Default: false },
      ExtensionSettings: {
        '*': {
          installation_mode: 'blocked',
          blocked_install_message:
            'Extensions blocked by blocker-adulte to prevent VPN/proxy bypass.',
        },
      },
    },
  };
  return JSON.stringify(obj, null, 2);
}

export function buildChromiumFamilyPolicy(
  config: BlockerConfig,
  vendor: 'chrome' | 'chromium' | 'brave' | 'edge'
): string {
  const scheme = vendor === 'brave' ? 'brave' : vendor === 'edge' ? 'edge' : 'chrome';
  const blocklist = [
    'chrome://flags',
    'chrome://settings/security',
    'chrome://net-internals',
    'chrome://net-export',
    'chrome://inspect',
    'chrome://serviceworker-internals',
  ];
  if (scheme !== 'chrome') {
    blocklist.push(
      `${scheme}://flags`,
      `${scheme}://settings/security`,
      `${scheme}://net-internals`,
      `${scheme}://net-export`,
      `${scheme}://inspect`
    );
  }

  const obj: Record<string, unknown> = {
    DnsOverHttpsMode: 'off',
    DnsOverHttpsTemplates: '',
    BuiltInDnsClientEnabled: false,
    QuicAllowed: false,
    IncognitoModeAvailability: 1,
    SafeSitesFilterBehavior: 1,
    ForceGoogleSafeSearch: true,
    ForceYouTubeRestrict: 2,
    ProxySettings: { ProxyMode: 'system' },
    URLBlocklist: blocklist,
    URLAllowlist: [],
    BackgroundModeEnabled: false,
    BlockExternalExtensions: true,
    ExtensionSettings: {
      '*': {
        installation_mode: 'allowed',
        blocked_permissions: ['proxy', 'vpnProvider', 'socket'],
        blocked_install_message:
          'VPN/proxy extensions are blocked by blocker-adulte to prevent DNS bypass.',
      },
    },
  };

  if (config.blockEchAndSvcb) {
    obj.EncryptedClientHelloEnabled = false;
  }
  if (config.blockGuestAndProfiles) {
    obj.BrowserGuestModeEnabled = false;
    obj.BrowserAddPersonEnabled = false;
  }
  if (config.disableDevTools) {
    obj.DeveloperToolsAvailability = 2;
  }
  if (vendor === 'chrome') {
    obj.ChromeVariations = 1;
  }
  if (vendor === 'brave') {
    obj.TorDisabled = true;
    obj.BraveVPNDisabled = 1;
    obj.BraveRewardsDisabled = true;
    obj.BraveWalletDisabled = true;
  }
  return JSON.stringify(obj, null, 2);
}

export function buildAuditdRules(): string {
  return `# /etc/audit/rules.d/blocker-adulte.rules (Hardened)
-w /etc/hosts -p wa -k blocker-adulte
-w /etc/resolv.conf -p wa -k blocker-adulte
-w /etc/nsswitch.conf -p wa -k blocker-adulte
-w /etc/systemd/resolved.conf -p wa -k blocker-adulte
-w /etc/systemd/resolved.conf.d/blocker-adulte.conf -p wa -k blocker-adulte
-w /etc/dnsmasq.d/blocker-adulte.conf -p wa -k blocker-adulte
-w /etc/nftables.conf -p wa -k blocker-adulte-nftables
-w /etc/nftables/blocker-adulte.nft -p wa -k blocker-adulte-nftables
-w /etc/nftables/blocker-adulte-tunnels.nft -p wa -k blocker-adulte-nftables
-w /etc/firefox/policies -p wa -k blocker-adulte-policies
-w /etc/opt/chrome/policies/managed -p wa -k blocker-adulte-policies
-w /etc/chromium/policies/managed -p wa -k blocker-adulte-policies
-w /etc/opt/chromium/policies/managed -p wa -k blocker-adulte-policies
-w /etc/brave/policies/managed -p wa -k blocker-adulte-policies
-w /etc/opt/edge/policies/managed -p wa -k blocker-adulte-policies
-w /usr/lib/blocker-adulte -p wa -k blocker-adulte-bin
-w /usr/sbin/blocker-uninstall -p wa -k blocker-adulte-bin
-w /var/lib/blocker-adulte/unlock-request -p wa -k blocker-adulte-uninstall
-w /etc/NetworkManager/dispatcher.d/90-blocker-adulte -p wa -k blocker-adulte`;
}

export function buildManualUninstallProcedure(config: BlockerConfig, lang: Lang): string {
  const profile = OS_PROFILES[config.osFamily];
  const isEn = lang === 'en';
  const files = PROTECTED_FILES.join(' \\\n        ');

  return [
    isEn
      ? `# Equivalent manual uninstall procedure (${profile.name})`
      : `# Procédure manuelle équivalente (${profile.name})`,
    config.coolingOffHours > 0
      ? isEn
        ? `# Note: configured cooling-off delay is ${config.coolingOffHours}h via blocker-uninstall.`
        : `# Note : le délai de réflexion configuré est de ${config.coolingOffHours} h via blocker-uninstall.`
      : '',
    '',
    isEn
      ? '# Phase 1 — stop watchdogs and timers (guard first)'
      : '# Phase 1 — watchdogs et timers (garde en premier)',
    '  sudo mkdir -p /run/blocker-adulte',
    '  echo manuel | sudo tee /run/blocker-adulte/uninstall-in-progress',
    '  sudo systemctl disable --now blocker-guard.service',
    '  sudo systemctl disable --now blocker-resolver.service',
    '  sudo systemctl disable --now blocker-selfheal.timer blocker-list-update.timer',
    '',
    isEn ? '# Phase 2 — lift immutability' : '# Phase 2 — lever l’immuabilité',
    `  sudo chattr -i ${files}`,
    '',
    isEn ? '# Phase 3 — package and browser policies' : '# Phase 3 — paquet et policies navigateur',
    `  sudo ${profile.purgeCommand}`,
    '  sudo rm -f /etc/firefox/policies/policies.json \\',
    '      /etc/opt/chrome/policies/managed/blocker-adulte.json \\',
    '      /etc/chromium/policies/managed/blocker-adulte.json \\',
    '      /etc/opt/chromium/policies/managed/blocker-adulte.json \\',
    '      /etc/brave/policies/managed/blocker-adulte.json \\',
    '      /etc/opt/edge/policies/managed/blocker-adulte.json',
    '  sudo rm -f /etc/systemd/system/*.target.wants/blocker-*',
    '',
    isEn ? '# Phase 4 — initramfs, nftables, auditd, system user' : '# Phase 4 — initramfs, nftables, auditd, utilisateur système',
    `  sudo ${profile.initramfsRebuild}`,
    `  sudo sed -i '/blocker-adulte/d' ${profile.nftPersistFile}`,
    '  sudo nft delete table ip blocker_adulte_nat',
    '  sudo nft delete table ip6 blocker_adulte_nat',
    '  sudo nft delete table inet blocker_adulte',
    '  sudo nft delete table inet blocker_adulte_tunnels',
    '  sudo nft delete table ip blocker_adulte_base_nat',
    '  sudo nft delete table inet blocker_adulte_base',
    '  sudo rm -f /etc/audit/rules.d/blocker-adulte.rules && sudo augenrules --load',
    '  sudo rm -rf /var/lib/blocker-adulte /run/blocker-adulte',
    `  sudo ${profile.userdelCommand}`,
    '  sudo systemctl daemon-reload && sudo systemctl restart systemd-resolved',
  ]
    .filter(Boolean)
    .join('\n');
}

export function getPolicyTemplates(config: BlockerConfig) {
  return [
    {
      id: 'firefox',
      title: 'Firefox policy',
      path: '/etc/firefox/policies/policies.json',
      category: 'Browser policy',
      content: buildFirefoxPolicy(config),
    },
    {
      id: 'chrome',
      title: 'Google Chrome policy',
      path: '/etc/opt/chrome/policies/managed/blocker-adulte.json',
      category: 'Browser policy',
      content: buildChromiumFamilyPolicy(config, 'chrome'),
    },
    {
      id: 'chromium',
      title: 'Chromium policy',
      path: '/etc/chromium/policies/managed/blocker-adulte.json',
      category: 'Browser policy',
      content: buildChromiumFamilyPolicy(config, 'chromium'),
    },
    {
      id: 'brave',
      title: 'Brave policy',
      path: '/etc/brave/policies/managed/blocker-adulte.json',
      category: 'Browser policy',
      content: buildChromiumFamilyPolicy(config, 'brave'),
    },
    {
      id: 'edge',
      title: 'Microsoft Edge policy',
      path: '/etc/opt/edge/policies/managed/blocker-adulte.json',
      category: 'Browser policy',
      content: buildChromiumFamilyPolicy(config, 'edge'),
    },
    {
      id: 'nftables-main',
      title: 'nftables DNS & DoH/DoT (v4+v6)',
      path: '/etc/nftables/blocker-adulte.nft',
      category: 'Firewall ruleset',
      content: buildNftablesMain(config),
    },
    {
      id: 'nftables-tunnels',
      title: 'nftables Tor & VPN (v4+v6)',
      path: '/etc/nftables/blocker-adulte-tunnels.nft',
      category: 'Firewall ruleset',
      content: buildNftablesTunnels(config),
    },
    {
      id: 'dnsmasq',
      title: 'dnsmasq resolver config',
      path: '/etc/dnsmasq.d/blocker-adulte.conf',
      category: 'DNS resolver',
      content: buildDnsmasqConf(config),
    },
    {
      id: 'resolved',
      title: 'systemd-resolved drop-in',
      path: '/etc/systemd/resolved.conf.d/blocker-adulte.conf',
      category: 'DNS resolver',
      content: buildResolvedDropIn(),
    },
    {
      id: 'auditd',
      title: 'auditd watch rules',
      path: '/etc/audit/rules.d/blocker-adulte.rules',
      category: 'Audit logging',
      content: buildAuditdRules(),
    },
  ];
}
