import React, { useState } from 'react'
import { Play, Edit3, RefreshCw, Film, Image as ImageIcon, CheckCircle2 } from 'lucide-react'
import { useStore } from './store.js'
import { api, waitJob } from './api.js'

export default function SessionList() {
  const sessions = useStore((s) => s.sessions)
  const formats = useStore((s) => s.formats)
  const setSessions = useStore((s) => s.setSessions)
  const openEditor = useStore((s) => s.openEditor)
  const setStatus = useStore((s) => s.setStatus)
  const status = useStore((s) => s.status)
  const [busy, setBusy] = useState({})  // id -> { done, total, status }
  const [fmt, setFmt] = useState('feed_1x1')
  const [overlayOn, setOverlayOn] = useState(true)

  async function refresh() {
    try { setSessions(await api.listSessions()) } catch (e) { setStatus(e.message, 'error') }
  }

  async function analyze(id, hasOverlay) {
    setBusy((b) => ({ ...b, [id]: { done: 0, total: 0, status: 'running' } }))
    setStatus(`Analisando ${id}...`, 'busy')
    try {
      const { job_id } = await api.analyze(id, {
        output_format: fmt,
        overlay_enabled: overlayOn && hasOverlay,
      })
      const job = await waitJob(job_id, (j) => {
        const p = j.progress || {}
        setBusy((b) => ({ ...b, [id]: { done: p.done || 0, total: p.total || 0, current: p.current_file || '', status: j.status } }))
      })
      if (job.status === 'error') throw new Error(job.error)
      setStatus(`Análise de ${id} concluída`, 'ok')
      await refresh()
    } catch (e) {
      setStatus(`Erro: ${e.message}`, 'error')
    } finally {
      setBusy((b) => { const n = { ...b }; delete n[id]; return n })
    }
  }

  return (
    <>
      <div className="topbar">
        <div className="brand"><span className="dot" /> Editor Corrida</div>
        <div className="sep" />
        <div className="spacer" />
        {status && <div className={`status ${status.level}`}>{status.msg}</div>}
      </div>
      <div className="sessions-page">
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 4 }}>
          <h2>Sessões</h2>
          <div style={{ flex: 1 }} />
          <button className="ghost" onClick={refresh}><RefreshCw size={14} /> Recarregar</button>
        </div>
        <div className="sub">
          {sessions.length} sessão{sessions.length === 1 ? '' : 'es'} em <code>carousel/input/</code>
        </div>

        <div style={{ display: 'flex', gap: 12, marginBottom: 24, alignItems: 'center', flexWrap: 'wrap', padding: '10px 14px', background: 'var(--bg-elev)', borderRadius: 'var(--radius)', border: '1px solid var(--border)' }}>
          <span style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 600 }}>Formato para análise:</span>
          <div className="format-switcher">
            {formats.map((f) => (
              <button key={f.key} className={fmt === f.key ? 'active' : ''} onClick={() => setFmt(f.key)}>
                {f.label}
              </button>
            ))}
          </div>
          <label className={`toggle ${overlayOn ? 'on' : ''}`}>
            <input type="checkbox" checked={overlayOn} onChange={(e) => setOverlayOn(e.target.checked)} />
            Aplicar overlay
          </label>
          <span style={{ fontSize: 11, color: 'var(--text-dim)', marginLeft: 'auto' }}>
            Aplica a novas análises — não altera sessões já analisadas
          </span>
        </div>

        <div className="sessions-grid">
          {sessions.map((s) => {
            const st = busy[s.session_id]
            const pct = st && st.total ? Math.round((st.done / st.total) * 100) : 0
            return (
              <div key={s.session_id} className="session-card">
                <div className="thumb">
                  <img
                    src={api.sessionThumb(s.session_id)}
                    alt=""
                    onError={(e) => { e.target.style.display = 'none' }}
                    loading="lazy"
                  />
                </div>
                <div className="body">
                  <h3>{s.session_id}</h3>
                  <div className="meta">
                    <Film size={11} style={{ verticalAlign: -1, marginRight: 3 }} />
                    {s.video_count} vídeo{s.video_count === 1 ? '' : 's'}
                  </div>
                  <div className="badges">
                    {s.has_plan && <span className="badge ok"><CheckCircle2 size={9} /> plan</span>}
                    {s.has_overlay && <span className="badge ok"><ImageIcon size={9} /> overlay</span>}
                    {!s.has_overlay && <span className="badge warn">sem overlay</span>}
                    {s.has_output && <span className="badge ok">renderizado</span>}
                  </div>
                  {st && (
                    <div style={{ marginTop: 8 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: 'var(--text-muted)', marginBottom: 4 }}>
                        <span>{st.total > 0 ? `${st.done}/${st.total} vídeos` : 'iniciando...'}</span>
                        {st.total > 0 && <span>{pct}%</span>}
                      </div>
                      <div className="progress-bar"><div className="fill" style={{ width: `${pct}%`, transition: 'width 0.3s ease' }} /></div>
                      {st.current && (
                        <div style={{ fontSize: 10, color: 'var(--text-dim)', marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={st.current}>
                          ⟳ {st.current}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                <div className="actions">
                  <button
                    onClick={() => analyze(s.session_id, s.has_overlay)}
                    disabled={!!st}
                    className={s.has_plan ? '' : 'primary'}
                  >
                    <Play size={12} />
                    {s.has_plan ? 'Reanalisar' : 'Analisar'}
                  </button>
                  <button
                    onClick={() => openEditor(s.session_id)}
                    disabled={!s.has_plan}
                    className={s.has_plan ? 'primary' : ''}
                  >
                    <Edit3 size={12} /> Editar
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </>
  )
}
