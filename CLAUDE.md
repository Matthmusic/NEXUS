# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

NEXUS is a Windows desktop application (Electron + React + TypeScript) for managing a price database of electrical components ("base de prix par références électriques"). It includes a fuzzy search interface, a cable cost calculator, and a file-based multi-user admin locking system.

## Development Commands

```bash
npm run electron:dev   # Start Vite dev server (port 5601) + Electron simultaneously
npm run dev            # Vite dev server only (port 5601, strictPort)
npm run electron       # Launch Electron only (requires dev server already running)
npm run build          # TypeScript check + Vite production build
npm run build:electron # Full Windows NSIS installer (runs build first)
npm run lint           # ESLint (TypeScript/React files only)
npm run preview        # Vite preview of production build
npm run mcp            # Start the MCP stdio server (see MCP.md)
```

In dev mode, DevTools can be opened via **Ctrl+Shift+I** or **F12**.

## Architecture

### Process Separation (Electron IPC)

The app is split into two processes that communicate exclusively via IPC:

- **Main process** ([electron/main.cjs](electron/main.cjs)): All Node.js/filesystem operations. Handles prices CRUD, user management, config, Excel import, admin lock, window controls.
- **Renderer process** ([src/](src/)): React UI. Has zero direct filesystem access — all backend calls go through `window.api`.
- **Preload bridge** ([electron/preload.cjs](electron/preload.cjs)): Exposes `window.api` to the renderer via `contextBridge`. All IPC channel names are kebab-case (e.g. `load-prices`, `try-lock`).

The TypeScript types for `window.api` and all domain types are declared globally in [src/global.d.ts](src/global.d.ts).

### React Components

The app has two tabs: **Calculateur** (default) and **Base de prix**.

- [src/App.tsx](src/App.tsx): Root component. Owns global state: current user, db, search, selected item, import/config/user modal state. Delegates lock logic to `useLock`. Also implements bulk category/supplier update on current search results. Uses a custom frameless titlebar with `windowMinimize`/`windowToggleMaximize`/`windowClose` IPC calls.
- [src/components/UpdateNotification.tsx](src/components/UpdateNotification.tsx): Update card (available → download progress → « Redémarrer et installer »). State comes from `main.cjs` (`updateState`, pushed via `update-event` and pulled via `getUpdateState`); checks at startup + every 2 h, `quitAndInstall(false, true)` relaunches the app. The titlebar version button triggers a manual check.
- [src/hooks/useLock.ts](src/hooks/useLock.ts): Custom hook encapsulating admin lock state, heartbeat interval, 12s polling, and `handleToggleAdmin`. Also handles remote DB version change detection and auto-reload.
- [src/CableCalculator.tsx](src/CableCalculator.tsx): Cable cost calculator tab orchestrator. Receives `onDbChange` so it can persist price updates. Manages corrélateur state (type/section/ref selection), devis accumulation, and session persistence. Renders sub-components.
- [src/components/calc/TableDesPrix.tsx](src/components/calc/TableDesPrix.tsx): Fully self-contained accordion table of all cable prices with global/per-row overrides, filters, and CSV export. Owns all its own state.
- [src/components/calc/DevisPanel.tsx](src/components/calc/DevisPanel.tsx): Presentational devis (quote) table with editable quantities and xlsx export.
- [src/components/calc/SessionsPanel.tsx](src/components/calc/SessionsPanel.tsx): Presentational session save/load UI.
- [src/components/calc/cableData.ts](src/components/calc/cableData.ts): Shared cable constants (`CABLES`, `CABLE_CATS`, `SECTION_RE`, `COND_RE`, `normalizeSection`).
- [src/components/calc/types.ts](src/components/calc/types.ts): Shared types for calc layer (`Cable`, `DevisLine`, `CalcSession`, `Overrides`).
- [src/components/calc/styles.ts](src/components/calc/styles.ts): Shared inline style objects (`thS`, `tdS`) for table cells used across calc components.
- [src/components/modals/](src/components/modals/): Modal components — `UserModal`, `ImportModal`, `ConfigModal`, `CablePrixImportModal`, `ClaudeMcpModal` (startup popup explaining the Claude/MCP setup; hidden via localStorage `nexus-claude-intro-hidden`, reopened from the titlebar « Claude » button). The last one handles Excel-based cable price imports with column auto-detection, a preview diff (updated/added/skipped), and automatic backup before writing.

