# blocker-adulte — placement des fichiers
#
# Ce Makefile est l'unique endroit qui decide OU va chaque fichier. install.sh et
# le paquet .deb l'utilisent tous les deux, ce qui garantit que les deux voies
# d'installation produisent exactement la meme arborescence.
#
#   make install DESTDIR=/            installation directe
#   make install DESTDIR=debian/tmp   construction du paquet
#
# Aucun fichier n'est place ailleurs que dans les chemins listes ci-dessous, et
# cette liste est reprise telle quelle dans le tableau du README.

SHELL    = /bin/sh
DESTDIR ?=

prefix      = /usr
libdir      = $(prefix)/lib/blocker-adulte
sharedir    = $(prefix)/share/blocker-adulte
docdir      = $(prefix)/share/doc/blocker-adulte
sbindir     = $(prefix)/sbin

# Repertoire des unites systemd. Il vaut /usr/lib/systemd/system sur toute
# distribution usr-merge (toutes les recentes) et /lib/systemd/system sur les
# plus anciennes. On le demande a systemd plutot que de le supposer ; le repli
# ne sert que si pkg-config est absent de la machine de construction.
unitdir    ?= $(shell pkg-config --variable=systemdsystemunitdir systemd 2>/dev/null || \
                      ([ -d /usr/lib/systemd/system ] && echo /usr/lib/systemd/system) || \
                      echo /lib/systemd/system)

INSTALL      = install
INSTALL_PROG = $(INSTALL) -m 0755
INSTALL_DATA = $(INSTALL) -m 0644
INSTALL_DIR  = $(INSTALL) -d -m 0755

.PHONY: all install uninstall check deb clean

all:
	@echo "Rien a compiler. Utiliser : make install DESTDIR=..."

