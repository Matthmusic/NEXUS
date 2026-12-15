#!/bin/bash
# Sauvegarde la base puis installe la derniere version publiee (tag v*) de NEXUS.
set -euo pipefail
DONNEES=/srv/nexus-data
CODE=/opt/nexus

# 1. Sauvegarde du jour (30 jours conserves)
jour=$(date +%F)
mkdir -p "$DONNEES/sauvegardes"
tar -czf "$DONNEES/sauvegardes/base-$jour.tar.gz" -C "$DONNEES" prices.json users.json admin.log 2>/dev/null || true
chown -R nexus:nexus "$DONNEES/sauvegardes"
find "$DONNEES/sauvegardes" -name 'base-*.tar.gz' -mtime +30 -delete
find "$DONNEES/backups" -name 'prices-*.json' -mtime +90 -delete 2>/dev/null || true

# 2. Mise a jour du code
cd "$CODE"
git fetch --quiet --tags --force origin
derniere=$(git tag -l 'v*' --sort=-v:refname | head -1)
actuelle=$(git describe --tags --exact-match 2>/dev/null || echo aucune)
if [ -z "$derniere" ] || [ "$derniere" = "$actuelle" ]; then
  echo "NEXUS deja a jour ($actuelle)"
  exit 0
fi
echo "NEXUS : $actuelle -> $derniere"
git -c advice.detachedHead=false checkout --quiet --force "$derniere"
npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error
systemctl restart nexus-serveur
sleep 3
curl -fsS http://127.0.0.1:5602/sante