Reads cable specs from [src/assets/cables.json](src/assets/cables.json) and correlates with the price DB via `SECTION_RE` / `COND_RE` regexes. When a section is missing from `cables.json`, `resolveTpsPose` (cableData.ts) estimates the laying time: `max(0.06, round2(0.009 + 0.0129*sqrt(cores*section) + 0.0055*cores))`, fitted on the table. `parseComposition` splits multi-cable links like `4x3x1x240 + PE 240` (last two numbers = cable, earlier ones = multipliers); the calculator multiplies per-ml values by the cable count.

### Secteurs de chantier

Prices depend on the site's sector (Nice = reference, Monaco, Lyon, Paris…). Stored in `prices.json`: `meta.secteurs = { reference, liste: [{ id, nom, coefMateriel, marge?, taux? }] }` (defaults to the four cities at coefficient 1 when absent) and per item `prixSecteurs = { <id>: price }` (precise purchase price, overrides the coefficient). Purchase price in a sector = precise price, else reference price × `coefMateriel`; the reference sector always has coefficient 1. Logic in [src/secteurs.ts](src/secteurs.ts) and its twin [electron/secteurs.cjs](electron/secteurs.cjs) (MCP, tests in `electron/tests/secteurs.test.cjs`) — keep them in sync. App: sector bar above the calculator (choice in localStorage `nexus-secteur`, saved with calculator sessions), search results and quick devis use sector prices, calculator uses sector marge/taux as defaults (TableDesPrix applies the coefficient to `cables.json` prices), item edit panel has per-sector precise prices, admin « Régler les secteurs » ([SecteursModal](src/components/modals/SecteursModal.tsx)). MCP: `secteur` param on price tools, `nexus_secteurs`, `nexus_set_secteur`, sector-aware `nexus_update_price` / `nexus_upsert_items`. Excel import does not read per-sector columns yet.

### Vidéo « Nouveautés »

At first launch after an update (once per version, never on a fresh install: `config.json` absent at startup), `App.tsx` opens [src/components/modals/WhatsNewModal.tsx](src/components/modals/WhatsNewModal.tsx) with the video of the version listed in [src/whatsNew.ts](src/whatsNew.ts) (`public/whats-new/<version>.webm`; prereleases use their base version). Main process: IPC `whats-new-check` / `whats-new-mark-seen`, last seen version in `%APPDATA%\nexus\whats-new-seen.json`. Titlebar « Quoi de neuf » replays it; the Claude intro popup waits until it is closed. Videos are generated with [scripts/whats-new/](scripts/whats-new/) (see its README). Make one for each release.

### MCP Server

