// Secteurs geographiques des chantiers (Nice, Monaco, Lyon, Paris...).
// Meme logique que electron/secteurs.cjs (serveur MCP) : garder les deux en phase. Stockage :
// - meta.secteurs = { reference: 'nice', liste: [{ id, nom, coefMateriel, marge?, taux? }] }
//   (le secteur de reference a toujours coefMateriel = 1 : les prix de la base sont les siens) ;
// - item.prixSecteurs = { paris: 1.62 } : prix d'achat precis, prioritaire sur le coefficient.

export const SECTEURS_DEFAUT: SecteursConfig = {
  reference: 'nice',
  liste: [
    { id: 'nice', nom: 'Nice', coefMateriel: 1 },
    { id: 'monaco', nom: 'Monaco', coefMateriel: 1 },
    { id: 'lyon', nom: 'Lyon', coefMateriel: 1 },
    { id: 'paris', nom: 'Paris', coefMateriel: 1 },
  ],
}

const arrondi4 = (v: number) => Math.round(v * 10000) / 10000
const positif = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0

export function idSecteur(nom: string): string {
  return nom.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

export function secteursDe(db: PriceDatabase | null): SecteursConfig {
  const brut = db?.meta?.secteurs
  const liste: Secteur[] = (brut && Array.isArray(brut.liste) ? brut.liste : SECTEURS_DEFAUT.liste)
    .filter((s) => s && typeof s.id === 'string' && s.id)
    .map((s) => ({
      id: s.id,
      nom: String(s.nom || s.id),
      coefMateriel: positif(s.coefMateriel) ? s.coefMateriel : 1,
      ...(positif(s.marge) ? { marge: s.marge } : {}),
      ...(typeof s.taux === 'number' && Number.isFinite(s.taux) && s.taux >= 0 ? { taux: s.taux } : {}),
    }))
  if (liste.length === 0) return structuredClone(SECTEURS_DEFAUT)
  const reference = brut && liste.some((s) => s.id === brut.reference) ? brut.reference : liste[0].id
  for (const s of liste) if (s.id === reference) s.coefMateriel = 1
  return { reference, liste }
}

export function secteurOuReference(config: SecteursConfig, id: string | null | undefined): Secteur {
  return config.liste.find((s) => s.id === id) ?? config.liste.find((s) => s.id === config.reference) ?? config.liste[0]
}

export type SourcePrix = 'reference' | 'precis' | 'coefficient'

export function prixAchat(item: PriceItem, secteur: Secteur, config: SecteursConfig): { prix: number; source: SourcePrix } {
  const precis = item.prixSecteurs?.[secteur.id]
  if (secteur.id !== config.reference && positif(precis)) return { prix: precis, source: 'precis' }
  if (secteur.id === config.reference) return { prix: item.price, source: 'reference' }
  return { prix: arrondi4(item.price * secteur.coefMateriel), source: 'coefficient' }
}

export const margeSecteur = (secteur: Secteur, defaut: number) => (positif(secteur.marge) ? secteur.marge : defaut)
export const tauxSecteur = (secteur: Secteur, defaut: number) => (typeof secteur.taux === 'number' ? secteur.taux : defaut)

export function nettoyerPrixSecteurs(prixSecteurs: Record<string, number> | undefined, config: SecteursConfig) {
  const out: Record<string, number> = {}
  for (const [id, prix] of Object.entries(prixSecteurs ?? {})) {
    if (id !== config.reference && config.liste.some((s) => s.id === id) && positif(prix)) out[id] = prix
  }
  return Object.keys(out).length ? out : undefined
}

export const formatCoef = (coef: number) => `×${coef.toLocaleString('fr-FR', { maximumFractionDigits: 3 })}`
