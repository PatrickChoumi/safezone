export type Lang = 'en' | 'fr';

export type OsFamily = 'debian' | 'rhel' | 'atomic' | 'arch' | 'suse' | 'alpine';

export type StrictnessProfile = 'standard' | 'strict' | 'maximum';

export type NavTab = 'status' | 'blocklist' | 'config' | 'policies' | 'export' | 'uninstall';

export interface BlocklistSource {
  id: string;
  name: string;
  url: string;
  format: 'hosts' | 'adblock' | 'domainswild2' | 'dnsmasq';
  descriptionFr: string;
  descriptionEn: string;
  enabledByDefault: boolean;
}

export interface RiskPlatformPreset {
  id: string;
  label: string;
  domains: string[];
  noteFr: string;
  noteEn: string;
}

export interface BlockerConfig {
  lang: 'auto' | 'fr' | 'en';
  profile: StrictnessProfile;
  upstream1: string;
  upstream2: string;
  guardInterval: number;
  lockHosts: 'auto' | 'oui' | 'non';
  safesearch: boolean;
  blockNoSafeSearchEngines: boolean; // Yandex, Brave Search
  blockTunnels: boolean;
  blockWebRtc: boolean; // true = disable Firefox WebRTC (breaks browser video calls)
  blockPublicProxyPorts: boolean; // true = block public 3128/8080 proxy ports
  blockGreEsp: boolean; // true = block GRE/AH/ESP + IPsec IKE (UDP 500/4500)
  blockTailscalePort: boolean; // optional 41641/udp
  blockIpv6DnsStrict: boolean; // drop IPv6 DNS & enforce symmetric IPv6 filter
  blockEchAndSvcb: boolean; // filter-rr=64, 65 + browser ECH off
  blockQuicGlobal: boolean; // drop generic UDP/443 so browsers fall back to TCP/443
  disableDevTools: boolean; // optional strict browser lock
  blockGuestAndProfiles: boolean; // disable guest mode & adding browser profiles
  mkinitcpioHook: boolean;
  enabledSourceIds: string[];
  customListUrls: string[];
  osFamily: OsFamily;
  browsers: {
    firefox: boolean;
    chrome: boolean;
    chromium: boolean;
    brave: boolean;
    edge: boolean;
  };
  listsLastUpdatedDaysAgo: number;
  dockerDetected: boolean;
  coolingOffHours: 0 | 24 | 72 | 168;
  uninstallPhaseGapMin: 0 | 15 | 60; // optional pause between uninstall Phase 1 and Phase 3
  deployOpenSnitchRules: boolean; // deploy all 4 OpenSnitch rules (incl. unmanaged browsers)
  partnerPasswordHash: string; // PBKDF2-SHA256 salted digest string only (never plaintext)
  alertWebhookUrl: string; // optional HTTPS webhook (ntfy/Gotify/plain POST) for tamper & unlock alerts
}

export interface UninstallState {
  optoutFlag: boolean;
  optoutTimestamp: string | null;
  unlockRequestedAt: string | null; // for cooling-off delay simulation
  partnerVerified: boolean;
  phase1Done: boolean;
  phase2Done: boolean;
  phase3Done: boolean;
  phase4Done: boolean;
  tokens: Record<number, string>;
}

export interface ComponentStatus {
  id: string;
  labelFr: string;
  labelEn: string;
  state: 'ok' | 'degraded' | 'down';
  summaryFr: string;
  summaryEn: string;
  detailFr?: string;
  detailEn?: string;
  recoveredBy: string;
}

export interface RepairLogEntry {
  id: string;
  timestamp: string;
  unit: 'blocker-guard' | 'blocker-selfheal' | 'blocker-resolver' | 'blocker-uninstall' | 'blocker-audit';
  messageFr: string;
  messageEn: string;
}

export interface SafeSearchEntry {
  strictHost: string;
  engine: string;
  domains: string[];
  sampleIpv4: string;
}

export interface OsProfile {
  family: OsFamily;
  name: string;
  pkgMgr: string;
  initramfs: 'initramfs-tools' | 'dracut' | 'mkinitcpio' | 'none';
  initramfsRebuild: string;
  initramfsPaths: string[];
  pkgHook: string;
  nftPersistFile: string;
  purgeCommand: string;
  userdelCommand: string;
  testedStatusFr: string;
  testedStatusEn: string;
  packages: {
    role: string;
    names: string;
  }[];
}

export interface HardeningFinding {
  id: string;
  severity: 'critical' | 'warning' | 'ok';
  titleFr: string;
  titleEn: string;
  detailFr: string;
  detailEn: string;
}
