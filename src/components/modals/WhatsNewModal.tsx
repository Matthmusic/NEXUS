import { useEffect, useRef, useState } from 'react'
import { PlayCircle, RotateCcw, X } from 'lucide-react'
import type { WhatsNewEntry } from '../../whatsNew'

/** Video « Nouveautes » : lancee au premier demarrage apres une mise a jour, ou depuis « Quoi de neuf ». */
export default function WhatsNewModal({ entry, onClose }: { entry: WhatsNewEntry; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [ended, setEnded] = useState(false)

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
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="modal" style={{ width: 'min(1100px, 94vw)', maxHeight: '94vh', overflow: 'hidden' }} role="dialog" aria-label={`Nouveautés de NEXUS ${entry.version}`}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderBottom: '1px solid #1d2642' }}>
          <PlayCircle size={16} color="#f59e0b" />
          <strong style={{ fontSize: 14 }}>Nouveautés de NEXUS {entry.version}</strong>
          <button type="button" className="btn ghost sm" style={{ marginLeft: 'auto' }} onClick={onClose} aria-label="Fermer"><X size={13} /></button>
        </div>
        <video
          ref={videoRef}
          src={entry.video}
          style={{ display: 'block', width: '100%', aspectRatio: '16 / 9', background: '#000' }}
          autoPlay
          muted
          playsInline
          controls
          onEnded={() => setEnded(true)}
          onError={onClose}
        />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 16px' }}>
          {ended && <button type="button" className="btn ghost sm" onClick={replay}><RotateCcw size={12} />Revoir</button>}
          <button type="button" className="btn primary sm" onClick={onClose}>{ended ? 'Fermer' : 'Passer'}</button>
        </div>
      </div>
    </div>
  )
}
