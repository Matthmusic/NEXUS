/**
 * Texte de la NF C 15-100 pour le serveur MCP : outils nexus_nfc_norme_*.
 *
 * Arborescence (dossier de donnees partage, hors depot) :
 *   <dossier nfc15100>/norme/actif.json              { "edition": "2024" }
 *   <dossier nfc15100>/norme/<edition>/index.json    construit par scripts/nfc15100/indexer-norme.cjs
 *   <dossier nfc15100>/norme/<edition>/transcription/pXXXX.md
 *   <dossier nfc15100>/norme/<edition>/scans/pXXXX.jpg
 */
const fs = require('fs')
const path = require('path')
const { z } = require('zod')
const { normalize, estDescendant } = require('./analyse.cjs')

const INSTRUCTIONS = 'Texte de la norme NF C 15-100-1:2024 (outils nexus_nfc_norme_*) : pour toute question de regle BT '
  + '(protection contre les chocs, DDR, schemas de liaison a la terre, locaux et emplacements particuliers, salles d\'eau, '
  + 'nombre de circuits et de prises, canalisations, sectionnement, verifications...), commencer par nexus_nfc_norme_chercher, '
  + 'puis lire l\'article avec nexus_nfc_norme_article (et ses parents pour le contexte). Repondre d\'apres le texte renvoye, '
  + 'citer le numero d\'article et la page, distinguer l\'exigence normative des commentaires (non normatifs). '
  + 'Le texte est une transcription : en cas de doute sur une valeur, demander l\'image de la page (avec_image). '
  + 'Les definitions des termes du Titre 2 : nexus_nfc_norme_definition.'

const MOTS_VIDES = new Set(('a au aux avec ce ces dans de des du elle en et est etre il ils la le les leur lui mais '
  + 'ne ni nous on ou par pas pour qu que qui sa se ses son sont sur ta te tes ton un une vos votre cette cet doit doivent '
  + 'peut peuvent si sous tout tous toute toutes y l d s n c j m qu lorsque lorsqu').split(' '))

function racine(mot) {
  let m = mot
  if (m.length > 4 && /(aux)$/.test(m)) m = m.slice(0, -3) + 'al'
  else if (m.length > 3 && /[sx]$/.test(m)) m = m.slice(0, -1)
  if (m.length > 5 && /(ement|ment)$/.test(m)) m = m.replace(/(e?ment)$/, '')
  if (m.length > 4 && /e$/.test(m)) m = m.slice(0, -1)
  return m
}

function jetons(texte) {
  return normalize(texte).split(/[^a-z0-9.]+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter((t) => t && !MOTS_VIDES.has(t))
    .map((t) => (/^[a-z]+$/.test(t) ? racine(t) : t))
}

function createNormeStore(getNfcDir) {
  let cache = null // { edition, signature, data }

  function racineNorme() {
    const dir = path.join(getNfcDir() || '', 'norme')
    if (!fs.existsSync(dir)) throw new Error(`Texte de la norme introuvable (${dir}). Le module texte n'est pas installe sur ce dossier de donnees.`)
    return dir
  }

  function editionActive() {
    const f = path.join(racineNorme(), 'actif.json')
    if (!fs.existsSync(f)) throw new Error(`Aucune edition publiee : ${f} absent.`)
    return JSON.parse(fs.readFileSync(f, 'utf-8').replace(/^﻿/, '')).edition
  }

  function charger() {
    const edition = editionActive()
    if (!/^[0-9A-Za-z._-]{1,40}$/.test(String(edition))) throw new Error(`Edition invalide : ${edition}`)
    const dir = path.join(racineNorme(), edition)
    const file = path.join(dir, 'index.json')
    if (!fs.existsSync(file)) throw new Error(`Index absent pour l'edition ${edition} : ${file}`)
    const st = fs.statSync(file)
    const signature = `${edition}:${st.mtimeMs}:${st.size}`
    if (cache && cache.signature === signature) return cache.data

    const idx = JSON.parse(fs.readFileSync(file, 'utf-8'))
    const parId = new Map(idx.articles.map((a) => [a.id, a]))
    // Index inverse (BM25) sur le texte propre de chaque article, titre renforce
    const docs = idx.articles.map((a) => {
      const tf = new Map()
      const add = (t, w) => tf.set(t, (tf.get(t) || 0) + w)
      for (const t of jetons(a.texte)) add(t, 1)
      for (const t of jetons(`${a.titre} ${a.titre}`)) add(t, 2)
      let len = 0
      for (const v of tf.values()) len += v
      return { a, tf, len }
    })
    const df = new Map()
    for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) || 0) + 1)
    const avgLen = docs.reduce((s, d) => s + d.len, 0) / Math.max(docs.length, 1)
    const data = { edition, dir, idx, parId, docs, df, avgLen }
    cache = { signature, data }
    return data
  }

  return { charger, editionActive, racineNorme }
}

