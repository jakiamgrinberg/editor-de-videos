import React, { useEffect, useState } from 'react'
import { X, Plus, Play } from 'lucide-react'
import { useStore } from './store.js'
import { api, waitJob, pMap } from './api.js'
import { DAYS } from './templates.js'
import DropZone from './DropZone.jsx'
import OverlayPicker from './OverlayPicker.jsx'

const UPLOAD_CONCURRENCY = 3

export default function AddVideoDialog({ onClose }) {
  const sessionId = useStore((s) => s.activeSessionId)
  const plan      = useStore((s) => s.plan)
  const setPlan   = useStore((s) => s.setPlan)
  const setStatus = useStore((s) => s.setStatus)

  const [files, setFiles]       = useState([])
  const [overlay, setOverlay]   = useState(null)
  const [profile, setProfile]   = useState(plan?.profile || 'running')
  const [day, setDay]           = useState(null)
  const [profileOpts, setPOpts] = useState([])
  const [phase, setPhase]       = useState('idle')
  const [pct, setPct]           = useState(0)
  const [aProg, setAProg]       = useState({ done: 0, total: 0 })

  useEffect(() => {
    api.listProfiles().then(setPOpts).catch(() => setPOpts([
      { id: 'running', label: 'Corrida' },
      { id: 'strength', label: 'Força' },
    ]))
  }, [])

  async function submit() {
    if (!files.length) return
    setPhase('uploading')
    setStatus('Enviando vídeos...', 'busy')

    try {
      // Upload in parallel
      const totals = files.map((f) => f.size)
      const loaded = files.map(() => 0)
      const sumTotal = totals.reduce((a, b) => a + b, 0) || 1

      await pMap(files, (f, i) =>
        api.uploadFile(sessionId, f, (l) => {
          loaded[i] = l
          setPct(Math.round((loaded.reduce((a, b) => a + b, 0) / sumTotal) * 100))
        }), UPLOAD_CONCURRENCY)
      setPct(100)

      // Build manifest entries for the new files
      const manifest = {
        days: {
          [day || 'novo']: files.map((f) => ({
            file: f.name, overlay, profile,
          })),
        },
        summary: { enabled: false },
      }

      setPhase('analyzing')
      setStatus('Analisando novos vídeos...', 'busy')
      const { job_id } = await api.analyzeIncremental(
        sessionId,
        files.map((f) => f.name),
        manifest,
      )
      const job = await waitJob(job_id, (j) => {
        const p = j.progress || {}
        setAProg({ done: p.done || 0, total: p.total || files.length })
      })
      if (job.status === 'error') throw new Error(job.error)

      // Reload plan
      const fresh = await api.getPlan(sessionId)
      setPlan(fresh)
      setStatus(`${files.length} vídeo(s) adicionados`, 'ok')
      onClose?.()
    } catch (e) {
      setPhase('error')
      setStatus('Erro: ' + e.message, 'error')
    }
  }

  const busy = phase === 'uploading' || phase === 'analyzing'

  return (
    <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="modal">
        <div className="modal-head">
          <h3><Plus size={14} /> Adicionar vídeo</h3>
          <button className="ghost icon" onClick={onClose} disabled={busy}><X size={14} /></button>
        </div>

        <div className="modal-body">
          {phase === 'idle' || phase === 'error' ? (
            <>
              <DropZone files={files} setFiles={setFiles} />

              <div className="form-row" style={{ marginTop: 12 }}>
                <label>Overlay (aplicado nos novos vídeos)</label>
                <OverlayPicker compact value={overlay} onChange={setOverlay} />
              </div>

              <div className="form-row two" style={{ marginTop: 8 }}>
                <div>
                  <label>Perfil</label>
                  <select value={profile} onChange={(e) => setProfile(e.target.value)}>
                    {profileOpts.map((p) => (
                      <option key={p.id} value={p.id}>{p.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label>Dia</label>
                  <select value={day || ''} onChange={(e) => setDay(e.target.value || null)}>
                    <option value="">—</option>
                    {DAYS.map((d) => (
                      <option key={d.id} value={d.id}>{d.label}</option>
                    ))}
                  </select>
                </div>
              </div>
            </>
          ) : (
            <div className="processing-step">
              <div className="proc-row active">
                <div className="proc-dot">{phase === 'uploading' ? '⟳' : '✓'}</div>
                <div className="proc-main">
                  <div className="proc-label">
                    {phase === 'uploading' ? `Enviando... ${pct}%` : 'Vídeos enviados'}
                  </div>
                  <div className="progress-bar" style={{ marginTop: 6 }}>
                    <div className="fill" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              </div>
              <div className={`proc-row ${phase === 'analyzing' ? 'active' : ''}`}>
                <div className="proc-dot">{phase === 'analyzing' ? '⟳' : '○'}</div>
                <div className="proc-main">
                  <div className="proc-label">
                    {phase === 'analyzing' ? `Analisando ${aProg.done}/${aProg.total}` : 'Aguardando upload'}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="modal-foot">
          <button className="ghost" onClick={onClose} disabled={busy}>Cancelar</button>
          <div style={{ flex: 1 }} />
          <button className="primary" onClick={submit} disabled={busy || !files.length}>
            <Play size={12} /> Adicionar
          </button>
        </div>
      </div>
    </div>
  )
}
