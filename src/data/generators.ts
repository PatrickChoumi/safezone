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

function escapeBashDoubleQuoted(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$').replace(/`/g, '\\`');
}

// Virtual interfaces used by containers and VMs. Forwarded DNS arriving from
// these interfaces is redirected in PREROUTING to the local resolver (4.7):
// Docker (docker0 / docker_gwbridge / user bridges br-*), libvirt/LXC/LXD/Incus
// (virbr*, vnet*, lxc*, lxdbr*, incusbr*), Podman/CNI/K8s (podman*, cni*,
// flannel*, cali*), systemd-nspawn (ve-*) and VirtualBox/VMware (vboxnet*, vmnet*).
// veth*/tap* cover setups where bridge netfilter is not active.
export const VIRTUAL_INTERFACE_PATTERNS = [
  'veth*',
  'vnet*',
  'tap*',
  'docker*',
  'br-*',
  'virbr*',
  'lxc*',
  'lxdbr*',
  'incusbr*',
  'podman*',
  'cni*',
  'flannel*',
  'cali*',
  've-*',
  'vboxnet*',
  'vmnet*',
];

// Docker bridges have no host DNS listener on their gateway address, so
// dnsmasq binds to them dynamically (bind-dynamic picks up bridges created
// after boot). libvirt/LXD/Incus/Podman already run their own DNS forwarder
// on the bridge address; those forward upstream through the host output
// redirect, which already points at this resolver.
export const DNSMASQ_VIRTUAL_INTERFACES = ['docker*', 'br-*'];

export function buildBlockerConf(config: BlockerConfig): string {
  const sourceUrls = [
    ...BLOCKLIST_SOURCES.filter((s) => config.enabledSourceIds.includes(s.id)).map(
      (s) => `${s.format}|${s.url}`
    ),
    ...config.customListUrls
      .map((u) => u.replace(/[\r\n\t]+/g, '').trim())
      .filter((u) => u.startsWith('https://'))
      .map((u) => `auto|${u}`),
  ];
  const enabledBrowsers = (['firefox', 'chrome', 'chromium', 'brave', 'edge'] as const).filter(
    (b) => config.browsers[b]
  );

  return [
    '# /etc/blocker-adulte/blocker.conf (SafeZone Hardened v3)',
    `BLOCKER_LANG="${escapeBashDoubleQuoted(config.lang)}"`,
    `BLOCKER_PROFILE="${escapeBashDoubleQuoted(config.profile)}"`,
    `BLOCKER_ATOMIC_OS="${config.osFamily === 'atomic' ? 'oui' : 'non'}"`,
    `BLOCKER_MKINITCPIO_HOOK="${config.mkinitcpioHook ? 'oui' : 'non'}"`,
    `BLOCKER_BROWSERS="${enabledBrowsers.join(',')}"`,
    `BLOCKER_UPSTREAM_1="${escapeBashDoubleQuoted(config.upstream1.trim())}"`,
    `BLOCKER_UPSTREAM_2="${escapeBashDoubleQuoted(config.upstream2.trim())}"`,
    `BLOCKER_GUARD_INTERVAL="${config.guardInterval}"`,
    `BLOCKER_LOCK_HOSTS="${escapeBashDoubleQuoted(config.lockHosts)}"`,
    `BLOCKER_SAFESEARCH="${config.safesearch ? 'oui' : 'non'}"`,
    `BLOCKER_BLOCK_NO_SAFESEARCH_ENGINES="${config.blockNoSafeSearchEngines ? 'oui' : 'non'}"`,
    `BLOCKER_BLOCK_TUNNELS="${config.blockTunnels ? 'oui' : 'non'}"`,
    `BLOCKER_BLOCK_WEBRTC="${config.blockWebRtc ? 'oui' : 'non'}"`,
    `BLOCKER_BLOCK_PROXY_PORTS="${config.blockPublicProxyPorts ? 'oui' : 'non'}"`,
    `BLOCKER_BLOCK_GRE_ESP="${config.blockGreEsp ? 'oui' : 'non'}"`,
    `BLOCKER_BLOCK_TAILSCALE_PORT="${config.blockTailscalePort ? 'oui' : 'non'}"`,
    `BLOCKER_BLOCK_IPV6_DNS_STRICT="${config.blockIpv6DnsStrict ? 'oui' : 'non'}"`,
    `BLOCKER_BLOCK_ECH_SVCB="${config.blockEchAndSvcb ? 'oui' : 'non'}"`,
    `BLOCKER_BLOCK_QUIC_GLOBAL="${config.blockQuicGlobal ? 'oui' : 'non'}"`,
    `BLOCKER_DISABLE_DEVTOOLS="${config.disableDevTools ? 'oui' : 'non'}"`,
    `BLOCKER_COOLING_OFF_HOURS="${config.coolingOffHours}"`,
    `BLOCKER_UNINSTALL_PHASE_GAP_MIN="${config.uninstallPhaseGapMin}"`,
    `BLOCKER_PARTNER_HASH="${escapeBashDoubleQuoted(config.partnerPasswordHash)}"`,
    `BLOCKER_ALERT_WEBHOOK_URL="${escapeBashDoubleQuoted((config.alertWebhookUrl || '').trim())}"`,
    `BLOCKER_LIST_SOURCES="${escapeBashDoubleQuoted(sourceUrls.join('\n'))}"`,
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
    // bind-dynamic + trailing-wildcard interface= lets dnsmasq serve Docker
    // bridges created after startup (docker0, br-* user networks).
    'bind-dynamic',
    ...DNSMASQ_VIRTUAL_INTERFACES.map((iface) => `interface=${iface}`),
    'user=blocker-adulte',
    'group=blocker-adulte',
    'pid-file=/run/dnsmasq-blocker-adulte.pid',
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
DNSSEC=no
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
          '# Maintained by blocker-edit. Never overwritten by list updates or self-heal.',
          '# Format: address=/domain/# blocks the domain AND all its subdomains.',
          '',
        ]
      : [
          '# blocker-adulte — liste de blocage personnelle',
          '# Tenue par blocker-edit. Jamais écrasée par les mises à jour ou le self-heal.',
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
  const ipv4Elements = DOH_IPV4_LIST.map((ip, i) => `            ${ip}${i < DOH_IPV4_LIST.length - 1 ? ',' : ''}`).join('\n');
  const ipv6Elements = DOH_IPV6_LIST.map((ip, i) => `            ${ip}${i < DOH_IPV6_LIST.length - 1 ? ',' : ''}`).join('\n');

  return `#!/usr/sbin/nft -f
# blocker-adulte — forced DNS enforcement (Hardened v3 IPv4 + IPv6 symmetric)
# Installs to: /etc/nftables/blocker-adulte.nft
# Note: all drop/reject rules live in filter chains (never in nat hooks).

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
        # Only forwarded traffic from container/VM virtual interfaces is hijacked.
        ${VIRTUAL_INTERFACE_PATTERNS.map((pattern) => `iifname != "${pattern}"`).join(' ')} return
        ip daddr 127.0.0.0/8 return
        meta l4proto { tcp, udp } th dport 53 redirect to :53 comment "Forwarded virtual-interface DNS -> local resolver"
        meta l4proto { tcp, udp } th dport { 1053, 5053, 5300, 5335, 5353, 5453, 8053, 15353 } redirect to :53 comment "Forwarded virtual-interface alt DNS -> local resolver"
    }
}

