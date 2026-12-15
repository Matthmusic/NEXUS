# NEXUS en serveur MCP

NEXUS inclut un serveur MCP (`electron/mcp-server.cjs`) qui donne à Claude (Claude Desktop, Claude Code…) accès à la base de prix. Il lit le même `prices.json` que l'application, donc les prix sont toujours à jour.

## Outils exposés

| Outil | Rôle |
|---|---|
| `nexus_search` | Recherche floue (même moteur que l'app) avec filtres catégorie / fournisseur |
| `nexus_get_item` | Fiche complète d'une référence, historique des prix compris |
| `nexus_get_items` | Prix de plusieurs références d'un coup (chiffrage d'une liste) |
| `nexus_overview` | Infos base : nb d'articles, catégories, fournisseurs, verrou admin en cours |
| `nexus_cable_types` | Types de câbles et sections disponibles (comme le Calculateur) |
| `nexus_cable_price` | Prix posé d'un câble ou d'une liaison multi-câbles (ex. `4x3x1x240 + PE 240`) : achat × marge + temps de pose × taux, total pour une longueur. Temps de pose estimé par formule si la section n'est pas dans le tableau |
| `nexus_update_price` | *(optionnel)* Modifie le prix d'une référence — voir « Écriture » plus bas |
| `nexus_upsert_items` | *(optionnel)* Intègre des prix en masse : ajoute les nouvelles références, met à jour les existantes, avec mode simulation (`dryRun`) |
| `nexus_delete_items` | *(optionnel)* Supprime des références (50 max par appel), avec mode simulation (`dryRun`) |
| `nexus_secteurs` | Secteurs de chantier (Nice = référence, Monaco, Lyon, Paris…) : coefficient matériel, marge, taux horaire |
| `nexus_set_secteur` | *(optionnel)* Crée, règle ou supprime un secteur |

### Secteurs de chantier (depuis 0.5.3)

Les prix dépendent du secteur du chantier. Les outils de prix (`nexus_search`, `nexus_get_items`, `nexus_cable_types`, `nexus_cable_price`) prennent un paramètre `secteur` (ex. `"Paris"`) ; sans lui, c'est le secteur de référence (Nice). Prix d'achat dans un secteur : **prix précis** saisi pour ce secteur s'il existe, sinon prix de référence × **coefficient** du secteur. `nexus_cable_price` prend aussi la marge et le taux horaire du secteur. `nexus_get_item` donne le prix dans chaque secteur.

Écrire des prix d'un secteur : `nexus_update_price` ou `nexus_upsert_items` avec `secteur: "Paris"` (les prix fournis deviennent les prix précis de Paris, le prix de Nice ne bouge pas), ou `prixSecteurs: { "Paris": 1.62 }` par référence (`null` = retour au coefficient). Exemple : « voici le tarif de notre fournisseur à Paris, intègre-le pour le secteur Paris ».

## Module NF C 15-100 (outils `nexus_nfc_*`)

Outils en lecture seule pour dimensionner les canalisations BT selon la NF C 15-100. Les calculs sont faits par le serveur ; chaque réponse donne le résultat, les étapes du calcul, les références (tableau, page de la source, édition), les avertissements et l'état de vérification des données utilisées.

| Outil | Rôle |
|---|---|
| `nexus_nfc_section_minimale` | Section minimale selon IB, la protection, le mode de pose, la température, le groupement, les câbles en parallèle, le neutre chargé, BE3. Renvoie aussi `pour_chiffrage`, à passer à `nexus_cable_price` |
| `nexus_nfc_courant_admissible` | Iz corrigé d'une section dans des conditions de pose données |
| `nexus_nfc_facteurs_correction` | Facteur global K et son détail |
| `nexus_nfc_chute_tension` | Chute de tension (formule UTE C 15-105), cumul amont, limite, contrôle par le tableau V/A/km, démarrage moteur |
| `nexus_nfc_longueur_max` | Longueur maximale pour une chute de tension admissible |
| `nexus_nfc_section_neutre` | Règle de section du neutre selon les harmoniques |
| `nexus_nfc_mode_pose` | Trouve le mode de pose et la méthode de référence à partir d'une description |
| `nexus_nfc_tableau` | Consultation brute d'un tableau (pour vérifier une valeur) |
| `nexus_nfc_transformateur` | Caractéristiques d'un transformateur HTA/BT |
| `nexus_nfc_a_propos` | Jeu de données actif, sources, taux de vérification |

