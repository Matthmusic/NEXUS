/**
 * Tests du module hta-schneider sur un petit jeu de donnees FICTIF (les vraies donnees vivent hors du depot).
 * Lancement : npm test
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const hta = require('../index.cjs')

function jeuFictif() {
  return {
    meta: { source: 'test', mis_a_jour: '2026-01-01' },
    gammes: [
      { id: 'SM6', nom: 'SM6-24', prefixe_bloc: 'HTA_SM6_', sf6: true },
      { id: 'SMAS', nom: 'SM AirSeT', prefixe_bloc: 'HTA_SMAS_', sf6: false },
    ],
    unites: [
      { gamme: 'SM6', code: 'QM', famille: 'Interrupteurs-fusibles', fonction: 'Combine interrupteur-fusibles', composition: 'Interrupteur + fusibles' },
      { gamme: 'SM6', code: 'DM1-W / DM1-Z', famille: 'Disjoncteurs', fonction: 'Disjoncteur debrochable', composition: 'Disjoncteur' },
      { gamme: 'SM6', code: 'GBC-A / GBC-B', famille: 'Mesure', fonction: 'Comptage', composition: 'TC' },
      { gamme: 'SMAS', code: 'QM / QMC', famille: 'Interrupteurs-fusibles', fonction: 'Memes fonctions', composition: 'Voir SM6' },
    ],
    unites_absentes: [{ gamme: 'SMAS', codes: ['DM1', 'EMB'], note: 'Absente en SM AirSeT.' }],
    verrouillages: [
      { bloc: 'HTA_VERR_FUSIBLE_A1', type: 'A1, ou R6 en RM6', cellules: 'QM, QMC, PM, Q' },
      { bloc: 'HTA_VERR_DISJ_50', type: '50', cellules: 'DM1, DMV, DMVL' },
    ],
    bibliotheque: { fichiers: [], calques: [{ calque: '_CEAI_X' }], attributs: [{ attribut: 'NUM' }], notes_calques: 'n' },
    normes: [{ sujet: 'x', regle: 'y' }],
  }
}

function store(data = jeuFictif()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hta-test-'))
  if (data) fs.writeFileSync(path.join(dir, 'cellules.json'), JSON.stringify(data))
  return { dir, store: hta.createStore(() => dir) }
}

test('unites : code exact, y compris dans un code compose', () => {
  const d = store().store.charger()
  assert.deepEqual(hta.chercherUnites(d, { code: 'qm' }).map((u) => u.gamme), ['SM6', 'SMAS'])
  const dm1z = hta.chercherUnites(d, { code: 'DM1-Z' })
  assert.equal(dm1z.length, 1)
  assert.equal(dm1z[0].prefixe_bloc, 'HTA_SM6_')
})

test('unites : code absent d\'une gamme -> message utile', () => {
  const d = store().store.charger()
  assert.throws(() => hta.chercherUnites(d, { gamme: 'SMAS', code: 'DM1' }), /Absente en SM AirSeT/)
  assert.throws(() => hta.chercherUnites(d, { gamme: 'SMAS', code: 'DM1-W' }), /Absente en SM AirSeT.*Elle existe en : SM6-24/) // variante d'une famille absente
  assert.throws(() => hta.chercherUnites(d, { gamme: 'SMAS', code: 'GBC-A' }), /Elle existe en : SM6-24/)
})

test('unites : recherche libre sans accents', () => {
  const d = store().store.charger()
  assert.equal(hta.chercherUnites(d, { recherche: 'débrochable' })[0].code, 'DM1-W / DM1-Z')
})

test('verrouillages : filtre par cellule et par type', () => {
  const d = store().store.charger()
  assert.deepEqual(hta.verrouillages(d, { cellule: 'QMC' }).map((v) => v.bloc), ['HTA_VERR_FUSIBLE_A1'])
  assert.deepEqual(hta.verrouillages(d, { type: 'R6' }).map((v) => v.bloc), ['HTA_VERR_FUSIBLE_A1'])
  assert.deepEqual(hta.verrouillages(d, { cellule: 'DMV' }).map((v) => v.bloc), ['HTA_VERR_DISJ_50'])
  assert.equal(hta.verrouillages(d, { cellule: 'Q' }).length, 1) // Q ne doit pas matcher QM par prefixe
})

test('reference : bibliotheque sans calques ni attributs, sujets dedies', () => {
  const d = store().store.charger()
  const b = hta.reference(d, 'bibliotheque')
  assert.equal(b.calques, undefined)
  assert.deepEqual(hta.reference(d, 'calques').calques, [{ calque: '_CEAI_X' }])
  assert.throws(() => hta.reference(d, 'relais_inexistant'), /absent/)
})

test('donnees absentes ou mal formees', () => {
  assert.throws(() => store(null).store.charger(), /pas installe/)
  assert.throws(() => store({ gammes: [] }).store.charger(), /format inattendu/)
})

test('donnees rechargees quand le fichier change', () => {
  const { dir, store: s } = store()
  assert.equal(s.charger().unites.length, 4)
  const data = jeuFictif()
  data.unites.pop()
  fs.writeFileSync(path.join(dir, 'cellules.json'), JSON.stringify(data, null, 2))
  assert.equal(s.charger().unites.length, 3)
})
