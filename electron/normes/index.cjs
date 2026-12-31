/**
 * Texte des normes (NF C 15-100, NF C 13-200...) pour le serveur MCP : outils nexus_nfc_norme_*.
 *
 * Chaque norme installee est un dossier du dossier de donnees partage (hors depot) qui contient norme/ :
 *   <dataDir>/<cle>/norme/actif.json              { "edition": "2024" }   (cle : nfc15100, nfc13200...)
 *   <dataDir>/<cle>/norme/<edition>/index.json    construit par scripts/normes/indexer-norme.cjs
 *   <dataDir>/<cle>/norme/<edition>/transcription/pXXXX.md
 *   <dataDir>/<cle>/norme/<edition>/scans/pXXXX.jpg
 * Les normes sont decouvertes automatiquement : ajouter un dossier suffit.
 */
const fs = require('fs')
const path = require('path')
const { z } = require('zod')
const { normalize, estDescendant } = require('./analyse.cjs')

const INSTRUCTIONS = 'Texte des normes NF C 15-100-1:2024 (BT), NF C 13-200:2018 (installations HTA/HTB), NF C 15-211:2017 (BT dans les locaux a usage medical ; '
  + 'norme "nfc15211", complete ou modifie la NF C 15-100 : pour un hopital, une clinique, un cabinet medical ou dentaire, la consulter '
  + 'en plus de la NF C 15-100 ; groupe et classe de chaque local au Tableau A.1) et NF EN IEC/IEEE 80005-1:2025 '
  + '(alimentation des navires a quai en haute tension, HVSC ; norme "nfc80005", amendements 1 et 2 a la fin : un article modifie par '
  + 'un amendement existe aussi en "4.6.1~2" ; ses numeros de page sont ceux du document, la rubrique donne la page imprimee) (outils nexus_nfc_norme_*) : '
  + 'pour toute question de regle (protection contre les chocs, DDR, schemas de liaison a la terre, prises de terre et '
  + 'interconnexions des masses, postes et locaux de service electrique HT, sectionnement, canalisations, verifications...), '
  + 'commencer par nexus_nfc_norme_chercher (sans parametre norme il cherche dans toutes les normes ; preciser norme "nfc13200" '
  + 'pour la haute tension, "nfc15100" pour la basse tension, "nfc15211" pour les locaux a usage medical, "nfc80005" pour les connexions a quai des navires), puis lire l\'article avec nexus_nfc_norme_article en passant la '
  + 'meme norme (les numeros d\'article existent dans plusieurs normes). Repondre d\'apres le texte renvoye, citer la norme, '
  + 'le numero d\'article et la page, distinguer l\'exigence normative des commentaires (non normatifs). '
  + 'Le texte est une transcription : en cas de doute sur une valeur, demander l\'image de la page (avec_image). '
  + 'Definitions des termes : nexus_nfc_norme_definition.'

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

/** Cle canonique a partir de ce que l'agent ecrit : "NF C 13-200", "13200", "nfc13200" -> "nfc13200". */
function cleNorme(saisie) {
  const s = normalize(saisie).replace(/[^a-z0-9]/g, '')
  const m = s.match(/(\d{5})/)
  return m ? `nfc${m[1]}` : s
}

/**
 * Catalogue des normes installees : sous-dossiers du dossier de donnees contenant norme/actif.json.
 * dossiersForces : { cle: dossier } pour imposer un emplacement (NEXUS_NFC_DIR pour nfc15100).
 */