// ---------------------------------------------------------------------------

function chemin(d, a) {
  const out = []
  let p = a.parent
  while (p) {
    const x = d.parId.get(p)
    if (!x) break
    out.unshift({ id: x.id, titre: x.titre })
    p = x.parent
  }
  return out
}

/** Article complet (avec ses sous-articles, dans l'ordre du document). */
function texteComplet(d, a, maxCar) {
  const morceaux = []
  let total = 0
  let tronque = false
  for (let i = a.ordre; i < d.idx.articles.length; i += 1) {
    const x = d.idx.articles[i]
    if (i !== a.ordre && !estDescendant(x.id, a.id)) break
    const bloc = i === a.ordre ? x.texte : `${'#'.repeat(Math.min(6, x.id.split('.').length + 1))} ${x.id} ${x.titre}\n\n${x.texte}`
    if (total + bloc.length > maxCar) { tronque = true; break }
    morceaux.push(bloc)
    total += bloc.length
  }
  return { texte: morceaux.join('\n\n'), tronque }
}

function extrait(texte, termes, long = 320) {
  const t = texte.replace(/\n+/g, ' ')
  const n = normalize(t)
  let best = 0
  let bestScore = -1
  for (let i = 0; i < n.length; i += 80) {
    const fen = n.slice(i, i + long)
    const s = termes.reduce((acc, q) => acc + (fen.includes(q) ? 1 : 0), 0)
    if (s > bestScore) { bestScore = s; best = i }
  }
  const debut = Math.max(0, best - 20)
  return (debut > 0 ? '... ' : '') + t.slice(debut, debut + long).trim() + (debut + long < t.length ? ' ...' : '')
}

function chercher(d, requete, { limite = 10, sous = null } = {}) {
  const q = jetons(requete)
  if (!q.length) return []
  const N = d.docs.length
  const k1 = 1.2
  const b = 0.75
  const numeros = (requete.match(/\b\d{1,3}[A-Z]?(?:\.\d+)+\b/g) || [])
  const scores = []
  for (const doc of d.docs) {
    if (sous && doc.a.id !== sous && !estDescendant(doc.a.id, sous)) continue
    let s = 0
    let couverts = 0
    for (const t of new Set(q)) {
      const f = doc.tf.get(t)
      if (!f) continue
      couverts += 1
      const idf = Math.log(1 + (N - d.df.get(t) + 0.5) / (d.df.get(t) + 0.5))
      s += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * doc.len) / d.avgLen)))
    }
    if (numeros.includes(doc.a.id)) s += 50
    if (!s) continue
    s *= 0.5 + couverts / new Set(q).size // privilegie les articles qui couvrent tous les termes
    scores.push({ doc, s })
  }
  scores.sort((x, y) => y.s - x.s)
  const brut = normalize(requete).split(/\s+/).filter((t) => t.length > 2)
  return scores.slice(0, limite).map(({ doc, s }) => ({
    id: doc.a.id,
    titre: doc.a.titre,
    chemin: chemin(d, doc.a).map((p) => `${p.id} ${p.titre}`).join(' > '),
    pages: doc.a.pages,
    score: Math.round(s * 10) / 10,
    extrait: extrait(doc.a.texte, brut),
  }))
}

function trouverArticle(d, ref) {
  const r = String(ref || '').trim()
  if (d.parId.has(r)) return d.parId.get(r)
  const m = r.match(/^(tableau|tab\.?|figure|fig\.?)\s*(.+)$/i)
  if (m) {
    const liste = /^t/i.test(m[1]) ? d.idx.tableaux : d.idx.figures
    const e = liste.find((x) => x.id === m[2].trim())
    if (e) return d.parId.get(e.article)
    throw new Error(`${m[1]} ${m[2]} introuvable. Exemples : ${liste.slice(0, 15).map((x) => x.id).join(', ')}`)
  }
  const m2 = r.match(/^(?:§|art(?:icle)?\.?)\s*(.+)$/i)
  if (m2 && d.parId.has(m2[1].trim())) return d.parId.get(m2[1].trim())
  const proche = d.idx.articles.filter((a) => a.id.startsWith(r.split('.')[0])).slice(0, 12).map((a) => a.id)
  throw new Error(`Article ${r} introuvable.${proche.length ? ` Articles voisins : ${proche.join(', ')}` : ''} Utiliser nexus_nfc_norme_chercher.`)
}

