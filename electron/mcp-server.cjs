#!/usr/bin/env node
/**
 * NEXUS — serveur MCP (stdio)
 *
 * Expose la base de prix NEXUS a un client MCP (Claude Desktop, Claude Code...).
 * Lit les memes fichiers que l'application (prices.json dans le dossier de donnees).
 *
 * Lancement :
 *   node electron/mcp-server.cjs
 *   ou, sans Node installe, avec l'executable NEXUS :
 *   ELECTRON_RUN_AS_NODE=1 NEXUS.exe <...>/resources/app.asar/electron/mcp-server.cjs
 *
 * Variables d'environnement :
 *   NEXUS_DATA_DIR         Dossier de donnees (sinon lu depuis config.json de l'app)
 *   NEXUS_MCP_ALLOW_WRITE  "0" pour desactiver les outils d'ecriture (actives par defaut)
 *   NEXUS_MCP_USER         Nom inscrit dans l'historique / le verrou (defaut : "MCP")
 *   NEXUS_MCP_HTTP_PORT    Mode serveur HTTP (conteneur partage) : port d'ecoute (ou option --http, port 5602)
 *   NEXUS_MCP_TOKEN        Jeton exige par le serveur HTTP (et envoye par le relais)
 *   NEXUS_MCP_SERVEUR      URL du serveur NEXUS a relayer (sinon champ « serveur » de config.json)
 *   NEXUS_MCP_LOCAL        "1" pour ignorer le serveur partage et tout faire en local
 *
 * Mode relais : voir electron/mcp-reseau.cjs.
 *
 * Important : stdout est reserve au protocole MCP, les logs vont sur stderr.
 */
const fs = require('fs')
const path = require('path')
const os = require('os')
const FuseModule = require('fuse.js')
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js')
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js')
const { z } = require('zod')
const nfc15100 = require('./nfc15100/index.cjs')
const htaSchneider = require('./hta-schneider/index.cjs')
const reseau = require('./mcp-reseau.cjs')
const baseFichiers = require('./base-fichiers.cjs')
const normes = require('./normes/index.cjs')
const secteurs = require('./secteurs.cjs')

const Fuse = FuseModule.default || FuseModule
const pkg = require('../package.json')

let ALLOW_WRITE = process.env.NEXUS_MCP_ALLOW_WRITE !== '0'
// Serveur partage injoignable : copie locale de la base recue par l'application, lecture seule
let pricesSecours = ''
function defaultMcpUser() {
  try { return `${os.userInfo().username} (Claude)` } catch { return 'MCP' }
}
const MCP_USER = (process.env.NEXUS_MCP_USER || '').trim() || defaultMcpUser()
/** Auteur de la requete : en mode serveur, l'utilisateur du poste qui appelle ; sinon celui de ce processus. */
const qui = () => reseau.appelant({ user: MCP_USER, poste: os.hostname() })

function log(...args) {
  console.error('[NEXUS-MCP]', ...args)
}

// ---------------------------------------------------------------------------
// Dossier de donnees : meme logique que electron/main.cjs
// ---------------------------------------------------------------------------

function appDataRoot() {
  if (process.platform === 'win32') return process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support')
  return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback
    return JSON.parse(fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, ''))
  } catch (error) {
    log('lecture JSON impossible', filePath, error.message)
    return fallback
  }
}

function loadAppConfig() {
  // userData d'Electron = %APPDATA%/<nom de l'app> (insensible a la casse sous Windows)
  for (const name of ['NEXUS', 'nexus']) {
    const cfg = readJsonSafe(path.join(appDataRoot(), name, 'config.json'), null)
    if (cfg) return cfg
  }
  return {}
}

function resolveDataDir() {
  if (process.env.NEXUS_DATA_DIR) return process.env.NEXUS_DATA_DIR
  const cfg = loadAppConfig()
  if (cfg.dataDir) return cfg.dataDir
  return process.platform === 'win32'
    ? 'Z:\\F - UTILITAIRES\\NEXUS'
    : path.join(__dirname, '..', 'data')
}

function lockTimeoutMin() {
  const value = Number(loadAppConfig().lockTimeoutMin)
  return Number.isFinite(value) && value > 0 ? value : 10
}

const paths = {
  get dir() { return resolveDataDir() },
  get prices() { return pricesSecours || path.join(this.dir, 'prices.json') },
  get lock() { return path.join(this.dir, 'prices.lock') },
  get log() { return path.join(this.dir, 'admin.log') },
  get version() { return path.join(this.dir, 'prices.ver') },
  get backups() { return path.join(this.dir, 'backups') },
}

// ---------------------------------------------------------------------------
// Base de prix (rechargee si le fichier change)
// ---------------------------------------------------------------------------

let cache = { mtimeMs: -1, file: '', db: null, fuse: null, fuseCompact: null, searchable: [] }

function normalizeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function compactText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

function loadDb() {
  const file = paths.prices
  if (!fs.existsSync(file)) {
    throw new Error(`Base introuvable : ${file}. Definir NEXUS_DATA_DIR ou verifier le dossier configure dans NEXUS.`)
  }
  const { mtimeMs } = fs.statSync(file)
  if (cache.db && cache.file === file && cache.mtimeMs === mtimeMs) return cache

  const db = readJsonSafe(file, null)
  if (!db || !Array.isArray(db.items)) throw new Error(`Base illisible : ${file}`)

  const searchable = db.items.map((item) => ({
    item,
    searchRef: normalizeText(item.ref),
    searchName: normalizeText(item.name),
    searchKeywords: normalizeText((item.keywords || []).join(' ')),
    searchCategory: normalizeText(item.category),
    searchSupplier: normalizeText(item.supplier),
    searchRefCompact: compactText(item.ref),
    searchNameCompact: compactText(item.name),
  }))

  // Memes reglages que la recherche de l'app (src/App.tsx)
  const fuse = new Fuse(searchable, {
    keys: [
      { name: 'searchRef', weight: 2 },
      { name: 'searchName', weight: 1.5 },
      { name: 'searchKeywords', weight: 0.8 },
      { name: 'searchCategory', weight: 0.5 },
      { name: 'searchSupplier', weight: 0.5 },
    ],
    threshold: 0.25,
    distance: 140,
    minMatchCharLength: 2,
    ignoreLocation: true,
    includeScore: true,
  })
  const fuseCompact = new Fuse(searchable, {
    keys: [
      { name: 'searchRefCompact', weight: 2 },
      { name: 'searchNameCompact', weight: 1 },
    ],
    threshold: 0.35,
    distance: 100,
    minMatchCharLength: 2,
    ignoreLocation: true,
    includeScore: true,
  })

  cache = { mtimeMs, file, db, fuse, fuseCompact, searchable }
  log(`base chargee : ${db.items.length} articles (${file})`)
  return cache
}

