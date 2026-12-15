const { app, BrowserWindow, ipcMain, dialog, shell, screen, Menu, globalShortcut } = require('electron')
const { autoUpdater } = require('electron-updater')
const fs = require('fs')
const path = require('path')
const os = require('os')
const xlsx = require('xlsx')
const claudeMcp = require('./claude-mcp.cjs')
const baseFichiers = require('./base-fichiers.cjs')

const LOG_PREFIX = '[NEXUS]'
const isDev = !!process.env.VITE_DEV_SERVER_URL
let mainWindow = null
let splashWindow = null

function createSplash() {
  splashWindow = new BrowserWindow({
    width: 380,
    height: 440,
    frame: false,
    transparent: false,
    resizable: false,
    center: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: '#060913',
    icon: path.join(__dirname, 'nexus.ico'),
  })
  splashWindow.loadFile(path.join(__dirname, 'splash.html'))
  splashWindow.on('closed', () => { splashWindow = null })
}

if (process.platform === 'win32') {
  app.setAppUserModelId('com.matthmusic.nexus')
}

const DEFAULT_DATA_DIR = app.isPackaged
  ? 'Z:\\F - UTILITAIRES\\NEXUS'
  : path.join(process.cwd(), 'data')
const CONFIG_PATH = path.join(app.getPath('userData'), 'config.json')

// Video « Nouveautes » au premier lancement apres une mise a jour (une fois par version).
// Installation neuve : rien. config.json n'existe que si NEXUS a deja ete lance (lu avant toute ecriture).
const WHATS_NEW_PATH = path.join(app.getPath('userData'), 'whats-new-seen.json')
const HAD_PREVIOUS_INSTALL = fs.existsSync(CONFIG_PATH)

function logInfo(message, data = {}) {
  console.log(`${LOG_PREFIX} ${message}`, data)
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true })
  }
}

function loadConfig() {
  const defaults = {
    dataDir: DEFAULT_DATA_DIR,
    lockTimeoutMin: 10,
    // Serveur NEXUS partage (base de prix unique). Vide : fichiers du dossier de donnees.
    serveur: app.isPackaged ? baseFichiers.SERVEUR_DEFAUT : '',
  }
  try {
    if (!fs.existsSync(CONFIG_PATH)) {
      ensureDir(path.dirname(CONFIG_PATH))
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(defaults, null, 2))
      return defaults
    }
    const raw = fs.readFileSync(CONFIG_PATH, 'utf-8')
    const parsed = JSON.parse(raw)
    return { ...defaults, ...parsed }
  } catch (error) {
    logInfo('config load failed, using defaults', { error: error.message })
    return defaults
  }
}

function saveConfig(nextConfig) {
  const current = loadConfig()
  const merged = { ...current, ...nextConfig }
  ensureDir(path.dirname(CONFIG_PATH))
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2))
  return merged
}

function getDataDir() {
  const config = loadConfig()
  ensureDir(config.dataDir)
  return config.dataDir
}

// ---------------------------------------------------------------------------
// Base de prix : serveur NEXUS partage si configure, sinon fichiers du dossier de donnees.
// Hors ligne, la derniere copie recue du serveur reste consultable (lecture seule).
// ---------------------------------------------------------------------------

const baseLocale = baseFichiers.createBase({
  getDataDir,
  getLockTimeoutMin: () => loadConfig().lockTimeoutMin,
  log: logInfo,
})
const CACHE_DIR = path.join(app.getPath('userData'), 'copie-serveur')
const HORS_LIGNE = 'Serveur NEXUS injoignable : base en lecture seule pour le moment.'
let clientServeur = { url: '', client: null }

function serveurActif() {
  const { serveur, jetonServeur } = loadConfig()
  if (!serveur) return null
  if (clientServeur.url !== serveur) {
    clientServeur = { url: serveur, client: baseFichiers.createClient({ url: serveur, jeton: jetonServeur || '', machine: os.hostname() }) }
  }
  return clientServeur.client
}

function lireCache(nom, defaut) {
  try { return JSON.parse(fs.readFileSync(path.join(CACHE_DIR, nom), 'utf-8')) } catch { return defaut }
}

