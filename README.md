# blocker-adulte — SafeZone Hardened v3

Console web interactive (React / TypeScript / Vite) qui configure et génère un
**installateur Bash autonome et entièrement lisible** (`install-safezone-hardened.sh`)
pour les machines Linux personnelles. Aucun serveur, aucun binaire opaque : la
console tourne dans le navigateur, conserve sa configuration dans `localStorage`,
et tous les scripts exportés peuvent être relus avant exécution.

Distributions ciblées : Debian/Ubuntu/Mint, Fedora/RHEL/Rocky/Alma,
Silverblue/Atomic (`rpm-ostree`), Arch/Manjaro, openSUSE/SLES et Alpine.
**systemd** et **nftables** sont requis dans tous les cas.

> **État des tests.** La suite automatisée couvre les générateurs, les scripts
> exportés et des scénarios Bash sandboxés (`tests/verify_all.mjs`). Seul le
> profil Debian/Ubuntu a été vérifié sur matériel réel (Ubuntu 26.04) ; les
> autres familles sont couvertes par les tests sandbox et les contrôles de
> syntaxe/CI (ShellCheck, `nft -c -f`, `dnsmasq --test`). Un harnais QEMU/KVM
> (`tests/vm/`) et le workflow `.github/workflows/vm-tests.yml` sont fournis
> pour rejouer les scénarios réels sur les images cloud officielles ; les
> familles `alpine` et `atomic` y restent **expérimentales** (limitations connues
> du harnais, jobs non bloquants, aucun résultat présenté comme validé). Voir
> [Tests et CI](#tests-et-ci).

---

## Sommaire

- [Démarrage rapide](#démarrage-rapide)
- [Langue](#langue)
- [Distributions supportées](#distributions-supportées)
- [Les neuf composants](#les-neuf-composants)
- [Séparation des comptes (recommandée)](#séparation-des-comptes-recommandée)
- [Listes de blocage et SafeSearch](#listes-de-blocage-et-safesearch)
- [Installation et rollback transactionnel](#installation-et-rollback-transactionnel)
- [Emplacements installés](#emplacements-installés)
- [Commandes sur la machine](#commandes-sur-la-machine)
- [Désinstallation](#désinstallation)
- [Tests et CI](#tests-et-ci)
- [Limites connues](#limites-connues)
- [Dépannage](#dépannage)
- [Licence](#licence)

---

## Démarrage rapide

```bash
git clone https://github.com/PatrickChoumi/safezone.git
cd safezone
npm ci
npm run dev        # console sur http://localhost:3000
```

Autres scripts npm : `npm run build` (bundle de production dans `dist/`),
`npm run preview`, `npm run lint` (`tsc --noEmit`), `npm test`
(`node tests/verify_all.mjs`), `npm run check` (lint + tests + build),
`npm run sync:scripts` (régénère `src/data/scriptTemplates.ts` depuis
`src/data/scripts/*.sh`) et `npm run check:scripts` (vérifie que les deux sont
synchronisés).

1. Ouvrez l’onglet **Bundle Linux & Audit**, choisissez la distribution cible,
   le profil (`standard`, `strict`, `maximum`), les navigateurs et les listes.
2. Téléchargez `install-safezone-hardened.sh`, relisez-le, puis exécutez-le en
   root :

```bash
chmod +x install-safezone-hardened.sh
sudo bash install-safezone-hardened.sh
```

L’installateur est **transactionnel** : il prend un instantané de l’état
existant, installe et valide chaque couche, et déclenche un rollback complet en
cas d’échec. Les paquets de distribution installés à l’étape 1 ne sont pas
désinstallés par le rollback (les transactions du gestionnaire de paquets ne
sont pas réversibles automatiquement) ; c’est indiqué dans l’en-tête du script.

La console exporte aussi séparément `blocker-audit`, `blocker-uninstall`,
`blocker-edit`, `blocker-list-update`, `blocker-safesearch`,
`blocker-lockdown-user`, `blocker-os-upgrade` (Atomic), les règles nftables,
le dispatcher NetworkManager, les règles OpenSnitch, `squid-ssl-bump.conf`,
`e2guardian-bannedurllist` et `vm-preflight-test.sh`.

---

## Langue

L’interface de la console et la **procédure manuelle de désinstallation**
générée depuis l’onglet *Désinstallation* existent en **français et en
anglais** (bouton FR/EN en haut à droite).

Les scripts Bash générés (`install-safezone-hardened.sh`, `blocker-audit`,
`blocker-uninstall`, journaux `logger`) émettent leurs messages en anglais.
`blocker.conf` ne contient pas de réglage `BLOCKER_LANG` : la langue choisie
dans la console ne pilote que l’interface et n’est pas propagée aux scripts.

---

## Distributions supportées

| Famille | Gestionnaire | Initramfs | État des tests |
|---|---|---|---|
| Debian / Ubuntu / Mint | `apt` | initramfs-tools | **Vérifié sur matériel réel (Ubuntu 26.04)** + harnais VM QEMU/KVM |
| Fedora / RHEL / Rocky / Alma | `dnf` / `yum` | dracut | Tests sandbox (`verify_all.mjs`) + harnais VM QEMU/KVM |
| Silverblue 45 / Atomic | `rpm-ostree` | dracut (drop-in seul) | Tests sandbox (dont layering `rpm-ostree`) + harnais VM **expérimental** (échec GRUB/démarrage connu du harnais, non bloquant) |
| Arch / Manjaro | `pacman` | mkinitcpio | Tests sandbox (`verify_all.mjs`) + harnais VM QEMU/KVM |
| openSUSE / SLES | `zypper` | dracut | Tests sandbox (`verify_all.mjs`) + harnais VM QEMU/KVM |
| Alpine | `apk` | aucun | Tests sandbox + harnais VM **expérimental** (échec de démarrage/SSH de l’image cloud connu du harnais ; abandon propre OpenRC couvert par les tests sandbox, non bloquant) |

Deux prérequis sont obligatoires :

- **systemd** : les services, timers et l’unité `path` en dépendent. Sur Alpine
  sans systemd (OpenRC), l’installateur s’arrête proprement **avant toute
  modification** avec un message explicite.
- **nftables** : le composant 2 est un jeu de règles nftables (DNAT du port 53,
  rejet DoT/DoQ/DoH, blocage QUIC/Tor/VPN).

Spécificités :

- **Arch** : le hook mkinitcpio n’est ajouté à `HOOKS` que si
  `BLOCKER_MKINITCPIO_HOOK="oui"` est activé dans la console. La version
  originale est conservée dans le dossier de transaction ; si `mkinitcpio -P`
  échoue, elle est restaurée et l’installateur déclenche le rollback.
- **Silverblue / Atomic** : les binaires et ressources partagées vont sous
  `/usr/local/{lib,share,sbin}` (persistants via `/var/usrlocal`), les paquets
  manquants sont superposés avec `rpm-ostree install`, les overrides Flatpak sont
  posés, `restorecon` est exécuté et `blocker-os-upgrade` fournit un wrapper
  `rpm-ostree upgrade` sûr. Le drop-in dracut est seulement préparé : le hook
  pré-pivot exécuté dans l’initramfs nécessite un module dracut personnalisé et
  `rpm-ostree initramfs --enable` (le composant 4 est donc signalé dégradé).
- **Alpine** : pas de générateur d’initramfs (composant 4 dégradé).
- **openSUSE** : le stub DNS est fourni par `systemd-network`.

---

## Les neuf composants

| # | Composant | Rôle |
|---|---|---|
| 1 | **Résolveur DNS local** | `dnsmasq` sur `127.0.0.1:53` sous l’utilisateur `blocker-adulte`, listes locales + distantes, SafeSearch, suppression RR 64/65 |
| 2 | **Redirection DNS & DoH (v4+v6)** | DNAT nftables du port 53 et des ports alternatifs, rejet DoT 853 / DoQ 784, 8853, blocage DoH/QUIC, drop-in `systemd-resolved`, dispatcher NetworkManager |
| 2 bis | **Blocage Tor et VPN** | Autorités Tor (dont IPv6), WireGuard 51820, OpenVPN 1194, IPsec 500/4500, L2TP, PPTP, port Tailscale optionnel ; réseaux privés épargnés |
| 3 | **Policies navigateur** | Un fichier JSON indépendant par navigateur (Firefox, Chrome, Chromium, Brave, Edge), overrides Flatpak, SafeSites, permissions VPN/proxy bloquées, `TorDisabled`/`BraveVPNDisabled` sur Brave |
| 4 | **Hook initramfs** | Règles nftables de base chargées avant le montage de la racine (initramfs-tools, dracut ou mkinitcpio selon la distribution) |
| 5 | **Réaction à la réinstallation** | Unité `path` systemd `blocker-policies.path` surveillant les répertoires de policies (+ self-heal toutes les 5 min, overrides Flatpak) |
| 6 | **Surveillance du résolveur** | `blocker-guard.service` surveille `blocker-resolver.service` et nftables ; `systemd` relance les deux services en cas d’échec |
| 7 | **Timer de self-heal** | Passe complète toutes les 5 min : intégrité baseline, policies, nftables, services, `chattr +i` |
| 8 | **Journalisation auditd** | 34 watches (35 sur RHEL/Atomic) sur les fichiers protégés, règles et binaires ; enregistre sans bloquer |

Points importants :

- **Baseline vérifiable (tamper-evident), pas infalsifiable.** `blocker.conf` et
  `50-perso.conf` sont copiés dans `/var/lib/blocker-adulte/baseline/` avec leur
  empreinte SHA-256. `blocker-audit` et `blocker-selfheal` vérifient l’intégrité
  avant de charger la configuration (fallback `cmp` si l’empreinte manque) et
  restaurent la baseline en cas de modification non autorisée. Un compte root
  (ou toute personne disposant de `CAP_DAC_OVERRIDE`/`CAP_LINUX_IMMUTABLE`) peut
  toujours modifier ou supprimer la configuration *et* sa baseline : ces
  contrôles rendent une altération visible et réparable, ils ne constituent pas
  une garantie cryptographique contre root.
- **Self-heal.** Il réapplique `chattr +i` sur les fichiers protégés et la
  baseline, restaure les policies si besoin, met en quarantaine tout `*.conf`
  non géré dans `blocklists/`, recharge nftables et redémarre les unités
  inactives (sauf celles volontairement `disabled`/`masked`). Il respecte le
  drapeau de retrait `/run/blocker-adulte/uninstall-in-progress` et le drapeau
  de mise à jour Atomic (`/run/blocker-adulte/os-upgrade-in-progress`).
- **`/etc/hosts`.** Son contenu n’est jamais modifié ; seul `chattr +i` est posé
  si `BLOCKER_LOCK_HOSTS` l’autorise (`auto` par défaut : ignoré sur Atomic en
  mode `auto` et si Docker/podman/LXC/Vagrant/cloud-init est détecté).
- **auditd.** Les règles sont dans `/etc/audit/rules.d/blocker-adulte.rules`.
  Si le sous-système d’audit du noyau démarre désactivé, `auditctl -l` liste les
  règles sans collecter d’événements : ajouter `audit=1` à la ligne de commande
  du noyau (hors périmètre de l’outil) et vérifier avec `auditctl -s`.
- **Résolveurs amont par défaut (AdGuard DNS Family).** La configuration par
  défaut envoie les requêtes non bloquées localement vers `94.140.14.15` et
  `94.140.15.16` (AdGuard DNS Family). C’est un **second filet** côté
  fournisseur (filtre famille, SafeSearch serveur), mais **toutes les requêtes
  DNS non bloquées localement transitent par ces serveurs** : ils voient les
  domaines visités et l’adresse IP de la machine, et peuvent bloquer des sites
  légitimes de façon inattendue. Pour la vie privée, choisissez un autre
  résolveur amont dans l’onglet de configuration (ou réinstallez après
  modification, ou passez par `blocker-edit commit-config`).

---

## Séparation des comptes (recommandée)

SafeZone ne supprime pas le compte root : c’est la soupape de récupération
(console, Live USB, dépannage), et un filtre local ne peut de toute façon pas
résister à un accès root. Le compte root **reste donc actif**, mais la posture
recommandée consiste à ne jamais l’utiliser au quotidien :

- **compte administrateur** (`<admin>`) : membre de `sudo`/`wheel`, réservé à
  l’installation, aux mises à jour et aux modifications légitimes ;
- **compte quotidien** (`<daily>`) : sans `sudo`, `wheel`, `docker` ni `lxd`,
  verrouillé contre toute escalade (règle sudoers de refus + règle polkit) ;
- **mot de passe root verrouillé** (`passwd -l root`) : root reste accessible
  par les procédures de récupération en cas de besoin, mais plus par un simple
  `sudo` depuis le compte quotidien.

`blocker-lockdown-user <admin> <daily>` applique cette séparation : retrait du
compte quotidien des groupes privilégiés, refus des règles sudoers explicites,
verrouillage du mot de passe root, drop-in sudoers
`zz-blocker-deny-<daily>` validé par `visudo`, règle polkit de refus, et état
enregistré dans `/var/lib/blocker-adulte/lockdown-state`. L’installateur la
propose en mode interactif et `blocker-audit` contrôle l’état obtenu (groupes,
règles sudoers explicites, verrouillage de root).

Sans cette séparation, un simple `sudo` sur le compte quotidien suffit à
désactiver SafeZone : les verrous anti-impulsion et les listes de blocage
perdent l’essentiel de leur effet.

---

## Listes de blocage et SafeSearch

Sources distantes configurables dans la console :

- **StevenBlack porn-only** (format hosts) ;
- **HaGeZi NSFW** (format adblock) ;
- **OISD NSFW (domainswild2)** ;
- **HaGeZi DoH/VPN/Proxy Bypass** (format dnsmasq) ;
- URL HTTPS personnalisées (format détecté automatiquement).

`blocker-list-update` télécharge et convertit les sources vers
`20-combined.conf`, déduplique, refuse une liste de moins de 500 règles ou une
baisse de plus de 50 % par rapport à la liste précédente, valide avec
`dnsmasq --test`, installe atomiquement et redémarre le résolveur. En cas
d’échec du redémarrage, l’ancienne liste et l’ancien fichier SafeSearch sont
restaurés. Le timer `blocker-list-update.timer` s’exécute toutes les 12 h et
2 min après le démarrage.

Chaque téléchargement est borné par `BLOCKER_LIST_MAX_BYTES` (50 Mio par
défaut, minimum 1024 octets) et `BLOCKER_LIST_TIMEOUT` (60 s par défaut,
minimum 5 s), avec `curl --proto '=https' --max-filesize ... --retry 2`. Une
source en échec ou un fichier trop grand est signalé (`source lost`) sans
interrompre les autres sources ; si au moins une source manque, la mise à jour
est appliquée en mode dégradé (`ok-degraded`) et la perte est journalisée. Si
la liste obtenue contient moins de 500 règles, rétrécit de plus de 50 % ou
échoue à `dnsmasq --test`, l’ancienne liste est conservée (`rejected-*`).

L’état de la dernière tentative est écrit dans
`/var/lib/blocker-adulte/list-update-status` (`LAST_ATTEMPT`, `LAST_SUCCESS`,
`LAST_RESULT`, `LAST_DETAIL`, `LAST_SOURCES_TOTAL`, `LAST_SOURCES_FAILED`,
`LAST_FAILED_URLS`, `LAST_RULES`). `blocker-audit` affiche la date de dernière
réussite (`last success: ...`) et avertit en cas de perte de source ou d’échec
de mise à jour, sans faire échouer l’audit pour un simple avertissement.

Pendant l’installation et le redémarrage de la liste, `blocker-list-update`
crée le verrou `/var/lib/blocker-adulte/list-update-in-progress` (supprimé par
un trap à la sortie). `blocker-guard` ne redémarre pas `dnsmasq` tant que ce
verrou est frais, même si le résolveur ne répond pas encore pendant le
chargement de centaines de milliers de règles ; un verrou de plus de 15 min
(cas d’un updater planté) est ignoré afin que le guard puisse réparer.

**SafeSearch.** `blocker-safesearch` résout les hôtes stricts officiels
(Google, YouTube, Bing dont `www2`/`www3`, DuckDuckGo) et écrit
`05-safesearch.conf` avec les adresses IPv4/IPv6 obtenues. Yandex et Brave
Search sont exclus (pas de VIP DNS universel garanti) et peuvent être bloqués
via `BLOCKER_BLOCK_NO_SAFESEARCH_ENGINES="oui"`. Si la résolution échoue
partiellement, les moteurs résolus sont conservés ; si aucun moteur ne résout,
l’ancien fichier est conservé (ou échec s’il n’existe pas). Désactiver
`BLOCKER_SAFESEARCH` supprime `05-safesearch.conf` et recharge le résolveur.

La liste personnelle vit dans
`/var/lib/blocker-adulte/blocklists/50-perso.conf` et n’est jamais écrasée par
les mises à jour ni par le self-heal.

Seuls les cinq fichiers gérés `{00-base,01-upstream,05-safesearch,20-combined,50-perso}.conf`
sont acceptés dans `/var/lib/blocker-adulte/blocklists/` (registre central
`managedFiles.ts`). dnsmasq charge tous les `*.conf` de ce répertoire : tout
autre fichier (par exemple un `99-exceptions.conf` écrit à la main) serait une
porte dérobée non gérée. `blocker-selfheal` le déplace automatiquement en
`.quarantine`, journalise `blocklist-quarantine` dans `events.log`, alerte le
webhook si configuré et redémarre le résolveur ; `blocker-audit` le signale en
échec tant qu’il est présent.

### Options réseau, navigateurs et verrous

L’onglet de configuration rend explicites les choix qui ont des effets de bord,
avec leur conséquence affichée :

- **WebRTC** (`blockWebRtc`, bloqué par défaut) : désactive
  `media.peerconnection.enabled` dans Firefox ; décocher autorise les appels
  vidéo dans le navigateur, au prix d’une possible fuite d’IP hors DNS.
- **Ports proxy publics 3128/8080** (`blockPublicProxyPorts`, bloqués par
  défaut) : décocher ouvre ces deux ports pour le développement local ou un
  proxy d’entreprise ; les ports 1080/8118/9040 restent fermés.
- **GRE/ESP et IKE UDP 500/4500** (`blockGreEsp`, bloqués par défaut) :
  décocher autorise les VPN IPsec et tunnels GRE professionnels ; WireGuard,
  OpenVPN, L2TP et PPTP restent bloqués.
- La liste personnelle est **vide par défaut** ; `reddit.com`, `x.com`, etc.
  ne sont plus ajoutés implicitement.

**Verrous anti-impulsion.** La phrase tierce est dérivée localement en
PBKDF2-SHA256 (600 000 itérations, sel aléatoire de 16 octets, 12 caractères
minimum) et stockée sous la forme
`pbkdf2-sha256:<itérations>:<sel>:<empreinte>` ; la phrase en clair n’est jamais
conservée. `blocker.conf` et sa baseline sont écrits en `0600` root. Les
scripts `blocker-uninstall` et `blocker-edit` ignorent toute variable
d’environnement `BLOCKER_COOLING_OFF_HOURS`, `BLOCKER_PARTNER_HASH` ou
`BLOCKER_PARTNER_SHA256` et ne lisent ces valeurs que dans la configuration
protégée. `blocker-lockdown-user <admin> <daily>` vérifie qu’un administrateur
actif existe, retire le compte quotidien de `sudo`, `wheel`, `docker` et `lxd`,
refuse les règles sudoers explicites qui lui donnent des droits, verrouille le
mot de passe root, ajoute un drop-in sudoers `zz-blocker-deny-<daily>` validé
par `visudo` et une règle polkit de refus ; l’installateur propose cette
séparation des comptes en mode interactif et `blocker-audit` la contrôle.

Après un redémarrage pendant un délai de réflexion, l’horloge doit être
recoupée avec une référence externe (NTP synchronisé ou en-tête `Date` HTTPS) :
si aucune référence n’est disponible, la demande est réinitialisée et l’action
refusée (fail-closed). La même règle s’applique à la pause entre Phase 1 et
Phase 3 de la désinstallation.

---

## Installation et rollback transactionnel

L’installateur `install-safezone-hardened.sh` :

1. vérifie root, systemd (Alpine), et prend un verrou `flock` ;
2. **instantané** les fichiers, répertoires, liens systemd et états
   `dnsmasq.service`/`nftables.service` existants ; si l’instantané échoue,
   il s’arrête **avant toute mutation** ;
3. installe les dépendances manquantes avec le gestionnaire de paquets de la
   distribution ;
4. crée l’utilisateur système `blocker-adulte` (si absent) et les répertoires ;
5. écrit `blocker.conf`, la baseline et les empreintes, les listes de base et
   personnelle, la configuration dnsmasq/resolved, le dispatcher NetworkManager,
   les trois règles nftables et les inclut dans le fichier de persistance
   (`/etc/nftables.conf`, ou `/etc/sysconfig/nftables.conf` sur RHEL/Atomic) ;
6. installe les hooks initramfs, les templates de policies, les extras, les
   règles auditd et tous les scripts ;
7. écrit les unités systemd, valide dnsmasq, applique les policies, active les
   unités et redémarre `systemd-resolved` ;
8. **point de commit** : une fois le cœur validé, la transaction est acquise et
   la synchronisation initiale des listes est lancée (non fatale si hors ligne).

En cas d’échec avant le point de commit, le trap de sortie exécute le rollback :
arrêt/désactivation des unités, levée des attributs immuables, suppression des
tables nftables, suppression des chemins qui n’existaient pas, restauration
octet par octet des fichiers préexistants, restauration des attributs
immuables, des états `dnsmasq.service`/`nftables.service`, suppression de
l’utilisateur créé, reconstruction de l’initramfs si elle a été lancée, puis
`augenrules --load`, `daemon-reload` et redémarrage de `systemd-resolved`. Le
script affiche `[ROLLBACK] Complete` ou `[ROLLBACK] INCOMPLETE` (l’instantané est
alors conservé pour inspection manuelle).

### Durcissement systemd des unités

Les cinq unités générées (`blocker-resolver.service`, `blocker-guard.service`,
`blocker-list-update.service`, `blocker-selfheal.service`,
`blocker-policies.service`) appliquent `NoNewPrivileges=yes`, `PrivateTmp=yes`,
`ProtectHome=yes`, `ProtectKernelTunables=yes`, `ProtectKernelModules=yes`,
`ProtectControlGroups=yes`, `RestrictSUIDSGID=yes`, `LockPersonality=yes` et
`RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK`.
`ProtectSystem=full` est ajouté aux services en lecture seule
(`blocker-resolver`, `blocker-guard`, `blocker-list-update`) mais volontairement
absent de `blocker-selfheal` et `blocker-policies.service`, qui doivent écrire
dans `/etc`.

### Premier passage sur Silverblue/Atomic

Sur un système `rpm-ostree` où `dnsmasq`, `nft`, `dig`, `curl`, `chattr` ou
`auditctl` manquent, le premier lancement se contente de superposer les paquets
avec `rpm-ostree install --idempotent --allow-inactive` puis s’arrête proprement
en demandant un redémarrage. Aucun fichier SafeZone n’étant encore écrit,
`TX_STARTED` est remis à `0` juste avant l’appel : le trap de sortie ne produit
donc pas de faux `[ROLLBACK]`. Après redémarrage, relancer le même installateur
termine l’installation.

---

## Emplacements installés

Sur les distributions classiques :

```text
/usr/lib/blocker-adulte/            blocker-safesearch, blocker-list-update,
                                    blocker-guard, blocker-selfheal,
                                    blocker-apply-policies
/usr/share/blocker-adulte/          policies/, extras/
/usr/sbin/                          blocker-audit, blocker-edit,
                                    blocker-uninstall, blocker-lockdown-user
/etc/blocker-adulte/blocker.conf
/etc/dnsmasq.d/blocker-adulte.conf
/etc/systemd/resolved.conf.d/blocker-adulte.conf
/etc/NetworkManager/dispatcher.d/90-blocker-adulte
/etc/nftables/blocker-adulte{,-boot,-tunnels}.nft
/etc/audit/rules.d/blocker-adulte.rules
/etc/systemd/system/blocker-*.service
/etc/systemd/system/blocker-*.timer
/etc/systemd/system/blocker-policies.path
/etc/firefox/policies/policies.json
/etc/opt/chrome/policies/managed/blocker-adulte.json
/etc/chromium/policies/managed/blocker-adulte.json
/etc/opt/chromium/policies/managed/blocker-adulte.json
/etc/brave/policies/managed/blocker-adulte.json
/etc/opt/edge/policies/managed/blocker-adulte.json
/var/lib/blocker-adulte/blocklists/{00-base,01-upstream,05-safesearch,20-combined,50-perso}.conf
/var/lib/blocker-adulte/baseline/{blocker.conf,blocker.conf.sha256,50-perso.conf,50-perso.conf.sha256}
/var/lib/blocker-adulte/unlock-request
/var/lib/blocker-adulte/edit-unlock-request
/run/blocker-adulte/
```

Hooks initramfs selon la distribution :

```text
Debian/Ubuntu   /etc/initramfs-tools/hooks/blocker-adulte
                /etc/initramfs-tools/scripts/init-bottom/blocker-adulte
Fedora/openSUSE /usr/lib/dracut/modules.d/99blocker-adulte/{module-setup.sh,blocker-adulte-prepivot.sh}
Arch            /etc/initcpio/install/blocker-adulte
                /etc/initcpio/hooks/blocker-adulte
                /etc/mkinitcpio.conf (hook ajouté à HOOKS si activé)
Atomic          /etc/dracut.conf.d/99-blocker-adulte.conf
Alpine          (aucun)
```

Sur **Silverblue/Atomic**, remplacer `/usr/lib` par `/usr/local/lib`,
`/usr/share` par `/usr/local/share`, `/usr/sbin` par `/usr/local/sbin`, et
ajouter `/usr/local/sbin/blocker-os-upgrade`.

Extras dans `extras/` : règles OpenSnitch individuelles
`sz-deny-{tor-stack,vpn-binaries,proxies}.json` (plus
`sz-deny-unmanaged-browsers.json` en profil `maximum`), `squid-ssl-bump.conf`,
`e2guardian-bannedurllist` et `vm-preflight-test.sh`. Les règles OpenSnitch
sont déployées dans `/etc/opensnitchd/rules/` si ce répertoire existe.

Fichiers extérieurs modifiés : une ligne `include` dans le fichier de
persistance nftables, et — sur Arch uniquement, avec accord explicite — le hook
`blocker-adulte` dans `/etc/mkinitcpio.conf`. `/etc/hosts` n’est jamais réécrit.

---

## Commandes sur la machine

```bash
sudo /usr/sbin/blocker-audit                     # audit actif complet
sudo /usr/sbin/blocker-edit add-domain <domain>  # blocage instantané
sudo /usr/sbin/blocker-edit remove-domain <domain>  # verrou partenaire + délai
sudo /usr/sbin/blocker-edit commit-config        # nouvelle baseline verrouillée
sudo /usr/lib/blocker-adulte/blocker-list-update # mise à jour des listes
sudo /usr/sbin/blocker-lockdown-user <admin> <daily>
sudo /usr/local/sbin/blocker-os-upgrade         # Atomic uniquement
sudo /usr/sbin/blocker-uninstall <1|2|3|4> [TOKEN]
```

- **`blocker-audit`** vérifie l’intégrité de la baseline, les unités systemd,
  les réponses DNS (blocages, SafeSearch, RR 64/65, stub `systemd-resolved`,
  DNAT `@8.8.8.8`), les tables nftables, les ports DoT/DoH/Tor, les policies et
  overrides Flatpak, les navigateurs non gérés, le dispatcher NetworkManager,
  la séparation des privilèges, auditd, la fraîcheur de `20-combined.conf`, la
  date de dernière réussite des listes (`last success`), les pertes de source
  ou échecs de mise à jour et la présence de fichiers `*.conf` non gérés dans
  `blocklists/`. Code de sortie `0` seulement si aucun échec (`FAIL`) n’est
  relevé.
- **`blocker-edit`** : l’ajout d’un domaine est instantané et met à jour la
  baseline de `50-perso.conf` de façon atomique. Le retrait et
  `commit-config` exigent la phrase tierce (si configurée) et le délai de
  réflexion, puis mettent à jour la baseline correspondante.
- **`blocker-lockdown-user`** vérifie qu’un compte administrateur actif existe
  dans `sudo`/`wheel`, retire le compte quotidien de `sudo`/`wheel`/`docker`/`lxd`,
  refuse les règles sudoers explicites, verrouille le mot de passe root et pose
  les règles de refus sudoers (`zz-blocker-deny-*`) et polkit.
- **`blocker-os-upgrade`** (Atomic) pose un drapeau pendant la mise à jour pour
  que le self-heal ne réapplique pas `chattr +i`, lance `rpm-ostree upgrade`,
  recharge/redémarre les unités et retire le drapeau.

---

## Désinstallation

`blocker-uninstall` s’utilise avec un numéro de phase et un jeton :

```bash
sudo /usr/sbin/blocker-uninstall 1          # affiche un jeton, n’exécute rien
sudo /usr/sbin/blocker-uninstall 1 A7K2M9   # exécute la phase 1
```

Les phases sont strictement ordonnées (`1 → 2 → 3 → 4`) et le jeton est tiré
au hasard à chaque demande puis invalidé après usage. Si un délai de réflexion
est configuré, la première commande écrit
`/var/lib/blocker-adulte/unlock-request` et bloque toute phase jusqu’à
l’expiration : après un redémarrage, si l’horloge ne peut pas être recoupée
avec une référence externe (NTP ou HTTPS), la demande est réinitialisée et la
phase refusée (fail-closed). Si un verrou de phrase tierce PBKDF2-SHA256 est
configuré, la phrase est demandée avant chaque phase.

| Phase | Effet |
|---|---|
| 1 | Pose `/run/blocker-adulte/uninstall-in-progress`, désactive et arrête `blocker-guard`, `blocker-resolver`, les timers et `blocker-policies.path`. Le DNS est coupé jusqu’à la phase 4. |
| 2 | `chattr -i` sur les fichiers protégés, `blocker.conf`, `50-perso.conf` et les copies/empreintes de baseline. |
| 3 | Supprime policies navigateur, overrides Flatpak, règles OpenSnitch, binaires, unités systemd et liens d’activation. |
| 4 | Retire l’inclusion nftables et les 6 tables, les règles auditd, les hooks initramfs (sur Arch, retire uniquement le jeton `blocker-adulte` de `HOOKS` sans restaurer d’ancienne sauvegarde), reconstruit l’initramfs, supprime `/var/lib/blocker-adulte`, l’utilisateur `blocker-adulte`, puis redémarre `systemd-resolved`. |

La **procédure manuelle équivalente** (sans `blocker-uninstall`) est générée
par l’onglet *Désinstallation* de la console (« Voir la procédure manuelle ») :
elle couvre les quatre phases avec les chemins et commandes adaptés à la
distribution sélectionnée. Le script `blocker-uninstall` lui-même n’accepte pas
d’option `--manual`.

---

## Tests et CI

```bash
npm ci
npm run check:scripts    # vérifie src/data/scripts/*.sh <-> scriptTemplates.ts
npm test                 # node tests/verify_all.mjs
npm run lint             # tsc --noEmit
npm run build            # vite build
npm run check            # lint + tests + build
node tests/verify_all.mjs --export-dir /tmp/safezone-ci
node tests/verify_all.mjs --export-vm-dir /tmp/safezone-vm-installers
```

`tests/verify_all.mjs` génère les scripts réels depuis les modules TypeScript
et exécute :

- validation des 6 profils OS × 3 profils de durcissement : `bash -n`, `sh -n`
  (hooks initramfs), JSON navigateurs/OpenSnitch, règles nftables, unités
  systemd (y compris le durcissement et l’exception d’écriture `/etc`),
  règles auditd, extraction des heredocs ;
- tests fonctionnels Bash sandboxés avec mocks : installeur et rollback
  (échec nft, dnsmasq, apply-policies, mkinitcpio, snapshot, restauration),
  premier passage Atomic `rpm-ostree` (`atomic-layering`), parseurs de listes,
  SafeSearch, guard (y compris le verrou `list-update-in-progress`),
  self-heal, `blocker-list-update` (perte de source, taille maximale, statut et
  dernière réussite), `blocker-edit`, `blocker-apply-policies`,
  `blocker-audit`, `blocker-uninstall`, `blocker-lockdown-user`,
  `blocker-os-upgrade`, dispatcher NetworkManager, `vm-preflight-test.sh` ;
- tests unitaires des évaluateurs et validateurs (domaines, IP, URL, probes,
  composants, procédure manuelle) ;
- contrôles structurels des scripts (`src/data/scripts/*.sh` analysables
  directement, `scriptTemplates.ts` synchronisé, `managedFiles.ts` comme
  registre unique des fichiers gérés), de `LICENSE`, du lockfile npm, du
  harnais VM et des workflows (`tests/vm/`, `.github/workflows/vm-tests.yml`,
  `.github/workflows/vm-container-tests.yml`).

`--export-vm-dir` exporte les 21 installateurs
`install-<famille>-<profil>.sh` (7 familles VM × 3 profils ; la famille VM
`ubuntu` réutilise le profil installateur `debian`) utilisés par le harnais VM.

La CI GitHub Actions (`.github/workflows/ci.yml`) exécute sous Node 22 :
`npm ci` (dépendances épinglées par `package-lock.json`), `npm run
check:scripts`, `npm run lint`, `node tests/verify_all.mjs --export-dir
/tmp/safezone-ci`, `npm run build`, puis sur runner Ubuntu avec de vrais
outils : `shellcheck -S warning` sur les gabarits `src/data/scripts/*.sh` et
sur les scripts générés, `nft -c -f` sur les trois règles nftables,
`dnsmasq --test` sur la configuration générée et validation JSON + regex des
règles OpenSnitch.

### Tests réels en VM (QEMU/KVM)

Le workflow `.github/workflows/vm-tests.yml` s’exécute chaque dimanche à
03:17 UTC (`schedule`) et reste déclenchable manuellement
(`workflow_dispatch`, filtres `family` et `profile`). Il exporte les 21
installateurs puis lance un job par famille. Le workflow
`.github/workflows/vm-container-tests.yml` (Docker/libvirt) est planifié chaque
dimanche à 04:43 UTC. Chaque VM démarre une image cloud officielle
(QEMU/KVM si `/dev/kvm` est disponible, sinon repli TCG documenté) :

| Famille | Image | Provisionnement |
|---|---|---|
| `ubuntu` | Ubuntu 26.04 LTS cloudimg amd64 | cloud-init NoCloud |
| `debian` | Debian 13 genericcloud amd64 | cloud-init NoCloud |
| `rhel` | Fedora Cloud Base 43 | cloud-init NoCloud |
| `arch` | Arch Linux cloudimg | cloud-init NoCloud |
| `suse` | openSUSE Tumbleweed Minimal VM Cloud | cloud-init NoCloud |
| `alpine` | Alpine 3.25 cloudinit | cloud-init NoCloud |
| `atomic` | Fedora Silverblue 45 QCOW2 | Ignition via `-fw_cfg opt/com.coreos/config` |

`tests/vm/run-vm-test.sh` télécharge l’image, vérifie son empreinte SHA-256 ou
SHA-512, crée un overlay `qcow2` et une clé SSH éphémère, expose SSH par
redirection de port et collecte les journaux série/QEMU/invité en artefacts.
`tests/vm/guest-test.sh` exécute, pour chaque profil :

- `alpine` (scénario prévu, **non validé en VM** : l’image cloud échoue au
  démarrage/SSH dans le harnais) : vérifie que l’installateur s’arrête proprement
  sans systemd (`Alpine/OpenRC without systemd detected`) et sans aucune
  mutation ;
- `atomic` (scénario prévu, **non validé en VM** : le harnais échoue au
  démarrage GRUB) : premier passage `rpm-ostree install` sans faux rollback,
  redémarrage de la VM, seconde passe après redémarrage ;
- familles systemd : rollback injecté (wrapper `nft` qui échoue une fois sur
  `nft -f`), vérification de la restauration octet par octet du fichier de
  persistance et de l’absence de résidus, installation réelle,
  `vm-preflight-test.sh --post`, `blocker-audit`, test comportemental du guard
  avec `kill -STOP` sur `dnsmasq` (verrou `list-update-in-progress` frais
  ignoré, verrou de plus de 15 min réparé), contrôle du statut de liste injecté
  via `blocker-audit` (date `last success`, perte de source et échec signalés
  sans faire échouer l’audit), quarantaine d’un `99-exceptions.conf` non géré
  par `blocker-selfheal`, réinstallation idempotente, second audit, puis
  désinstallation en 4 phases avec jetons et `BLOCKER_COOLING_OFF_HOURS=0`,
  enfin contrôle de l’absence de résidus.

Ces tests VM sont marqués expérimentaux pour `alpine` et `atomic`
(`continue-on-error`) ; les familles essentielles (`ubuntu`, `debian`, `rhel`,
`arch`, `suse`) sont bloquantes. Un échec des jobs `alpine`/`atomic` ne signale
pas une régression SafeZone : ce sont des limitations connues du harnais
(démarrage/SSH de l’image cloud Alpine, GRUB sur Silverblue) et ces familles ne
sont **pas** présentées comme validées en VM. Ces tests nécessitent un runner
avec QEMU/KVM et un accès réseau ; en cas d’absence de `/dev/kvm`, le repli TCG
est beaucoup plus lent.

---

## Limites connues

Limites permanentes, affichées par la console :

- un accès root, un Live USB ou un autre système contourne tout filtre local ;
- l’accès direct par adresse IP échappe au filtrage DNS ;
- un point d’accès DoH privé sur une IP inconnue passerait ;
- un VPN ou proxy chiffré sur le port TCP 443 est indiscernable d’un HTTPS
  normal ;
- Tor via des bridges obfs4/Snowflake saisis à la main contourne les autorités
  publiques ;
- un autre appareil (téléphone, partage 4G) est hors de portée ;
- le contenu adulte hébergé sur des plateformes généralistes (Reddit, X,
  Tumblr, Discord…) n’est pas filtrable par DNS : utilisez la liste
  personnelle (`blocker-edit add-domain`).

Limites techniques :

- `chattr +i` exige un système de fichiers compatible (ext4, xfs, btrfs) ; sur
  les autres, l’immuabilité est ignorée sans bloquer les autres composants.
- Les navigateurs Snap/Flatpak peuvent ignorer les policies selon leur version
  (vérifier `about:policies` / `chrome://policy`).
- Silverblue/Atomic : le composant 4 reste dégradé tant qu’un module dracut
  pré-pivot personnalisé n’est pas empaqueté et activé via
  `rpm-ostree initramfs --enable`.
- Alpine : pas de hook initramfs (composant 4 dégradé) et OpenRC n’est pas
  supporté.
- Le DNS IPv6 en clair est supprimé (forçant IPv4 vers `127.0.0.1:53`) plutôt
  que redirigé.
- auditd peut nécessiter `audit=1` sur la ligne de commande du noyau pour
  collecter réellement les événements.
- les tests VM s’appuient sur des images cloud officielles ; ils ne couvrent
  pas toutes les variantes matérielles ni les pare-feu d’entreprise, et les
  familles `alpine` et `atomic` sont marquées expérimentales (repli TCG possible
  si KVM manque) avec des échecs connus du harnais : démarrage/SSH de l’image
  cloud Alpine et GRUB sur Silverblue.

---

## Dépannage

| Symptôme | Piste |
|---|---|
| Plus aucune résolution DNS | `systemctl status blocker-resolver`, `journalctl -u blocker-resolver -n 50`, `dnsmasq --test --conf-file=/etc/dnsmasq.d/blocker-adulte.conf`, `nft list table ip blocker_adulte_nat` |
| Un fichier protégé résiste à la suppression | `sudo chattr -i <fichier>` ou passer par `blocker-uninstall` (phase 2) |
| Un site légitime est bloqué | S’il vient de la liste personnelle : `sudo /usr/sbin/blocker-edit remove-domain <domaine>` (soumis à la phrase tierce et au délai). Aucun fichier d’exception n’est accepté dans `blocklists/` : un `*.conf` inconnu y est mis en quarantaine par le self-heal et signalé en échec par `blocker-audit`. Un domaine d’une liste agrégée ne se retire pas à l’unité (choix de conception) : ajustez les sources via `blocker-edit commit-config` |
| Un navigateur ignore sa policy | `about:policies` (Firefox) ou `chrome://policy` (Chromium) ; relancer `blocker-apply-policies` |
| Composant 4 dégradé sur Arch | Activer `BLOCKER_MKINITCPIO_HOOK` dans la console, réexporter et réinstaller, ou ajouter `blocker-adulte` à `HOOKS` puis `mkinitcpio -P` |
| auditd installé mais aucun événement | Vérifier `auditctl -s` ; ajouter `audit=1` à la ligne de commande du noyau |
| Vérifier que tout est propre | `sudo /usr/sbin/blocker-audit` puis, après désinstallation, `find / -xdev -name '*blocker-adulte*'`, `systemctl list-units --all 'blocker-*'`, `nft list ruleset \| grep blocker` |

---

## Licence

Domaine public / CC0 1.0 Universal — voir le fichier [`LICENSE`](LICENSE). Outil personnel, fourni sans garantie.