function searchItems(query, { category, supplier, limit }) {
  const { searchable, fuse, fuseCompact } = loadDb()
  const q = normalizeText(query)
  const qc = compactText(query)
  let found

  if (!q && !qc) {
    found = searchable.map((s) => ({ item: s.item, score: null }))
  } else if (qc.length < 3) {
    found = searchable
      .filter((s) => s.searchRef.includes(q) || s.searchName.includes(q)
        || s.searchRefCompact.includes(qc) || s.searchNameCompact.includes(qc))
      .map((s) => ({ item: s.item, score: null }))
  } else {
    const best = new Map()
    for (const r of [...fuse.search(q), ...fuseCompact.search(qc)]) {
      const prev = best.get(r.item.item.ref)
      if (!prev || r.score < prev.score) best.set(r.item.item.ref, { item: r.item.item, score: r.score })
    }
    found = [...best.values()].sort((a, b) => a.score - b.score)
  }

  const cat = category ? normalizeText(category) : ''
  const sup = supplier ? normalizeText(supplier) : ''
  if (cat) found = found.filter((r) => normalizeText(r.item.category).includes(cat))
  if (sup) found = found.filter((r) => normalizeText(r.item.supplier).includes(sup))

  return { total: found.length, results: found.slice(0, limit) }
}

// Secteur demande (nom ou identifiant ; absent = secteur de reference). Erreur claire si inconnu.
function resoudreSecteur(cle) {
  const { db } = loadDb()
  const config = secteurs.secteursDe(db)
  if (!cle) return { config, secteur: secteurs.secteurReference(config) }
  const secteur = secteurs.trouverSecteur(config, cle)
  if (!secteur) throw new Error(`Secteur inconnu : ${cle}. Secteurs : ${config.liste.map((x) => x.nom).join(', ')} (voir nexus_secteurs).`)
  return { config, secteur }
}

// ctx = { config, secteur } : price = prix d'achat dans ce secteur (prix precis, sinon reference x coefficient).
function summarize(item, score, ctx) {
  const prix = ctx ? secteurs.prixAchat(item, ctx.secteur, ctx.config) : { prix: item.price, source: 'reference' }
  const out = {
    ref: item.ref,
    name: item.name,
    price: prix.prix,
    ...(prix.source !== 'reference' ? { sourcePrix: prix.source, prixReference: item.price } : {}),
    unit: item.unit || '',
    category: item.category || '',
    supplier: item.supplier || '',
  }
  if (item.updatedAt) out.updatedAt = item.updatedAt
  if (score !== null && score !== undefined) out.score = Number(score.toFixed(3))
  return out
}

function findByRef(ref) {
  const { db } = loadDb()
  const target = String(ref || '').trim().toLowerCase()
  return db.items.find((item) => String(item.ref).toLowerCase() === target) || null
}

// ---------------------------------------------------------------------------
// Calculateur cables (reprend src/components/calc/cableData.ts et CableCalculator.tsx)
// ---------------------------------------------------------------------------

const CABLE_CATS = [
  'Câbles industriels rigides', 'Câbles incendie', 'Moyenne tension',
  'Fils et câbles souples', 'Domestique rigide', 'Câbles Spéciaux',
  'Câbles alarmes', 'Câbles téléphoniques',
]
const SECTION_RE = / (\d+[gGxXjJ]\d+[,.]?\d*)/
const COND_RE = /\s+(TGL|T500|T250|T100|C50|C100|FUT)\b/i
const DEFAULT_MARGE = 1.4
const DEFAULT_TAUX = 50

let cablesSpecs = null
function loadCableSpecs() {
  if (cablesSpecs) return cablesSpecs
  cablesSpecs = readJsonSafe(path.join(__dirname, '..', 'src', 'assets', 'cables.json'), [])
  return cablesSpecs
}

function normalizeSection(s) {
  return String(s || '').toLowerCase().replace(',', '.').replace(/\s/g, '')
}

// Temps de pose : tableau si la section y est, sinon formule (cf. cableData.ts).
const TPS_POSE_MIN = 0.06
function estimateTpsPose(cores, section) {
  const raw = 0.009 + 0.0129 * Math.sqrt(cores * section) + 0.0055 * cores
  return Math.max(TPS_POSE_MIN, Math.round(raw * 100) / 100)
}

function parseSection(text) {
  const m = String(text || '').replace(/\s/g, '').match(/^(\d+)[gGxXjJ](\d+(?:[.,]\d+)?)$/)
  if (!m) return null
  const cores = Number.parseInt(m[1], 10)
  const section = Number.parseFloat(m[2].replace(',', '.'))
  return cores > 0 && section > 0 ? { cores, section } : null
}

function resolveTpsPose(sectionText) {
  const parsed = parseSection(sectionText)
  if (!parsed) return null
  const spec = loadCableSpecs().find((c) => {
    const p = parseSection(c.designation)
    return p && p.cores === parsed.cores && p.section === parsed.section
  })
  if (spec) return { tps: spec.tps_pose, estimated: false }
  return { tps: estimateTpsPose(parsed.cores, parsed.section), estimated: true }
}

// "4x3x1x240 + PE 240" -> [{count:12,cores:1,section:240},{count:1,cores:1,section:240,role:'PE'}]
function parseComposition(text) {
  const terms = String(text || '').split('+').map((t) => t.trim()).filter(Boolean)
  if (!terms.length) return null
  const groups = []
  for (const term of terms) {
    const roleMatch = term.match(/\b(PE|PEN|N|T|TERRE)\b/i)
    const role = roleMatch ? roleMatch[1].toUpperCase() : null
    const body = term.replace(/\b(PE|PEN|N|T|TERRE)\b/gi, '').replace(/mm2|mm²|²|mm|[()]/gi, '').replace(/\s/g, '')
    if (!body) return null
    const parts = body.split(/[xXgGjJ*×]/)
    if (parts.some((p) => !/^\d+(?:[.,]\d+)?$/.test(p))) return null
    const nums = parts.map((p) => Number.parseFloat(p.replace(',', '.')))
    let count = 1
    let cores = 1
    const section = nums[nums.length - 1]
    if (nums.length >= 2) {
      cores = nums[nums.length - 2]
      count = nums.slice(0, -2).reduce((acc, v) => acc * v, 1)
    }
    if (!Number.isInteger(cores) || !Number.isInteger(count) || cores < 1 || count < 1 || !(section > 0)) return null
    groups.push({ count, cores, section, role })
  }
  return groups
}