function image(d, page) {
  const f = path.join(d.dir, 'scans', `p${String(page).padStart(4, '0')}.jpg`)
  if (!fs.existsSync(f)) return null
  return { type: 'image', data: fs.readFileSync(f).toString('base64'), mimeType: 'image/jpeg' }
}

// ---------------------------------------------------------------------------

function registerNormeTools(server, { getNfcDir, log = () => {} }) {
  const store = createNormeStore(getNfcDir)
  const ro = { readOnlyHint: true }
  const text = (data, extra = []) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }, ...extra] })
  const fail = (message) => ({ content: [{ type: 'text', text: message }], isError: true })
  const safe = (fn) => async (args = {}) => {
    try { return await fn(store.charger(), args) } catch (error) { log('norme', error.message); return fail(error.message || String(error)) }
  }
  const avis = 'Transcription de la NF C 15-100-1:2024 (usage interne). Les lignes "> *Commentaire :*" ne sont pas normatives. '
    + 'En cas de doute sur une valeur, verifier sur l\'image de la page (avec_image).'

  server.registerTool('nexus_nfc_norme_chercher', {
    title: 'NF C 15-100 : rechercher dans le texte de la norme',
    description: 'Recherche plein texte dans la NF C 15-100-1:2024 (tous titres, annexes, definitions). Renvoie les articles les plus '
      + 'pertinents avec leur chemin (Titre > Partie > article), pages et un extrait. Point d\'entree pour toute question de regle : '
      + 'formuler la requete avec les mots de la norme (ex. "volume 1 salle de bain", "DDR 30 mA prises", "nombre de socles cuisine", '
      + '"temps de coupure TN 230 V", "section minimale conducteur de protection").',
    inputSchema: {
      requete: z.string().min(2).describe('Mots-cles ou question courte'),
      dans: z.string().optional().describe('Limiter a un article et ses sous-articles (ex. "41", "411.3", "7-701" ou "70")'),
      limite: z.number().int().min(1).max(30).optional().describe('Nombre de resultats (defaut 10)'),
    },
    annotations: ro,
  }, safe((d, a) => {
    const res = chercher(d, a.requete, { limite: a.limite || 10, sous: a.dans || null })
    return text({ edition: d.edition, requete: a.requete, resultats: res, conseil: res.length ? 'Lire l\'article avec nexus_nfc_norme_article.' : 'Aucun resultat : reformuler avec les termes de la norme ou consulter nexus_nfc_norme_sommaire.' })
  }))

  server.registerTool('nexus_nfc_norme_article', {
    title: 'NF C 15-100 : lire un article',
    description: 'Texte d\'un article de la NF C 15-100-1:2024 avec ses sous-articles, son chemin (parents), ses tableaux et ses pages. '
      + 'Accepte "411.3.2", "52A.4", "Tableau 52.12", "Figure 41.1". avec_image ajoute les scans des pages (max 4) pour verifier.',
    inputSchema: {
      numero: z.string().describe('Numero d\'article, ou "Tableau x" / "Figure x"'),
      sous_articles: z.boolean().optional().describe('Inclure les sous-articles (defaut true)'),
      max_caracteres: z.number().int().min(1000).max(200000).optional().describe('Taille maximale du texte (defaut 40000)'),
      avec_image: z.boolean().optional().describe('Joindre les images des pages scannees (defaut false)'),
    },
    annotations: ro,
  }, safe((d, a) => {
    const art = trouverArticle(d, a.numero)
    const max = a.max_caracteres || 40000
    const { texte, tronque } = a.sous_articles === false ? { texte: art.texte, tronque: false } : texteComplet(d, art, max)
    const desc = d.idx.articles.slice(art.ordre).filter((x, i) => i === 0 || estDescendant(x.id, art.id))
    const pages = [...new Set(desc.flatMap((x) => x.pages))].sort((x, y) => x - y)
    const tableaux = d.idx.tableaux.filter((t) => desc.some((x) => x.id === t.article))
    const images = a.avec_image ? pages.slice(0, 4).map((p) => image(d, p)).filter(Boolean) : []
    return text({
      edition: d.edition,
      id: art.id,
      titre: art.titre,
      rubrique: art.rubrique,
      chemin: chemin(d, art),
      pages,
      sous_articles: art.enfants.map((id) => ({ id, titre: d.parId.get(id)?.titre })),
      tableaux: tableaux.map((t) => ({ id: t.id, titre: t.titre, page: t.page })),
      texte,
      tronque: tronque ? `Texte tronque a ${max} caracteres : lire les sous-articles un par un.` : undefined,
      avis,
    }, images)
  }))

  server.registerTool('nexus_nfc_norme_sommaire', {
    title: 'NF C 15-100 : sommaire',
    description: 'Arborescence de la NF C 15-100-1:2024 : sans argument, les Titres et Parties ; avec un numero, ses subdivisions directes '
      + '(ex. "7" pour les locaux et emplacements speciaux, "41", "771"). Pour s\'orienter avant de lire.',
    inputSchema: {
      numero: z.string().optional().describe('Numero dont on veut les subdivisions'),
      profondeur: z.number().int().min(1).max(3).optional().describe('Niveaux a afficher (defaut 1)'),
    },
    annotations: ro,
  }, safe((d, a) => {
    const prof = a.profondeur || 1
    const noeud = (x, n) => ({
      id: x.id, titre: x.titre, pages: x.pages.length > 1 ? `${x.pages[0]}-${x.pages[x.pages.length - 1]}` : `${x.page}`,
      ...(n < prof && x.enfants.length ? { subdivisions: x.enfants.map((id) => noeud(d.parId.get(id), n + 1)) } : x.enfants.length ? { nb_subdivisions: x.enfants.length } : {}),
    })
    if (a.numero) {
      const art = trouverArticle(d, a.numero)
      return text({ edition: d.edition, chemin: chemin(d, art), ...noeud(art, 0) })
    }
    const racines = d.idx.articles.filter((x) => !x.parent)
    return text({ edition: d.edition, divisions: racines.map((x) => noeud(x, 1)) })
  }))

  server.registerTool('nexus_nfc_norme_definition', {
    title: 'NF C 15-100 : definition d\'un terme',
    description: 'Definition(s) d\'un terme du Titre 2 de la NF C 15-100-1:2024 (ex. "volume d\'accessibilite au toucher", "socle DCL", '
      + '"liaison equipotentielle", "schema TT"). Recherche approchee sur les termes.',
    inputSchema: {
      terme: z.string().min(2).describe('Terme recherche'),
      limite: z.number().int().min(1).max(10).optional().describe('Nombre de definitions (defaut 3)'),
    },
    annotations: ro,
  }, safe((d, a) => {
    const q = jetons(a.terme)
    const cible = normalize(a.terme).trim()
    const res = d.idx.definitions.map((def) => {
      const t = normalize(def.terme)
      const tj = new Set(jetons(def.terme))
      let s = q.filter((x) => tj.has(x)).length / Math.max(q.length, tj.size)
      if (t === cible) s += 2
      else if (t.includes(cible)) s += 0.5
      return { def, s }
    }).filter((x) => x.s > 0).sort((x, y) => y.s - x.s).slice(0, a.limite || 3)
    if (!res.length) return fail(`Aucune definition pour "${a.terme}". Essayer nexus_nfc_norme_chercher.`)
    return text({
      edition: d.edition,
      definitions: res.map(({ def }) => {
        const art = d.parId.get(def.id)
        return { id: def.id, terme: def.terme, page: def.page, texte: art?.texte || '' }
      }),
    })
  }))

  server.registerTool('nexus_nfc_norme_page', {
    title: 'NF C 15-100 : page de la norme',
    description: 'Transcription et image scannee d\'une page imprimee de la NF C 15-100-1:2024 (2 a 650). Pour verifier une valeur, '
      + 'une figure ou un tableau au plus pres du document original.',
    inputSchema: {
      page: z.number().int().min(1).describe('Numero de page imprime'),
      avec_image: z.boolean().optional().describe('Joindre l\'image (defaut true)'),
    },
    annotations: ro,
  }, safe((d, a) => {
    const f = path.join(d.dir, 'transcription', `p${String(a.page).padStart(4, '0')}.md`)
    if (!fs.existsSync(f)) return fail(`Page ${a.page} absente de la transcription.`)
    const contenu = fs.readFileSync(f, 'utf-8')
    const articles = d.idx.articles.filter((x) => x.pages.includes(a.page)).map((x) => ({ id: x.id, titre: x.titre }))
    const img = a.avec_image === false ? null : image(d, a.page)
    return text({ edition: d.edition, page: a.page, articles, transcription: contenu, avis }, img ? [img] : [])
  }))

  return { instructions: INSTRUCTIONS, store }
}

module.exports = { registerNormeTools, INSTRUCTIONS, jetons, chercher, trouverArticle, texteComplet, createNormeStore }
