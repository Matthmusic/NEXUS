/**
 * Inscription et verification du serveur MCP de NEXUS dans Claude Desktop.
 *
 * Module Node pur (sans Electron) : utilise par main.cjs (demarrage de l'app, bouton
 * « Verifier » de la fenetre Claude) et par register-claude-mcp.cjs, que l'installeur
 * lance en mode Node (ELECTRON_RUN_AS_NODE=1) a la fin de l'installation.
 *
 * Ne touche qu'a la cle mcpServers.nexus de claude_desktop_config.json et garde les
 * reglages ajoutes a la main (env). Desactivable avec "mcpAutoRegister": false dans
 * le config.json de NEXUS.
 */
const fs = require('fs')
const path = require('path')
const os = require('os')
const { spawn } = require('child_process')

const SERVER_KEY = 'nexus'

function appDataDir() {
  return process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
}

function readJson(file) {
  const raw = fs.readFileSync(file, 'utf-8').replace(/^﻿/, '')
  return raw.trim() ? JSON.parse(raw) : {}
}

// config.json de NEXUS (%APPDATA%\nexus, comme app.getPath('userData'))
function readNexusConfig() {
  for (const name of ['nexus', 'NEXUS']) {
    const file = path.join(appDataDir(), name, 'config.json')
    try {
      if (fs.existsSync(file)) return readJson(file)
    } catch { /* illisible : valeurs par defaut */ }
  }
  return {}
}

// Dossiers de configuration de Claude Desktop presents sur ce poste
function claudeDesktopConfigDirs() {
  const dirs = [path.join(appDataDir(), 'Claude')]
  // Version Microsoft Store (MSIX) : config virtualisee dans le dossier du package
  const localAppData = process.env.LOCALAPPDATA
  if (localAppData) {
    const pkgRoot = path.join(localAppData, 'Packages')
    try {
      for (const name of fs.readdirSync(pkgRoot)) {
        if (/^Claude_/i.test(name)) dirs.push(path.join(pkgRoot, name, 'LocalCache', 'Roaming', 'Claude'))
      }
    } catch { /* pas de dossier Packages */ }
  }
  return dirs.filter((dir) => fs.existsSync(dir))
}

// Entree attendue pour un NEXUS installe : NEXUS.exe lance le serveur en mode Node
function expectedEntry(execPath) {
  return {
    command: execPath,
    args: [path.join(path.dirname(execPath), 'resources', 'app.asar', 'electron', 'mcp-server.cjs')],
  }
}

function sameEntry(entry, expected) {
  return !!entry
    && typeof entry.command === 'string'
    && entry.command.toLowerCase() === expected.command.toLowerCase()
    && Array.isArray(entry.args)
    && entry.args.length === 1
    && String(entry.args[0]).toLowerCase() === expected.args[0].toLowerCase()
    && !!entry.env && entry.env.ELECTRON_RUN_AS_NODE === '1'
}

/**
 * Inscrit (ou met a jour) l'entree nexus dans chaque config Claude Desktop trouvee.
 * Renvoie [{ file, status: 'unchanged' | 'updated' | 'error', error? }] ; [] si Claude
 * Desktop n'est pas installe ou si l'inscription est desactivee.
 */
function registerClaudeMcp({ execPath, force = false, log = () => {} } = {}) {
  if (!force && readNexusConfig().mcpAutoRegister === false) return []
  const expected = expectedEntry(execPath)
  const results = []
  for (const dir of claudeDesktopConfigDirs()) {
    const file = path.join(dir, 'claude_desktop_config.json')
    try {
      const exists = fs.existsSync(file)
      const cfg = exists ? readJson(file) : {}
      const prev = (cfg.mcpServers && cfg.mcpServers[SERVER_KEY]) || {}
      const next = {
        ...prev,
        command: expected.command,
        args: expected.args,
        env: { ...(prev.env || {}), ELECTRON_RUN_AS_NODE: '1' },
      }
      if (JSON.stringify(prev) === JSON.stringify(next)) {
        results.push({ file, status: 'unchanged' })
        continue
      }
      if (exists) fs.copyFileSync(file, `${file}.bak`)
      cfg.mcpServers = { ...(cfg.mcpServers || {}), [SERVER_KEY]: next }
      fs.writeFileSync(file, JSON.stringify(cfg, null, 2))
      log('MCP inscrit dans Claude Desktop', { file })
      results.push({ file, status: 'updated' })
    } catch (error) {
      // Fichier illisible (JSON invalide...) : on ne l'ecrase pas
      log('inscription MCP impossible', { file, error: error.message })
      results.push({ file, status: 'error', error: error.message })
    }
  }
  return results
}