function buildCableTypeMap() {
  const { db } = loadDb()
  const map = {}
  for (const item of db.items) {
    if (item.unit !== 'm' || !CABLE_CATS.includes(item.category || '')) continue
    const match = String(item.name).match(SECTION_RE)
    if (!match) continue
    const type = item.name.substring(0, item.name.indexOf(match[0])).trim()
    if (!type) continue
    const section = match[1].toUpperCase().replace('.', ',')
    if (!map[type]) map[type] = {}
    if (!map[type][section]) map[type][section] = []
    map[type][section].push(item)
  }
  return map
}

function findMapKey(obj, wanted) {
  const target = normalizeText(wanted)
  const keys = Object.keys(obj)
  return keys.find((k) => normalizeText(k) === target)
    || keys.find((k) => normalizeSection(k) === normalizeSection(wanted))
    || null
}

// ---------------------------------------------------------------------------
// Ecriture (optionnelle) — respecte le verrou admin de l'application
// ---------------------------------------------------------------------------

function appendAdminLog(entry) {
  try { fs.appendFileSync(paths.log, `${JSON.stringify(entry)}\n`) } catch (error) { log('admin.log', error.message) }
}

function acquireLock() {
  const now = new Date().toISOString()
  const existing = readJsonSafe(paths.lock, null)
  if (existing) {
    const hb = new Date(existing.heartbeat || 0).getTime()
    const stale = Number.isFinite(hb) && Date.now() - hb > lockTimeoutMin() * 60 * 1000
    if (!stale) {
      throw new Error(`Base verrouillee par ${existing.user} (${existing.machine || '?'}) — modification impossible pour l'instant.`)
    }
    appendAdminLog({ timestamp: now, action: 'expired', user: existing.user, machine: existing.machine })
    fs.unlinkSync(paths.lock)
  }
  const { user, poste } = qui()
  const lock = { user, machine: poste, pid: process.pid, since: now, heartbeat: now }
  const fd = fs.openSync(paths.lock, 'wx')
  fs.writeFileSync(fd, JSON.stringify(lock, null, 2))
  fs.closeSync(fd)
  appendAdminLog({ timestamp: now, action: 'lock', user, machine: lock.machine, via: 'mcp' })
}

function releaseLock() {
  const lock = readJsonSafe(paths.lock, null)
  const { user, poste } = qui()
  if (lock && lock.user === user && lock.pid === process.pid) {
    fs.unlinkSync(paths.lock)
    appendAdminLog({ timestamp: new Date().toISOString(), action: 'unlock', user, machine: poste, via: 'mcp' })
  }
}

