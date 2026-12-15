/**
 * Analyse des pages transcrites de la NF C 15-100 (une page = un fichier Markdown pXXXX.md)
 * et construction de l'index : articles hierarchises, definitions, tableaux, figures.
 *
 * Utilise par scripts/normes/indexer-norme.cjs (construction) et par les tests.
 * Aucun texte normatif n'est dans ce depot : il reste dans le dossier de donnees.
 */

const ENTETE = /^<!--\s*page:\s*(\d+)\s*\|\s*source:\s*([^|]*?)\s*\|\s*rubrique:\s*(.*?)\s*-->\s*$/

/** Numero d'article : 411, 411.3.2, 52A, 52A.4.2.1, 7-701 non (voir Partie). */
const NUMERO = /^((?:\d{1,3}[A-Z]?|[A-Z](?=\.\d))(?:\.\d+[a-z]?)*)$/

const normalize = (v) => String(v || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase()

/** Lit l'en-tete et le corps d'une page transcrite. */
function lirePage(contenu, nomFichier) {
  const lignes = String(contenu).replace(/^﻿/, '').split(/\r?\n/)
  const m = lignes[0] && lignes[0].match(ENTETE)
  const numFichier = Number((nomFichier || '').match(/(\d+)/)?.[1])
  if (!m) return { page: numFichier, source: null, rubrique: '', corps: lignes.join('\n').trim(), entete_ok: false }
  return {
    page: Number(m[1]) || numFichier,
    source: m[2] || null,
    rubrique: m[3] || '',
    corps: lignes.slice(1).join('\n').trim(),
    entete_ok: true,
  }
}

/**
 * Interprete un titre Markdown. Renvoie { id, titre, type } ou null si ce n'est pas une division de la norme.
 *  "## 411.3 Exigences..."          -> { id: '411.3' }
 *  "# Partie 4-41 : Protection..."  -> { id: '41', type: 'partie' }
 *  "# Titre 4 – Protection..."      -> { id: '4', type: 'titre' }
 *  "# Annexe 52A (informative) ..." -> { id: '52A', type: 'annexe' }
 */
function analyserTitre(brut) {
  const t = brut.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim()
  let m = t.match(/^Titre\s+(\d+)\s*[-–—:]?\s*(.*)$/i)
  if (m) return { id: m[1], titre: m[2] || `Titre ${m[1]}`, type: 'titre' }
  m = t.match(/^Partie\s+(\d+)\s*-\s*(\d+)\s*[-–—:]?\s*(.*)$/i)
  if (m) {
    const id = m[2].length >= 2 ? m[2] : `${m[1]}-${m[2]}`
    return { id, titre: m[3] || `Partie ${m[1]}-${m[2]}`, type: 'partie', libelle: `Partie ${m[1]}-${m[2]}` }
  }
  m = t.match(/^Annexe\s+([0-9]{1,3}[A-Z]{1,2}|[A-Z]{1,2})\b\s*(.*)$/)
  if (m) return { id: m[1], titre: m[2].replace(/^[-–—:\s]+/, '') || `Annexe ${m[1]}`, type: 'annexe' }
  m = t.match(/^((?:\d{1,3}[A-Z]?|[A-Z](?=\.\d))(?:\.\d+[a-z]?)*)\.?\s+(.+)$/)
  if (m && NUMERO.test(m[1])) return { id: m[1], titre: m[2].trim(), type: 'article' }
  m = t.match(/^((?:\d{1,3}[A-Z]?|[A-Z](?=\.\d))(?:\.\d+[a-z]?)*)$/)
  if (m) return { id: m[1], titre: '', type: 'article' }
  return null
}

/** Parent d'un identifiant : 411.3.2 -> 411.3 -> 411 -> 41 -> 4 ; 52A.4 -> 52A -> 52 -> 5. */
function parentDe(id) {
  if (id.includes('.')) return id.slice(0, id.lastIndexOf('.'))
  if (/^\d+[A-Z]+$/.test(id)) return id.replace(/[A-Z]+$/, '')
  if (/^\d-\d$/.test(id)) return id[0]
  if (/^\d{2,3}$/.test(id)) return id.slice(0, -1)
  return null
}

/** Vrai si `id` est un descendant de `anc` dans la numerotation. */
function estDescendant(id, anc) {
  if (id === anc) return false
  let p = parentDe(id)
  while (p) {
    if (p === anc) return true
    p = parentDe(p)
  }
  return false
}

/**
 * Les numeros de paragraphe sans titre sont parfois transcrits en gras plutot qu'en titre :
 *   "**131.6.1** Les personnes..."      -> "#### 131.6.1" + texte
 *   "**213.3**" puis "**Terme**"        -> "### 213.3 Terme" (definitions du Titre 2)
 * Seuls les numeros a 3 chiffres ou a plusieurs niveaux sont pris (evite "**1**" dans une liste).
 */
function numerosEnGras(lignes) {
  const out = []
  for (let i = 0; i < lignes.length; i += 1) {
    const m = lignes[i].match(/^\*\*(\d{1,3}[A-Z]?(?:\.\d+[a-z]?)*)\.?\*\*\s*(.*)$/)
    if (!m || !(m[1].includes('.') || /^\d{3}$/.test(m[1]))) { out.push(lignes[i]); continue }
    const id = m[1]
    const reste = m[2].trim()
    if (reste) {
      out.push(`#### ${id}`, '', reste)
      continue
    }
    const suivante = lignes[i + 1] && lignes[i + 1].match(/^\*\*([^*]+)\*\*\s*$/)
    if (suivante) {
      out.push(`### ${id} ${suivante[1].trim()}`)
      i += 1
    } else {
      out.push(`#### ${id}`)
    }
  }
  return out
}

function slug(texte) {
  return normalize(texte).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)
}