install:
	# --- Executables et bibliotheque partagee -----------------------------
	$(INSTALL_DIR) $(DESTDIR)$(libdir)
	$(INSTALL_DATA) lib/blocker-common.sh        $(DESTDIR)$(libdir)/blocker-common.sh
	$(INSTALL_DATA) lib/blocker-os.sh            $(DESTDIR)$(libdir)/blocker-os.sh
	$(INSTALL_DATA) lib/blocker-i18n.sh          $(DESTDIR)$(libdir)/blocker-i18n.sh
	$(INSTALL_DATA) lib/blocker-delai.sh         $(DESTDIR)$(libdir)/blocker-delai.sh
	$(INSTALL_DATA) lib/blocker-listes.sh        $(DESTDIR)$(libdir)/blocker-listes.sh
	$(INSTALL_PROG) bin/blocker-configure        $(DESTDIR)$(libdir)/blocker-configure
	$(INSTALL_PROG) bin/blocker-guard            $(DESTDIR)$(libdir)/blocker-guard
	$(INSTALL_PROG) bin/blocker-resolver-run     $(DESTDIR)$(libdir)/blocker-resolver-run
	$(INSTALL_PROG) bin/blocker-selfheal         $(DESTDIR)$(libdir)/blocker-selfheal
	$(INSTALL_PROG) bin/blocker-list-update      $(DESTDIR)$(libdir)/blocker-list-update
	$(INSTALL_PROG) bin/blocker-safesearch       $(DESTDIR)$(libdir)/blocker-safesearch
	$(INSTALL_PROG) bin/blocker-upstream        $(DESTDIR)$(libdir)/blocker-upstream
	$(INSTALL_PROG) bin/blocker-doh-refresh     $(DESTDIR)$(libdir)/blocker-doh-refresh
	$(INSTALL_PROG) bin/blocker-apply-policies   $(DESTDIR)$(libdir)/blocker-apply-policies
	$(INSTALL_PROG) bin/blocker-apply-nftables   $(DESTDIR)$(libdir)/blocker-apply-nftables
	$(INSTALL_PROG) bin/blocker-base-rules       $(DESTDIR)$(libdir)/blocker-base-rules
	$(INSTALL_PROG) bin/blocker-categories       $(DESTDIR)$(libdir)/blocker-categories
	$(INSTALL_PROG) bin/blocker-rapport          $(DESTDIR)$(libdir)/blocker-rapport

	# --- Script de desinstallation, dans le PATH de root ------------------
	$(INSTALL_DIR) $(DESTDIR)$(sbindir)
	$(INSTALL_PROG) blocker-uninstall.sh         $(DESTDIR)$(sbindir)/blocker-uninstall
	$(INSTALL_PROG) bin/blocker-status           $(DESTDIR)$(sbindir)/blocker-status
	$(INSTALL_PROG) bin/blocker-update           $(DESTDIR)$(sbindir)/blocker-update
	$(INSTALL_PROG) bin/blocker-block            $(DESTDIR)$(sbindir)/blocker-block
	$(INSTALL_PROG) bin/blocker-delai            $(DESTDIR)$(sbindir)/blocker-delai

	# --- Unites systemd ----------------------------------------------------
	$(INSTALL_DIR) $(DESTDIR)$(unitdir)
	$(INSTALL_DATA) systemd/blocker-resolver.service     $(DESTDIR)$(unitdir)/
	$(INSTALL_DATA) systemd/blocker-guard.service        $(DESTDIR)$(unitdir)/
	$(INSTALL_DATA) systemd/blocker-selfheal.service     $(DESTDIR)$(unitdir)/
	$(INSTALL_DATA) systemd/blocker-selfheal.timer       $(DESTDIR)$(unitdir)/
	$(INSTALL_DATA) systemd/blocker-list-update.service  $(DESTDIR)$(unitdir)/
	$(INSTALL_DATA) systemd/blocker-list-update.timer    $(DESTDIR)$(unitdir)/
	$(INSTALL_DATA) systemd/blocker-policies.path        $(DESTDIR)$(unitdir)/
	$(INSTALL_DATA) systemd/blocker-policies.service     $(DESTDIR)$(unitdir)/
	$(INSTALL_DATA) systemd/blocker-rapport.service      $(DESTDIR)$(unitdir)/
	$(INSTALL_DATA) systemd/blocker-rapport.timer        $(DESTDIR)$(unitdir)/

	# --- Modeles de configuration -----------------------------------------
	# Les fichiers reels dans /etc sont poses par blocker-configure, pas par
	# dpkg : cela evite qu'un fichier rendu immuable (chattr +i) bloque une
	# mise a jour ou une purge du paquet.
	$(INSTALL_DIR) $(DESTDIR)$(sharedir)/conf
	$(INSTALL_DATA) etc/dnsmasq.d/blocker-adulte.conf \
		$(DESTDIR)$(sharedir)/conf/dnsmasq-blocker-adulte.conf
	$(INSTALL_DATA) etc/nftables/blocker-adulte.nft \
		$(DESTDIR)$(sharedir)/conf/nftables-blocker-adulte.nft
	$(INSTALL_DATA) etc/nftables/blocker-adulte-tunnels.nft \
		$(DESTDIR)$(sharedir)/conf/nftables-blocker-adulte-tunnels.nft
	$(INSTALL_DATA) etc/systemd/resolved.conf.d/blocker-adulte.conf \
		$(DESTDIR)$(sharedir)/conf/resolved-blocker-adulte.conf
	$(INSTALL_PROG) etc/NetworkManager/dispatcher.d/90-blocker-adulte \
		$(DESTDIR)$(sharedir)/conf/90-blocker-adulte
	$(INSTALL_DATA) audit/blocker-adulte.rules \
		$(DESTDIR)$(sharedir)/conf/audit-blocker-adulte.rules
	$(INSTALL_DATA) share/conf/blocker.conf \
		$(DESTDIR)$(sharedir)/conf/blocker.conf
	$(INSTALL_DATA) pacman/95-blocker-adulte.hook \
		$(DESTDIR)$(sharedir)/conf/pacman-95-blocker-adulte.hook

	# --- Modeles de policies navigateur ------------------------------------
	$(INSTALL_DIR) $(DESTDIR)$(sharedir)/policies
	$(INSTALL_DATA) etc/firefox-policies/policies.json \
		$(DESTDIR)$(sharedir)/policies/firefox-policies.json
	$(INSTALL_DATA) etc/chrome-policies/blocker-adulte.json \
		$(DESTDIR)$(sharedir)/policies/chrome-policies.json
	$(INSTALL_DATA) etc/chromium-policies/blocker-adulte.json \
		$(DESTDIR)$(sharedir)/policies/chromium-policies.json
	$(INSTALL_DATA) etc/brave-policies/blocker-adulte.json \
		$(DESTDIR)$(sharedir)/policies/brave-policies.json
	$(INSTALL_DATA) etc/edge-policies/blocker-adulte.json \
		$(DESTDIR)$(sharedir)/policies/edge-policies.json
	$(INSTALL_DATA) etc/vivaldi-policies/blocker-adulte.json \
		$(DESTDIR)$(sharedir)/policies/vivaldi-policies.json

	# --- Hooks initramfs (modeles ; poses par blocker-configure) ------------
	# Trois generateurs d'images selon la distribution : initramfs-tools
	# (Debian, Ubuntu), dracut (Fedora, RHEL, openSUSE), mkinitcpio (Arch).
	# Les trois embarquent les memes deux fichiers, produits par les memes deux
	# scripts ; seuls les points d'accroche different.
	$(INSTALL_DIR) $(DESTDIR)$(sharedir)/initramfs
	$(INSTALL_PROG) initramfs-hook/blocker-adulte-hook \
		$(DESTDIR)$(sharedir)/initramfs/blocker-adulte-hook
	$(INSTALL_PROG) initramfs-hook/blocker-adulte-init-bottom \
		$(DESTDIR)$(sharedir)/initramfs/blocker-adulte-init-bottom
	$(INSTALL_PROG) initramfs-hook/blocker-load-rules \
		$(DESTDIR)$(sharedir)/initramfs/blocker-load-rules
	$(INSTALL_PROG) dracut/module-setup.sh \
		$(DESTDIR)$(sharedir)/initramfs/dracut-module-setup.sh
	$(INSTALL_PROG) dracut/blocker-adulte-prepivot.sh \
		$(DESTDIR)$(sharedir)/initramfs/dracut-blocker-adulte-prepivot.sh
	$(INSTALL_PROG) mkinitcpio/blocker-adulte-install \
		$(DESTDIR)$(sharedir)/initramfs/mkinitcpio-blocker-adulte-install
	$(INSTALL_PROG) mkinitcpio/blocker-adulte-hook \
		$(DESTDIR)$(sharedir)/initramfs/mkinitcpio-blocker-adulte-hook

	# --- Liste de blocage de base ------------------------------------------
	$(INSTALL_DIR) $(DESTDIR)$(sharedir)/blocklists
	$(INSTALL_DATA) share/blocklists/00-base.conf \
		$(DESTDIR)$(sharedir)/blocklists/00-base.conf

	# --- Categories de blocage livrees -------------------------------------
	$(INSTALL_DIR) $(DESTDIR)$(sharedir)/categories
	$(INSTALL_DATA) share/categories/moteurs-sans-filtre.liste \
		$(DESTDIR)$(sharedir)/categories/moteurs-sans-filtre.liste
	$(INSTALL_DATA) share/categories/frontends-alternatifs.liste \
		$(DESTDIR)$(sharedir)/categories/frontends-alternatifs.liste
	$(INSTALL_DATA) share/categories/reseaux-sociaux.liste \
		$(DESTDIR)$(sharedir)/categories/reseaux-sociaux.liste
	$(INSTALL_DATA) share/categories/chat-video.liste \
		$(DESTDIR)$(sharedir)/categories/chat-video.liste
	$(INSTALL_DATA) share/categories/streaming.liste \
		$(DESTDIR)$(sharedir)/categories/streaming.liste

	# --- Tests --------------------------------------------------------------
	$(INSTALL_DIR) $(DESTDIR)$(sharedir)/tests
	$(INSTALL_PROG) tests/test_dns_leak.sh              $(DESTDIR)$(sharedir)/tests/
	$(INSTALL_PROG) tests/test_doh_blocked.sh           $(DESTDIR)$(sharedir)/tests/
	$(INSTALL_PROG) tests/test_watchdog_cross_restart.sh $(DESTDIR)$(sharedir)/tests/
	$(INSTALL_PROG) tests/test_browser_reinstall.sh     $(DESTDIR)$(sharedir)/tests/
	$(INSTALL_PROG) tests/test_recovery_mode_hook.sh    $(DESTDIR)$(sharedir)/tests/
	$(INSTALL_PROG) tests/test_no_hidden_files.sh       $(DESTDIR)$(sharedir)/tests/
	$(INSTALL_PROG) tests/test_safesearch.sh           $(DESTDIR)$(sharedir)/tests/
	$(INSTALL_PROG) tests/test_uninstall_phases.sh     $(DESTDIR)$(sharedir)/tests/
	$(INSTALL_PROG) tests/test_portabilite.sh           $(DESTDIR)$(sharedir)/tests/
	$(INSTALL_PROG) tests/test_i18n.sh                  $(DESTDIR)$(sharedir)/tests/
	$(INSTALL_PROG) tests/test_delai.sh                 $(DESTDIR)$(sharedir)/tests/
	$(INSTALL_PROG) tests/test_listes.sh                $(DESTDIR)$(sharedir)/tests/
	$(INSTALL_PROG) tests/test_coherence.sh             $(DESTDIR)$(sharedir)/tests/
	$(INSTALL_PROG) tests/test_nftables_reference.sh    $(DESTDIR)$(sharedir)/tests/
	$(INSTALL_PROG) tests/run_all.sh                    $(DESTDIR)$(sharedir)/tests/

	# --- Documentation ------------------------------------------------------
	# Le README est aussi la reference du test test_no_hidden_files.sh : il doit
	# etre installe sur la machine, pas seulement present dans le depot.
	$(INSTALL_DIR) $(DESTDIR)$(docdir)
	$(INSTALL_DATA) README.md $(DESTDIR)$(docdir)/README.md
	$(INSTALL_DATA) README.en.md $(DESTDIR)$(docdir)/README.en.md

