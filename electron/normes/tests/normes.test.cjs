/* Tests du module texte de la norme : contenu fictif (aucun texte normatif dans le depot). */
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { lirePage, analyserTitre, parentDe, estDescendant, construireIndex } = require('../analyse.cjs')
const { createNormeStore, chercher, trouverArticle, texteComplet } = require('../index.cjs')

const PAGES = {
  p0007: '<!-- page: 7 | source: Page9.jpg | rubrique:  -->\n# Avant-propos\n\nTexte d\'avant-propos.',
  p0100: '<!-- page: 100 | source: Page102.jpg | rubrique: Titre 2 -->\n### 231.5 protection complementaire\n\nMesure de protection en plus de la protection principale.',
  p0200: '<!-- page: 200 | source: Page202.jpg | rubrique: Partie 4-41 -->\n# Partie 4-41 : Protection contre les chocs electriques\n\n## 411 Coupure automatique\n\nIntroduction.\n\n### 411.3 Exigences de protection en cas de defaut\n\n#### 411.3.3 Protection complementaire\n\nLes socles de prises de courant sont proteges par un DDR 30 mA.\n\n> *Commentaire :* Exemple non normatif.',
  p0201: '<!-- page: 201 | source: Page203.jpg | rubrique: Partie 4-41 -->\nSuite de 411.3.3 avec les circuits terminaux.\n\n**Tableau 41.1 – Temps de coupure maximaux**\n\n| U | TN |\n|---|---|\n| 230 | 0,4 |\n\n## 412 Double isolation\n\nTexte sur la double isolation.',
  p0250: '<!-- page: 250 | source: Page252.jpg | rubrique: Partie 4-41 -->\n**413.1.2** Paragraphe numerote en gras.\n\n**213.3**\n**Bloc autonome**\n**BAES**\nluminaire de secours',
  p0300:'<!-- page: 300 | source: Page302.jpg | rubrique: Partie 5-52 -->\n# Annexe 52A (informative) – Reseaux 400 Hz\n\n## 52A.3 Courants de defaut\n\nTexte de l\'annexe.',
}

test('analyserTitre et hierarchie', () => {
  assert.deepStrictEqual(analyserTitre('411.3.2 Coupure').id, '411.3.2')
  assert.strictEqual(analyserTitre('Partie 4-41 : Protection').id, '41')
  assert.strictEqual(analyserTitre('Annexe 52A (informative) – x').id, '52A')
  assert.strictEqual(analyserTitre('Titre 4 – Protection').id, '4')
  assert.strictEqual(analyserTitre('Avant-propos'), null)
  assert.strictEqual(analyserTitre('B.4.1.1 Schema avec prise de terre commune').id, 'B.4.1.1')
  assert.strictEqual(parentDe('B.4.1'), 'B.4')
  assert.strictEqual(analyserTitre('A. Remarque'), null)
  assert.strictEqual(parentDe('411.3.2'), '411.3')
  assert.strictEqual(parentDe('411'), '41')
  assert.strictEqual(parentDe('52A.4'), '52A')
  assert.strictEqual(parentDe('52A'), '52')
  assert.ok(estDescendant('411.3.3', '41'))
  assert.ok(!estDescendant('412', '411'))
  assert.strictEqual(lirePage(PAGES.p0201, 'p0201.md').page, 201)
})

function dossierFictif() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nfc-norme-'))
  const ed = path.join(root, 'norme', 'test')
  fs.mkdirSync(path.join(ed, 'transcription'), { recursive: true })
  const pages = Object.entries(PAGES).map(([n, c]) => {
    fs.writeFileSync(path.join(ed, 'transcription', `${n}.md`), c)
    return lirePage(c, `${n}.md`)
  })
  const idx = construireIndex(pages, { pageDebutArticles: 7 })
  fs.writeFileSync(path.join(ed, 'index.json'), JSON.stringify({ edition: 'test', ...idx }))
  fs.writeFileSync(path.join(root, 'norme', 'actif.json'), JSON.stringify({ edition: 'test' }))
  return root
}

test('index : articles, pages, tableaux, definitions', () => {
  const d = createNormeStore(() => dossierFictif()).charger()
  const a = d.parId.get('411.3.3')
  assert.deepStrictEqual(a.pages, [200, 201])
  assert.ok(a.texte.includes('[p. 201]'))
  assert.strictEqual(a.parent, '411.3')
  assert.strictEqual(d.parId.get('411').parent, '41')
  assert.strictEqual(d.idx.tableaux[0].id, '41.1')
  assert.strictEqual(d.idx.tableaux[0].page, 201)
  assert.strictEqual(d.idx.definitions[0].terme, 'protection complementaire')
  assert.strictEqual(trouverArticle(d, 'Tableau 41.1').id, '411.3.3')
  assert.strictEqual(d.parId.get('52A.3').parent, '52A')
  assert.strictEqual(d.parId.get('413.1.2').texte, 'Paragraphe numerote en gras.')
  assert.strictEqual(d.parId.get('213.3').titre, 'Bloc autonome')
  const tout = texteComplet(d, d.parId.get('411'), 100000).texte
  assert.ok(tout.includes('DDR 30 mA'))
  assert.ok(!tout.includes('double isolation'))
})

test('recherche plein texte', () => {
  const d = createNormeStore(() => dossierFictif()).charger()
  const r = chercher(d, 'prises DDR 30 mA')
  assert.strictEqual(r[0].id, '411.3.3')
  assert.ok(r[0].chemin.startsWith('41 '))
  assert.strictEqual(chercher(d, 'double isolation', { sous: '411' }).length, 0)
})

test('catalogue multi-normes', () => {
  const { createCatalogue, cleNorme } = require('../index.cjs')
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'nfc-data-'))
  for (const cle of ['nfc15100', 'nfc13200']) fs.cpSync(path.join(dossierFictif(), 'norme'), path.join(data, cle, 'norme'), { recursive: true })
  fs.mkdirSync(path.join(data, 'hta-schneider'))
  const cat = createCatalogue(() => data)
  assert.deepStrictEqual(cat.cles(), ['nfc13200', 'nfc15100'])
  assert.strictEqual(cat.charger().cle, 'nfc15100')
  assert.strictEqual(cat.charger('NF C 13-200').cle, 'nfc13200')
  assert.strictEqual(cleNorme('13-200'), 'nfc13200')
  assert.throws(() => cat.charger('NF C 14-100'), /non installee/)
})