function ecrireCache(nom, data) {
  try {
    ensureDir(CACHE_DIR)
    const tmp = path.join(CACHE_DIR, `${nom}.tmp`)
    fs.writeFileSync(tmp, JSON.stringify(data))
    fs.renameSync(tmp, path.join(CACHE_DIR, nom))
  } catch (error) {
    logInfo('cache non ecrit', { nom, error: error.message })
  }
}

/** Appelle la fonction sur le serveur (ou en local) ; horsLigne() fournit la reponse de secours. */
async function base(nom, args, horsLigne) {
  const client = serveurActif()
  if (!client) return baseLocale[nom](...args)
  try {
    return await client[nom](...args)
  } catch (error) {
    const injoignable = error.name === 'TimeoutError' || error.name === 'AbortError' || /fetch failed|ECONNREFUSED|EHOSTUNREACH|ETIMEDOUT/i.test(`${error.message} ${error.cause?.code || ''}`)
    if (!injoignable) throw error
    logInfo('serveur injoignable', { nom, error: error.message })
    if (horsLigne) return horsLigne()
    throw new Error(HORS_LIGNE)
  }
}

async function readPrices() {
  const client = serveurActif()
  const db = await base('readPrices', [], () => {
    const copie = lireCache('prices.json', null)
    if (!copie) throw new Error(HORS_LIGNE)
    return copie
  })
  if (client && db) ecrireCache('prices.json', db)
  return db
}

async function loadUsers() {
  const users = await base('loadUsers', [], () => lireCache('users.json', ['Matthieu']))
  if (serveurActif()) ecrireCache('users.json', users)
  return users
}

function indexToColumnLabel(index) {
  let value = index + 1
  let label = ''
  while (value > 0) {
    const remainder = (value - 1) % 26
    label = String.fromCharCode(65 + remainder) + label
    value = Math.floor((value - 1) / 26)
  }
  return label
}

function getExcelSheets(filePath) {
  if (!filePath) throw new Error('Chemin fichier manquant')
  if (!fs.existsSync(filePath)) throw new Error('Fichier introuvable')
  const workbook = xlsx.readFile(filePath, { bookSheets: true })
  return workbook.SheetNames
}

function importExcel(filePath, sheetName) {
  if (!filePath) throw new Error('Chemin fichier manquant')
  if (!fs.existsSync(filePath)) throw new Error('Fichier introuvable')
  const workbook = xlsx.readFile(filePath, { cellDates: true })
  const targetSheet = sheetName && workbook.SheetNames.includes(sheetName)
    ? sheetName
    : workbook.SheetNames[0]
  if (!targetSheet) throw new Error('Aucune feuille Excel')
  const worksheet = workbook.Sheets[targetSheet]
  const rows = xlsx.utils.sheet_to_json(worksheet, {
    header: 1,
    defval: '',
    blankrows: false,
    raw: false,
  })
  const maxColumns = rows.reduce((max, row) => Math.max(max, row.length), 0)
  const columns = Array.from({ length: maxColumns }, (_, index) => indexToColumnLabel(index))
  return { sheetName: targetSheet, sheetNames: workbook.SheetNames, rows, columns }
}

async function exportSheet({ rows, filename }) {
  if (!Array.isArray(rows)) throw new Error('Donnees invalides')
  const defaultName = filename || `nexus-export-${new Date().toISOString().slice(0, 10)}.xlsx`
  const res = await dialog.showSaveDialog(mainWindow, {
    title: 'Exporter',
    defaultPath: defaultName,
    filters: [{ name: 'Excel (.xlsx)', extensions: ['xlsx'] }],
  })
  if (res.canceled || !res.filePath) return null
  const ws = xlsx.utils.aoa_to_sheet(rows)
  const wb = xlsx.utils.book_new()
  xlsx.utils.book_append_sheet(wb, ws, 'Export')
  xlsx.writeFile(wb, res.filePath)
  return res.filePath
}

