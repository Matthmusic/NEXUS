/**
 * Base de prix NEXUS sur fichiers : prices.json, users.json, verrou admin, historique, sauvegardes.
 *
 * Utilise tel quel par l'application (mode local, dossier de donnees sur le poste ou sur Z:)
 * et par le serveur partage (mcp-server.cjs --http), qui l'expose aux postes sur /api/<fonction>.
 * Le meme code fait donc foi des deux cotes.
 */
const fs = require('fs')
const path = require('path')

function createBase({ getDataDir, getLockTimeoutMin = () => 10, log = () => {} }) {
  const ensureDir = (dir) => { if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }) }
  const dataDir = () => { const d = getDataDir(); ensureDir(d); return d }
  const p = {
    prices: () => path.join(dataDir(), 'prices.json'),
    users: () => path.join(dataDir(), 'users.json'),
    lock: () => path.join(dataDir(), 'prices.lock'),
    log: () => path.join(dataDir(), 'admin.log'),
    version: () => path.join(dataDir(), 'prices.ver'),
    backups: () => path.join(dataDir(), 'backups'),
  }

  function writeJson(filePath, data) {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2))
  }

  function readJsonSafe(filePath, fallback) {
    try {
      if (!fs.existsSync(filePath)) return fallback
      return JSON.parse(fs.readFileSync(filePath, 'utf-8').replace(/^﻿/, ''))
    } catch (error) {
      log('read json failed', { filePath, error: error.message })
      return fallback
    }
  }

  function ensureDefaultFiles() {
    if (!fs.existsSync(p.prices())) {
      const now = new Date().toISOString()
      writeJson(p.prices(), { meta: { version: 1, currency: 'EUR', priceType: 'HT', updatedAt: now, updatedBy: 'system' }, items: [] })
    }
    if (!fs.existsSync(p.users())) writeJson(p.users(), ['Matthieu'])
  }

  function readLock() {
    return fs.existsSync(p.lock()) ? readJsonSafe(p.lock(), null) : null
  }

  function isLockStale(lock) {
    if (!lock || !lock.heartbeat) return false
    const heartbeat = new Date(lock.heartbeat).getTime()
    if (Number.isNaN(heartbeat)) return false
    return Date.now() - heartbeat > getLockTimeoutMin() * 60 * 1000
  }

  function appendAdminLog(entry) {
    try { fs.appendFileSync(p.log(), `${JSON.stringify(entry)}\n`) } catch (error) { log('append log failed', { error: error.message }) }
  }

  function tryAcquireLock(user, machine) {
    ensureDefaultFiles()
    const now = new Date().toISOString()
    if (!user) return { ok: false, reason: 'missing-user', lock: readLock() }
    const existing = readLock()
    if (existing) {
      if (isLockStale(existing)) {
        appendAdminLog({ timestamp: now, action: 'expired', user: existing.user, machine: existing.machine })
        try { fs.unlinkSync(p.lock()) } catch { return { ok: false, reason: 'cannot-clear-stale', lock: existing } }
      } else {
        appendAdminLog({ timestamp: now, action: 'denied', user, currentAdmin: existing.user, machine })
        return { ok: false, reason: 'locked', lock: existing }
      }
    }
    try {
      const fd = fs.openSync(p.lock(), 'wx')
      const lock = { user, machine, pid: process.pid, since: now, heartbeat: now }
      fs.writeFileSync(fd, JSON.stringify(lock, null, 2))
      fs.closeSync(fd)
      appendAdminLog({ timestamp: now, action: 'lock', user, machine })
      return { ok: true, lock }
    } catch (error) {
      if (error.code === 'EEXIST') return { ok: false, reason: 'locked', lock: readLock() }
      throw error
    }
  }

  function heartbeatLock(user) {
    const lock = readLock()
    if (!lock) return { ok: false, reason: 'no-lock' }
    if (lock.user !== user) return { ok: false, reason: 'not-owner', lock }
    if (isLockStale(lock)) return { ok: false, reason: 'stale', lock }
    const next = { ...lock, heartbeat: new Date().toISOString() }
    writeJson(p.lock(), next)
    return { ok: true, lock: next }
  }

  function releaseLock(user) {
    const lock = readLock()
    if (!lock) return { ok: true, released: false }
    if (lock.user !== user) return { ok: false, released: false, reason: 'not-owner', lock }
    try {
      fs.unlinkSync(p.lock())
      appendAdminLog({ timestamp: new Date().toISOString(), action: 'unlock', user, machine: lock.machine })
      return { ok: true, released: true }
    } catch {
      return { ok: false, released: false, reason: 'unlink-failed', lock }
    }
  }

  function getLockStatus() {
    const lock = readLock()
    if (!lock) return { lock: null, stale: false }
    return { lock, stale: isLockStale(lock) }
  }

  function readPrices() {
    ensureDefaultFiles()
    return readJsonSafe(p.prices(), { meta: { version: 1 }, items: [] })
  }

  function savePrices(payload) {
    ensureDefaultFiles()
    const user = payload?.user || ''
    const db = payload?.db
    if (!db || typeof db !== 'object') throw new Error('Donnees invalides')
    const lock = readLock()
    if (!lock || lock.user !== user) throw new Error('Mode admin requis pour enregistrer')
    const tmp = `${p.prices()}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2))
    fs.renameSync(tmp, p.prices())
    try { fs.writeFileSync(p.version(), new Date().toISOString()) } catch { /* non bloquant */ }
    return true
  }

  function loadUsers() {
    ensureDefaultFiles()
    const users = readJsonSafe(p.users(), [])
    return Array.isArray(users) ? users : []
  }

  function saveUsers(users) {
    if (!Array.isArray(users)) throw new Error('Liste utilisateurs invalide')
    ensureDefaultFiles()
    writeJson(p.users(), users)
    return users
  }

  function getPricesVersion() {
    if (!fs.existsSync(p.version())) return null
    try { return fs.readFileSync(p.version(), 'utf-8').trim() } catch { return null }
  }

  function backupPrices() {
    ensureDefaultFiles()
    if (!fs.existsSync(p.prices())) return null
    ensureDir(p.backups())
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const dest = path.join(p.backups(), `prices-${timestamp}.json`)
    fs.copyFileSync(p.prices(), dest)
    return dest
  }

  return {
    readPrices, savePrices, loadUsers, saveUsers,
    tryAcquireLock, heartbeatLock, releaseLock, getLockStatus,
    getPricesVersion, backupPrices, ensureDefaultFiles,
  }
}

/** Fonctions exposees par le serveur partage sur POST /api/<nom> ({ args: [...], machine }). */
/** Adresse du serveur NEXUS partage (conteneur 106 du Proxmox). */
const SERVEUR_DEFAUT = 'http://192.168.1.117:5602'

const API = ['readPrices', 'savePrices', 'loadUsers', 'saveUsers', 'tryAcquireLock', 'heartbeatLock', 'releaseLock', 'getLockStatus', 'getPricesVersion', 'backupPrices']

/**
 * Client du serveur partage, meme interface que createBase (toutes les fonctions renvoient des promesses).
 * tryAcquireLock(user) : le poste est transmis automatiquement.
 */
function createClient({ url, jeton = '', machine, timeoutMs = 15000 }) {
  const appel = async (nom, args) => {
    const entetes = { 'Content-Type': 'application/json' }
    if (jeton) entetes.Authorization = `Bearer ${jeton}`
    const r = await fetch(new URL(`/api/${nom}`, url), {
      method: 'POST', headers: entetes, body: JSON.stringify({ args, machine }), signal: AbortSignal.timeout(timeoutMs),
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok || data.error) throw new Error(data.error || `Serveur NEXUS : HTTP ${r.status}`)
    return data.result
  }
  const client = {}
  for (const nom of API) client[nom] = (...args) => appel(nom, args)
  client.tryAcquireLock = (user) => appel('tryAcquireLock', [user, machine])
  return client
}

module.exports = { createBase, createClient, API, SERVEUR_DEFAUT }