# Remove skuid-free initramfs early-boot table once systemd loads main ruleset
table inet blocker_adulte_boot
delete table inet blocker_adulte_boot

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

        # IPv6 plaintext & alternate DNS dropped in filter hook (forces IPv4 127.0.0.1:53)
        ${
          config.blockIpv6DnsStrict
            ? 'ip6 daddr != ::1 meta l4proto { tcp, udp } th dport 53 drop comment "IPv6 plaintext DNS dropped"'
            : '# IPv6 strict drop disabled'
        }
        ${
          config.blockIpv6DnsStrict
            ? 'ip6 daddr != @reseaux_locaux_v6 meta l4proto { tcp, udp } th dport { 1053, 5053, 5300, 5335, 5353, 5453, 8053, 15353 } drop comment "IPv6 alt DNS dropped"'
            : '# IPv6 alt DNS drop disabled'
        }

        # DoT & DoQ (IPv4 + IPv6 via inet family)
        tcp dport 853 reject with tcp reset comment "DoT blocked"
        udp dport { 853, 784, 8853 } drop comment "DoQ blocked"

        # Known public DoH endpoints (including unfiltered variants)
        tcp dport 443 ip daddr @doh_ipv4 reject with tcp reset comment "DoH v4 blocked"
        tcp dport 443 ip6 daddr @doh_ipv6 reject with tcp reset comment "DoH v6 blocked"
        udp dport 443 ip daddr @doh_ipv4 drop comment "DoH/QUIC v4 blocked"
        udp dport 443 ip6 daddr @doh_ipv6 drop comment "DoH/QUIC v6 blocked"
        ${
          config.blockQuicGlobal
            ? 'udp dport 443 drop comment "Global QUIC/HTTP3 blocked -> force TCP/443"'
            : '# Global QUIC blocking disabled'
        }
    }

    chain forward {
        type filter hook forward priority filter; policy accept;
        tcp dport 853 reject with tcp reset
        udp dport { 853, 784, 8853 } drop
        ${
          config.blockIpv6DnsStrict
            ? 'ip6 daddr != ::1 meta l4proto { tcp, udp } th dport 53 drop comment "Forwarded IPv6 DNS dropped"'
            : '# Forwarded IPv6 DNS drop disabled'
        }
        tcp dport 443 ip daddr @doh_ipv4 reject with tcp reset
        tcp dport 443 ip6 daddr @doh_ipv6 reject with tcp reset
        udp dport 443 ip daddr @doh_ipv4 drop
        udp dport 443 ip6 daddr @doh_ipv6 drop
        ${
          config.blockQuicGlobal
            ? 'udp dport 443 drop comment "Forwarded global QUIC/HTTP3 blocked"'
            : '# Forwarded global QUIC blocking disabled'
        }
    }
}`;
}

export function buildNftablesBoot(config: BlockerConfig): string {
  // Early-boot ruleset loaded inside initramfs/dracut/mkinitcpio BEFORE /etc/passwd is mounted.
  // Contains ZERO meta skuid matches so nft -f always succeeds prior to pivot_root.
  const ipv4Elements = DOH_IPV4_LIST.map((ip, i) => `            ${ip}${i < DOH_IPV4_LIST.length - 1 ? ',' : ''}`).join('\n');
  const ipv6Elements = DOH_IPV6_LIST.map((ip, i) => `            ${ip}${i < DOH_IPV6_LIST.length - 1 ? ',' : ''}`).join('\n');
  return `#!/usr/sbin/nft -f
