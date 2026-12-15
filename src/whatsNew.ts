// Videos « Nouveautes » : une entree par version qui en a une (fichiers dans public/whats-new/).
// Les preversions (0.5.1-dev.1...) montrent la video de leur version de base.
// Les videos sont generees avec scripts/whats-new/ (voir son README).
export type WhatsNewEntry = { version: string; video: string }

// Seule la video de la version en cours est embarquee (les anciennes alourdiraient l'installateur ;
// leurs scenes restent dans scripts/whats-new/).
const ENTRIES: WhatsNewEntry[] = [
  { version: '0.5.3', video: 'whats-new/0.5.3.webm' },
]

export const baseVersion = (v: string) => v.replace(/-.*$/, '')

export function whatsNewFor(version: string): WhatsNewEntry | null {
  return ENTRIES.find((e) => e.version === baseVersion(version)) ?? null
}

/** La video la plus recente, pour le bouton « Quoi de neuf » */
export const latestWhatsNew = (): WhatsNewEntry | null => ENTRIES[ENTRIES.length - 1] ?? null