function createCatalogue(getDataDir, dossiersForces = () => ({})) {
  const stores = new Map()

  function dossiers() {
    const out = {}
    const root = getDataDir()
    if (root && fs.existsSync(root)) {
      for (const n of fs.readdirSync(root)) {
        if (fs.existsSync(path.join(root, n, 'norme', 'actif.json'))) out[n] = path.join(root, n)
      }
    }
    for (const [k, v] of Object.entries(dossiersForces())) if (v && fs.existsSync(path.join(v, 'norme', 'actif.json'))) out[k] = v
    return out
  }

  function store(cle) {
    const dir = dossiers()[cle]
    if (!dir) return null
    const hit = stores.get(cle)
    if (hit && hit.dir === dir) return hit.store
    const s = createNormeStore(() => dir)
    stores.set(cle, { dir, store: s })
    return s
  }

  function cles() {
    return Object.keys(dossiers()).sort()
  }

  /** Charge une norme ; sans saisie : NF C 15-100 si installee, sinon la premiere. */
  function charger(saisie) {
    const liste = cles()
    if (!liste.length) throw new Error(`Aucun texte de norme installe dans ${getDataDir()}.`)
    const cle = saisie ? cleNorme(saisie) : (liste.includes('nfc15100') ? 'nfc15100' : liste[0])
    const s = store(cle)
    if (!s) throw new Error(`Norme "${saisie}" non installee. Normes disponibles : ${liste.join(', ')}.`)
    const d = s.charger()
    d.cle = cle
    return d
  }

  return { charger, cles }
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

function registerNormeTools(server, { getDataDir, dossiersForces, log = () => {} }) {
  const catalogue = createCatalogue(getDataDir, dossiersForces)
  const ro = { readOnlyHint: true }
  const text = (data, extra = []) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }, ...extra] })
  const fail = (message) => ({ content: [{ type: 'text', text: message }], isError: true })
  const safe = (fn) => async (args = {}) => {
    try { return await fn(args) } catch (error) { log('norme', error.message); return fail(error.message || String(error)) }
  }
  const avis = 'Transcription de la norme (usage interne). Les lignes "> *Commentaire :*" ne sont pas normatives. '
    + 'En cas de doute sur une valeur, verifier sur l\'image de la page (avec_image).'
  const nomNorme = (d) => `${d.idx.norme || d.cle}:${d.edition}`
  const normeParam = z.string().optional().describe('Norme : "nfc15100" (NF C 15-100, BT, par defaut), "nfc13200" (NF C 13-200, HTA/HTB), '
    + '"nfc15211" (NF C 15-211, locaux a usage medical) '
    + 'ou "nfc80005" (IEC/IEEE 80005-1, navires a quai). Accepte aussi "NF C 13-200", "13-200", "15-211", "80005-1".')

  server.registerTool('nexus_nfc_norme_chercher', {
    title: 'Normes : rechercher dans le texte',
    description: 'Recherche plein texte dans les normes installees : NF C 15-100-1:2024 (BT), NF C 13-200:2018 (installations HT), '
      + 'NF C 15-211:2017 (BT, locaux a usage medical) '
      + 'et NF EN IEC/IEEE 80005-1:2025 (navires a quai, HVSC). '
      + 'Sans "norme", cherche dans toutes. Renvoie les articles les plus pertinents avec la norme, leur chemin (Titre > Partie > article), '
      + 'pages et un extrait. Point d\'entree pour toute question de regle : formuler la requete avec les mots de la norme '
      + '(ex. "DDR 30 mA prises", "temps de coupure TN 230 V", "prise de terre poste interconnexion des masses", "local de service electrique acces").',
    inputSchema: {
      requete: z.string().min(2).describe('Mots-cles ou question courte'),
      norme: normeParam,
      dans: z.string().optional().describe('Limiter a un article et ses sous-articles (ex. "41", "411.3") ; necessite norme'),
      limite: z.number().int().min(1).max(30).optional().describe('Nombre de resultats (defaut 10)'),
    },
    annotations: ro,
  }, safe((a) => {
    const limite = a.limite || 10
    const corpus = a.norme || a.dans ? [catalogue.charger(a.norme)] : catalogue.cles().map((c) => catalogue.charger(c))
    const res = corpus
      .flatMap((d) => chercher(d, a.requete, { limite, sous: a.dans || null }).map((r) => ({ norme: d.cle, ...r })))
      .sort((x, y) => y.score - x.score)
      .slice(0, limite)
    return text({
      normes: corpus.map(nomNorme),
      requete: a.requete,
      resultats: res,
      conseil: res.length ? 'Lire l\'article avec nexus_nfc_norme_article en passant la meme norme.' : 'Aucun resultat : reformuler avec les termes de la norme ou consulter nexus_nfc_norme_sommaire.',
    })
  }))

  server.registerTool('nexus_nfc_norme_article', {
    title: 'Normes : lire un article',
    description: 'Texte d\'un article (NF C 15-100 par defaut, ou NF C 13-200 avec norme "nfc13200") avec ses sous-articles, son chemin, '
      + 'ses tableaux et ses pages. Accepte "411.3.2", "52A.4", "Tableau 52.12", "Figure 41.1". avec_image ajoute les scans des pages (max 4).',
    inputSchema: {
      numero: z.string().describe('Numero d\'article, ou "Tableau x" / "Figure x"'),
      norme: normeParam,
      sous_articles: z.boolean().optional().describe('Inclure les sous-articles (defaut true)'),
      max_caracteres: z.number().int().min(1000).max(200000).optional().describe('Taille maximale du texte (defaut 40000)'),
      avec_image: z.boolean().optional().describe('Joindre les images des pages scannees (defaut false)'),
    },
    annotations: ro,
  }, safe((a) => {
    const d = catalogue.charger(a.norme)
    const art = trouverArticle(d, a.numero)
    const max = a.max_caracteres || 40000
    const { texte, tronque } = a.sous_articles === false ? { texte: art.texte, tronque: false } : texteComplet(d, art, max)
    const desc = d.idx.articles.slice(art.ordre).filter((x, i) => i === 0 || estDescendant(x.id, art.id))
    const pages = [...new Set(desc.flatMap((x) => x.pages))].sort((x, y) => x - y)
    const tableaux = d.idx.tableaux.filter((t) => desc.some((x) => x.id === t.article))
    const images = a.avec_image ? pages.slice(0, 4).map((p) => image(d, p)).filter(Boolean) : []
    return text({
      norme: nomNorme(d),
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
    title: 'Normes : sommaire',
    description: 'Arborescence d\'une norme (NF C 15-100 par defaut, NF C 13-200 avec norme "nfc13200") : sans numero, les Titres et Parties ; '
      + 'avec un numero, ses subdivisions directes (ex. "41", "771"). Indique aussi les normes installees.',
    inputSchema: {
      numero: z.string().optional().describe('Numero dont on veut les subdivisions'),
      norme: normeParam,
      profondeur: z.number().int().min(1).max(3).optional().describe('Niveaux a afficher (defaut 1)'),
    },
    annotations: ro,
  }, safe((a) => {
    const d = catalogue.charger(a.norme)
    const prof = a.profondeur || 1
    const noeud = (x, n) => ({
      id: x.id, titre: x.titre, pages: x.pages.length > 1 ? `${x.pages[0]}-${x.pages[x.pages.length - 1]}` : `${x.page}`,
      ...(n < prof && x.enfants.length ? { subdivisions: x.enfants.map((id) => noeud(d.parId.get(id), n + 1)) } : x.enfants.length ? { nb_subdivisions: x.enfants.length } : {}),
    })
    if (a.numero) {
      const art = trouverArticle(d, a.numero)
      return text({ norme: nomNorme(d), chemin: chemin(d, art), ...noeud(art, 0) })
    }
    const racines = d.idx.articles.filter((x) => !x.parent)
    return text({ norme: nomNorme(d), normes_installees: catalogue.cles(), divisions: racines.map((x) => noeud(x, 1)) })
  }))

  server.registerTool('nexus_nfc_norme_definition', {
    title: 'Normes : definition d\'un terme',
    description: 'Definition(s) d\'un terme (NF C 15-100 par defaut, NF C 13-200 avec norme "nfc13200") ; sans norme precisee, cherche '
      + 'dans toutes. Ex. "volume d\'accessibilite au toucher", "socle DCL", "local de service electrique", "tension de pas".',
    inputSchema: {
      terme: z.string().min(2).describe('Terme recherche'),
      norme: z.string().optional().describe('Limiter a une norme ("nfc15100", "nfc13200", "nfc15211", "nfc80005") ; defaut : toutes'),
      limite: z.number().int().min(1).max(10).optional().describe('Nombre de definitions (defaut 3)'),
    },
    annotations: ro,
  }, safe((a) => {
    const q = jetons(a.terme)
    const cible = normalize(a.terme).trim()
    const corpus = a.norme ? [catalogue.charger(a.norme)] : catalogue.cles().map((c) => catalogue.charger(c))
    const score = (terme) => {
      const t = normalize(terme).replace(/\s*\(.*\)\s*$/, '').trim()
      const tj = new Set(jetons(terme))
      let s = q.filter((x) => tj.has(x)).length / Math.max(q.length, tj.size)
      if (t === cible) s += 2
      else if (t.includes(cible)) s += 0.5
      return s
    }
    const res = corpus.flatMap((d) => d.idx.definitions.map((def) => {
      const s = Math.max(score(def.terme), ...(def.synonymes || []).map((x) => score(x) * 0.95))
      return { d, def, s }
    })).filter((x) => x.s > 0).sort((x, y) => y.s - x.s).slice(0, a.limite || 3)
    if (!res.length) return fail(`Aucune definition pour "${a.terme}". Essayer nexus_nfc_norme_chercher.`)
    return text({
      definitions: res.map(({ d, def }) => {
        const art = d.parId.get(def.id)
        return { norme: nomNorme(d), id: def.id, terme: def.terme, page: def.page, texte: art?.texte || '' }
      }),
    })
  }))

  server.registerTool('nexus_nfc_norme_page', {
    title: 'Normes : page imprimee',
    description: 'Transcription et image scannee d\'une page imprimee (NF C 15-100 par defaut, NF C 13-200 avec norme "nfc13200"). '
      + 'Pour verifier une valeur, une figure ou un tableau au plus pres du document original.',
    inputSchema: {
      page: z.number().int().min(1).describe('Numero de page imprime'),
      norme: normeParam,
      avec_image: z.boolean().optional().describe('Joindre l\'image (defaut true)'),
    },
    annotations: ro,
  }, safe((a) => {
    const d = catalogue.charger(a.norme)
    const f = path.join(d.dir, 'transcription', `p${String(a.page).padStart(4, '0')}.md`)
    if (!fs.existsSync(f)) return fail(`Page ${a.page} absente de la transcription (${nomNorme(d)}).`)
    const contenu = fs.readFileSync(f, 'utf-8')
    const articles = d.idx.articles.filter((x) => x.pages.includes(a.page)).map((x) => ({ id: x.id, titre: x.titre }))
    const img = a.avec_image === false ? null : image(d, a.page)
    return text({ norme: nomNorme(d), page: a.page, articles, transcription: contenu, avis }, img ? [img] : [])
  }))

  return { instructions: INSTRUCTIONS, catalogue }
}

module.exports = { registerNormeTools, INSTRUCTIONS, jetons, chercher, trouverArticle, texteComplet, createNormeStore, createCatalogue, cleNorme }