async function exportExcel(items) {
  if (!Array.isArray(items)) throw new Error('Donnees invalides')
  const defaultName = `nexus-export-${new Date().toISOString().slice(0, 10)}.xlsx`
  const res = await dialog.showSaveDialog(mainWindow, {
    title: 'Exporter la base de prix',
    defaultPath: defaultName,
    filters: [
      { name: 'Excel (.xlsx)', extensions: ['xlsx'] },
      { name: 'CSV (.csv)', extensions: ['csv'] },
    ],
  })
  if (res.canceled || !res.filePath) return null
  const data = items.map((item) => ({
    Reference: item.ref,
    Libelle: item.name,
    Unite: item.unit || '',
    'Prix HT': item.price,
    Categorie: item.category || '',
    Fournisseur: item.supplier || '',
    'Mots-cles': (item.keywords || []).join(', '),
    'Mis a jour le': item.updatedAt ? new Date(item.updatedAt).toLocaleString('fr-FR') : '',
    'Mis a jour par': item.updatedBy || '',
  }))
  const ws = xlsx.utils.json_to_sheet(data)
  const wb = xlsx.utils.book_new()
  xlsx.utils.book_append_sheet(wb, ws, 'Prix')
  xlsx.writeFile(wb, res.filePath)
  return res.filePath
}

function sendToMainWindow(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
    mainWindow.webContents.send(channel, payload)
  }
}

// Etat courant de la mise a jour, renvoye a la fenetre a chaque changement et a la
// demande (get-update-state) pour qu'elle ne rate pas un evenement emis avant son chargement.
let updateState = { state: 'idle', currentVersion: app.getVersion() }
const UPDATE_CHECK_INTERVAL_MS = 2 * 60 * 60 * 1000

function setUpdateState(patch) {
  updateState = { ...updateState, ...patch, currentVersion: app.getVersion() }
  sendToMainWindow('update-event', updateState)
}

function releaseInfo(info) {
  return {
    version: info?.version,
    releaseDate: info?.releaseDate,
    releaseNotes: typeof info?.releaseNotes === 'string'
      ? info.releaseNotes
      : Array.isArray(info?.releaseNotes) ? info.releaseNotes.map((n) => n.note || '').join('\n') : undefined,
  }
}

async function checkForUpdatesSafe() {
  if (isDev) return
  // Ne pas relancer une verification pendant ou apres un telechargement
  if (updateState.state === 'downloading' || updateState.state === 'downloaded') return
  try {
    await autoUpdater.checkForUpdates()
  } catch (err) {
    logInfo('verification mise a jour impossible', { error: String(err) })
  }
}

function wireAutoUpdater() {
  if (isDev) return
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.on('checking-for-update', () => {
    if (updateState.state === 'idle' || updateState.state === 'error' || updateState.state === 'up-to-date') setUpdateState({ state: 'checking', message: undefined })
  })
  autoUpdater.on('update-available', (info) => setUpdateState({ state: 'available', ...releaseInfo(info), message: undefined }))
  autoUpdater.on('update-not-available', () => setUpdateState({ state: 'up-to-date', message: undefined }))
  autoUpdater.on('error', (err) => {
    // Erreur pendant le telechargement : on l'affiche. Sinon (pas de reseau...) : silencieux,
    // on revient a l'etat precedent et on reessaiera plus tard.
    const wasDownloading = updateState.state === 'downloading'
    setUpdateState({ state: wasDownloading ? 'error' : (updateState.version ? 'available' : 'idle'), message: err?.message || String(err) })
  })
  autoUpdater.on('download-progress', (p) => setUpdateState({
    state: 'downloading',
    progress: { percent: p.percent, transferred: p.transferred, total: p.total, bytesPerSecond: p.bytesPerSecond },
  }))
  autoUpdater.on('update-downloaded', (info) => {
    updateDownloaded = true
    setUpdateState({ state: 'downloaded', ...releaseInfo(info), progress: undefined, message: undefined })
  })
  // Verification au demarrage puis toutes les 2 h (app laissee ouverte)
  setTimeout(() => void checkForUpdatesSafe(), 5000)
  setInterval(() => void checkForUpdatesSafe(), UPDATE_CHECK_INTERVAL_MS)
}

