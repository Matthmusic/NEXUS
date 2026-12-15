/**
 * Secteurs geographiques des chantiers (Nice, Monaco, Lyon, Paris...).
 *
 * Stockage dans prices.json :
 * - meta.secteurs = { reference: 'nice', liste: [{ id, nom, coefMateriel, marge?, taux? }] }
 *   Le secteur de reference (Nice) a toujours coefMateriel = 1 : les prix de la base sont les siens.
 *   marge / taux absents = valeurs par defaut du calculateur.
 * - item.prixSecteurs = { paris: 1.62, ... } : prix d'achat precis d'une reference dans un secteur,
 *   prioritaire sur le coefficient.
 *
 * Prix d'achat dans un secteur : prix precis s'il existe, sinon prix de reference x coefficient du secteur.
 * Meme logique que src/secteurs.ts (application) : garder les deux en phase.
 */

const SECTEURS_DEFAUT = {
  reference: 'nice',
  liste: [
    { id: 'nice', nom: 'Nice', coefMateriel: 1 },
    { id: 'monaco', nom: 'Monaco', coefMateriel: 1 },
    { id: 'lyon', nom: 'Lyon', coefMateriel: 1 },
    { id: 'paris', nom: 'Paris', coefMateriel: 1 },
  ],
}

const arrondi4 = (v) => Math.round(v * 10000) / 10000
const positif = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0

/** Identifiant de secteur a partir d'un nom : « Aix-en-Provence » -> « aix-en-provence ». */
function idSecteur(nom) {
  return String(nom || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

/** Configuration des secteurs de la base (valeurs par defaut si absente ou invalide), toujours coherente. */
function secteursDe(db) {
  const brut = db && db.meta && db.meta.secteurs
  const liste = (brut && Array.isArray(brut.liste) ? brut.liste : SECTEURS_DEFAUT.liste)
    .filter((s) => s && typeof s.id === 'string' && s.id)
    .map((s) => ({
      id: s.id,
      nom: String(s.nom || s.id),
      coefMateriel: positif(s.coefMateriel) ? s.coefMateriel : 1,
      ...(positif(s.marge) ? { marge: s.marge } : {}),
      ...(typeof s.taux === 'number' && Number.isFinite(s.taux) && s.taux >= 0 ? { taux: s.taux } : {}),
    }))
  if (liste.length === 0) return JSON.parse(JSON.stringify(SECTEURS_DEFAUT))
  const reference = brut && liste.some((s) => s.id === brut.reference) ? brut.reference : liste[0].id
  for (const s of liste) if (s.id === reference) s.coefMateriel = 1
  return { reference, liste }
}

/** Secteur par identifiant ou par nom (insensible a la casse et aux accents) ; null si inconnu. */
function trouverSecteur(config, cle) {
  if (!cle) return null
  const id = idSecteur(cle)
  return config.liste.find((s) => s.id === cle || s.id === id || idSecteur(s.nom) === id) || null
}

function secteurReference(config) {
  return config.liste.find((s) => s.id === config.reference) || config.liste[0]
}

/**
 * Prix d'achat d'une reference dans un secteur.
 * source : 'reference' (secteur de reference), 'precis' (prix saisi pour ce secteur) ou 'coefficient'.
 */
function prixAchat(item, secteur, config) {
  const precis = item.prixSecteurs && item.prixSecteurs[secteur.id]
  if (secteur.id !== config.reference && positif(precis)) return { prix: precis, source: 'precis' }
  if (secteur.id === config.reference) return { prix: item.price, source: 'reference' }
  return { prix: arrondi4(item.price * secteur.coefMateriel), source: 'coefficient' }
}

const margeSecteur = (secteur, defaut) => (positif(secteur.marge) ? secteur.marge : defaut)
const tauxSecteur = (secteur, defaut) => (typeof secteur.taux === 'number' ? secteur.taux : defaut)

/** Nettoie item.prixSecteurs : garde les secteurs connus (hors reference) avec un prix positif. */
function nettoyerPrixSecteurs(prixSecteurs, config) {
  const out = {}
  for (const [id, prix] of Object.entries(prixSecteurs || {})) {
    if (id !== config.reference && config.liste.some((s) => s.id === id) && positif(prix)) out[id] = prix
  }
  return Object.keys(out).length ? out : undefined
}

module.exports = {
  SECTEURS_DEFAUT, idSecteur, secteursDe, trouverSecteur, secteurReference,
  prixAchat, margeSecteur, tauxSecteur, nettoyerPrixSecteurs,
}
