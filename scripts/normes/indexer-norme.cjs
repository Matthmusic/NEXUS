#!/usr/bin/env node
/**
 * Construit l'index du texte de la NF C 15-100 a partir des pages transcrites.
 *
 * Usage :
 *   node scripts/normes/indexer-norme.cjs <dossier edition> [--scans <dossier JPG>] [--decalage 2] [--norme "NF C 13-200"] [--actif]
 *
 *   <dossier edition>  ex. "Z:\F - UTILITAIRES\NEXUS\nfc15100\norme\2024", contient transcription/pXXXX.md
 *   --scans            copie les images source (…_PageN.jpg) vers <edition>/scans/pXXXX.jpg (page imprimee = N - decalage)
 *   --actif            declare cette edition comme active (norme/actif.json)
 *   --definitions 3    article des termes et definitions (defaut 2 : Titre 2 des normes NF C ; 3 dans les normes IEC)
 *
 * Ecrit <edition>/index.json et <edition>/rapport.json (controle : pages manquantes, titres orphelins, doublons).
 * Le texte normatif reste dans le dossier de donnees : ne jamais copier ces fichiers dans le depot.
 */
const fs = require('fs')
const path = require('path')
const { lirePage, construireIndex } = require('../../electron/normes/analyse.cjs')

const args = process.argv.slice(2)
const dir = args[0]
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined }
if (!dir) {
  console.error('Usage : node indexer-norme.cjs <dossier edition> [--scans <dossier JPG>] [--decalage 2] [--norme "NF C 13-200"] [--actif]')
  process.exit(1)
}
const edition = path.basename(path.resolve(dir))
const decalage = Number(opt('--decalage') || 2)
const ancienIndex = (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf-8')) } catch { return {} } })()

// 1. Scans
const scans = opt('--scans')
if (scans) {
  const out = path.join(dir, 'scans')
  fs.mkdirSync(out, { recursive: true })
  let n = 0
  for (const f of fs.readdirSync(scans)) {
    const m = f.match(/Page(\d+)\.jpe?g$/i)
    if (!m) continue
    const page = Number(m[1]) - decalage
    const cible = path.join(out, `p${String(page).padStart(4, '0')}.jpg`)
    if (!fs.existsSync(cible)) { fs.copyFileSync(path.join(scans, f), cible); n += 1 }
  }
  console.log(`Scans copies : ${n}`)
}

// 2. Pages transcrites
const tdir = path.join(dir, 'transcription')
const fichiers = fs.readdirSync(tdir).filter((f) => /^p\d{4}\.md$/.test(f)).sort()
const pages = fichiers.map((f) => lirePage(fs.readFileSync(path.join(tdir, f), 'utf-8'), f))
const numeros = pages.map((p) => p.page)
const min = Math.min(...numeros)
const max = Math.max(...numeros)
const manquantes = []
for (let i = min; i <= max; i += 1) if (!numeros.includes(i)) manquantes.push(i)

// Les pages de sommaire (avant l'avant-propos) ne creent pas d'articles
const avantPropos = pages.find((p) => /^#+\s*Avant-propos/im.test(p.corps))
const idx = construireIndex(pages, { pageDebutArticles: avantPropos ? avantPropos.page : 0, clauseDefinitions: opt('--definitions') || '2' })

const sansTitre = idx.articles.filter((a) => a.type === 'article' && !a.titre).map((a) => a.id)
const doublons = idx.articles.filter((a) => a.id.includes('~')).map((a) => `${a.id} (p. ${a.page})`)
const orphelins = idx.articles.filter((a) => a.type === 'article' && !a.parent && !/^\d$/.test(a.id)).map((a) => `${a.id} (p. ${a.page})`)
const douteuses = pages.filter((p) => !p.entete_ok || /\[illisible/i.test(p.corps)).map((p) => p.page)

const index = {
  norme: opt('--norme') || ancienIndex.norme || 'NF C 15-100-1',
  edition,
  construit_le: new Date().toISOString(),
  pages: { premiere: min, derniere: max, nombre: pages.length, manquantes, rubriques: Object.fromEntries(pages.map((p) => [p.page, p.rubrique])) },
  articles: idx.articles,
  tableaux: idx.tableaux,
  figures: idx.figures,
  definitions: idx.definitions,
}
fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index))
const rapport = {
  pages: pages.length, manquantes, douteuses,
  articles: idx.articles.length, definitions: idx.definitions.length, tableaux: idx.tableaux.length, figures: idx.figures.length,
  sans_titre: sansTitre, doublons, orphelins,
}
fs.writeFileSync(path.join(dir, 'rapport.json'), `${JSON.stringify(rapport, null, 2)}\n`)
console.log(JSON.stringify({ ...rapport, sans_titre: sansTitre.length, doublons: doublons.length, orphelins: orphelins.length }, null, 2))

if (args.includes('--actif')) {
  fs.writeFileSync(path.join(dir, '..', 'actif.json'), `${JSON.stringify({ edition, publie_le: index.construit_le }, null, 2)}\n`)
  console.log(`Edition active : ${edition}`)
}
