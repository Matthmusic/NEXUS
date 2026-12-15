/**
 * Serveur MCP NEXUS en reseau : mode serveur HTTP (conteneur du Proxmox) et relais des postes.
 *
 * Serveur : `node electron/mcp-server.cjs --http` (ou NEXUS_MCP_HTTP_PORT) ecoute en HTTP
 *   POST /mcp    protocole MCP « Streamable HTTP », sans session (un serveur MCP par requete)
 *   GET  /sante  etat du serveur (version, dossier de donnees accessible)
 *   Jeton facultatif : NEXUS_MCP_TOKEN, attendu dans « Authorization: Bearer <jeton> ».
 *   Chaque requete porte l'utilisateur et le poste (en-tetes X-Nexus-User / X-Nexus-Poste),
 *   inscrits dans l'historique des prix et le verrou.
 *
 * Relais : sur un poste, Claude Desktop lance toujours NEXUS.exe (mcp-server.cjs en stdio).
 *   Si <dataDir>/mcp-serveur.json designe un serveur qui repond, les messages MCP lui sont
 *   transmis tels quels ; sinon le serveur local demarre comme avant (repli automatique).
 */
const fs = require('fs')
const http = require('http')
const path = require('path')
const os = require('os')
const readline = require('readline')
const { AsyncLocalStorage } = require('async_hooks')

const contexte = new AsyncLocalStorage()

/** Utilisateur et poste de la requete en cours (mode serveur), sinon ceux du processus. */
function appelant(defaut) {
  const c = contexte.getStore()
  return { user: c?.user || defaut.user, poste: c?.poste || defaut.poste }
}

function lireEntete(req, nom) {
  const v = req.headers[nom]
  if (!v) return ''
  try { return decodeURIComponent(String(v)).slice(0, 80).replace(/[\r\n]/g, ' ').trim() } catch { return '' }
}

/**
 * Demarre le serveur HTTP. creerServeur() renvoie un McpServer neuf avec tous les outils.
 */
async function demarrerServeurHttp({ creerServeur, port, hote = '0.0.0.0', jeton, sante, log }) {
  const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js')

  const repondre = (res, code, data) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(data))
  }

  const serveur = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    try {
      if (req.method === 'GET' && url.pathname === '/sante') return repondre(res, 200, sante())
      if (url.pathname !== '/mcp') return repondre(res, 404, { error: 'introuvable' })
      if (jeton && req.headers.authorization !== `Bearer ${jeton}`) return repondre(res, 401, { error: 'jeton invalide' })
      if (req.method !== 'POST') {
        // Sans session : pas de flux GET ni de fermeture DELETE
        return repondre(res, 405, { jsonrpc: '2.0', error: { code: -32000, message: 'Methode non autorisee' }, id: null })
      }
      const corps = await new Promise((ok, ko) => {
        const morceaux = []
        let taille = 0
        req.on('data', (c) => { taille += c.length; if (taille > 20 * 1024 * 1024) ko(new Error('requete trop grosse')); else morceaux.push(c) })
        req.on('end', () => ok(Buffer.concat(morceaux).toString('utf-8')))
        req.on('error', ko)
      })
      const message = JSON.parse(corps)
      const qui = { user: lireEntete(req, 'x-nexus-user'), poste: lireEntete(req, 'x-nexus-poste') }
      await contexte.run(qui, async () => {
        const mcp = creerServeur()
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
        res.on('close', () => { transport.close().catch(() => {}); mcp.close().catch(() => {}) })
        await mcp.connect(transport)
        await transport.handleRequest(req, res, message)
      })
    } catch (error) {
      log('http', error.message)
      if (!res.headersSent) repondre(res, 400, { jsonrpc: '2.0', error: { code: -32700, message: error.message }, id: null })
    }
  })
  await new Promise((ok) => serveur.listen(port, hote, ok))
  log(`serveur HTTP a l'ecoute sur ${hote}:${port}${jeton ? ' (jeton requis)' : ''}`)
  return serveur
}

// ---------------------------------------------------------------------------
// Relais (poste)
// ---------------------------------------------------------------------------

/** Lit <dataDir>/mcp-serveur.json : { "url": "http://192.168.1.117:5602/mcp", "jeton": "..." }. */
function configRelais(dataDir) {
  if (process.env.NEXUS_MCP_LOCAL === '1') return null
  const urlEnv = process.env.NEXUS_MCP_SERVEUR
  if (urlEnv) return { url: urlEnv, jeton: process.env.NEXUS_MCP_TOKEN || '' }
  try {
    const f = path.join(dataDir, 'mcp-serveur.json')
    if (!fs.existsSync(f)) return null
    const c = JSON.parse(fs.readFileSync(f, 'utf-8').replace(/^﻿/, ''))
    if (!c.url || c.actif === false) return null
    return { url: c.url, jeton: c.jeton || '' }
  } catch {
    return null
  }
}

async function serveurJoignable(url, delaiMs = 2000) {
  try {
    const r = await fetch(new URL('/sante', url), { signal: AbortSignal.timeout(delaiMs) })
    if (!r.ok) return null
    return await r.json()
  } catch {
    return null
  }
}

/** Decoupe une reponse SSE en messages JSON-RPC. */
function messagesSse(texte) {
  return texte.split(/\r?\n\r?\n/)
    .map((bloc) => bloc.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n'))
    .filter(Boolean)
    .map((d) => JSON.parse(d))
}

/**
 * Relaie stdin/stdout (Claude Desktop) vers le serveur HTTP. Les requetes sont traitees
 * en parallele ; chaque reponse est ecrite sur une ligne de stdout des qu'elle arrive.
 */
function relayer({ url, jeton, user, poste, log }) {
  const entetes = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'X-Nexus-User': encodeURIComponent(user),
    'X-Nexus-Poste': encodeURIComponent(poste),
  }
  if (jeton) entetes.Authorization = `Bearer ${jeton}`
  const ecrire = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`)

  const rl = readline.createInterface({ input: process.stdin })
  rl.on('line', async (ligne) => {
    if (!ligne.trim()) return
    let msg
    try { msg = JSON.parse(ligne) } catch { return }
    try {
      const r = await fetch(url, { method: 'POST', headers: entetes, body: ligne, signal: AbortSignal.timeout(120000) })
      if (r.status === 202) return
      const texte = await r.text()
      if (!r.ok && !texte.trim().startsWith('{')) throw new Error(`HTTP ${r.status}`)
      const type = r.headers.get('content-type') || ''
      const reponses = type.includes('text/event-stream') ? messagesSse(texte) : [].concat(JSON.parse(texte))
      for (const rep of reponses) ecrire(rep)
    } catch (error) {
      log('relais', error.message)
      if (msg && msg.id !== undefined) {
        ecrire({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: `Serveur NEXUS injoignable (${url}) : ${error.message}. Reessayer dans un instant.` } })
      }
    }
  })
  rl.on('close', () => process.exit(0))
  log(`relais vers ${url} (utilisateur ${user}, poste ${poste})`)
}

module.exports = { contexte, appelant, demarrerServeurHttp, configRelais, serveurJoignable, relayer, messagesSse, hostname: () => os.hostname() }
