/**
 * Module "Cellules HTA Schneider" du serveur MCP NEXUS : outils nexus_hta_* (lecture seule).
 *
 * Reference C.E.A pour concevoir et dessiner les tableaux HTA secondaires Schneider
 * (SM6-24, SM AirSeT, RM6, RM AirSeT) : choix de gamme, unites fonctionnelles,
 * verrouillages, bibliotheque de blocs du synoptique, rappels de normes.
 *
 * Les donnees ne sont pas dans ce depot : elles sont lues dans
 * <dataDir>/hta-schneider/cellules.json (ou NEXUS_HTA_DIR/cellules.json).
 */
const fs = require('fs')
const path = require('path')
const FuseModule = require('fuse.js')
const { z } = require('zod')

const Fuse = FuseModule.default || FuseModule

const FICHIER = 'cellules.json'
const GAMMES = ['SM6', 'SMAS', 'RM6', 'RMAS']
const SUJETS = ['dossiers', 'appareils', 'interverrouillages', 'commandes', 'prefixes_rmu', 'bibliotheque', 'calques', 'attributs', 'relais', 'normes', 'points_a_verifier']

const INSTRUCTIONS = 'Module cellules HTA Schneider (outils nexus_hta_*) : choix de gamme (SM6, SM AirSeT, RM6, RM AirSeT), '
  + 'unites fonctionnelles et largeurs, verrouillages a cles, blocs et calques de la bibliotheque du synoptique, rappels NF C13-100 / C13-200. '
  + 'Signaler les mentions a_verifier, a_valider et disponibilite, et rappeler que le SF6 (SM6, RM6) est interdit en neuf dans l\'UE depuis 2026.'

const normalize = (v) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

class ErreurHta extends Error {}

function createStore(getDir) {
  let cache = null // { file, signature, data }

  function charger() {
    const dir = getDir()
    const file = dir && path.join(dir, FICHIER)
    if (!file || !fs.existsSync(file)) {
      throw new ErreurHta(`Donnees cellules HTA introuvables (${file || 'dossier non defini'}). Le module n'est pas installe sur ce dossier de donnees.`)
    }
    const stat = fs.statSync(file)
    const signature = `${stat.mtimeMs}:${stat.size}`
    if (cache && cache.file === file && cache.signature === signature) return cache.data
    const data = JSON.parse(fs.readFileSync(file, 'utf-8').replace(/^﻿/, ''))
    if (!Array.isArray(data.gammes) || !Array.isArray(data.unites)) throw new ErreurHta(`${file} : format inattendu (gammes et unites attendus).`)
    cache = { file, signature, data }
    return data
  }

  return { charger }
}

/** Codes individuels d'une unite : "DM1-W / DM1-Z" -> ["dm1-w", "dm1-z"] */
function codes(unite) {
  return String(unite.code).split('/').map((c) => normalize(c).trim()).filter(Boolean)
}

function nomGamme(d, id) {
  return d.gammes.find((g) => g.id === id)?.nom || id
}

/** Unites filtrees par gamme, code exact ou recherche libre. */
function chercherUnites(d, { gamme, code, recherche }) {
  let liste = d.unites.filter((u) => !gamme || u.gamme === gamme)
  if (code) {
    const c = normalize(code).trim()
    liste = liste.filter((u) => codes(u).includes(c))
    if (!liste.length) {
      const ailleurs = d.unites.filter((u) => codes(u).includes(c)).map((u) => nomGamme(d, u.gamme))
      const absente = (d.unites_absentes || []).find((a) => (!gamme || a.gamme === gamme) && a.codes.some((x) => c === normalize(x) || c.startsWith(`${normalize(x)}-`)))
      const msg = [`Unite ${code} introuvable${gamme ? ` en ${nomGamme(d, gamme)}` : ''}.`]
      if (absente) msg.push(absente.note)
      if (ailleurs.length) msg.push(`Elle existe en : ${[...new Set(ailleurs)].join(', ')}.`)
      throw new ErreurHta(msg.join(' '))
    }
  }
  if (recherche) {
    const fuse = new Fuse(liste.map((u) => ({ u, txt: normalize(`${u.code} ${u.famille} ${u.fonction} ${u.composition}`) })), { keys: ['txt'], threshold: 0.4, ignoreLocation: true })
    liste = fuse.search(normalize(recherche)).map((r) => r.item.u)
  }
  return liste.map((u) => ({ ...u, gamme_nom: nomGamme(d, u.gamme), prefixe_bloc: d.gammes.find((g) => g.id === u.gamme)?.prefixe_bloc }))
}

function verrouillages(d, { cellule, type }) {
  let liste = d.verrouillages
  if (cellule) {
    const c = normalize(cellule).trim()
    liste = liste.filter((v) => normalize(v.cellules).split(/[^a-z0-9-]+/).includes(c))
  }
  if (type) {
    const t = normalize(type).trim()
    liste = liste.filter((v) => normalize(v.type).split(/[^a-z0-9]+/).includes(t))
  }
  return liste
}

function reference(d, sujet) {
  const b = d.bibliotheque || {}
  switch (sujet) {
    case 'calques': return { calques: b.calques, note: b.notes_calques }
    case 'attributs': return { attributs: b.attributs }
    case 'bibliotheque': {
      const { calques, attributs, notes_calques: _n, ...reste } = b
      return { ...reste, voir_aussi: 'sujet calques, sujet attributs, outil nexus_hta_verrouillages' }
    }
    case 'interverrouillages': return { ...d.interverrouillages, symboles_cles: d.symboles_cles }
    case 'prefixes_rmu': return { prefixes: d.prefixes_rmu, exemple: d.exemple_rmu, configurations: d.configurations }
    case 'relais': return { relais: d.relais, synthese: d.relais_synthese }
    case 'normes': return { normes: d.normes, synthese: d.normes_synthese }
    default:
      if (!(sujet in d)) throw new ErreurHta(`Sujet ${sujet} absent des donnees.`)
      return { [sujet]: d[sujet] }
  }
}