# blocker-adulte — early-boot initramfs guard (skuid-free; replaced by blocker-adulte.nft at systemd boot)
# Installs to: /etc/nftables/blocker-adulte-boot.nft

table inet blocker_adulte_boot
delete table inet blocker_adulte_boot
table inet blocker_adulte_boot {
    set doh_ipv4_boot {
        type ipv4_addr
        flags interval
        elements = {
${ipv4Elements}
        }
    }

    set doh_ipv6_boot {
        type ipv6_addr
        flags interval
        elements = {
${ipv6Elements}
        }
    }

    chain output {
        type filter hook output priority filter; policy accept;
        ip daddr 127.0.0.0/8 accept
        ip6 daddr ::1 accept
        tcp dport 853 reject with tcp reset
        udp dport { 853, 784, 8853 } drop
        tcp dport 443 ip daddr @doh_ipv4_boot reject with tcp reset
        tcp dport 443 ip6 daddr @doh_ipv6_boot reject with tcp reset
        udp dport 443 ip daddr @doh_ipv4_boot drop
        udp dport 443 ip6 daddr @doh_ipv6_boot drop
        ${config.blockIpv6DnsStrict ? 'ip6 daddr != ::1 meta l4proto { tcp, udp } th dport 53 drop' : '# IPv6 strict drop disabled'}
    }
}`;
}

export function buildNftablesTunnels(config: BlockerConfig): string {
  const torV4 = TOR_AUTHORITIES_IPV4.map(
    (t, i) => `            ${t.ip}${i < TOR_AUTHORITIES_IPV4.length - 1 ? ',' : ''}  # ${t.name}`
  ).join('\n');
  const torV6 = TOR_AUTHORITIES_IPV6.map(
    (t, i) => `            ${t.ip}${i < TOR_AUTHORITIES_IPV6.length - 1 ? ',' : ''}  # ${t.name}`
  ).join('\n');
  const tailscaleRule = config.blockTailscalePort
    ? '        udp dport 41641 drop comment "Tailscale / WireGuard mesh default port"\n'
    : '';
  // 4.9: public proxy ports 3128/8080 and GRE/AH/ESP/IPsec can be allowed explicitly.
  const proxyOutputRule = config.blockPublicProxyPorts
    ? '        tcp dport { 1080, 3128, 8080, 8118, 9040 } reject with tcp reset comment "SOCKS / HTTP proxy"'
    : '        tcp dport { 1080, 8118, 9040 } reject with tcp reset comment "SOCKS / HTTP proxy (3128/8080 allowed)"';
  const proxyForwardRule = config.blockPublicProxyPorts
    ? '        tcp dport { 1194, 1723, 9001, 9030, 9050, 9150, 1080, 3128, 8080, 8118, 9040 } reject with tcp reset'
    : '        tcp dport { 1194, 1723, 9001, 9030, 9050, 9150, 1080, 8118, 9040 } reject with tcp reset';
  const greEspOutputRules = config.blockGreEsp
    ? `        udp dport { 500, 4500 } drop comment "IPsec IKE / NAT-T"
        meta l4proto { esp, ah } drop comment "IPsec ESP / AH"
        meta l4proto gre drop comment "GRE"
`
    : `        # GRE/AH/ESP and IPsec IKE (UDP 500/4500) explicitly allowed by configuration
`;
  const greEspForwardUdp = config.blockGreEsp
    ? '        udp dport { 51820, 1194, 500, 4500, 1701 } drop\n'
    : '        udp dport { 51820, 1194, 1701 } drop\n';
  const greEspForwardRules = config.blockGreEsp
    ? '        meta l4proto { esp, ah, gre } drop\n'
    : '        # GRE/AH/ESP explicitly allowed by configuration\n';

  return `#!/usr/sbin/nft -f
# blocker-adulte — Tor, VPN & proxy tunnel blocking (Hardened v3 IPv4 + IPv6)
# Installs to: /etc/nftables/blocker-adulte-tunnels.nft
# Loaded when BLOCKER_BLOCK_TUNNELS="oui"
# Options: BLOCKER_BLOCK_PROXY_PORTS (3128/8080), BLOCKER_BLOCK_GRE_ESP (GRE/AH/ESP + IKE)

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
        # TCP gets immediate RST; UDP/other gets dropped (never use bare 'reject with tcp reset' without l4proto tcp).
        meta l4proto tcp ip daddr @tor_autorites_v4 reject with tcp reset comment "Tor directory authority v4 TCP"
        ip daddr @tor_autorites_v4 drop comment "Tor directory authority v4 non-TCP"
        meta l4proto tcp ip6 daddr @tor_autorites_v6 reject with tcp reset comment "Tor directory authority v6 TCP"
        ip6 daddr @tor_autorites_v6 drop comment "Tor directory authority v6 non-TCP"
        tcp dport { 9001, 9030, 9050, 9051, 9150, 9151 } reject with tcp reset comment "Tor relay/SOCKS ports"

        # Default VPN protocols
        udp dport 51820 drop comment "WireGuard default"
${tailscaleRule}        udp dport 1194 drop comment "OpenVPN UDP"
        tcp dport 1194 reject with tcp reset comment "OpenVPN TCP"
${greEspOutputRules}        udp dport 1701 drop comment "L2TP"
        tcp dport 1723 reject with tcp reset comment "PPTP"

        # Public SOCKS / HTTP proxy ports
${proxyOutputRule}
    }

    chain forward {
        type filter hook forward priority filter; policy accept;
        ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16 } accept
        ip6 daddr { ::1, fc00::/7, fe80::/10 } accept

        meta l4proto tcp ip daddr @tor_autorites_v4 reject with tcp reset
        ip daddr @tor_autorites_v4 drop
        meta l4proto tcp ip6 daddr @tor_autorites_v6 reject with tcp reset
        ip6 daddr @tor_autorites_v6 drop
${greEspForwardUdp}${tailscaleRule}${proxyForwardRule}
${greEspForwardRules}    }
}`;
}

