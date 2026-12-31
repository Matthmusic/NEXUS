// Vérifie que la vidéo se lit dans l'Electron de NEXUS (un lecteur classique accepte des fichiers qu'Electron refuse).
//   npx electron scripts/whats-new/verifier.cjs <version ou chemin .webm>
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow } = require('electron');

const cible = process.argv[2] || '';
const fichier = cible.endsWith('.webm') ? path.resolve(cible) : path.join(__dirname, '..', '..', 'public', 'whats-new', `${cible}.webm`);
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-video-')));

app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await w.loadFile(path.join(__dirname, 'README.md'));
  // Lit le début, puis décode une image toutes les 2 s jusqu'à la fin
  const r = await w.webContents.executeJavaScript(`new Promise((ok) => {
    const v = document.createElement('video'); v.muted = true;
    v.onerror = () => ok({ erreur: v.error.message });
    setTimeout(() => ok({ erreur: 'délai dépassé', t: v.currentTime }), 40000);
    v.onloadeddata = () => { v.currentTime = 1; };
    v.onseeked = () => { if (v.currentTime + 2 < v.duration) v.currentTime += 2; else ok({ duree: v.duration, taille: v.videoWidth + 'x' + v.videoHeight }); };
    v.src = ${JSON.stringify(pathToFileURL(fichier).href)}; document.body.append(v);
  })`);
  console.log(r.erreur ? `ÉCHEC : ${r.erreur}` : `OK : ${r.taille}, ${r.duree} s, lisible dans Electron ${process.versions.electron}`);
  app.exit(r.erreur ? 1 : 0);
}).catch((e) => { console.error(e); app.exit(1); });
