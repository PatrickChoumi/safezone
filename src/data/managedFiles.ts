// Central registry of every file managed by SafeZone.
// Scripts in src/data/scripts/*.sh reference these lists through @@SZ_MANAGED_*@@
// placeholders rendered by scriptRenderer.ts, so chattr +i/-i, rollback snapshots
// and uninstall all protect the exact same set of files.

/** Browser policy files with their validator key (used by blocker-audit). */
export const MANAGED_POLICY_ENTRIES = [
  { browser: 'firefox', path: '/etc/firefox/policies/policies.json' },
  { browser: 'chrome', path: '/etc/opt/chrome/policies/managed/blocker-adulte.json' },
  { browser: 'chromium', path: '/etc/chromium/policies/managed/blocker-adulte.json' },
  { browser: 'chromium', path: '/etc/chromium-browser/policies/managed/blocker-adulte.json' },
  { browser: 'chromium', path: '/etc/opt/chromium/policies/managed/blocker-adulte.json' },
  { browser: 'brave', path: '/etc/brave/policies/managed/blocker-adulte.json' },
  { browser: 'edge', path: '/etc/opt/edge/policies/managed/blocker-adulte.json' },
] as const;

export const MANAGED_POLICY_FILES = MANAGED_POLICY_ENTRIES.map((entry) => entry.path);

/** Top-level third-party locations removed by blocker-uninstall phase 3. */
export const MANAGED_TOP_LEVEL_PATHS = [
  '/etc/blocker-adulte',
  '/etc/dnsmasq.d/blocker-adulte.conf',
  '/etc/systemd/resolved.conf.d/blocker-adulte.conf',
  '/etc/nftables/blocker-adulte.nft',
  '/etc/nftables/blocker-adulte-boot.nft',
  '/etc/nftables/blocker-adulte-tunnels.nft',
  '/etc/NetworkManager/dispatcher.d/90-blocker-adulte',
];

export const MANAGED_UNIT_FILES = [
  '/etc/systemd/system/blocker-resolver.service',
  '/etc/systemd/system/blocker-guard.service',
  '/etc/systemd/system/blocker-selfheal.service',
  '/etc/systemd/system/blocker-selfheal.timer',
  '/etc/systemd/system/blocker-list-update.service',
  '/etc/systemd/system/blocker-list-update.timer',
  '/etc/systemd/system/blocker-policies.service',
  '/etc/systemd/system/blocker-policies.path',
];

/**
 * The ONLY dnsmasq configuration files accepted in /var/lib/blocker-adulte/blocklists.
 * dnsmasq loads every *.conf of that directory (conf-dir glob), so any other file
 * dropped there would be an unmanaged side door (e.g. a hand-written "exceptions"
 * file bypassing blocker-edit locks). blocker-selfheal quarantines unknown *.conf
 * files and blocker-audit reports them; this registry is the single source of truth.
 */
export const MANAGED_BLOCKLIST_FILES = [
  '00-base.conf',
  '01-upstream.conf',
  '05-safesearch.conf',
  '20-combined.conf',
  '50-perso.conf',
];

export const MANAGED_OPENSNITCH_FILES = [
  '/etc/opensnitchd/rules/sz-deny-tor-stack.json',
  '/etc/opensnitchd/rules/sz-deny-vpn-binaries.json',
  '/etc/opensnitchd/rules/sz-deny-proxies.json',
  '/etc/opensnitchd/rules/sz-deny-unmanaged-browsers.json',
];

/** Single source of truth for unmanaged browsers & extra tunnel tools audited by blocker-audit. */
export const UNMANAGED_BROWSER_BINARIES = [
  'torbrowser-launcher',
  'tor',
  'opera',
  'vivaldi',
  'vivaldi-stable',
  'librewolf',
  'waterfox',
  'zen-browser',
  'falkon',
  'midori',
  'floorp',
  'epiphany',
  'qutebrowser',
  'konqueror',
];

export const UNMANAGED_BROWSER_FLATPAKS = [
  'org.torproject.torbrowser-launcher',
  'com.opera.Opera',
  'com.vivaldi.Vivaldi',
  'io.gitlab.librewolf-community',
  'app.zen_browser.zen',
  'net.waterfox.waterfox',
  'org.gnome.Epiphany',
  'one.ablaze.floorp',
  'org.kde.falkon',
  'org.midori_browser.Midori',
  'org.qutebrowser.qutebrowser',
  'org.kde.konqueror',
];

export const EXTRA_TUNNEL_BINARIES = [
  'cloudflared',
  'proxychains',
  'proxychains4',
  'autossh',
  'sshuttle',
];

/** Files protected with chattr +i by self-heal / installer (hosts handled separately). */
export const MANAGED_IMMUTABLE_FILES = [
  '/etc/blocker-adulte/blocker.conf',
  '/etc/nftables/blocker-adulte.nft',
  '/etc/nftables/blocker-adulte-boot.nft',
  '/etc/nftables/blocker-adulte-tunnels.nft',
  '/etc/dnsmasq.d/blocker-adulte.conf',
  '/etc/systemd/resolved.conf.d/blocker-adulte.conf',
  '/etc/NetworkManager/dispatcher.d/90-blocker-adulte',
  '/var/lib/blocker-adulte/blocklists/50-perso.conf',
  '/var/lib/blocker-adulte/baseline/blocker.conf',
  '/var/lib/blocker-adulte/baseline/blocker.conf.sha256',
  '/var/lib/blocker-adulte/baseline/50-perso.conf',
  '/var/lib/blocker-adulte/baseline/50-perso.conf.sha256',
  ...MANAGED_POLICY_FILES,
];

export const MANAGED_IMMUTABLE_FILES_WITH_HOSTS = [
  '/etc/hosts',
  ...MANAGED_IMMUTABLE_FILES,
];

/** Static paths snapshotted before installation for transactional rollback. */
export const MANAGED_SNAPSHOT_STATIC_PATHS = [
  '/etc/blocker-adulte',
  '/var/lib/blocker-adulte',
  '/run/blocker-adulte',
  ...MANAGED_IMMUTABLE_FILES,
  '/etc/hosts',
  '/etc/audit/rules.d/blocker-adulte.rules',
  '/etc/dracut.conf.d/99-blocker-adulte.conf',
  '/etc/initramfs-tools/hooks/blocker-adulte',
  '/etc/initramfs-tools/scripts/init-bottom/blocker-adulte',
  '/usr/lib/dracut/modules.d/99blocker-adulte',
  '/etc/initcpio/install/blocker-adulte',
  '/etc/initcpio/hooks/blocker-adulte',
  '/etc/mkinitcpio.conf',
  '/etc/mkinitcpio.conf.avant-blocker-adulte',
  ...MANAGED_OPENSNITCH_FILES,
  ...MANAGED_UNIT_FILES,
];
