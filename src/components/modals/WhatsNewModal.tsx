import { useEffect, useRef, useState } from 'react'
import { PlayCircle, RotateCcw, X } from 'lucide-react'
import type { WhatsNewEntry } from '../../whatsNew'

/** Video « Nouveautes » : lancee au premier demarrage apres une mise a jour, ou depuis « Quoi de neuf ». */
export default function WhatsNewModal({ entry, onClose }: { entry: WhatsNewEntry; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [ended, setEnded] = useState(false)
  const [failed, setFailed] = useState(false) // video illisible : message au lieu de l'image

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const replay = () => {
    const video = videoRef.current
    if (!video) return
    video.currentTime = 0
    setEnded(false)
    void video.play().catch(() => { /* lecture refusee : sans gravite */ })
  }

  return (
    <div className="modal-backdrop">
      <div className="modal" style={{ width: 'min(96vw, calc((100vh - 140px) * 16 / 9))', maxWidth: 'none', maxHeight: '98vh', overflow: 'hidden' }} role="dialog" aria-label={`Nouveautés de NEXUS ${entry.version}`}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderBottom: '1px solid #1d2642' }}>
          <PlayCircle size={16} color="#f59e0b" />
          <strong style={{ fontSize: 14 }}>Nouveautés de NEXUS {entry.version}</strong>
          <button type="button" className="btn ghost sm" style={{ marginLeft: 'auto' }} onClick={onClose} aria-label="Fermer"><X size={13} /></button>
        </div>
        {failed ? (
          <div style={{ display: 'grid', placeItems: 'center', aspectRatio: '16 / 9', background: '#000', color: '#9aa5c1', fontSize: 14 }}>La vidéo n'a pas pu être lue.</div>
        ) : (
        <video
          ref={videoRef}
          src={entry.video}
          style={{ display: 'block', width: '100%', aspectRatio: '16 / 9', background: '#000' }}
          autoPlay
          muted
          playsInline
          controls
          onEnded={() => setEnded(true)}
          onError={() => setFailed(true)}
        />
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 16px' }}>
          {ended && <button type="button" className="btn ghost sm" onClick={replay}><RotateCcw size={12} />Revoir</button>}
          <button type="button" className="btn primary sm" onClick={onClose}>{ended || failed ? 'Fermer' : 'Passer'}</button>
        </div>
      </div>
    </div>
  )
}
