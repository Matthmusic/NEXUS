# Serveur NEXUS (Proxmox)

Le serveur NEXUS tient la base de prix unique et le serveur MCP pour tous les postes.

- Conteneur Debian 13 n° 106 `nexus-mcp`, IP 192.168.1.117, port 5602 (réseau du bureau seulement).
- Code : `/opt/nexus` (clone du dépôt, sur le dernier tag `v*`).
- Données : `/srv/nexus-data` (`prices.json`, `users.json`, `admin.log`, `backups/`, normes `nfc15100/`, `nfc13200/`, `hta-schneider/`).
- Service `nexus-serveur` : `GET /sante`, `POST /mcp` (MCP pour Claude), `POST /api/<fonction>` (application NEXUS).
- Minuteur `nexus-maj.timer`, chaque nuit vers 3 h 15 : sauvegarde `sauvegardes/base-AAAA-MM-JJ.tar.gz` (30 jours), puis passage à la dernière version publiée et redémarrage.

Postes : l'application installée utilise `http://192.168.1.117:5602` par défaut (champ « Serveur NEXUS » de la configuration ; vide = fichiers du dossier de données). Si le serveur ne répond pas, l'application et Claude restent en lecture seule sur la dernière copie reçue.

Installation : `bash installer.sh` en root dans le conteneur, puis copier les données dans `/srv/nexus-data` (`chown -R nexus:nexus`).

Commandes utiles (dans le conteneur) :

```bash
systemctl status nexus-serveur
journalctl -u nexus-serveur -n 50
systemctl start nexus-maj      # mise à jour et sauvegarde immédiates
curl -s http://127.0.0.1:5602/sante
```