[electron/mcp-server.cjs](electron/mcp-server.cjs) is a standalone stdio MCP server (not loaded by the Electron app) that reads the same data dir as the app (`NEXUS_DATA_DIR` > app `config.json` > default). It duplicates the search settings from `App.tsx` and the cable correlation logic from `CableCalculator.tsx`/`cableData.ts` — keep them in sync. Writes are on by default (opt-out with `NEXUS_MCP_ALLOW_WRITE=0`; author defaults to `<windows user> (Claude)`) and go through the same lock file. The packaged app registers itself in Claude Desktop's `claude_desktop_config.json` at install/update time (`customInstall` in `installer.nsh` runs `NEXUS.exe` with `ELECTRON_RUN_AS_NODE=1` on [electron/register-claude-mcp.cjs](electron/register-claude-mcp.cjs)) and again on every startup (`registerClaudeMcp` in `main.cjs`). Both use [electron/claude-mcp.cjs](electron/claude-mcp.cjs) (pure Node, only touches `mcpServers.nexus`, opt-out with `mcpAutoRegister: false` in `config.json`), which also implements the check behind the « Vérifier la connexion » button of `ClaudeMcpModal` (IPC `check-claude-mcp` / `repair-claude-mcp`; it spawns the registered server and calls `initialize` + `tools/list`). Because Claude Desktop runs the server through `NEXUS.exe`, updates use a pause file (`%LOCALAPPDATA%\nexus-mcp-pause`, written by [electron/installer.nsh](electron/installer.nsh) `customCheckAppRunning` and by `main.cjs` before installing an update; deleted by `customInstall` and at app startup): the server exits and refuses to start while it exists (ignored after 10 min). User docs: [MCP.md](MCP.md).

### Shared server (Proxmox)

Since 0.5.0 the price database lives on a shared server (LXC 106 `nexus-mcp` on the Proxmox, `http://192.168.1.117:5602`, LAN only), not on Z:. The server runs `mcp-server.cjs --http` (or `NEXUS_MCP_HTTP_PORT`) via [electron/mcp-reseau.cjs](electron/mcp-reseau.cjs): `POST /mcp` (stateless Streamable HTTP, one McpServer per request built by `creerServeur()`; caller user/poste from `X-Nexus-User`/`X-Nexus-Poste` via AsyncLocalStorage, used by `qui()` for lock, history, admin.log), `POST /api/<fn>` (app database calls), `GET /sante`; optional bearer token `NEXUS_MCP_TOKEN`. File logic (prices, users, lock, backups) is in [electron/base-fichiers.cjs](electron/base-fichiers.cjs), shared by the server and the app's local mode; `createClient` is its HTTP twin. `main.cjs` uses the server when config `serveur` is set (packaged default `SERVEUR_DEFAUT`; empty = files in `dataDir`) and caches the last `prices.json`/`users.json` in `%APPDATA%\nexus\copie-serveur` (not `cache`: Chromium owns `Cache`): if the server is unreachable the app is read-only on that copy (`getLockStatus` returns `offline`). In stdio mode `mcp-server.cjs` relays Claude Desktop's messages to `<serveur>/mcp` when `/sante` answers, otherwise runs locally read-only on the cached copy. Normative data on the server is a copy of Z: in `/srv/nexus-data`. Deploy files: [deploy/serveur/](deploy/serveur/) (systemd service, nightly backup + update to the latest `v*` tag).

### NF C 15-100 module

[electron/nfc15100/](electron/nfc15100/) adds read-only `nexus_nfc_*` tools to the MCP server (`registerNfcTools` is called from `mcp-server.cjs`). Normative data is **not** in this public repo: it is loaded from `<dataDir>/nfc15100/` (override `NEXUS_NFC_DIR`), `actif.json` → `jeux/<version>/manifest.json` + JSON files checked against SHA-256 sums (`donnees.cjs`). Calculations live in `calculs/` and never hardcode normative values; every result goes through `Trace` (`enveloppe.cjs`) so it carries steps, references, warnings and the weakest verification/licence status of the data used. When a value falls between table rows, the less favourable row is used and noted. Tests (`npm test`, `node:test`) use an invented data set only. Data scripts: `scripts/nfc15100/` (`extraire-fiche.cjs` imports the Markdown synthesis sheet, `controler.cjs` runs consistency checks, `publier.cjs` writes the manifest and sets the active set). User docs: MCP.md.

