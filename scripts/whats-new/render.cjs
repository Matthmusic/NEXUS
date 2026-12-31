// Rendu d'une vidéo « Nouveautés » image par image (mouvement fluide, durée exacte).
//   node scripts/whats-new/render.cjs 2.8.8
// Lit scripts/whats-new/<version>/scenes.html (qui expose window.DURATION, window.render(t) et window.READY)
// et écrit public/whats-new/<version>.webm. Ajouter ensuite l'entrée dans src/whatsNew.ts.
// Chemins de Playwright, de Chromium et de ffmpeg (VP9) surchargeables par variables d'environnement.
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT || '/home/codex/TONTONKAD/node_modules/playwright');
const CHROME = process.env.CHROME || '/root/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell';
const FFMPEG = process.env.FFMPEG || '/root/.cache/ms-playwright/ffmpeg-1013/ffmpeg-linux';

const version = process.argv[2];
if (!version) { console.error('Usage : node scripts/whats-new/render.cjs <version>'); process.exit(1); }
const scenes = path.join(__dirname, version, 'scenes.html');
const out = path.join(__dirname, '..', '..', 'public', 'whats-new', `${version}.webm`);

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.on('pageerror', (e) => console.error('Erreur dans la page :', e.message));
  await page.goto('file://' + scenes);
  await page.waitForFunction(() => window.READY);
  const FPS = 30;
  const frames = Math.round((await page.evaluate(() => window.DURATION)) / 1000 * FPS);
  const ff = spawn(FFMPEG, ['-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', 'pipe:0',
    // JPEG = couleurs « pleine plage », que le décodeur VP9 d'Electron refuse : convertir en plage TV
    '-vf', 'scale=in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p', '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-c:v', 'libvpx-vp9', '-b:v', '2500k', '-crf', '28', '-pix_fmt', 'yuv420p', '-deadline', 'good', '-cpu-used', '3', '-row-mt', '1', out], { stdio: ['pipe', 'inherit', 'inherit'] });
  for (let i = 0; i < frames; i++) {
    await page.evaluate((t) => window.render(t), (i * 1000) / FPS);
    const img = await page.screenshot({ type: 'jpeg', quality: 92 });
    if (!ff.stdin.write(img)) await new Promise((r) => ff.stdin.once('drain', r));
    if (i % 300 === 0) console.log(`${i}/${frames}`);
  }
  ff.stdin.end();
  await new Promise((r) => ff.on('close', r));
  await browser.close();
  console.log(`Encodé. Vérifier la lecture dans l'appli : npx electron scripts/whats-new/verifier.cjs ${version}`);
  console.log(`OK : ${frames} images → ${out}`);
})().catch((e) => { console.error(e); process.exit(1); });
