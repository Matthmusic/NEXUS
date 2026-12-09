/**
 * Inscrit le serveur MCP de NEXUS dans Claude Desktop, sans ouvrir l'application.
 * Lance par l'installeur (electron/installer.nsh, customInstall) :
 *   ELECTRON_RUN_AS_NODE=1 NEXUS.exe <...>/resources/app.asar/electron/register-claude-mcp.cjs
 * Ne doit jamais faire echouer l'installation : sort toujours avec le code 0.
 */
const { registerClaudeMcp } = require('./claude-mcp.cjs')

try {
  const results = registerClaudeMcp({
    execPath: process.execPath,
    log: (message, data) => console.log(`[NEXUS] ${message}`, JSON.stringify(data)),
  })
  if (!results.length) console.log('[NEXUS] Claude Desktop absent ou inscription desactivee : rien a faire')
} catch (error) {
  console.error('[NEXUS] inscription MCP impossible', error && error.message)
}
process.exit(0)