The full text of the standards (NF C 15-100-1:2024, NF C 13-200:2018, NF C 15-211:2017 (medical premises, `--definitions 3`), NF EN IEC/IEEE 80005-1:2025 as `nfc80005` with its two amendments at the end and page numbers = document image numbers, any other added later; `--definitions 3` for IEC terms clause) is served by [electron/normes/](electron/normes/) (`nexus_nfc_norme_*` tools: search, article, outline, definition, page + scan; optional `norme` param, default `nfc15100`, search and definitions span all standards when omitted). Standards are discovered automatically: any `<dataDir>/<key>/norme/actif.json` (`createCatalogue`; `NEXUS_NFC_DIR` still overrides `nfc15100`). Transcribed pages live in `<dataDir>/<key>/norme/<edition>/transcription/pXXXX.md` (never in this repo); `scripts/normes/indexer-norme.cjs` parses them (`analyse.cjs`: numbering hierarchy 411.3.2 → 411.3 → 411 → 41 → 4, annexes 52A, repeated page headers ignored, `[p. N]` page markers) into `index.json`. Search is BM25 over each article's own text, built in memory at load.

### HTA Schneider module

[electron/hta-schneider/](electron/hta-schneider/) adds read-only `nexus_hta_*` tools to the MCP server (`registerHtaTools` is called from `mcp-server.cjs`): range choice, functional units, key interlocks, synoptic block library, C13-100/C13-200 reminders. No prices, never touches `prices.json`. Data is **not** in this public repo: one file `<dataDir>/hta-schneider/cellules.json` (override `NEXUS_HTA_DIR`), transcribed from the README of `Z:\F - UTILITAIRES\CELLULES HTA SCHNEIDER`, reloaded when its mtime changes. Tests (`npm test`) use an invented data set. User docs: MCP.md.

### Data Files (dev: `./data/`, packaged: shared server `/srv/nexus-data`, see above)

- `prices.json` — Main database (`PriceDatabase` shape: `{ meta, items[] }`)
- `users.json` — Array of user name strings
- `prices.lock` — JSON lock file (`{ user, machine, pid, since, heartbeat }`) — gitignored
- `admin.log` — Newline-delimited JSON audit log of lock events — gitignored
- `config.json` — Stored in `%APPDATA%` (not in `data/`); fields: `dataDir`, `lockTimeoutMin`, `serveur`, `jetonServeur`

### Admin Lock System

Only one user at a time may edit the database. The lock is a file (`prices.lock`) created with `wx` flag to ensure atomicity. Key behaviors:
- Lock expires (becomes stale) after `lockTimeoutMin` minutes (default: 10) without a heartbeat.
- The active admin sends a heartbeat every **30 seconds** (`heartbeatLock` IPC call).
- All clients poll lock status every **12 seconds** (`getLockStatus` IPC call).
- `savePrices` in the main process enforces that the caller holds the lock.
- Writes to `prices.json` use a `.tmp` → rename pattern for atomicity.

### Search

Search uses [Fuse.js](https://fusejs.io/) over normalized (accent-stripped, lowercased) fields: `ref`, `name`, `keywords`, `category`, `supplier`. Results are capped at 200. Queries under 3 characters use simple `includes()` rather than fuzzy matching.

### Price History & Backup

Every `savePrices` call that changes a price appends a `PriceHistoryEntry` (up to 10 entries per item). Before bulk imports via `ImportModal` or `CablePrixImportModal`, `backupPrices()` is called first to create a timestamped backup in the data directory.

### UI Conventions

- CSS classes are defined in `src/index.css` and `src/App.css`. Use existing utility classes (`.btn`, `.btn.ghost`, `.btn.primary`, `.btn.danger`, `.btn.secondary`, `.panel`, `.panel-head`, `.modal`, `.modal-backdrop`, `.modal-head`, `.modal-body`, `.modal-footer`, `.field`, `.pill`, `.hint`) rather than creating new ones.
- Icons come from `lucide-react`. No emoji in UI unless already present.
- The app version is injected at build time via `import.meta.env.VITE_APP_VERSION` (set in `vite.config.ts` from `package.json`).
