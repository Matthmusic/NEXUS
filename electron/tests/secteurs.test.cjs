/**
 * Tests des secteurs (electron/secteurs.cjs). Prix et coefficients inventes.
 * Lancement : npm test   (node --test)
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const s = require('../secteurs.cjs')

test('sans configuration : Nice, Monaco, Lyon, Paris au coefficient 1, Nice en reference', () => {
  const cfg = s.secteursDe({ meta: {}, items: [] })
  assert.equal(cfg.reference, 'nice')
  assert.deepEqual(cfg.liste.map((x) => x.id), ['nice', 'monaco', 'lyon', 'paris'])
  assert.ok(cfg.liste.every((x) => x.coefMateriel === 1))
})

test('le secteur de reference garde le coefficient 1, valeurs invalides ignorees', () => {
  const cfg = s.secteursDe({ meta: { secteurs: { reference: 'nice', liste: [
    { id: 'nice', nom: 'Nice', coefMateriel: 1.5, marge: 1.3, taux: 48 },
    { id: 'paris', nom: 'Paris', coefMateriel: -2, marge: 0, taux: 'x' },
  ] } } })
  assert.equal(cfg.liste[0].coefMateriel, 1)
  assert.equal(cfg.liste[0].marge, 1.3)
  assert.deepEqual(cfg.liste[1], { id: 'paris', nom: 'Paris', coefMateriel: 1 })
})

test('prix d\'achat : reference, prix precis prioritaire, sinon coefficient', () => {
  const cfg = s.secteursDe({ meta: { secteurs: { reference: 'nice', liste: [
    { id: 'nice', nom: 'Nice', coefMateriel: 1 }, { id: 'paris', nom: 'Paris', coefMateriel: 1.1 }, { id: 'lyon', nom: 'Lyon', coefMateriel: 1.05 },
  ] } } })
  const item = { ref: 'A', name: 'Cable', price: 2, prixSecteurs: { paris: 2.5, nice: 9 } }
  const nice = s.trouverSecteur(cfg, 'nice')
  assert.deepEqual(s.prixAchat(item, nice, cfg), { prix: 2, source: 'reference' })
  assert.deepEqual(s.prixAchat(item, s.trouverSecteur(cfg, 'Paris'), cfg), { prix: 2.5, source: 'precis' })
  assert.deepEqual(s.prixAchat(item, s.trouverSecteur(cfg, 'LYON'), cfg), { prix: 2.1, source: 'coefficient' })
})

test('marge et taux du secteur, sinon valeurs par defaut', () => {
  assert.equal(s.margeSecteur({ marge: 1.3 }, 1.4), 1.3)
  assert.equal(s.margeSecteur({}, 1.4), 1.4)
  assert.equal(s.tauxSecteur({ taux: 0 }, 50), 0)
  assert.equal(s.tauxSecteur({}, 50), 50)
})

test('identifiants et nettoyage des prix par secteur', () => {
  assert.equal(s.idSecteur('Aix-en-Provence'), 'aix-en-provence')
  assert.equal(s.idSecteur('  Évry '), 'evry')
  const cfg = s.secteursDe({ meta: {} })
  assert.deepEqual(s.nettoyerPrixSecteurs({ paris: 3, nice: 2, inconnu: 4, lyon: 0 }, cfg), { paris: 3 })
  assert.equal(s.nettoyerPrixSecteurs({}, cfg), undefined)
  assert.equal(s.trouverSecteur(cfg, 'Marseille'), null)
})