export function buildFirefoxPolicy(config: BlockerConfig): string {
  const prefs: Record<string, { Value: boolean | number; Status: 'locked' }> = {
    'network.trr.mode': { Value: 5, Status: 'locked' },
    'network.dns.disablePrefetch': { Value: true, Status: 'locked' },
    // 4.9: explicit WebRTC choice — blocking it breaks browser video calls.
    'media.peerconnection.enabled': { Value: !config.blockWebRtc, Status: 'locked' },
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
    obj.BraveVPNDisabled = true;
    obj.BraveRewardsDisabled = true;
    obj.BraveWalletDisabled = true;
  }
  return JSON.stringify(obj, null, 2);
}

export function buildAuditdRules(isAtomic = false, osFamily: BlockerConfig['osFamily'] = isAtomic ? 'atomic' : 'debian'): string {
  const libDir = isAtomic ? '/usr/local/lib/blocker-adulte' : '/usr/lib/blocker-adulte';
  const sbinDir = isAtomic ? '/usr/local/sbin' : '/usr/sbin';
  const includeSysconfig = osFamily === 'rhel' || osFamily === 'atomic';
  const lines = [
    '# /etc/audit/rules.d/blocker-adulte.rules (Hardened v3)',
    '-w /etc/hosts -p wa -k blocker-adulte',
    '-w /etc/resolv.conf -p wa -k blocker-adulte',
    '-w /etc/nsswitch.conf -p wa -k blocker-adulte',
    '-w /etc/systemd/resolved.conf -p wa -k blocker-adulte',
    '-w /etc/systemd/resolved.conf.d/blocker-adulte.conf -p wa -k blocker-adulte',
    '-w /etc/dnsmasq.d/blocker-adulte.conf -p wa -k blocker-adulte',
    '-w /etc/blocker-adulte/blocker.conf -p wa -k blocker-adulte',
    '-w /var/lib/blocker-adulte/blocklists/50-perso.conf -p wa -k blocker-adulte',
    '-w /etc/nftables.conf -p wa -k blocker-adulte-nftables',
    ...(includeSysconfig ? ['-w /etc/sysconfig/nftables.conf -p wa -k blocker-adulte-nftables'] : []),
    '-w /etc/nftables/blocker-adulte.nft -p wa -k blocker-adulte-nftables',
    '-w /etc/nftables/blocker-adulte-boot.nft -p wa -k blocker-adulte-nftables',
    '-w /etc/nftables/blocker-adulte-tunnels.nft -p wa -k blocker-adulte-nftables',
    '-w /etc/firefox/policies/policies.json -p wa -k blocker-adulte-policies',
    '-w /etc/opt/chrome/policies/managed/blocker-adulte.json -p wa -k blocker-adulte-policies',
    '-w /etc/chromium/policies/managed/blocker-adulte.json -p wa -k blocker-adulte-policies',
    '-w /etc/chromium-browser/policies/managed/blocker-adulte.json -p wa -k blocker-adulte-policies',
    '-w /etc/opt/chromium/policies/managed/blocker-adulte.json -p wa -k blocker-adulte-policies',
    '-w /etc/brave/policies/managed/blocker-adulte.json -p wa -k blocker-adulte-policies',
    '-w /etc/opt/edge/policies/managed/blocker-adulte.json -p wa -k blocker-adulte-policies',
    `-w ${libDir}/blocker-safesearch -p wa -k blocker-adulte-bin`,
    `-w ${libDir}/blocker-list-update -p wa -k blocker-adulte-bin`,
    `-w ${libDir}/blocker-guard -p wa -k blocker-adulte-bin`,
    `-w ${libDir}/blocker-selfheal -p wa -k blocker-adulte-bin`,
    `-w ${libDir}/blocker-apply-policies -p wa -k blocker-adulte-bin`,
    `-w ${sbinDir}/blocker-audit -p wa -k blocker-adulte-bin`,
    `-w ${sbinDir}/blocker-uninstall -p wa -k blocker-adulte-bin`,
    `-w ${sbinDir}/blocker-edit -p wa -k blocker-adulte-bin`,
    '-w /var/lib/blocker-adulte/baseline/blocker.conf -p wa -k blocker-adulte-uninstall',
    '-w /var/lib/blocker-adulte/baseline/blocker.conf.sha256 -p wa -k blocker-adulte-uninstall',
    '-w /var/lib/blocker-adulte/baseline/50-perso.conf -p wa -k blocker-adulte-uninstall',
    '-w /var/lib/blocker-adulte/baseline/50-perso.conf.sha256 -p wa -k blocker-adulte-uninstall',
    '-w /var/lib/blocker-adulte/unlock-request -p wa -k blocker-adulte-uninstall',
    '-w /var/lib/blocker-adulte/edit-unlock-request -p wa -k blocker-adulte-uninstall',
    '-w /etc/NetworkManager/dispatcher.d/90-blocker-adulte -p wa -k blocker-adulte',
  ];
  return lines.join('\n');
}

