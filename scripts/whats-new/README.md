# Vidéos « Nouveautés »

Au premier lancement après une mise à jour, NEXUS ouvre la vidéo de sa version (une seule fois),
si elle existe. Elle reste accessible par le bouton **Quoi de neuf** de la barre de titre. Rien ne s'affiche sur une
installation neuve, ni pour une version sans vidéo.

## Ajouter la vidéo d'une version

1. Copier le dossier de la version précédente : `scripts/whats-new/0.5.1` → `scripts/whats-new/<version>`.
2. Adapter `scenes.html` au changelog : textes des scènes (`#hA`…), écrans de démonstration,
   et la chronologie dans `init()` (temps en millisecondes ; `A()` anime une propriété, `cur()` place le curseur,
   `click()` simule un clic). Ouvrir le fichier dans Chrome et appeler `render(t)` dans la console pour vérifier une image.
3. Générer : `node scripts/whats-new/render.cjs <version>` → `public/whats-new/<version>.webm` (≈ 2 min, ≈ 2,5 Mo pour 1 min).
4. Vérifier la lecture dans l'Electron de NEXUS : `npx electron scripts/whats-new/verifier.cjs <version>` (la vidéo de la 0.5.5, encodée en pleine plage, se lisait partout sauf dans l'appli).
5. Remplacer `{ version: '<version>', video: 'whats-new/<version>.webm' }` dans `src/whatsNew.ts` (une seule entrée : la version en cours) et supprimer la vidéo précédente de `public/whats-new/` pour ne pas alourdir l'installateur.

Les préversions (`-dev.N`…) montrent la vidéo de leur version de base.
Les écrans de la vidéo sont des reconstitutions (HTML/CSS), pas des captures de l'application.