### Texte des normes (outils `nexus_nfc_norme_*`)

Le texte complet des normes est transcrit page par page et indexé article par article. L'agent s'en sert pour toutes les questions de règles.

| Clé (`norme`) | Norme | Contenu |
|---|---|---|
| `nfc15100` (défaut) | NF C 15-100-1:2024, basse tension | 650 pages, Titres 1 à 6 et annexes |
| `nfc13200` | NF C 13-200:2018, installations HTA/HTB | 214 pages |

| Outil | Rôle |
|---|---|
| `nexus_nfc_norme_chercher` | Recherche plein texte classée, dans toutes les normes si `norme` est absent ; renvoie norme, articles, chemin (Titre > Partie > article), pages et extrait. Option `dans` pour limiter à une partie |
| `nexus_nfc_norme_article` | Texte d'un article et de ses sous-articles, chemin, tableaux, pages. Accepte `411.3.2`, `52A.4`, `Tableau 41.1`, `Figure 534.9`. `avec_image` joint les scans |
| `nexus_nfc_norme_sommaire` | Arborescence (Titres, Parties, subdivisions d'un article) et normes installées |
| `nexus_nfc_norme_definition` | Définition d'un terme, dans toutes les normes si `norme` est absent |
| `nexus_nfc_norme_page` | Transcription et scan d'une page imprimée (vérification d'une valeur, d'une figure) |

Les numéros d'article existent dans les deux normes : passer à `nexus_nfc_norme_article` la norme renvoyée par la recherche. Dans le texte, `[p. N]` marque un changement de page et `> *Commentaire :*` les commentaires (non normatifs).

Les normes sont découvertes automatiquement : tout dossier `<dossier de données>\<clé>\norme\actif.json` est servi. Pour en ajouter une, transcrire ses pages dans `<clé>\norme\<édition>\transcription\pXXXX.md`, puis :

```bash
node scripts/normes/indexer-norme.cjs "Z:\F - UTILITAIRES\NEXUS\<clé>\norme\<édition>" --norme "NF C xx-xxx" --scans "<dossier des JPG>" --actif
```

### Données

Les valeurs normatives **ne sont pas dans ce dépôt** (dépôt public, tableaux soumis à la licence AFNOR). Elles sont lues dans `<dossier de données>\nfc15100\` (ou `NEXUS_NFC_DIR`) :

```
nfc15100\
  actif.json                 jeu utilisé par défaut, ex. { "jeu": "2024.1" }
  jeux\2024.1\manifest.json  sommes SHA-256 de chaque fichier
  jeux\2024.1\*.json         tableaux, facteurs, règles
  norme\actif.json           édition du texte utilisée, ex. { "edition": "2024" }
  norme\2024\transcription\pXXXX.md   une page transcrite par fichier (numéro de page imprimé)
  norme\2024\scans\pXXXX.jpg          scan de la page
  norme\2024\index.json      index construit (articles, définitions, tableaux, figures)
  norme\2024\rapport.json    contrôle : pages manquantes, doublons, articles orphelins
```

Après correction d'une page transcrite, reconstruire l'index :

```bash
node scripts/normes/indexer-norme.cjs "Z:\F - UTILITAIRES\NEXUS\nfc15100\norme\2024"
```

(`--scans <dossier des JPG>` copie les scans, page imprimée = numéro du fichier − 2 ; `--actif` désigne l'édition.)

Un jeu publié est figé : un fichier modifié à la main est refusé par le serveur. Pour corriger, copier le jeu sous un nouveau nom (`2024.2`), corriger, puis :

```bash
node scripts/nfc15100/controler.cjs "Z:\F - UTILITAIRES\NEXUS\nfc15100\jeux\2024.2" rapport.md
node scripts/nfc15100/publier.cjs "Z:\F - UTILITAIRES\NEXUS\nfc15100" 2024.2 --actif --auteur "Nom"
```

Sans dossier `nfc15100`, les outils répondent simplement que le module n'est pas installé ; le reste de NEXUS fonctionne normalement.

## Module cellules HTA Schneider (outils `nexus_hta_*`)

Référence C.E.A en lecture seule pour concevoir et dessiner les tableaux HTA secondaires Schneider (SM6-24, SM AirSeT, RM6, RM AirSeT). Ce module ne contient pas de prix et ne touche pas à `prices.json`.

| Outil | Rôle |
|---|---|
| `nexus_hta_gammes` | Comparaison des gammes (isolement, coupure, JdB, usage, statut SF6 / F-gas, pages du catalogue) et règles de choix (poste Enedis C13-100, comptage BT ou HTA, postes privés C13-200, fusibles ou disjoncteur) |
| `nexus_hta_unites` | Unités fonctionnelles par gamme : fonction, composition, largeur, préfixe du bloc, points à vérifier, disponibilité. Filtre par gamme, code exact (`QM`, `DM1-A`, `D2S`…) ou recherche libre |
| `nexus_hta_verrouillages` | Blocs `HTA_VERR_*` et type Schneider correspondant (A1, C4, P5, 50, R1…), par cellule ou par type |
| `nexus_hta_reference` | Par sujet : dossiers, appareils, interverrouillages, commandes, préfixes RMU, bibliothèque (fichiers, style, cotes, blocs), calques, attributs, relais, normes, points à vérifier |

Les données sont lues dans `<dossier de données>\hta-schneider\cellules.json` (ou `NEXUS_HTA_DIR\cellules.json`), hors de ce dépôt. Elles reprennent le README du dossier `Z:\F - UTILITAIRES\CELLULES HTA SCHNEIDER` : quand il change, mettre à jour `cellules.json` (le serveur le relit tout seul). Sans ce fichier, les outils répondent que le module n'est pas installé.

## Branchement dans Claude Desktop

### Automatique (NEXUS 0.1.3 et plus)

Rien à faire : NEXUS s'inscrit tout seul dans la config de Claude Desktop (`%APPDATA%\Claude\claude_desktop_config.json`, ou la version Microsoft Store) **à l'installation et à chaque mise à jour**, puis à nouveau à chaque lancement. Il suffit ensuite de **redémarrer Claude Desktop** une fois.

- Seule l'entrée `nexus` est ajoutée ou mise à jour ; les autres serveurs MCP et réglages restent intacts, et une copie `.bak` est faite avant toute modification.
- Les variables ajoutées à la main dans `env` (ex. `NEXUS_MCP_USER`) sont conservées.
- Si Claude Desktop n'est pas installé, rien n'est fait.
- Pendant une mise à jour de NEXUS, le serveur MCP s'arrête tout seul pour laisser l'installeur remplacer les fichiers. Redémarrer Claude Desktop après la mise à jour pour le relancer.
- Pour désactiver : ajouter `"mcpAutoRegister": false` dans `%APPDATA%\nexus\config.json`.

### Vérifier que ça marche

Dans NEXUS, bouton **Claude** de la barre du haut, puis **Vérifier la connexion**. NEXUS contrôle que Claude Desktop est installé, que l'entrée `nexus` pointe vers ce NEXUS, que la base de prix est accessible, puis démarre réellement le serveur MCP comme le ferait Claude et compte ses outils. La dernière erreur du journal de Claude Desktop (`logs\mcp-server-nexus.log`) est affichée s'il y en a une. En cas de problème, **Réparer** refait l'inscription (même si `mcpAutoRegister` est à `false`) ; quitter ensuite complètement Claude Desktop et le relancer.

### Manuel — avec NEXUS installé (pas besoin de Node)

Ce que fait l'inscription automatique. L'exécutable NEXUS sait se lancer en mode Node grâce à `ELECTRON_RUN_AS_NODE` :

```json
{
  "mcpServers": {
    "nexus": {
      "command": "C:\\Users\\<VOUS>\\AppData\\Local\\Programs\\nexus\\NEXUS.exe",
      "args": ["C:\\Users\\<VOUS>\\AppData\\Local\\Programs\\nexus\\resources\\app.asar\\electron\\mcp-server.cjs"],
      "env": { "ELECTRON_RUN_AS_NODE": "1" }
    }
  }
}
```

### Manuel — depuis le code source (Node installé)

```json
{
  "mcpServers": {
    "nexus": {
      "command": "node",
      "args": ["C:\\chemin\\vers\\NEXUS\\electron\\mcp-server.cjs"]
    }
  }
}
```

(Faire `npm install` dans le dossier avant.)

### Claude Code

```bash
claude mcp add nexus -- node /chemin/vers/NEXUS/electron/mcp-server.cjs
```

Redémarrer Claude : les outils `nexus_*` apparaissent.

## Serveur partagé (depuis 0.5.0)

La base de prix et les normes sont sur le serveur NEXUS du bureau (conteneur Proxmox 106, `http://192.168.1.117:5602`). Rien à configurer sur les postes : Claude Desktop lance toujours NEXUS, qui transmet les demandes au serveur. Le serveur se met à jour chaque nuit sur la dernière version publiée ; les postes n'ont plus besoin d'être à jour pour que Claude ait les nouveaux outils.

- Si le serveur ne répond pas, Claude travaille en lecture seule sur la dernière copie de la base reçue par l'application.
- Chaque modification faite par Claude est enregistrée au nom de l'utilisateur du poste (`<utilisateur Windows> (Claude)`).
- Pour travailler sans le serveur : champ « Serveur NEXUS » vide dans la configuration de NEXUS, ou `NEXUS_MCP_LOCAL=1`.
- Installation et exploitation du serveur : [deploy/serveur/LISEZMOI.md](deploy/serveur/LISEZMOI.md).

## Dossier de données (fonctionnement local)

Par ordre de priorité :
1. Variable `NEXUS_DATA_DIR` (dans `env` de la config MCP)
2. `dataDir` du `config.json` de l'app (`%APPDATA%\nexus\config.json`) — donc le même dossier que NEXUS
3. Par défaut `Z:\F - UTILITAIRES\NEXUS`

## Écriture (activée par défaut depuis 0.1.5)

Claude peut ajouter, modifier et supprimer des références sur tous les postes. L'auteur enregistré est le nom de session Windows suivi de « (Claude) », par exemple `matthieu.maurel (Claude)`.

Pour changer le nom ou désactiver l'écriture sur un poste, ajouter dans `env` de l'entrée `nexus` :

```json
"env": { "NEXUS_MCP_USER": "Matthieu (Claude)", "NEXUS_MCP_ALLOW_WRITE": "0" }
```

Exemple : « voici le tarif Schneider 2027 (fichier joint), intègre-le dans NEXUS ». Claude lit le fichier, appelle `nexus_upsert_items` en simulation pour montrer ce qui sera ajouté ou modifié, puis écrit après ton accord. Pour une référence existante, seuls les champs fournis changent ; une nouvelle référence doit avoir au moins un libellé et un prix.

Pour supprimer : « supprime la référence TEST-001 de NEXUS ». Claude montre d'abord la liste de ce qui sera supprimé (simulation), puis supprime après ton accord. Une base supprimée par erreur se restaure depuis la sauvegarde faite juste avant dans `backups/`.

Chaque écriture :
- prend le verrou admin le temps de l'écriture et **échoue si quelqu'un est admin dans NEXUS** ;
- crée une sauvegarde dans `backups/` ;
- ajoute l'ancien prix à l'historique, avec `NEXUS_MCP_USER` comme auteur ;
- est tracée dans `admin.log` ;
- met à jour `prices.ver` pour que les NEXUS ouverts rechargent la base.

## Test rapide

```bash
npx @modelcontextprotocol/inspector node electron/mcp-server.cjs
```