export function getOpenSnitchRuleFiles(): { filename: string; content: string }[] {
  const mkRule = (name: string, processPath: string, comment: string) => ({
    created: '2026-12-19T00:00:00Z',
    updated: '2026-12-19T00:00:00Z',
    name,
    description: comment,
    enabled: true,
    precedence: true,
    action: 'deny',
    duration: 'always',
    operator: {
      type: 'regexp',
      operand: 'process.path',
      data: processPath,
      sensitive: false,
    },
  });

  return [
    {
      filename: 'sz-deny-tor-stack.json',
      content: JSON.stringify(
        mkRule(
          'sz-deny-tor-stack',
          '(^|/)(tor|tor-browser|obfs4proxy|snowflake-client|lyrebird|torbrowser-launcher)$',
          'Block Tor daemon and pluggable transports (obfs4/Snowflake) regardless of port/IP'
        ),
        null,
        2
      ),
    },
    {
      filename: 'sz-deny-vpn-binaries.json',
      content: JSON.stringify(
        mkRule(
          'sz-deny-vpn-binaries',
          '(^|/)(openvpn|wg-quick|wireguard-go|nordvpnd|protonvpn.*|windscribe.*|mullvad-daemon|psiphon.*|warp-svc|zerotier-one)$',
          'Block VPN client binaries even when tunneling over TCP/443'
        ),
        null,
        2
      ),
    },
    {
      filename: 'sz-deny-proxies.json',
      content: JSON.stringify(
        mkRule(
          'sz-deny-proxies',
          '(^|/)(privoxy|shadowsocks.*|ss-local|v2ray|xray|clash|sing-box|chisel|ngrok|cloudflared|proxychains4?|autossh|sshuttle)$',
          'Block local circumvention proxies and tunneling tools'
        ),
        null,
        2
      ),
    },
    {
      filename: 'sz-deny-unmanaged-browsers.json',
      content: JSON.stringify(
        mkRule(
          'sz-deny-unmanaged-browsers',
          '(^|/)(opera|vivaldi(-bin|-stable)?|librewolf(-bin)?|waterfox(-bin)?|zen(-bin|-browser)?|floorp(-bin)?|falkon|midori|epiphany|qutebrowser|konqueror)$',
          'Block unmanaged browsers outside managed enterprise DoH/VPN policies (auto-deployed in Maximum profile)'
        ),
        null,
        2
      ),
    },
  ];
}

export function buildOpenSnitchRules(): string {
  // Combined preview with clear filename headers (real installs write one JSON object per file).
  return getOpenSnitchRuleFiles()
    .map((f) => `# /etc/opensnitchd/rules/${f.filename}\n${f.content}`)
    .join('\n\n');
}