/**
 * Lance le serveur MCP comme Claude Desktop le ferait, puis lui demande la liste de
 * ses outils. Renvoie { ok, version?, tools?, error?, stderr }.
 */
function probeMcpServer({ command, args, env = {}, timeoutMs = 20000 }) {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let done = false
    let child
    const finish = (result) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { child && child.kill() } catch { /* deja termine */ }
      resolve({ ...result, stderr: stderr.trim().split(/\r?\n/).slice(-8).join('\n') })
    }
    const timer = setTimeout(() => finish({ ok: false, error: `pas de reponse en ${Math.round(timeoutMs / 1000)} s` }), timeoutMs)
    try {
      child = spawn(command, args, {
        env: { ...process.env, ...env, ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      finish({ ok: false, error: error.message })
      return
    }
    const send = (msg) => { try { child.stdin.write(`${JSON.stringify(msg)}\n`) } catch { /* ferme */ } }
    let version = ''
    child.on('error', (error) => finish({ ok: false, error: error.message }))
    child.on('exit', (code) => finish({ ok: false, error: `le serveur s'est arrete (code ${code})` }))
    child.stderr.on('data', (chunk) => { stderr += chunk.toString() })
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString()
      let index
      while ((index = stdout.indexOf('\n')) >= 0) {
        const line = stdout.slice(0, index).trim()
        stdout = stdout.slice(index + 1)
        if (!line) continue
        let msg
        try { msg = JSON.parse(line) } catch { continue }
        if (msg.id === 1) {
          if (msg.error) return finish({ ok: false, error: msg.error.message })
          version = (msg.result && msg.result.serverInfo && msg.result.serverInfo.version) || ''
          send({ jsonrpc: '2.0', method: 'notifications/initialized' })
          send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
        } else if (msg.id === 2) {
          if (msg.error) return finish({ ok: false, error: msg.error.message })
          const tools = (msg.result && msg.result.tools) || []
          finish({ ok: true, version, tools: tools.length })
        }
      }
    })
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'nexus-verification', version: '1' } },
    })
  })
}

// Dernieres lignes d'erreur du journal que Claude Desktop tient pour le serveur nexus
function lastClaudeLogError(dir) {
  const file = path.join(dir, 'logs', `mcp-server-${SERVER_KEY}.log`)
  try {
    if (!fs.existsSync(file)) return null
    const lines = fs.readFileSync(file, 'utf-8').split(/\r?\n/).slice(-200)
    const last = [...lines].reverse().find((line) => /\[error\]/i.test(line))
    if (!last) return null
    return { file, line: last.slice(0, 400), at: fs.statSync(file).mtime.toISOString() }
  } catch {
    return null
  }
}

/**
 * Verifie toute la chaine. Chaque controle : { id, label, status: 'ok'|'warn'|'error'|'info', detail, fix? }.
 * execPath / scriptPath : le NEXUS en cours (en dev, electron.exe et le mcp-server.cjs du depot).
 */
