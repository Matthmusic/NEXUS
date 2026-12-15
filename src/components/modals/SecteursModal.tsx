import { useState } from 'react'
import { MapPin, Plus, Trash2, X } from 'lucide-react'
import { idSecteur } from '../../secteurs'

type Ligne = { id: string; nom: string; coef: string; marge: string; taux: string }

interface Props {
  config: SecteursConfig
  defaultMarge: number
  defaultTaux: number
  onClose: () => void
  /** Enregistre la nouvelle configuration (mode admin) ; renvoie une erreur a afficher, sinon null. */
  onSave: (config: SecteursConfig) => Promise<string | null>
}

const nombre = (s: string) => Number.parseFloat(s.replace(',', '.'))
const texte = (n: number | undefined) => (n === undefined ? '' : String(n).replace('.', ','))

/** Reglages des secteurs de chantier : coefficient materiel, marge et taux horaire (vide = valeur par defaut). */
export default function SecteursModal({ config, defaultMarge, defaultTaux, onClose, onSave }: Props) {
  const [lignes, setLignes] = useState<Ligne[]>(() => config.liste.map((s) => ({
    id: s.id, nom: s.nom, coef: texte(s.coefMateriel), marge: texte(s.marge), taux: texte(s.taux),
  })))
  const [nouveau, setNouveau] = useState('')
  const [erreur, setErreur] = useState<string | null>(null)
  const [enCours, setEnCours] = useState(false)

  const maj = (id: string, champ: keyof Ligne, valeur: string) =>
    setLignes((prev) => prev.map((l) => (l.id === id ? { ...l, [champ]: valeur } : l)))

  function ajouter() {
    const nom = nouveau.trim()
    const id = idSecteur(nom)
    if (!id) return
    if (lignes.some((l) => l.id === id)) { setErreur(`Le secteur ${nom} existe déjà.`); return }
    setLignes((prev) => [...prev, { id, nom, coef: '1', marge: '', taux: '' }])
    setNouveau('')
    setErreur(null)
  }

  async function enregistrer() {
    const liste: Secteur[] = []
    for (const l of lignes) {
      const coef = l.id === config.reference ? 1 : nombre(l.coef)
      if (!l.nom.trim()) { setErreur('Chaque secteur doit avoir un nom.'); return }
      if (!(coef > 0)) { setErreur(`Coefficient invalide pour ${l.nom}.`); return }
      const s: Secteur = { id: l.id, nom: l.nom.trim(), coefMateriel: coef }
      if (l.marge.trim()) {
        const m = nombre(l.marge)
        if (!(m > 0)) { setErreur(`Marge invalide pour ${l.nom}.`); return }
        s.marge = m
      }
      if (l.taux.trim()) {
        const t = nombre(l.taux)
        if (!(t >= 0)) { setErreur(`Taux horaire invalide pour ${l.nom}.`); return }
        s.taux = t
      }
      liste.push(s)
    }
    setEnCours(true)
    const err = await onSave({ reference: config.reference, liste })
    setEnCours(false)
    if (err) setErreur(err)
    else onClose()
  }

  const cell = { padding: '6px 8px', fontSize: 13 } as const
  const input = { width: '100%', padding: '6px 8px', fontSize: 13 } as const

  return (
    <div className="modal-backdrop">
      <div className="modal" style={{ width: 'min(760px, 94vw)' }} role="dialog" aria-label="Secteurs de chantier">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 18px', borderBottom: '1px solid #1d2642' }}>
          <MapPin size={16} color="#f59e0b" />
          <strong>Secteurs de chantier</strong>
          <button type="button" className="btn ghost sm" style={{ marginLeft: 'auto' }} onClick={onClose} aria-label="Fermer"><X size={13} /></button>
        </div>
        <div style={{ padding: '14px 18px', overflowY: 'auto' }}>
          <p className="hint" style={{ fontSize: 12, marginTop: 0 }}>
            Les prix de la base sont ceux du secteur de référence. Pour les autres : prix précis saisi pour la référence s'il existe,
            sinon prix de référence × coefficient. Marge et taux vides = valeurs par défaut ({texte(defaultMarge)} et {texte(defaultTaux)} €/h).
          </p>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ color: '#9aa5c1', fontSize: 12, textAlign: 'left' }}>
                <th style={cell}>Secteur</th><th style={cell}>Coef. matériel</th><th style={cell}>Coef. marge</th><th style={cell}>Taux horaire (€/h)</th><th />
              </tr>
            </thead>
            <tbody>
              {lignes.map((l) => {
                const ref = l.id === config.reference
                return (
                  <tr key={l.id}>
                    <td style={cell}><input style={input} value={l.nom} onChange={(e) => maj(l.id, 'nom', e.target.value)} /></td>
                    <td style={cell}>
                      {ref
                        ? <span style={{ color: '#9aa5c1', fontSize: 12 }}>1 (référence)</span>
                        : <input style={input} value={l.coef} onChange={(e) => maj(l.id, 'coef', e.target.value)} placeholder="1" />}
                    </td>
                    <td style={cell}><input style={input} value={l.marge} onChange={(e) => maj(l.id, 'marge', e.target.value)} placeholder={texte(defaultMarge)} /></td>
                    <td style={cell}><input style={input} value={l.taux} onChange={(e) => maj(l.id, 'taux', e.target.value)} placeholder={texte(defaultTaux)} /></td>
                    <td style={cell}>
                      {!ref && (
                        <button type="button" className="btn ghost sm" title={`Supprimer ${l.nom} (et ses prix précis)`}
                          onClick={() => setLignes((prev) => prev.filter((x) => x.id !== l.id))}><Trash2 size={12} /></button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <input style={{ ...input, width: 240 }} value={nouveau} onChange={(e) => setNouveau(e.target.value)} placeholder="Nouveau secteur (ex. Marseille)"
              onKeyDown={(e) => { if (e.key === 'Enter') ajouter() }} />
            <button type="button" className="btn ghost sm" onClick={ajouter} disabled={!idSecteur(nouveau)}><Plus size={12} />Ajouter</button>
          </div>
          {erreur && <p style={{ color: '#fda4af', fontSize: 13, marginBottom: 0 }}>{erreur}</p>}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 18px', borderTop: '1px solid #1d2642' }}>
          <button type="button" className="btn ghost sm" onClick={onClose}>Annuler</button>
          <button type="button" className="btn primary sm" onClick={() => void enregistrer()} disabled={enCours}>Enregistrer</button>
        </div>
      </div>
    </div>
  )
}