export function buildNetworkManagerDispatcher(): string {
  return `#!/usr/bin/env bash
# /etc/NetworkManager/dispatcher.d/90-blocker-adulte
# Locks DHCP/Wi-Fi/hotspot reconnects to local SafeZone resolver (127.0.0.1)
# so ISP DNS leases never overwrite routing.
set -uo pipefail

IFACE="\${1:-}"
ACTION="\${2:-}"
OPTOUT="/run/blocker-adulte/uninstall-in-progress"

[[ -e "\${OPTOUT}" ]] && exit 0
[[ -z "\${IFACE}" || "\${IFACE}" == "lo" ]] && exit 0

case "\${ACTION}" in
    up|dhcp4-change|dhcp6-change|vpn-up|connectivity-change)
        if command -v resolvectl >/dev/null 2>&1; then
            resolvectl dns "\${IFACE}" 127.0.0.1 2>/dev/null || true
            resolvectl domain "\${IFACE}" "~." 2>/dev/null || true
            resolvectl dnsovertls "\${IFACE}" no 2>/dev/null || true
            resolvectl llmnr "\${IFACE}" no 2>/dev/null || true
            resolvectl mdns "\${IFACE}" no 2>/dev/null || true
        fi
        ;;
esac
exit 0
`;
}

export function buildSquidSslBumpConf(): string {
  return `# /etc/squid/conf.d/safezone-ssl-bump.conf (OPTIONAL ADVANCED LAYER)
# Purpose: Inspect HTTPS URL paths & keywords inside mixed platforms
# (e.g. reddit.com/r/..., x.com/...) where DNS filtering alone is blind.
#
# Prerequisites:
#   1. Generate a local Root CA:
#      sudo install -d -m 0700 /etc/squid/ssl_cert
#      sudo openssl req -new -newkey rsa:4096 -days 3650 -nodes -x509 \\
#        -keyout /etc/squid/ssl_cert/safezoneCA.key \\
#        -out /etc/squid/ssl_cert/safezoneCA.pem \\
#        -subj "/CN=SafeZone Local Inspection CA"
#   2. Trust safezoneCA.pem in the OS & browser certificate stores
#      (update-ca-trust / update-ca-certificates + Firefox Enterprise Roots).
#   3. Initialize certificate cache (Fedora/RHEL: /usr/lib64/squid, Debian/Ubuntu: /usr/lib/squid):
#      sudo /usr/lib64/squid/security_file_certgen -c -s /var/lib/squid/ssl_db -M 16MB
#
# WARNING: Do NOT bump banking/health/auth domains — add them to no_bump ACL.

http_port 127.0.0.1:3128
http_port 127.0.0.1:3129 ssl-bump generate-host-certificates=on dynamic_cert_mem_cache_size=16MB cert=/etc/squid/ssl_cert/safezoneCA.pem key=/etc/squid/ssl_cert/safezoneCA.key

# On Debian/Ubuntu, replace /usr/lib64/squid with /usr/lib/squid
sslcrtd_program /usr/lib64/squid/security_file_certgen -s /var/lib/squid/ssl_db -M 16MB
sslcrtd_children 4

acl step1 at_step SslBump1
acl no_bump ssl::server_name .gov .bank .paypal.com .stripe.com .accounts.google.com

ssl_bump peek step1
ssl_bump splice no_bump
ssl_bump bump all

# Forward decrypted traffic to local e2guardian (127.0.0.1:8080) for URL/phrase filtering
cache_peer 127.0.0.1 parent 8080 0 no-query default
never_direct allow all
http_access allow localhost
http_access deny all`;
}

export function buildE2GuardianBannedUrls(): string {
  return `# /etc/e2guardian/lists/bannedurllist (SafeZone URL-path supplement)
# Pair with Squid SSL Bump above to catch NSFW sub-paths on mixed platforms.
# DNS-only filtering cannot inspect these paths.

reddit.com/r/nsfw
reddit.com/r/gonewild
reddit.com/r/porn
reddit.com/r/hentai
reddit.com/r/rule34
reddit.com/r/onlyfans
reddit.com/r/realgirls
reddit.com/r/xxx
reddit.com/over18
old.reddit.com/r/nsfw
old.reddit.com/r/gonewild
tumblr.com/tagged/nsfw
deviantart.com/tag/nsfw
pixiv.net/en/tags/r-18
x.com/search?q=nsfw`;
}