function registerHtaTools(server, { getDataDir, log = () => {} }) {
  const store = createStore(() => process.env.NEXUS_HTA_DIR || path.join(getDataDir(), 'hta-schneider'))

  const run = (fn) => async (args = {}) => {
    try {
      const d = store.charger()
      const resultat = fn(d, args)
      return { content: [{ type: 'text', text: JSON.stringify({ resultat, source: d.meta?.source, mis_a_jour: d.meta?.mis_a_jour, avis: d.meta?.avis }, null, 2) }] }
    } catch (error) {
      if (!(error instanceof ErreurHta)) log('hta-schneider', error)
      return { content: [{ type: 'text', text: error.message || String(error) }], isError: true }
    }
  }
  const ro = { readOnlyHint: true }
  const gamme = z.enum(GAMMES).optional().describe('SM6 (SM6-24), SMAS (SM AirSeT), RM6, RMAS (RM AirSeT)')

  server.registerTool('nexus_hta_gammes', {
    title: 'Cellules HTA Schneider : choisir la gamme',
    description: 'Compare les gammes SM6-24, SM AirSeT, RM6 et RM AirSeT (type, isolement, coupure, JdB, usage, statut SF6 / F-gas, pages du catalogue) '
      + 'et donne les regles de choix (poste Enedis C13-100, comptage BT ou HTA, postes prives C13-200, fusibles ou disjoncteur).',
    inputSchema: { gamme },
    annotations: ro,
  }, run((d, a) => ({
    gammes: a.gamme ? d.gammes.filter((g) => g.id === a.gamme) : d.gammes,
    regles_choix: d.regles_choix,
    fgas: d.fgas,
    unites_absentes: (d.unites_absentes || []).filter((x) => !a.gamme || x.gamme === a.gamme),
    configurations: (d.configurations || []).filter((x) => !a.gamme || x.gamme === a.gamme),
    catalogue: d.meta?.catalogue_choix,
  })))

  server.registerTool('nexus_hta_unites', {
    title: 'Cellules HTA Schneider : unites fonctionnelles',
    description: 'Unites fonctionnelles par gamme (IM, QM, DM1-A, DMV-A, CM, GBC, I, Q, D2S...) : fonction, composition du JdB vers la sortie, '
      + 'largeur en mm, prefixe du bloc de la bibliotheque, points a verifier et disponibilite. Filtrer par gamme, code exact ou recherche libre (ex. "comptage", "couplage").',
    inputSchema: {
      gamme,
      code: z.string().optional().describe('Code exact de l\'unite (ex. QM, DM1-A, D2S)'),
      recherche: z.string().optional().describe('Recherche libre sur le code, la famille, la fonction et la composition'),
    },
    annotations: ro,
  }, run((d, a) => {
    const unites = chercherUnites(d, a)
    return { nombre: unites.length, unites, note: 'sdt = sectionneur de terre ; composition lue du JdB vers la sortie.' }
  }))

  server.registerTool('nexus_hta_verrouillages', {
    title: 'Cellules HTA Schneider : verrouillages a cles',
    description: 'Blocs de verrouillage HTA_VERR_* de la bibliotheque et type Schneider correspondant (A1, A3, A4, A5, C1, C4, P1, P2, P3, P5, 50, 52, R1, R2, R6, R7, R8), '
      + 'filtres par cellule (ex. QM, IM, DM2) ou par type. Donne aussi les pages du catalogue ou se trouvent les regles.',
    inputSchema: {
      cellule: z.string().optional().describe('Code de cellule (ex. QM, IM, SM, DM1, D2S)'),
      type: z.string().optional().describe('Type Schneider (ex. A1, C4, P5, 50, R1)'),
    },
    annotations: ro,
  }, run((d, a) => {
    const liste = verrouillages(d, a)
    if (!liste.length) throw new ErreurHta(`Aucun verrouillage pour ${[a.cellule && `la cellule ${a.cellule}`, a.type && `le type ${a.type}`].filter(Boolean).join(' et ')}.`)
    return { verrouillages: liste, regles_catalogue: d.verrouillages_regles_catalogue, symboles_cles: d.symboles_cles }
  }))

  server.registerTool('nexus_hta_reference', {
    title: 'Cellules HTA Schneider : reference',
    description: 'Reference C.E.A par sujet : dossiers (contenu du dossier de catalogues), appareils (role et symbole), interverrouillages, commandes (CIT, CI1, CI2...), '
      + 'prefixes_rmu (NE, RE, LE, DE et configurations), bibliotheque (fichiers DXF, style, conventions de dessin, cotes, noms de blocs, regeneration), '
      + 'calques, attributs, relais (Sepam, Easergy, VIP), normes (NF C13-100 / C13-200), points_a_verifier.',
    inputSchema: { sujet: z.enum(SUJETS) },
    annotations: ro,
  }, run((d, a) => reference(d, a.sujet)))

  return { instructions: INSTRUCTIONS, store }
}

module.exports = { registerHtaTools, INSTRUCTIONS, createStore, chercherUnites, verrouillages, reference, ErreurHta, SUJETS }