function createWindow() {
  const { width: displayW, height: displayH } = screen.getPrimaryDisplay().workAreaSize
  const targetW = Math.max(1100, Math.min(1400, Math.round(displayW * 0.9)))
  const targetH = Math.max(760, Math.min(1100, Math.round(displayH * 0.8)))

  mainWindow = new BrowserWindow({
    width: targetW,
    height: targetH,
    minWidth: 1040,
    minHeight: 720,
    backgroundColor: '#060913',
    title: 'NEXUS',
    frame: false,
    titleBarStyle: 'hidden',
    show: false,
    icon: path.join(__dirname, 'nexus.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  const splashStart = Date.now()
  const MIN_SPLASH_MS = 1800

  mainWindow.once('ready-to-show', () => {
    const elapsed = Date.now() - splashStart
    const remaining = Math.max(0, MIN_SPLASH_MS - elapsed)
    setTimeout(() => {
      if (splashWindow) splashWindow.close()
      // Ouverte agrandie (plein ecran fenetre)
      mainWindow.maximize()
      mainWindow.show()
    }, remaining)
  })

  if (isDev) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL)
  } else {
    const indexPath = path.join(__dirname, '../dist/index.html')
    mainWindow.loadFile(indexPath)
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
}

ipcMain.handle('load-prices', () => readPrices())
ipcMain.handle('save-prices', (_event, payload) => base('savePrices', [payload]))
ipcMain.handle('load-users', () => loadUsers())
ipcMain.handle('save-users', (_event, users) => base('saveUsers', [users]))
ipcMain.handle('get-config', () => loadConfig())
ipcMain.handle('update-config', (_event, nextConfig) => saveConfig(nextConfig))

ipcMain.handle('try-lock', (_event, user) => base('tryAcquireLock', [user, os.hostname()], () => ({ ok: false, reason: 'offline', lock: null })))
ipcMain.handle('heartbeat-lock', (_event, user) => base('heartbeatLock', [user], () => ({ ok: false, reason: 'offline' })))
ipcMain.handle('release-lock', (_event, user) => base('releaseLock', [user]))
ipcMain.handle('get-lock-status', () => base('getLockStatus', [], () => ({ lock: null, stale: false, offline: true })))

ipcMain.handle('pick-excel-file', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    title: 'Selectionner un fichier Excel',
    filters: [
      { name: 'Excel (.xls/.xlsx)', extensions: ['xls', 'xlsx'] },
      { name: 'All files', extensions: ['*'] },
    ],
  })
  if (res.canceled || res.filePaths.length === 0) return null
  return res.filePaths[0]
})

ipcMain.handle('get-excel-sheets', (_event, filePath) => getExcelSheets(filePath))
ipcMain.handle('import-excel', (_event, filePath, sheetName) => importExcel(filePath, sheetName))
ipcMain.handle('export-excel', (_event, items) => exportExcel(items))
ipcMain.handle('export-sheet', (_event, payload) => exportSheet(payload))
ipcMain.handle('get-prices-version', () => base('getPricesVersion', [], () => null))
ipcMain.handle('backup-prices', () => base('backupPrices', []))

ipcMain.handle('check-updates', async () => {
  if (isDev) return { status: 'dev', version: app.getVersion() }
  if (updateState.state === 'downloading' || updateState.state === 'downloaded') {
    return { status: updateState.state, version: updateState.version }
  }
  try {
    const result = await autoUpdater.checkForUpdates()
    if (result?.updateInfo?.version && result.updateInfo.version !== app.getVersion()) {
      return { status: 'available', version: result.updateInfo.version }
    }
    return { status: 'up-to-date', version: app.getVersion() }
  } catch (err) {
    return { status: 'error', message: String(err) }
  }
})
ipcMain.handle('get-update-state', () => updateState)

function writeWhatsNewSeen(version) {
  try { fs.writeFileSync(WHATS_NEW_PATH, JSON.stringify({ version })) } catch (error) { logInfo('whats-new: ecriture impossible', { error: error.message }) }
}
ipcMain.handle('whats-new-check', () => {
  const version = app.getVersion()
  let seen = null
  try { seen = JSON.parse(fs.readFileSync(WHATS_NEW_PATH, 'utf8')).version || null } catch { /* jamais vue */ }
  if (seen === version) return { version, show: false }
  if (!seen && !HAD_PREVIOUS_INSTALL) {
    writeWhatsNewSeen(version)
    return { version, show: false }
  }
  return { version, show: true }
})
ipcMain.handle('whats-new-mark-seen', () => writeWhatsNewSeen(app.getVersion()))
ipcMain.handle('download-update', async () => {
  if (isDev) return
  setUpdateState({ state: 'downloading', progress: { percent: 0 }, message: undefined })
  try {
    await autoUpdater.downloadUpdate()
  } catch (err) {
    setUpdateState({ state: 'error', message: err?.message || String(err) })
  }
})
ipcMain.handle('install-update', () => {
  if (isDev) return
  pauseMcpForUpdate()
  // isSilent=false (installeur visible), isForceRunAfter=true (NEXUS se relance)
  autoUpdater.quitAndInstall(false, true)
})