export function buildManualUninstallProcedure(config: BlockerConfig, lang: Lang): string {
  const profile = OS_PROFILES[config.osFamily];
  const isAtomic = config.osFamily === 'atomic';
  const libDir = isAtomic ? '/usr/local/lib/blocker-adulte' : '/usr/lib/blocker-adulte';
  const shareDir = isAtomic ? '/usr/local/share/blocker-adulte' : '/usr/share/blocker-adulte';
  const sbinDir = isAtomic ? '/usr/local/sbin' : '/usr/sbin';
  const isEn = lang === 'en';
  const lockTargets = [
    ...PROTECTED_FILES,
    '/etc/blocker-adulte/blocker.conf',
    '/var/lib/blocker-adulte/baseline',
    '/var/lib/blocker-adulte/baseline/blocker.conf',
    '/var/lib/blocker-adulte/baseline/blocker.conf.sha256',
    '/var/lib/blocker-adulte/baseline/50-perso.conf',
    '/var/lib/blocker-adulte/baseline/50-perso.conf.sha256',
  ];
  const files = lockTargets.join(' \\\n        ');
  const initramfsPaths =
    config.osFamily === 'debian'
      ? ['/etc/initramfs-tools/hooks/blocker-adulte', '/etc/initramfs-tools/scripts/init-bottom/blocker-adulte']
      : config.osFamily === 'rhel' || config.osFamily === 'suse'
      ? ['/usr/lib/dracut/modules.d/99blocker-adulte']
      : config.osFamily === 'arch'
      ? ['/etc/initcpio/install/blocker-adulte', '/etc/initcpio/hooks/blocker-adulte']
      : config.osFamily === 'atomic'
      ? ['/etc/dracut.conf.d/99-blocker-adulte.conf']
      : [];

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
    '  sudo systemctl disable --now blocker-selfheal.timer blocker-list-update.timer blocker-policies.path',
    '',
    isEn ? '# Phase 2 — lift immutability' : '# Phase 2 — lever l’immuabilité',
    `  sudo chattr -i ${files}`,
    '',
    isEn
      ? '# Phase 3 — browser policies, OpenSnitch rules, files and units'
      : '# Phase 3 — policies navigateur, règles OpenSnitch, fichiers et unités',
    isAtomic
      ? '  # On Silverblue/Atomic, remove Flatpak overrides and /usr/local files:'
      : isEn
      ? '  # Remove installed SafeZone files (no distro package is installed by the standalone script):'
      : '  # Supprimez les fichiers installés (aucun paquet distro n’est installé par le script autonome) :',
    '  sudo flatpak override --system --nofilesystem=/etc/firefox/policies org.mozilla.firefox 2>/dev/null || true',
    '  sudo flatpak override --system --nofilesystem=/etc/opt/chrome/policies com.google.Chrome 2>/dev/null || true',
    '  sudo flatpak override --system --nofilesystem=/etc/chromium/policies org.chromium.Chromium 2>/dev/null || true',
    '  sudo flatpak override --system --nofilesystem=/etc/chromium-browser/policies org.chromium.Chromium 2>/dev/null || true',
    '  sudo flatpak override --system --nofilesystem=/etc/brave/policies com.brave.Browser 2>/dev/null || true',
    '  sudo flatpak override --system --nofilesystem=/etc/opt/edge/policies com.microsoft.Edge 2>/dev/null || true',
    '  for home in /home/*; do',
    '      [ -d "$home" ] || continue',
    '      sudo rm -f "$home/.var/app/org.mozilla.firefox/.mozilla/firefox/policies.json" \\',
    '          "$home/.var/app/com.google.Chrome/config/google-chrome/policies/managed/blocker-adulte.json" \\',
    '          "$home/.var/app/org.chromium.Chromium/config/chromium/policies/managed/blocker-adulte.json" \\',
    '          "$home/.var/app/com.brave.Browser/config/brave/policies/managed/blocker-adulte.json" \\',
    '          "$home/.var/app/com.microsoft.Edge/config/microsoft-edge/policies/managed/blocker-adulte.json"',
    '  done',
    '  if [ -f /var/lib/blocker-adulte/backups/firefox-policies.json ]; then',
    '      sudo install -Dm644 /var/lib/blocker-adulte/backups/firefox-policies.json /etc/firefox/policies/policies.json',
    '  else',
    '      sudo rm -f /etc/firefox/policies/policies.json',
    '  fi',
    '  sudo rm -f /etc/opt/chrome/policies/managed/blocker-adulte.json \\',
    '      /etc/chromium/policies/managed/blocker-adulte.json \\',
    '      /etc/chromium-browser/policies/managed/blocker-adulte.json \\',
    '      /etc/opt/chromium/policies/managed/blocker-adulte.json \\',
    '      /etc/brave/policies/managed/blocker-adulte.json \\',
    '      /etc/opt/edge/policies/managed/blocker-adulte.json \\',
    '      /etc/dnsmasq.d/blocker-adulte.conf \\',
    '      /etc/systemd/resolved.conf.d/blocker-adulte.conf \\',
    '      /etc/nftables/blocker-adulte.nft /etc/nftables/blocker-adulte-boot.nft /etc/nftables/blocker-adulte-tunnels.nft \\',
    '      /etc/NetworkManager/dispatcher.d/90-blocker-adulte',
    '  sudo rm -f /etc/opensnitchd/rules/sz-deny-tor-stack.json /etc/opensnitchd/rules/sz-deny-vpn-binaries.json /etc/opensnitchd/rules/sz-deny-proxies.json /etc/opensnitchd/rules/sz-deny-unmanaged-browsers.json',
    '  sudo rm -f /etc/sudoers.d/zz-blocker-deny-* /etc/polkit-1/rules.d/49-blocker-deny-*.rules',
    `  sudo rm -rf ${libDir} ${shareDir} /etc/blocker-adulte`,
    `  sudo rm -f ${sbinDir}/blocker-audit ${sbinDir}/blocker-edit ${sbinDir}/blocker-uninstall ${sbinDir}/blocker-os-upgrade ${sbinDir}/blocker-lockdown-user`,
    '  sudo rm -f /etc/systemd/system/blocker-*.service /etc/systemd/system/blocker-*.timer /etc/systemd/system/blocker-*.path',
    '  sudo rm -f /etc/systemd/system/*.target.wants/blocker-*',
    '  sudo systemctl daemon-reload',
    '',
    isEn ? '# Phase 4 — initramfs, nftables, auditd, system user' : '# Phase 4 — initramfs, nftables, auditd, utilisateur système',
    ...(initramfsPaths.length > 0 ? [`  sudo rm -rf ${initramfsPaths.join(' ')}`] : []),
    ...(config.osFamily === 'arch'
      ? [
          '  # Remove only the blocker-adulte token from HOOKS (never restore a stale backup file):',
          "  sudo sed -i -E '/^HOOKS=\\(/ { :a; s/^(HOOKS=\\()blocker-adulte([[:space:]]+|\\))/\\1\\2/; ta; s/^([^)]*[[:space:]])blocker-adulte([[:space:]]+|\\))/\\1\\2/; ta; s/^(HOOKS=\\()[[:space:]]+/\\1/; :b; s/^([^)]*)[[:space:]]{2,}([^)]*\\).*)$/\\1 \\2/; tb; s/^([^)]*[^[:space:]])[[:space:]]+\\)/\\1)/ }' /etc/mkinitcpio.conf",
          '  sudo rm -f /etc/mkinitcpio.conf.avant-blocker-adulte',
        ]
      : []),
    isAtomic
      ? '  # If you previously enabled custom initramfs on Silverblue, disable it:\n  sudo rpm-ostree initramfs --disable'
      : config.osFamily === 'alpine'
      ? '  # No initramfs generator on Alpine'
      : `  sudo ${profile.initramfsRebuild}`,
    `  sudo sed -i '/blocker-adulte/d' ${profile.nftPersistFile}`,
    '  sudo nft delete table ip blocker_adulte_nat 2>/dev/null || true',
    '  sudo nft delete table inet blocker_adulte 2>/dev/null || true',
    '  sudo nft delete table inet blocker_adulte_boot 2>/dev/null || true',
    '  sudo nft delete table inet blocker_adulte_tunnels 2>/dev/null || true',
    '  sudo nft delete table ip blocker_adulte_base_nat 2>/dev/null || true',
    '  sudo nft delete table inet blocker_adulte_base 2>/dev/null || true',
    '  sudo rm -f /etc/audit/rules.d/blocker-adulte.rules && sudo augenrules --load',
    '  for svc in dnsmasq nftables; do',
    '      st="/var/lib/blocker-adulte/backups/${svc}.state"',
    '      [ -f "$st" ] || continue',
    '      grep -qx "enabled=1" "$st" && sudo systemctl enable "${svc}.service" || sudo systemctl disable "${svc}.service"',
    '      grep -qx "active=1" "$st" && sudo systemctl start "${svc}.service" || sudo systemctl stop "${svc}.service"',
    '  done',
    '  # If the installer created the nftables persist file (nftables_persist=absent), remove it when it contains no user rules.',
    '  sudo rm -rf /var/lib/blocker-adulte /run/blocker-adulte',
    `  sudo ${profile.userdelCommand}`,
    '  sudo systemctl restart systemd-resolved',
    `  sudo rm -f ${sbinDir}/blocker-uninstall`,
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
      id: 'chromium-ubuntu',
      title: 'Chromium policy (Ubuntu/Debian package)',
      path: '/etc/chromium-browser/policies/managed/blocker-adulte.json',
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
      content: buildAuditdRules(config.osFamily === 'atomic', config.osFamily),
    },
    {
      id: 'opensnitch',
      title: 'OpenSnitch per-process rules (4 files)',
      path: '/etc/opensnitchd/rules/sz-deny-*.json',
      category: 'Process firewall',
      content: buildOpenSnitchRules(),
    },
    {
      id: 'squid-ssl',
      title: 'Squid SSL Bump (HTTPS inspect)',
      path: '/etc/squid/conf.d/safezone-ssl-bump.conf',
      category: 'Deep HTTPS (opt-in)',
      content: buildSquidSslBumpConf(),
    },
    {
      id: 'e2guardian-urls',
      title: 'e2guardian NSFW URL paths',
      path: '/etc/e2guardian/lists/bannedurllist',
      category: 'Deep HTTPS (opt-in)',
      content: buildE2GuardianBannedUrls(),
    },
  ];
}