/**
 * Construit l'index a partir des pages lues (tableau de { page, rubrique, corps }).
 * Options : { pageDebutArticles } (les pages de sommaire avant cette page ne creent pas d'articles).
 */
function construireIndex(pages, options = {}) {
  const debut = options.pageDebutArticles || 0
  const triees = [...pages].sort((a, b) => a.page - b.page)
  const segments = [] // { id, titre, type, page, lignes[], pages:Set }
  let courant = null
  const anonymes = new Map()
  const parIdVus = new Map()

  for (const p of triees) {
    const lignes = p.page >= debut ? numerosEnGras(p.corps.split('\n')) : p.corps.split('\n')
    for (const ligne of lignes) {
      const h = p.page >= debut && ligne.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
      if (h && /^\W*INSTALLATIONS\s+[ÉE]LECTRIQUES/i.test(h[2])) continue // bandeau de titre de la norme
      const info = h && analyserTitre(h[2])
      if (info) {
        // titre de division repete en haut de page (Titre x, Partie x-yy...) : on reste dans l'article courant
        const existant = parIdVus.get(info.id)
        if (existant && courant && (courant === existant || estDescendant(courant.id, info.id))) continue
        courant = { ...info, page: p.page, lignes: [], pages: new Set([p.page]) }
        if (!existant) parIdVus.set(info.id, courant)
        segments.push(courant)
        continue
      }
      if (h && !info) {
        // titre non numerote (Avant-propos, Bibliographie, Sommaire...) : division libre
        const titre = h[2].replace(/\*\*/g, '').trim()
        const base = slug(titre) || 'section'
        if (anonymes.has(base)) continue // titre courant repete (en-tete de page)
        const n = (anonymes.get(base) || 0) + 1
        anonymes.set(base, n)
        courant = { id: n > 1 ? `${base}-${n}` : base, titre, type: 'section', page: p.page, lignes: [], pages: new Set([p.page]) }
        segments.push(courant)
        continue
      }
      if (!courant) {
        courant = { id: 'preliminaires', titre: 'Pages preliminaires', type: 'section', page: p.page, lignes: [], pages: new Set() }
        segments.push(courant)
      }
      if (ligne.trim() && !courant.pages.has(p.page)) {
        // repere de changement de page, pour citer la page exacte
        courant.lignes.push('', `[p. ${p.page}]`, '')
        courant.pages.add(p.page)
      }
      courant.lignes.push(ligne)
    }
  }

  // Identifiants uniques (une meme numerotation peut apparaitre deux fois : on suffixe)
  const vus = new Map()
  for (const s of segments) {
    const n = (vus.get(s.id) || 0) + 1
    vus.set(s.id, n)
    if (n > 1) { s.doublon_de = s.id; s.id = `${s.id}~${n}` }
  }

  const ids = new Set(segments.map((s) => s.id))
  const articles = segments.map((s, ordre) => {
    const texte = s.lignes.join('\n').replace(/\n{3,}/g, '\n\n').trim()
    let parent = s.type === 'section' || s.doublon_de ? null : parentDe(s.id)
    while (parent && !ids.has(parent)) parent = parentDe(parent)
    return {
      id: s.id,
      titre: s.titre,
      type: s.type,
      ordre,
      parent,
      pages: [...s.pages].sort((a, b) => a - b),
      page: s.page,
      texte,
    }
  })
  for (const a of articles) if (!a.pages.length) a.pages = [a.page]

  const enfants = new Map()
  for (const a of articles) {
    if (!a.parent) continue
    if (!enfants.has(a.parent)) enfants.set(a.parent, [])
    enfants.get(a.parent).push(a.id)
  }
  for (const a of articles) a.enfants = enfants.get(a.id) || []

  // Rubrique (Partie x-yy) relevee en haut de page
  const rubriques = Object.fromEntries(triees.map((p) => [p.page, p.rubrique]))
  for (const a of articles) a.rubrique = rubriques[a.page] || ''

  // Tableaux et figures : "**Tableau 52.12 – titre**"
  const tableaux = []
  const figures = []
  for (const a of articles) {
    const re = /\*\*\s*(Tableau|Figure)\s+([0-9A-Z](?:[0-9A-Za-z.\-]*[0-9A-Za-z])?)\s*[-–—:]?\s*([^*]*)\*\*/g
    let m
    while ((m = re.exec(a.texte))) {
      const entree = { id: m[2], titre: m[3].trim(), article: a.id, page: pageDe(a, m.index) }
      ;(m[1] === 'Tableau' ? tableaux : figures).push(entree)
    }
  }

  // Definitions : articles du Titre 2 (2xx.y) avec un terme, ou de l'article options.clauseDefinitions (3 dans les normes IEC)
  const clauseDef = String(options.clauseDefinitions || '2')
  const reDef = clauseDef === '2' ? /^2(\d\d)?\.\d+/ : new RegExp(`^${clauseDef}\\.\\d+`)
  const definitions = articles
    .filter((a) => reDef.test(a.id) && a.titre && a.type === 'article')
    .map((a) => ({ id: a.id, terme: a.titre, synonymes: synonymes(a.texte), page: a.page }))

  return { articles, tableaux, figures, definitions }
}

/** Termes synonymes ou symboles places en tete de definition, sur des lignes courtes ("**BAES**", "masse (dans ...)"). */
function synonymes(texte) {
  const out = []
  for (const brut of texte.split('\n')) {
    const l = brut.replace(/\*\*/g, '').trim()
    if (!l) { if (out.length) break; continue }
    if (l.length > 70 || /[.;:]$/.test(l) || l.startsWith('>') || l.startsWith('[')) break
    out.push(l)
    if (out.length >= 3) break
  }
  return out
}

/** Page d'une position dans le texte d'un article, d'apres les reperes [p. N]. */
function pageDe(article, index) {
  let page = article.page
  const re = /^\[p\. (\d+)\]$/gm
  let m
  while ((m = re.exec(article.texte)) && m.index < index) page = Number(m[1])
  return page
}

module.exports = { lirePage, analyserTitre, parentDe, estDescendant, construireIndex, normalize }