// Prend le verrou, sauvegarde, applique `mutate(db, now)` puis ecrit de facon atomique.
function writeDb(mutate) {
  acquireLock()
  try {
    const db = readJsonSafe(paths.prices, null)
    if (!db || !Array.isArray(db.items)) throw new Error('Base illisible')
    const now = new Date().toISOString()
    const result = mutate(db, now)

    if (!fs.existsSync(paths.backups)) fs.mkdirSync(paths.backups, { recursive: true })
    const stamp = now.replace(/[:.]/g, '-').slice(0, 19)
    fs.copyFileSync(paths.prices, path.join(paths.backups, `prices-${stamp}.json`))

    db.meta = { ...db.meta, updatedAt: now, updatedBy: qui().user }
    const tmp = `${paths.prices}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2))
    fs.renameSync(tmp, paths.prices)
    try { fs.writeFileSync(paths.version, now) } catch { /* non bloquant */ }
    return result
  } finally {
    releaseLock()
  }
}

function withHistory(prev, nextPrice, now) {
  if (prev.price === nextPrice) return prev.history || []
  return [{ price: prev.price, updatedAt: prev.updatedAt || now, updatedBy: prev.updatedBy || 'inconnu' }, ...(prev.history || [])].slice(0, 10)
}

function findIndexByRef(items, ref) {
  const target = String(ref).trim().toLowerCase()
  return items.findIndex((item) => String(item.ref).toLowerCase() === target)
}

// Secteur cible d'une ecriture : null = secteur de reference (champ price), sinon le secteur (prixSecteurs).
function secteurCible(config, cle) {
  if (!cle) return null
  const secteur = secteurs.trouverSecteur(config, cle)
  if (!secteur) throw new Error(`Secteur inconnu : ${cle}. Secteurs : ${config.liste.map((x) => x.nom).join(', ')}. Le creer avec nexus_set_secteur.`)
  return secteur.id === config.reference ? null : secteur
}

function updatePrice(ref, price, secteur) {
  return writeDb((db, now) => {
    const config = secteurs.secteursDe(db)
    const cible = secteurCible(config, secteur)
    const idx = findIndexByRef(db.items, ref)
    if (idx < 0) throw new Error(`Reference introuvable : ${ref}`)
    const prev = db.items[idx]
    if (cible) {
      if (!(price > 0)) throw new Error('Un prix de secteur doit etre positif.')
      const before = prev.prixSecteurs && prev.prixSecteurs[cible.id]
      const prixSecteurs = secteurs.nettoyerPrixSecteurs({ ...prev.prixSecteurs, [cible.id]: price }, config)
      db.items[idx] = { ...prev, prixSecteurs, updatedAt: now, updatedBy: qui().user }
      return { secteur: cible.nom, before: before ?? null, after: price, item: db.items[idx] }
    }
    db.items[idx] = { ...prev, price, updatedAt: now, updatedBy: qui().user, history: withHistory(prev, price, now) }
    return { secteur: secteurs.secteurReference(config).nom, before: prev.price, after: price, item: db.items[idx] }
  })
}

// Fusionne des prix par secteur ({ "Paris": 1.6, "lyon": null }) dans ceux d'une reference. null = retirer.
function fusionnerPrixSecteurs(prev, entree, config) {
  const next = { ...(prev || {}) }
  for (const [cle, prix] of Object.entries(entree || {})) {
    const secteur = secteurs.trouverSecteur(config, cle)
    if (!secteur) throw new Error(`Secteur inconnu : ${cle}. Secteurs : ${config.liste.map((x) => x.nom).join(', ')}`)
    if (secteur.id === config.reference) throw new Error(`${secteur.nom} est le secteur de reference : utiliser price.`)
    if (prix === null) delete next[secteur.id]
    else next[secteur.id] = prix
  }
  return secteurs.nettoyerPrixSecteurs(next, config)
}

// Ajoute les nouvelles references et met a jour les existantes (champs fournis seulement).
// Meme normalisation que handleSave dans src/App.tsx.
// secteur (optionnel, hors reference) : les prix fournis sont ceux de ce secteur (prixSecteurs), pas le prix de reference.
function planUpsert(items, entries, now, config, secteur) {
  const cible = secteurCible(config, secteur)
  const report = { added: [], updated: [], unchanged: [] }
  const next = [...items]
  for (const entry of entries) {
    const ref = entry.ref.trim()
    const idx = findIndexByRef(next, ref)
    const clean = {}
    for (const key of ['name', 'unit', 'category', 'supplier']) {
      if (entry[key] !== undefined) clean[key] = String(entry[key]).trim()
    }
    const prevItem = idx >= 0 ? next[idx] : null
    const prixSecteursEntree = { ...(entry.prixSecteurs || {}) }
    if (entry.price !== undefined) {
      if (cible) prixSecteursEntree[cible.id] = entry.price
      else clean.price = entry.price
    }
    if (Object.keys(prixSecteursEntree).length) {
      clean.prixSecteurs = fusionnerPrixSecteurs(prevItem && prevItem.prixSecteurs, prixSecteursEntree, config)
    }
    if (entry.keywords !== undefined) clean.keywords = entry.keywords.map((k) => k.trim()).filter(Boolean)

    if (idx < 0) {
      if (!clean.name) throw new Error(`Libelle (name) requis pour la nouvelle reference ${ref}`)
      if (clean.price === undefined) {
        throw new Error(`Prix de reference (${secteurs.secteurReference(config).nom}) requis pour la nouvelle reference ${ref}`
          + (cible ? ` : l'ajouter d'abord avec son prix ${secteurs.secteurReference(config).nom}, puis son prix ${cible.nom}.` : ''))
      }
      const item = { ref, name: clean.name, unit: clean.unit || '', price: clean.price, category: clean.category || '',
        supplier: clean.supplier || '', keywords: clean.keywords || [], updatedAt: now, updatedBy: qui().user, history: [] }
      if (clean.prixSecteurs) item.prixSecteurs = clean.prixSecteurs
      next.unshift(item)
      report.added.push({ ref, name: item.name, price: item.price })
      continue
    }

    const prev = next[idx]
    const changed = Object.keys(clean).filter((k) => JSON.stringify(prev[k] ?? '') !== JSON.stringify(clean[k]))
    if (changed.length === 0) { report.unchanged.push(prev.ref); continue }
    const price = clean.price ?? prev.price
    next[idx] = { ...prev, ...clean, price, updatedAt: now, updatedBy: qui().user, history: withHistory(prev, price, now) }
    if ('prixSecteurs' in clean && !clean.prixSecteurs) delete next[idx].prixSecteurs
    report.updated.push({
      ref: prev.ref, name: next[idx].name, changed,
      ...(changed.includes('price') ? { before: prev.price, after: price } : {}),
      ...(changed.includes('prixSecteurs') ? { prixSecteursAvant: prev.prixSecteurs || {}, prixSecteursApres: next[idx].prixSecteurs || {} } : {}),
    })
  }
  return { next, report }
}

function upsertItems(entries, dryRun, secteur) {
  if (dryRun) {
    const { db } = loadDb()
    return { dryRun: true, ...planUpsert(db.items, entries, new Date().toISOString(), secteurs.secteursDe(db), secteur).report }
  }
  return writeDb((db, now) => {
    const { next, report } = planUpsert(db.items, entries, now, secteurs.secteursDe(db), secteur)
    db.items = next
    return { dryRun: false, ...report }
  })
}

// Cree, modifie ou supprime un secteur (meta.secteurs). Supprimer retire aussi ses prix precis.
function setSecteur({ nom, nouveauNom, coefMateriel, marge, taux, supprimer }) {
  return writeDb((db) => {
    const config = secteurs.secteursDe(db)
    let secteur = secteurs.trouverSecteur(config, nom)
    if (supprimer) {
      if (!secteur) throw new Error(`Secteur inconnu : ${nom}`)
      if (secteur.id === config.reference) throw new Error('Le secteur de reference ne peut pas etre supprime.')
      config.liste = config.liste.filter((x) => x.id !== secteur.id)
      let retires = 0
      for (const item of db.items) {
        if (item.prixSecteurs && item.prixSecteurs[secteur.id] !== undefined) {
          delete item.prixSecteurs[secteur.id]
          if (!Object.keys(item.prixSecteurs).length) delete item.prixSecteurs
          retires += 1
        }
      }
      db.meta = { ...db.meta, secteurs: config }
      return { supprime: secteur.nom, prixPrecisRetires: retires }
    }
    const cree = !secteur
    if (!secteur) {
      const id = secteurs.idSecteur(nom)
      if (!id) throw new Error('Nom de secteur invalide.')
      secteur = { id, nom: String(nom).trim(), coefMateriel: 1 }
      config.liste.push(secteur)
    }
    if (nouveauNom) secteur.nom = String(nouveauNom).trim()
    if (coefMateriel !== undefined) {
      if (secteur.id === config.reference && coefMateriel !== 1) throw new Error(`${secteur.nom} est le secteur de reference : son coefficient reste 1.`)
      secteur.coefMateriel = coefMateriel
    }
    if (marge !== undefined) { if (marge === null) delete secteur.marge; else secteur.marge = marge }
    if (taux !== undefined) { if (taux === null) delete secteur.taux; else secteur.taux = taux }
    db.meta = { ...db.meta, secteurs: config }
    return { cree, secteur: { ...secteur, marge: secteurs.margeSecteur(secteur, DEFAULT_MARGE), taux: secteurs.tauxSecteur(secteur, DEFAULT_TAUX) } }
  })
}

const MAX_DELETE = 50

// Supprime des references. Les refs introuvables sont signalees, pas d'erreur.
function deleteItems(refs, dryRun) {
  const plan = (items) => {
    const wanted = new Set(refs.map((r) => String(r).trim().toLowerCase()).filter(Boolean))
    const deleted = items.filter((item) => wanted.has(String(item.ref).toLowerCase()))
    const found = new Set(deleted.map((item) => String(item.ref).toLowerCase()))
    const notFound = [...new Set(refs.map((r) => String(r).trim()))].filter((r) => r && !found.has(r.toLowerCase()))
    const kept = items.filter((item) => !wanted.has(String(item.ref).toLowerCase()))
    return { kept, report: { deleted: deleted.map((i) => ({ ref: i.ref, name: i.name, price: i.price, category: i.category, supplier: i.supplier })), notFound } }
  }
  if (dryRun) {
    const { db } = loadDb()
    return { dryRun: true, ...plan(db.items).report }
  }
  return writeDb((db, now) => {
    const { kept, report } = plan(db.items)
    db.items = kept
    if (report.deleted.length) {
      appendAdminLog({ timestamp: now, action: 'delete', user: qui().user, machine: qui().poste, via: 'mcp', refs: report.deleted.map((i) => i.ref) })
    }
    return { dryRun: false, ...report }
  })
}

// ---------------------------------------------------------------------------
// Serveur MCP
// ---------------------------------------------------------------------------

function ok(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] }
}

function fail(message) {
  return { content: [{ type: 'text', text: message }], isError: true }
}

function safe(handler) {
  return async (args) => {
    try { return await handler(args || {}) } catch (error) { return fail(error.message || String(error)) }
  }
}

const SECTEUR_PARAM = z.string().optional().describe(
  'Secteur du chantier (ex. "Paris", "Monaco") : prix d\'achat, marge et taux de ce secteur. Absent = secteur de reference (Nice). '
  + 'Si l\'utilisateur parle d\'un chantier situe ailleurs qu\'a Nice, le preciser (voir nexus_secteurs).')

function creerServeur() {
const server = new McpServer(
  { name: 'nexus', version: pkg.version },
  {
    instructions:
      'NEXUS : base de prix HT (EUR) de composants electriques. '
      + 'Utiliser nexus_search pour trouver une reference (recherche floue sur ref, libelle, mots-cles, categorie, fournisseur), '
      + 'nexus_get_item pour le detail et l\'historique, nexus_cable_price pour chiffrer un cable (materiel x marge + temps de pose x taux horaire). '
      + 'Les prix dependent du secteur du chantier (Nice = reference, Monaco, Lyon, Paris...) : passer le parametre secteur des que le lieu du chantier est connu, '
      + 'et le demander s\'il influe sur le chiffrage (nexus_secteurs liste les secteurs). Chaque reponse indique le secteur utilise. '
      + nfc15100.INSTRUCTIONS + ' '
      + normes.INSTRUCTIONS + ' '
      + htaSchneider.INSTRUCTIONS,
  },
)

server.registerTool('nexus_search', {
  title: 'Rechercher dans la base de prix',
  description: 'Recherche floue (insensible aux accents/separateurs) dans la base de prix NEXUS. Renvoie ref, libelle, prix HT, unite, categorie, fournisseur.',
  inputSchema: {
    query: z.string().describe('Texte recherche : reference, libelle, mot-cle... Vide = tout lister (avec filtres).'),
    category: z.string().optional().describe('Filtre sur la categorie (contient)'),
    supplier: z.string().optional().describe('Filtre sur le fournisseur (contient)'),
    limit: z.number().int().min(1).max(200).optional().describe('Nombre max de resultats (defaut 20, max 200)'),
    secteur: SECTEUR_PARAM,
  },
  annotations: { readOnlyHint: true },
}, safe(({ query, category, supplier, limit, secteur }) => {
  const ctx = resoudreSecteur(secteur)
  const { total, results } = searchItems(query, { category, supplier, limit: limit || 20 })
  return ok({ secteur: ctx.secteur.nom, total, shown: results.length, results: results.map((r) => summarize(r.item, r.score, ctx)) })
}))

server.registerTool('nexus_get_item', {
  title: 'Detail d\'une reference',
  description: 'Fiche complete d\'une reference (correspondance exacte, insensible a la casse), avec mots-cles, historique des prix '
    + 'et prix d\'achat dans chaque secteur (prixParSecteur : prix precis saisi ou prix de reference x coefficient).',
  inputSchema: { ref: z.string().describe('Reference exacte') },
  annotations: { readOnlyHint: true },
}, safe(({ ref }) => {
  const item = findByRef(ref)
  if (!item) return fail(`Reference introuvable : ${ref}. Essayer nexus_search.`)
  const { config } = resoudreSecteur()
  const prixParSecteur = config.liste.map((x) => {
    const p = secteurs.prixAchat(item, x, config)
    return { secteur: x.nom, prix: p.prix, source: p.source }
  })
  return ok({ ...item, prixParSecteur })
}))

server.registerTool('nexus_get_items', {
  title: 'Prix de plusieurs references',
  description: 'Renvoie le prix de plusieurs references exactes en une fois (pour chiffrer une liste).',
  inputSchema: { refs: z.array(z.string()).min(1).max(500).describe('Liste de references'), secteur: SECTEUR_PARAM },
  annotations: { readOnlyHint: true },
}, safe(({ refs, secteur }) => {
  const ctx = resoudreSecteur(secteur)
  const found = []
  const missing = []
  for (const ref of refs) {
    const item = findByRef(ref)
    if (item) found.push(summarize(item, null, ctx))
    else missing.push(ref)
  }
  return ok({ secteur: ctx.secteur.nom, found, missing })
}))

server.registerTool('nexus_secteurs', {
  title: 'Secteurs de chantier',
  description: 'Liste les secteurs geographiques (ex. Nice, Monaco, Lyon, Paris) et leurs reglages : coefficient sur les prix materiel, '
    + 'coefficient de marge et taux horaire de pose. Le secteur de reference est celui des prix de la base. '
    + 'Prix d\'achat dans un secteur = prix precis saisi pour ce secteur s\'il existe, sinon prix de reference x coefficient.',
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, safe(() => {
  const { db } = loadDb()
  const config = secteurs.secteursDe(db)
  const nbPrecis = (id) => db.items.filter((i) => i.prixSecteurs && i.prixSecteurs[id] > 0).length
  return ok({
    reference: secteurs.secteurReference(config).nom,
    configure: Boolean(db.meta && db.meta.secteurs),
    secteurs: config.liste.map((x) => ({
      id: x.id, nom: x.nom, coefMateriel: x.coefMateriel,
      marge: secteurs.margeSecteur(x, DEFAULT_MARGE), margeParDefaut: x.marge === undefined,
      taux_eur_h: secteurs.tauxSecteur(x, DEFAULT_TAUX), tauxParDefaut: x.taux === undefined,
      referencesAvecPrixPrecis: x.id === config.reference ? undefined : nbPrecis(x.id),
    })),
  })
}))

server.registerTool('nexus_overview', {
  title: 'Vue d\'ensemble de la base',
  description: 'Metadonnees de la base (devise, type de prix, derniere mise a jour), nombre d\'articles, categories et fournisseurs avec leurs effectifs.',
  inputSchema: {},
  annotations: { readOnlyHint: true },
}, safe(() => {
  const { db, file } = loadDb()
  const count = (key) => {
    const map = {}
    for (const item of db.items) {
      const value = item[key] || '(vide)'
      map[value] = (map[value] || 0) + 1
    }
    return Object.entries(map).sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, count: n }))
  }
  const lock = readJsonSafe(paths.lock, null)
  return ok({
    file,
    meta: db.meta,
    itemCount: db.items.length,
    categories: count('category'),
    suppliers: count('supplier'),
    adminLock: lock ? { user: lock.user, machine: lock.machine, since: lock.since } : null,
    writeEnabled: ALLOW_WRITE,
  })
}))

server.registerTool('nexus_cable_types', {
  title: 'Types et sections de cables',
  description: 'Liste les types de cables (ex. "U1000 R2V") et leurs sections disponibles dans la base, tels qu\'utilises par le calculateur.',
  inputSchema: { type: z.string().optional().describe('Si fourni, detaille les sections et references de ce type'), secteur: SECTEUR_PARAM },
  annotations: { readOnlyHint: true },
}, safe(({ type, secteur }) => {
  const ctx = resoudreSecteur(secteur)
  const map = buildCableTypeMap()
  if (!type) {
    return ok(Object.keys(map).sort().map((t) => ({ type: t, sections: Object.keys(map[t]) })))
  }
  const key = findMapKey(map, type)
  if (!key) return fail(`Type inconnu : ${type}. Types disponibles : ${Object.keys(map).sort().join(', ')}`)
  const sections = {}
  for (const [section, items] of Object.entries(map[key])) sections[section] = items.map((i) => summarize(i, null, ctx))
  return ok({ secteur: ctx.secteur.nom, type: key, sections })
}))

server.registerTool('nexus_cable_price', {
  title: 'Chiffrer un cable ou une liaison',
  description: 'Calcule le prix pose au metre lineaire, comme le Calculateur de NEXUS : '
    + 'PT materiel = prix achat x marge ; PT pose = temps de pose (h/ml) x taux horaire ; prix pose = somme. '
    + 'Temps de pose : valeur du tableau NEXUS, sinon estimation par formule (0,009 + 0,0129 x racine(conducteurs x section) + 0,0055 x conducteurs, min 0,06 h/ml), signalee par tpsPoseEstime=true. '
    + 'Pour une liaison de plusieurs cables (ex. "4x3x1x240 + PE 240" = 13 x 1x240), utiliser composition au lieu de section : '
    + 'chaque groupe est chiffre puis multiplie par son nombre de cables. Renvoie aussi le total pour la quantite demandee.',
  inputSchema: {
    type: z.string().describe('Type de cable, ex. "U1000 R2V" (voir nexus_cable_types)'),
    section: z.string().optional().describe('Section d\'un cable, ex. "3G2,5" ou "5G16"'),
    composition: z.string().optional().describe('Liaison multi-cables, ex. "4x3x1x240 + PE 240" ou "3x1x150 + 1x95 N"'),
    count: z.number().int().min(1).optional().describe('Nombre de cables identiques en parallele (defaut 1, ignore avec composition)'),
    ref: z.string().optional().describe('Reference precise (section seule ; sinon la premiere hors conditionnement TGL/T500/...)'),
    marge: z.number().positive().optional().describe(`Coefficient de marge (defaut : celui du secteur, sinon ${DEFAULT_MARGE})`),
    taux: z.number().nonnegative().optional().describe(`Taux horaire de pose EUR/h (defaut : celui du secteur, sinon ${DEFAULT_TAUX})`),
    qty: z.number().nonnegative().optional().describe('Longueur de la liaison en metres (defaut 1)'),
    secteur: SECTEUR_PARAM,
  },
  annotations: { readOnlyHint: true },
}, safe(({ type, section, composition, count, ref, marge, taux, qty, secteur }) => {
  const map = buildCableTypeMap()
  const typeKey = findMapKey(map, type)
  if (!typeKey) return fail(`Type inconnu : ${type}. Voir nexus_cable_types.`)
  if (!section && !composition) return fail('Indiquer section ou composition.')

  const ctx = resoudreSecteur(secteur)
  const m = marge ?? secteurs.margeSecteur(ctx.secteur, DEFAULT_MARGE)
  const t = taux ?? secteurs.tauxSecteur(ctx.secteur, DEFAULT_TAUX)
  const q = qty ?? 1
  const round = (v) => Math.round(v * 10000) / 10000
  const sectionKeyFor = (cores, sec) => Object.keys(map[typeKey]).find((k) => {
    const p = parseSection(k)
    return p && p.cores === cores && p.section === sec
  }) || null

  const priceGroup = (sectionKey, n, wantedRef, role) => {
    const items = map[typeKey][sectionKey]
    let item
    if (wantedRef) {
      item = items.find((i) => i.ref.toLowerCase() === wantedRef.trim().toLowerCase())
      if (!item) throw new Error(`Reference ${wantedRef} absente pour ${typeKey} ${sectionKey}. Refs : ${items.map((i) => i.ref).join(', ')}`)
    } else {
      item = items.find((i) => !COND_RE.test(i.name)) || items[0]
    }
    const tps = resolveTpsPose(sectionKey)
    const achat = secteurs.prixAchat(item, ctx.secteur, ctx.config)
    const ptMat = achat.prix * m
    const ptPose = tps ? tps.tps * t : null
    const prixPose = ptPose !== null ? ptMat + ptPose : null
    return {
      section: sectionKey,
      role: role || undefined,
      nbCables: n,
      ref: item.ref,
      name: item.name,
      prixAchat_eur_ml: achat.prix,
      ...(achat.source !== 'reference' ? { sourcePrixAchat: achat.source, prixReference_eur_ml: item.price } : {}),
      ptMateriel_eur_ml: round(ptMat),
      tpsPose_h_ml: tps ? tps.tps : null,
      tpsPoseEstime: tps ? tps.estimated : undefined,
      ptPose_eur_ml: ptPose !== null ? round(ptPose) : null,
      prixPose_eur_ml: prixPose !== null ? round(prixPose) : null,
      prixPoseLiaison_eur_ml: prixPose !== null ? round(prixPose * n) : null,
      tpsPoseLiaison_h_ml: tps ? round(tps.tps * n) : null,
      alternatives: wantedRef ? undefined : items.filter((i) => i !== item).map((i) => ({ ref: i.ref, name: i.name, price: secteurs.prixAchat(i, ctx.secteur, ctx.config).prix })),
    }
  }

  let groups
  if (composition) {
    const parsed = parseComposition(composition)
    if (!parsed) return fail(`Composition non reconnue : ${composition}. Exemple : "4x3x1x240 + PE 240".`)
    const missing = parsed.filter((g) => !sectionKeyFor(g.cores, g.section))
    if (missing.length) {
      return fail(`Sections absentes pour ${typeKey} : ${missing.map((g) => `${g.cores}x${g.section}`).join(', ')}. Sections : ${Object.keys(map[typeKey]).join(', ')}`)
    }
    groups = parsed.map((g) => priceGroup(sectionKeyFor(g.cores, g.section), g.count, null, g.role))
  } else {
    const sectionKey = findMapKey(map[typeKey], section)
    if (!sectionKey) return fail(`Section ${section} absente pour ${typeKey}. Sections : ${Object.keys(map[typeKey]).join(', ')}`)
    groups = [priceGroup(sectionKey, count ?? 1, ref, null)]
  }

  const complete = groups.every((g) => g.prixPoseLiaison_eur_ml !== null)
  const perMl = groups.reduce((sum, g) => sum + (g.prixPoseLiaison_eur_ml ?? g.ptMateriel_eur_ml * g.nbCables), 0)
  const tpsMl = groups.reduce((sum, g) => sum + (g.tpsPoseLiaison_h_ml ?? 0), 0)
  return ok({
    secteur: ctx.secteur.nom,
    type: typeKey,
    composition: composition || undefined,
    marge: m,
    taux_eur_h: t,
    nbCables: groups.reduce((sum, g) => sum + g.nbCables, 0),
    groupes: groups,
    tpsPoseLiaison_h_ml: round(tpsMl),
    prixPoseLiaison_eur_ml: round(perMl),
    qty_m: q,
    total_eur: round(perMl * q),
    heuresPose_total: round(tpsMl * q),
    note: complete ? undefined : 'Temps de pose inconnu pour une section : seul le materiel est chiffre pour celle-ci.',
  })
}))

// Module NF C 15-100 (lecture seule, donnees dans <dataDir>/nfc15100)
nfc15100.registerNfcTools(server, { getDataDir: () => paths.dir, log })
normes.registerNormeTools(server, {
  getDataDir: () => paths.dir,
  dossiersForces: () => ({ nfc15100: process.env.NEXUS_NFC_DIR }),
  log,
})
// Module cellules HTA Schneider (lecture seule, donnees dans <dataDir>/hta-schneider)
htaSchneider.registerHtaTools(server, { getDataDir: () => paths.dir, log })

if (ALLOW_WRITE) {
  server.registerTool('nexus_update_price', {
    title: 'Modifier un prix',
    description: `Met a jour le prix HT d'une reference existante. Prend le verrou admin le temps de l'ecriture (echoue si quelqu'un est admin dans NEXUS), `
      + `fait une sauvegarde, ajoute l'ancien prix a l'historique. Auteur enregistre : l'utilisateur du poste.`,
    inputSchema: {
      ref: z.string().describe('Reference exacte'),
      price: z.number().nonnegative().describe('Nouveau prix HT en EUR'),
      secteur: z.string().optional().describe('Secteur de ce prix (ex. "Paris") : enregistre comme prix precis du secteur, '
        + 'prioritaire sur son coefficient. Absent = prix de reference (Nice).'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  }, safe(({ ref, price, secteur }) => {
    const res = updatePrice(ref, price, secteur)
    return ok({ ref: res.item.ref, name: res.item.name, secteur: res.secteur, before: res.before, after: res.after })
  }))
  server.registerTool('nexus_upsert_items', {
    title: 'Integrer des prix',
    description: 'Ajoute de nouvelles references et/ou met a jour des references existantes en une seule fois (ex. integration d\'un tarif fournisseur). '
      + 'Pour une reference existante, seuls les champs fournis sont modifies ; pour une nouvelle, name et price sont obligatoires. '
      + 'Utiliser dryRun=true d\'abord pour montrer a l\'utilisateur ce qui sera ajoute/modifie, puis relancer avec dryRun=false apres son accord. '
      + `Prend le verrou admin le temps de l'ecriture, sauvegarde la base, alimente l'historique des prix. Auteur : l'utilisateur du poste.`,
    inputSchema: {
      items: z.array(z.object({
        ref: z.string().min(1).describe('Reference'),
        name: z.string().optional().describe('Libelle (obligatoire si nouvelle reference)'),
        price: z.number().nonnegative().optional().describe('Prix HT en EUR (obligatoire si nouvelle reference)'),
        unit: z.string().optional().describe('Unite, ex. "u", "m"'),
        category: z.string().optional(),
        supplier: z.string().optional(),
        keywords: z.array(z.string()).optional(),
        prixSecteurs: z.record(z.string(), z.number().positive().nullable()).optional()
          .describe('Prix precis par secteur, ex. { "Paris": 1.62 } ; null retire le prix precis (retour au coefficient)'),
      })).min(1).max(5000),
      secteur: z.string().optional().describe('Si les prix fournis (price) sont ceux d\'un secteur, ex. un tarif "Paris" : '
        + 'ils sont enregistres comme prix precis de ce secteur, sans toucher au prix de reference (Nice).'),
      dryRun: z.boolean().optional().describe('true = simulation sans ecrire (defaut false)'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  }, safe(({ items, secteur, dryRun }) => {
    const res = upsertItems(items, !!dryRun, secteur)
    return ok({
      dryRun: res.dryRun,
      counts: { added: res.added.length, updated: res.updated.length, unchanged: res.unchanged.length },
      added: res.added.slice(0, 100),
      updated: res.updated.slice(0, 100),
      unchanged: res.unchanged.slice(0, 100),
    })
  }))
  server.registerTool('nexus_set_secteur', {
    title: 'Regler un secteur',
    description: 'Cree ou modifie un secteur de chantier (coefficient sur les prix materiel, coefficient de marge, taux horaire de pose), ou le supprime. '
      + 'Montrer d\'abord a l\'utilisateur les valeurs qui vont changer (nexus_secteurs) et n\'ecrire qu\'apres son accord. '
      + 'Le secteur de reference (Nice) garde le coefficient 1. Supprimer un secteur retire aussi ses prix precis. '
      + 'Prend le verrou admin le temps de l\'ecriture et sauvegarde la base.',
    inputSchema: {
      nom: z.string().min(1).describe('Secteur a creer ou modifier (nom ou identifiant), ex. "Paris"'),
      nouveauNom: z.string().optional().describe('Renommer le secteur'),
      coefMateriel: z.number().positive().optional().describe('Coefficient applique aux prix de reference, ex. 1.08 pour +8 %'),
      marge: z.number().positive().nullable().optional().describe('Coefficient de marge du secteur ; null = valeur par defaut'),
      taux: z.number().nonnegative().nullable().optional().describe('Taux horaire de pose EUR/h ; null = valeur par defaut'),
      supprimer: z.boolean().optional().describe('true = supprimer le secteur'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  }, safe((args) => ok(setSecteur(args))))
  server.registerTool('nexus_delete_items', {
    title: 'Supprimer des references',
    description: `Supprime des references de la base (${MAX_DELETE} max par appel). `
      + 'Toujours appeler d\'abord avec dryRun=true et montrer la liste a l\'utilisateur, puis relancer avec dryRun=false seulement apres son accord explicite. '
      + `Prend le verrou admin le temps de l'ecriture, sauvegarde la base avant (restaurable depuis backups/), trace la suppression dans admin.log. Auteur : l'utilisateur du poste.`,
    inputSchema: {
      refs: z.array(z.string().min(1)).min(1).max(MAX_DELETE).describe('References exactes a supprimer'),
      dryRun: z.boolean().optional().describe('true = simulation sans ecrire (defaut false)'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  }, safe(({ refs, dryRun }) => {
    const res = deleteItems(refs, !!dryRun)
    return ok({ dryRun: res.dryRun, counts: { deleted: res.deleted.length, notFound: res.notFound.length }, deleted: res.deleted, notFound: res.notFound })
  }))
}

server.registerResource('nexus-database-info', 'nexus://info', {
  title: 'Infos base NEXUS',
  description: 'Dossier de donnees et metadonnees de la base',
  mimeType: 'application/json',
}, async (uri) => {
  const { db, file } = loadDb()
  return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify({ file, meta: db.meta, itemCount: db.items.length }, null, 2) }] }
})

return server
}

// Pendant une mise a jour de NEXUS, l'installeur (electron/installer.nsh) et l'app
// posent ce fichier : le serveur s'arrete et refuse de redemarrer, sinon NEXUS.exe
// reste ouvert et l'installation echoue. Ignore au-dela de 10 min (install ratee).
const MCP_PAUSE_FILE = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'nexus-mcp-pause')
function updatePending() {
  try { return Date.now() - fs.statSync(MCP_PAUSE_FILE).mtimeMs < 10 * 60 * 1000 } catch { return false }
}

async function main() {
  if (updatePending()) {
    log('mise a jour de NEXUS en cours : serveur arrete, redemarrer Claude Desktop apres la mise a jour')
    process.exit(0)
  }
  setInterval(() => {
    if (updatePending()) {
      log('mise a jour de NEXUS detectee : arret du serveur')
      process.exit(0)
    }
  }, 1000).unref()
  const portHttp = Number(process.env.NEXUS_MCP_HTTP_PORT || (process.argv.includes('--http') ? 5602 : 0))
  if (portHttp) {
    await reseau.demarrerServeurHttp({
      creerServeur,
      port: portHttp,
      jeton: process.env.NEXUS_MCP_TOKEN || '',
      log,
      base: baseFichiers.createBase({ getDataDir: () => paths.dir, getLockTimeoutMin: lockTimeoutMin, log }),
      apiNoms: baseFichiers.API,
      sante: () => ({ ok: fs.existsSync(paths.prices), version: pkg.version, donnees: paths.dir, ecriture: ALLOW_WRITE }),
    })
    log(`v${pkg.version} serveur partage — donnees : ${paths.dir} — ecriture : ${ALLOW_WRITE ? 'activee' : 'desactivee'}`)
    return
  }
  const relais = reseau.configRelais(loadAppConfig(), { installee: __dirname.includes('app.asar'), serveurDefaut: baseFichiers.SERVEUR_DEFAUT })
  if (relais) {
    const etat = await reseau.serveurJoignable(relais.url)
    if (etat && etat.ok) {
      reseau.relayer({ ...relais, user: MCP_USER, poste: os.hostname(), log })
      return
    }
    ALLOW_WRITE = false
    for (const nom of ['NEXUS', 'nexus']) {
      const copie = path.join(appDataRoot(), nom, 'copie-serveur', 'prices.json')
      if (fs.existsSync(copie)) { pricesSecours = copie; break }
    }
    log(`serveur partage ${relais.url} injoignable : lecture seule sur ${pricesSecours || 'le dossier de donnees'}`)
  }
  await creerServeur().connect(new StdioServerTransport())
  log(`v${pkg.version} pret — donnees : ${paths.dir} — ecriture : ${ALLOW_WRITE ? 'activee' : 'desactivee'}`)
}

process.on('exit', () => { try { releaseLock() } catch { /* ignore */ } })

main().catch((error) => {
  log('erreur fatale', error)
  process.exit(1)
})