ipcMain.handle('window-close', () => {
  if (mainWindow) mainWindow.close()
})

ipcMain.handle('window-minimize', () => {
  if (mainWindow) mainWindow.minimize()
})

ipcMain.handle('window-toggle-maximize', () => {
  if (!mainWindow) return
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize()
  } else {
    mainWindow.maximize()
  }
})

// Fichier « pause » du serveur MCP (voir electron/installer.nsh) : tant qu'il existe,
// le serveur MCP lance par Claude Desktop s'arrete, pour que l'installeur puisse
// remplacer NEXUS.exe.
const MCP_PAUSE_FILE = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'nexus-mcp-pause')
let updateDownloaded = false

function pauseMcpForUpdate() {
  try { fs.writeFileSync(MCP_PAUSE_FILE, 'update') } catch { /* non bloquant */ }
}

function clearMcpPause() {
  try { fs.unlinkSync(MCP_PAUSE_FILE) } catch { /* absent */ }
}

// Inscrit le serveur MCP de NEXUS dans Claude Desktop (si Claude Desktop est installe).
// Logique partagee avec l'installeur (register-claude-mcp.cjs) : voir electron/claude-mcp.cjs.
// Desactivable avec "mcpAutoRegister": false dans config.json (sauf bouton Reparer).
function registerClaudeMcp({ force = false } = {}) {
  if (!app.isPackaged || process.platform !== 'win32') return []
  if (!force && loadConfig().mcpAutoRegister === false) return []
  return claudeMcp.registerClaudeMcp({ execPath: process.execPath, force: true, log: logInfo })
}

function mcpServerScriptPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar', 'electron', 'mcp-server.cjs')
    : path.join(__dirname, 'mcp-server.cjs')
}

ipcMain.handle('check-claude-mcp', async () => {
  return claudeMcp.checkClaudeMcp({
    execPath: process.execPath,
    scriptPath: mcpServerScriptPath(),
    packaged: app.isPackaged,
    dataDir: loadConfig().dataDir,
  })
})

ipcMain.handle('repair-claude-mcp', async () => {
  if (!app.isPackaged) {
    return { ok: false, error: 'Mode développement : seule la version installée s’inscrit dans Claude Desktop.' }
  }
  clearMcpPause()
  const results = registerClaudeMcp({ force: true })
  if (!results.length) return { ok: false, error: 'Claude Desktop n’est pas installé sur ce poste.' }
  const failed = results.filter((result) => result.status === 'error')
  if (failed.length) return { ok: false, error: failed.map((result) => `${result.file} : ${result.error}`).join(' ; ') }
  return { ok: true, updated: results.some((result) => result.status === 'updated') }
})

app.whenReady().then(() => {
  Menu.setApplicationMenu(null)
  createSplash()
  createWindow()
  wireAutoUpdater()
  // L'app tourne : une eventuelle mise a jour est terminee, le MCP peut redemarrer.
  if (app.isPackaged) clearMcpPause()
  registerClaudeMcp()
  if (isDev) {
    globalShortcut.register('Control+Shift+I', () => {
      const win = BrowserWindow.getFocusedWindow()
      if (win) win.webContents.toggleDevTools({ mode: 'detach' })
    })
    globalShortcut.register('F12', () => {
      const win = BrowserWindow.getFocusedWindow()
      if (win) win.webContents.toggleDevTools({ mode: 'detach' })
    })
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  // autoInstallOnAppQuit : la mise a jour telechargee s'installe a la fermeture
  if (updateDownloaded && !isDev) pauseMcpForUpdate()
})