async function checkClaudeMcp({ execPath, scriptPath, packaged, dataDir }) {
  const checks = []
  const add = (check) => { checks.push(check); return check }

  // 1. Claude Desktop installe
  const dirs = claudeDesktopConfigDirs()
  add(dirs.length
    ? { id: 'claude', label: 'Claude Desktop installé', status: 'ok', detail: dirs.join(' ; ') }
    : { id: 'claude', label: 'Claude Desktop installé', status: 'error', detail: 'Aucun dossier de configuration Claude Desktop sur ce poste.', fix: 'Installer Claude Desktop, l’ouvrir une fois, puis cliquer sur Réparer.' })

  // 2. Inscription
  const expected = packaged ? expectedEntry(execPath) : null
  let entry = null
  if (dirs.length) {
    const problems = []
    for (const dir of dirs) {
      const file = path.join(dir, 'claude_desktop_config.json')
      if (!fs.existsSync(file)) { problems.push(`${file} absent`); continue }
      let cfg
      try { cfg = readJson(file) } catch (error) { problems.push(`${file} illisible (${error.message})`); continue }
      const current = cfg.mcpServers && cfg.mcpServers[SERVER_KEY]
      if (!current) { problems.push(`pas d’entrée « ${SERVER_KEY} » dans ${file}`); continue }
      entry = entry || current
      if (expected && !sameEntry(current, expected)) problems.push(`l’entrée de ${file} pointe vers ${current.command}`)
    }
    if (!problems.length) {
      add({ id: 'entry', label: 'NEXUS inscrit dans Claude Desktop', status: 'ok', detail: entry ? `${entry.command}` : '' })
    } else if (!packaged) {
      add({ id: 'entry', label: 'NEXUS inscrit dans Claude Desktop', status: 'info', detail: `Mode développement : l’inscription n’est faite que par la version installée. ${problems.join(' ; ')}` })
    } else {
      add({ id: 'entry', label: 'NEXUS inscrit dans Claude Desktop', status: 'error', detail: problems.join(' ; '), fix: 'Cliquer sur Réparer, puis quitter et relancer Claude Desktop.' })
    }
    if (packaged && readNexusConfig().mcpAutoRegister === false) {
      add({ id: 'autoreg', label: 'Inscription automatique', status: 'warn', detail: '"mcpAutoRegister": false dans le config.json de NEXUS : NEXUS ne se réinscrit pas tout seul.' })
    }
  }

  // 3. Donnees
  const prices = path.join(dataDir, 'prices.json')
  add(fs.existsSync(prices)
    ? { id: 'data', label: 'Base de prix accessible', status: 'ok', detail: prices }
    : { id: 'data', label: 'Base de prix accessible', status: 'error', detail: `${prices} introuvable.`, fix: 'Vérifier que le lecteur réseau est connecté et le dossier de données dans Configuration.' })

  // 4. Test reel : la commande inscrite si elle existe, sinon ce NEXUS
  const target = entry && entry.command && fs.existsSync(entry.command) && Array.isArray(entry.args)
    ? { command: entry.command, args: entry.args, env: entry.env || {} }
    : { command: execPath, args: [scriptPath], env: {} }
  const probe = await probeMcpServer(target)
  add(probe.ok
    ? { id: 'probe', label: 'Le serveur MCP répond', status: 'ok', detail: `NEXUS ${probe.version} — ${probe.tools} outils disponibles` }
    : { id: 'probe', label: 'Le serveur MCP répond', status: 'error', detail: `${probe.error}${probe.stderr ? `\n${probe.stderr}` : ''}`, fix: 'Cliquer sur Réparer. Si l’erreur persiste, réinstaller NEXUS.' })

  // 5. Journal de Claude Desktop (indicatif)
  for (const dir of dirs) {
    const err = lastClaudeLogError(dir)
    if (err) {
      add({ id: 'log', label: 'Dernière erreur vue par Claude Desktop', status: 'info', detail: `${err.line}\n(${err.file})` })
      break
    }
  }

  const pause = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'nexus-mcp-pause')
  if (fs.existsSync(pause)) {
    add({ id: 'pause', label: 'Mise à jour en cours', status: 'warn', detail: 'Le fichier pause de mise à jour existe : le serveur refuse de démarrer tant qu’il est là.', fix: 'Relancer NEXUS une fois l’installation terminée.' })
  }

  const ok = !checks.some((check) => check.status === 'error')
  return { ok, checks, checkedAt: new Date().toISOString() }
}

module.exports = {
  claudeDesktopConfigDirs,
  expectedEntry,
  registerClaudeMcp,
  probeMcpServer,
  checkClaudeMcp,
}
