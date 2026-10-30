#!/bin/bash
# Retrait immediat et complet de blocker-adulte, sans le delai de
# blocker-uninstall. A lancer depuis le depot : sudo bash retrait-immediat.sh
set -u
[ "$(id -u)" -eq 0 ] || { echo "Lancer avec sudo : sudo bash $0"; exit 1; }

UNITES="blocker-guard.service blocker-resolver.service blocker-selfheal.timer
blocker-selfheal.service blocker-list-update.timer blocker-list-update.service
blocker-policies.path blocker-policies.service blocker-rapport.timer blocker-rapport.service"

echo "== 1. Arret de tout ce qui repare (masque puis arrete, pour qu'aucun ne relance l'autre)"
for _ in 1 2 3; do
    # shellcheck disable=SC2086
    systemctl mask --now ${UNITES} >/dev/null 2>&1
    # Seulement les scripts de l'outil lances par bash, rien d'autre.
    pkill -f '^(/usr)?/bin/bash /usr/lib/blocker-adulte/blocker-' 2>/dev/null
    pkill -u blocker-adulte dnsmasq 2>/dev/null
    sleep 1
    actifs=0
    for u in blocker-guard.service blocker-resolver.service; do
        systemctl is-active --quiet "$u" 2>/dev/null && actifs=1
    done
    [ "$actifs" -eq 0 ] && break
done

echo "== 2. Levee de l'immuabilite"
POLICIES="/etc/firefox/policies/policies.json
/etc/firefox-esr/policies/policies.json
/etc/librewolf/policies/policies.json
/etc/waterfox/policies/policies.json
/etc/floorp/policies/policies.json
/etc/opt/chrome/policies/managed/blocker-adulte.json
/etc/chromium/policies/managed/blocker-adulte.json
/etc/chromium-browser/policies/managed/blocker-adulte.json
/etc/opt/chromium/policies/managed/blocker-adulte.json
/etc/brave/policies/managed/blocker-adulte.json
/etc/opt/edge/policies/managed/blocker-adulte.json
/etc/vivaldi/policies/managed/blocker-adulte.json"
for f in /etc/hosts /etc/nftables/blocker-adulte.nft /etc/nftables/blocker-adulte-tunnels.nft \
         /etc/dnsmasq.d/blocker-adulte.conf /etc/systemd/resolved.conf.d/blocker-adulte.conf \
         /etc/NetworkManager/dispatcher.d/90-blocker-adulte ${POLICIES}; do
    [ -e "$f" ] && chattr -i "$f" 2>/dev/null
done
[ -d /var/lib/blocker-adulte ] && chattr -R -i -a /var/lib/blocker-adulte 2>/dev/null

echo "== 3. Dispatcher NetworkManager, regles reseau, DNS"
rm -f /etc/NetworkManager/dispatcher.d/90-blocker-adulte
for t in "ip blocker_adulte_nat" "ip6 blocker_adulte_nat" "inet blocker_adulte" \
         "inet blocker_adulte_tunnels" "ip blocker_adulte_base_nat" "inet blocker_adulte_base"; do
    # shellcheck disable=SC2086
    nft delete table $t 2>/dev/null
done
for f in /etc/nftables.conf /etc/sysconfig/nftables.conf; do
    if [ -e "$f" ] && grep -q 'blocker-adulte' "$f"; then
        cp -a "$f" "$f.avant-retrait-blocker"
        sed -i '/blocker-adulte/d' "$f"
    fi
done
rm -f /etc/systemd/resolved.conf.d/blocker-adulte.conf
systemctl restart systemd-resolved 2>/dev/null

echo "== 4. Fichiers"
for f in ${POLICIES}; do
    rm -f "$f"
    d="$(dirname "$f")"
    [ -d "$d" ] && [ -z "$(ls -A "$d" 2>/dev/null)" ] && rmdir "$d"
done
rm -rf /usr/lib/blocker-adulte /usr/share/blocker-adulte /usr/share/doc/blocker-adulte \
       /etc/blocker-adulte /var/lib/blocker-adulte /run/blocker-adulte
rm -f /usr/sbin/blocker-uninstall /usr/sbin/blocker-status /usr/sbin/blocker-update \
      /usr/sbin/blocker-block /usr/sbin/blocker-delai
rm -f /etc/dnsmasq.d/blocker-adulte.conf /etc/nftables/blocker-adulte.nft \
      /etc/nftables/blocker-adulte-tunnels.nft /etc/pacman.d/hooks/95-blocker-adulte.hook
rm -f /usr/lib/systemd/system/blocker-* /lib/systemd/system/blocker-* \
      /etc/systemd/system/blocker-* /etc/systemd/system/*.wants/blocker-*
systemctl daemon-reload 2>/dev/null
systemctl reset-failed 2>/dev/null

echo "== 5. Journalisation auditd"
if [ -e /etc/audit/rules.d/blocker-adulte.rules ]; then
    rm -f /etc/audit/rules.d/blocker-adulte.rules
    command -v augenrules >/dev/null 2>&1 && augenrules --load >/dev/null 2>&1
fi

echo "== 6. Hook initramfs (sinon le DNS serait coupe au prochain demarrage) — 1 a 2 minutes"
rm -rf /etc/initramfs-tools/hooks/blocker-adulte /etc/initramfs-tools/scripts/init-bottom/blocker-adulte \
       /usr/lib/dracut/modules.d/99blocker-adulte /etc/initcpio/install/blocker-adulte \
       /etc/initcpio/hooks/blocker-adulte
if [ -e /etc/mkinitcpio.conf ] && grep -qE '^HOOKS=.*blocker-adulte' /etc/mkinitcpio.conf; then
    sed -i -E 's/^(HOOKS=.*)[[:space:]]+blocker-adulte/\1/' /etc/mkinitcpio.conf
fi
if command -v update-initramfs >/dev/null 2>&1 && [ -d /etc/initramfs-tools ]; then
    update-initramfs -u >/dev/null 2>&1 && echo "   initramfs reconstruit"
elif command -v dracut >/dev/null 2>&1; then
    dracut --force --regenerate-all >/dev/null 2>&1 && echo "   initramfs reconstruit"
elif command -v mkinitcpio >/dev/null 2>&1; then
    mkinitcpio -P >/dev/null 2>&1 && echo "   initramfs reconstruit"
fi

echo "== 7. Utilisateur systeme et reseau"
userdel blocker-adulte 2>/dev/null
groupdel blocker-adulte 2>/dev/null
systemctl restart NetworkManager 2>/dev/null

echo
echo "== Verification"
reste="$(find / -xdev \( -path /proc -o -path /sys -o -path /home -o -path /tmp \) -prune -o \
         -name '*blocker-adulte*' -print 2>/dev/null | grep -v 'avant-')"
if [ -z "$reste" ]; then echo "   aucun fichier restant"; else echo "   restant :"; echo "$reste" | sed 's/^/     /'; fi
if nft list ruleset 2>/dev/null | grep -q blocker_adulte; then echo "   ATTENTION : des regles nftables restent"; else echo "   aucune regle nftables restante"; fi
if getent passwd blocker-adulte >/dev/null; then echo "   ATTENTION : l'utilisateur blocker-adulte existe encore"; fi
echo
echo "Termine. Redemarrez le PC pour repartir d'un etat propre."