uninstall:
	@echo "Ne pas utiliser « make uninstall »."
	@echo "La desinstallation commence par une demande, soumise a un delai :"
	@echo "  sudo blocker-uninstall --etat       # ou en est-on"
	@echo "  sudo blocker-uninstall --demander   # deposer la demande"
	@echo "  sudo blocker-uninstall --manuel     # procedure manuelle equivalente"
	@exit 1

# Verification syntaxique de tous les scripts du depot.
check:
	@erreurs=0; \
	for f in install.sh blocker-uninstall.sh retrait-immediat.sh bin/* lib/*.sh tests/*.sh \
	         etc/NetworkManager/dispatcher.d/90-blocker-adulte \
	         initramfs-hook/* debian/postinst debian/prerm debian/postrm; do \
		[ -f "$$f" ] || continue; \
		if head -1 "$$f" | grep -q 'bin/sh'; then sh -n "$$f" || erreurs=1; \
		else bash -n "$$f" || erreurs=1; fi; \
	done; \
	if command -v shellcheck >/dev/null 2>&1; then \
		shellcheck -x -S warning -e SC2034 \
			install.sh blocker-uninstall.sh bin/* lib/*.sh tests/*.sh \
			etc/NetworkManager/dispatcher.d/90-blocker-adulte \
			|| erreurs=1; \
		shellcheck -S warning -e SC2034 -s sh \
			initramfs-hook/* dracut/blocker-adulte-prepivot.sh \
			mkinitcpio/blocker-adulte-hook \
			debian/postinst debian/prerm debian/postrm \
			|| erreurs=1; \
		shellcheck -S warning -e SC2034,SC2154,SC2148 \
			dracut/module-setup.sh mkinitcpio/blocker-adulte-install \
			|| erreurs=1; \
	else \
		echo "shellcheck absent : analyse statique ignoree (apt install shellcheck)."; \
	fi; \
	if command -v python3 >/dev/null 2>&1; then \
		for f in etc/*-policies/*.json; do \
			python3 -c "import json,sys; json.load(open(sys.argv[1]))" "$$f" || erreurs=1; \
		done; \
	else \
		echo "python3 absent : validation JSON ignoree."; \
	fi; \
	if [ "$$erreurs" -eq 0 ]; then echo "OK : syntaxe des scripts et des JSON valide."; \
	else echo "ECHEC : voir les erreurs ci-dessus."; exit 1; fi

# Construction du paquet .deb (composant 5). Le paquet produit est depose dans
# le repertoire parent, comme le veut la convention Debian.
deb:
	@command -v dpkg-buildpackage >/dev/null 2>&1 || { \
		echo "dpkg-buildpackage absent : sudo apt install build-essential debhelper devscripts"; \
		exit 1; }
	dpkg-buildpackage -us -uc -b
	@echo
	@echo "Paquet construit dans le repertoire parent. Installation :"
	@echo "  sudo apt install ../blocker-adulte_*.deb"

clean:
	rm -rf debian/tmp debian/blocker-adulte debian/.debhelper \
	       debian/files debian/*.substvars debian/*.debhelper.log
