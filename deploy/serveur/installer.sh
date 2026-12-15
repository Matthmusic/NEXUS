#!/bin/bash
# Installation du serveur NEXUS dans un conteneur Debian (a lancer en root).
#   bash installer.sh [tag]   (defaut : derniere version publiee)
# Les donnees (prices.json, users.json, normes...) vont dans /srv/nexus-data.
set -euo pipefail
DEPOT=https://github.com/Matthmusic/NEXUS.git

command -v node >/dev/null || { curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs; }
command -v git >/dev/null || apt-get install -y git
id nexus >/dev/null 2>&1 || useradd --system --home-dir /srv/nexus-data --shell /usr/sbin/nologin nexus
mkdir -p /srv/nexus-data
chown -R nexus:nexus /srv/nexus-data

[ -d /opt/nexus/.git ] || git clone --quiet "$DEPOT" /opt/nexus
cd /opt/nexus
git fetch --quiet --tags --force origin
tag=${1:-$(git tag -l 'v*' --sort=-v:refname | head -1)}
git -c advice.detachedHead=false checkout --quiet --force "$tag"
npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error

install -m 644 deploy/serveur/nexus-serveur.service deploy/serveur/nexus-maj.service deploy/serveur/nexus-maj.timer /etc/systemd/system/
chmod +x deploy/serveur/mettre-a-jour.sh
systemctl daemon-reload
systemctl enable --now nexus-serveur nexus-maj.timer
sleep 3
curl -fsS http://127.0.0.1:5602/sante && echo && echo "Serveur NEXUS $tag installe."
