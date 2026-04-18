import React, { useState, useRef, useEffect } from 'react'
import { Plus, Film, CheckCircle2, Image as ImageIcon, Edit3, RefreshCw, ChevronLeft, Calendar, Play, Sparkles, Trash2, BookOpen, Eye, CheckSquare, Square } from 'lucide-react'
import { useStore } from './store.js'
import { api, waitJob } from './api.js'
import NewProjectDialog from './NewProjectDialog.jsx'

export default function ProjectHome() {
  const sessions           = useStore((s) => s.sessions)
  const setSessions        = useStore((s) => s.setSessions)
  const openEditor         = useStore((s) => s.openEditor)
  const setView            = useStore((s) => s.setView)
  const setStatus          = useStore((s) => s.setStatus)
  const status             = useStore((s) => s.status)
  const returnToProject    = useStore((s) => s.returnToProject)
  const clearReturnToProject = useStore((s) => s.clearReturnToProject)
  const openSummary        = useStore((s) => s.openSummary)

  const [showDialog,      setShowDialog]      = useState(false)
  const [selectedProject, setSelectedProject] = useState(() => returnToProject || null)
  const [renderState,     setRenderState]     = useState(null)
  const [analyzeState,    setAnalyzeState]    = useState(null)
  const [confirmDelete,   setConfirmDelete]   = useState(null)
  // Summary parametrization — overrides manifest_summary values
  const [summaryParams,   setSummaryParams]   = useState({ total_duration: null, clip_duration: null })
  // Batch selection
  const [batchMode,       setBatchMode]       = useState(false)
  const [selectedIds,     setSelectedIds]     = useState(new Set())
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false)
  const cancelRef   = useRef(false)
  const startTimeRef = useRef(null)  // wall-clock when batch started

  function toggleBatchMode() {
    setBatchMode((m) => !m)
    setSelectedIds(new Set())
  }

  function toggleId(id) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  function selectAll(ids) { setSelectedIds(new Set(ids)) }

  async function deleteBatch() {
    setConfirmBatchDelete(false)
    const ids = [...selectedIds]
    setSelectedIds(new Set())
    setBatchMode(false)
    for (const id of ids) {
      try { await api.deleteSession(id) } catch {}
    }
    try { setSessions(await api.listSessions()) } catch {}
    setStatus(`${ids.length} item(s) apagado(s)`, 'ok')
  }

  // Consome returnToProject imediatamente após montar
  useEffect(() => {
    if (returnToProject) clearReturnToProject()
  }, [])

  async function refresh() {
    try { setSessions(await api.listSessions()) }
    catch (e) { setStatus(e.message, 'error') }
  }

  function handleCardClick(session) {
    if (batchMode) { toggleId(session.session_id); return }
    if (session.child_sessions?.length > 0) {
      setSelectedProject(session.session_id)
      setSummaryParams({ total_duration: null, clip_duration: null })
    } else {
      openEditor(session.session_id, selectedProject)
    }
  }

  async function deleteProject(sessionId) {
    setConfirmDelete(null)
    try {
      await api.deleteSession(sessionId)
      if (selectedProject === sessionId) setSelectedProject(null)
      setSessions(await api.listSessions())
      setStatus(`Projeto "${sessionId}" apagado`, 'ok')
    } catch (e) {
      setStatus(`Erro ao apagar: ${e.message}`, 'error')
    }
  }

  async function analyzeAll(children, projectId, summaryCfg) {
    const pending = children.filter((s) => !s.has_plan)
    if (pending.length === 0) { setStatus('Todas as sessões já analisadas', 'ok'); return }

    cancelRef.current  = false
    startTimeRef.current = Date.now()

    // Pre-compute total video count across all pending sessions for global %
    const totalVideos = pending.reduce((acc, s) => acc + (s.video_count || 1), 0)
    let videosCompleted = 0  // videos done across all sessions

    setAnalyzeState({
      sessIdx: 0, sessTotal: pending.length, sessName: '',
      vidDone: 0, vidTotal: totalVideos,
      currentFile: '', phase: 'starting', etaSec: null,
    })
    setStatus('Analisando sessões...', 'busy')

    const errors = []
    for (let i = 0; i < pending.length; i++) {
      if (cancelRef.current) break
      const s = pending[i]
      const sessVideos = s.video_count || 1
      let sessVidDone = 0

      setAnalyzeState((prev) => ({ ...prev, sessIdx: i + 1, sessName: s.session_id, currentFile: '', phase: 'starting' }))

      try {
        const { job_id } = await api.analyze(s.session_id, { profile: 'running', overlay_enabled: true })

        await waitJob(job_id, (job) => {
          const p = job.progress || {}
          const newSessVidDone = p.done || 0
          const delta = newSessVidDone - sessVidDone
          sessVidDone = newSessVidDone
          videosCompleted += delta

          const elapsed = (Date.now() - startTimeRef.current) / 1000
          const rate = videosCompleted > 0 ? elapsed / videosCompleted : null
          const remaining = rate ? rate * (totalVideos - videosCompleted) : null

          setAnalyzeState((prev) => ({
            ...prev,
            vidDone:     videosCompleted,
            vidTotal:    totalVideos,
            currentFile: p.current_file || '',
            phase:       p.phase || '',
            etaSec:      remaining != null ? Math.round(remaining) : null,
          }))
        })

        // Account for any remaining videos in this session not reported
        const missed = sessVideos - sessVidDone
        if (missed > 0) videosCompleted += missed

      } catch (e) {
        errors.push(`${s.session_id}: ${e.message}`)
        videosCompleted += sessVideos - sessVidDone
      }
    }

    setAnalyzeState(null)
    try { setSessions(await api.listSessions()) } catch {}

    if (errors.length > 0) {
      setStatus(`Análise concluída com ${errors.length} erro(s)`, 'error')
      return
    }

    setStatus(`${pending.length} sessões analisadas`, 'ok')

    if (summaryCfg?.enabled && projectId) {
      await renderSummary(projectId, summaryCfg)
    }
  }

  async function renderAll(children, projectId) {
    const ready = children.filter((s) => s.has_plan)
    if (ready.length === 0) { setStatus('Nenhuma sessão pronta para render', 'error'); return }

    cancelRef.current = false
    startTimeRef.current = Date.now()

    setRenderState({ sessIdx: 0, sessTotal: ready.length, sessName: '', etaSec: null })
    setStatus('Renderizando todas as sessões...', 'busy')

    const errors = []
    for (let i = 0; i < ready.length; i++) {
      if (cancelRef.current) break
      const s = ready[i]
      setRenderState((prev) => ({ ...prev, sessIdx: i + 1, sessName: s.session_id }))

      try {
        const { job_id } = await api.render(s.session_id)
        await waitJob(job_id, () => {
          const elapsed = (Date.now() - startTimeRef.current) / 1000
          const done = i + 1
          const rate = done > 0 ? elapsed / done : null
          const remaining = rate ? rate * (ready.length - done) : null
          setRenderState((prev) => ({
            ...prev,
            etaSec: remaining != null ? Math.round(remaining) : null,
          }))
        })
      } catch (e) {
        errors.push(`${s.session_id}: ${e.message}`)
      }
    }

    setRenderState(null)
    if (errors.length === 0) {
      setStatus(`${ready.length} sessões renderizadas`, 'ok')
    } else {
      setStatus(`Render concluído com ${errors.length} erro(s)`, 'error')
    }
    try { setSessions(await api.listSessions()) } catch {}
  }

  /** Merge UI overrides into the manifest summary config. */
  function mergeSummaryOverrides(summaryCfg) {
    const merged = { ...(summaryCfg || {}) }
    if (summaryParams.total_duration != null && summaryParams.total_duration !== '')
      merged.total_duration = parseFloat(summaryParams.total_duration)
    if (summaryParams.clip_duration != null && summaryParams.clip_duration !== '')
      merged.clip_duration = parseFloat(summaryParams.clip_duration)
    return merged
  }

  /** Persist the override values to the project manifest so the curation
   * view (which only reads from the manifest) reflects them. */
  async function persistSummaryOverrides(projectId, summaryCfg) {
    const merged = mergeSummaryOverrides(summaryCfg)
    try {
      await api.saveSummaryCuration(projectId, {
        enabled:        merged.enabled ?? true,
        total_duration: merged.total_duration,
        clip_duration:  merged.clip_duration,
        overlay:        merged.overlay,
      })
    } catch (e) {
      // Non-fatal — the render/curation call below still works with `merged`
      console.warn('persistSummaryOverrides:', e)
    }
    return merged
  }

  async function renderSummary(projectId, summaryCfg) {
    const merged = await persistSummaryOverrides(projectId, summaryCfg)
    setStatus('Gerando resumo da semana...', 'busy')
    try {
      const { job_id } = await api.renderSummary(projectId, merged)
      const job = await waitJob(job_id)
      if (job.status === 'error') throw new Error(job.error)
      setStatus('Resumo da semana gerado!', 'ok')
    } catch (e) {
      setStatus(`Erro no resumo: ${e.message}`, 'error')
    }
  }

  async function goToCuration(projectId, summaryCfg) {
    await persistSummaryOverrides(projectId, summaryCfg)
    openSummary(projectId)
  }

  // ── Project detail view ──────────────────────────────────────────────────
  if (selectedProject) {
    const project    = sessions.find((s) => s.session_id === selectedProject)
    const children   = (project?.child_sessions || [])
      .map((cid) => sessions.find((s) => s.session_id === cid))
      .filter(Boolean)
    const readyCount  = children.filter((s) => s.has_plan).length
    const pendingCount = children.filter((s) => !s.has_plan).length
    const rendering   = renderState !== null
    const analyzing   = analyzeState !== null
    const busy        = rendering || analyzing
    const summaryCfg  = project?.manifest_summary
    const hasSummary  = summaryCfg?.enabled
    // Placeholder text shows the manifest defaults so the user knows current values
    const totalDurPlaceholder = summaryCfg?.total_duration != null ? String(summaryCfg.total_duration) : '15'
    const clipDurPlaceholder  = summaryCfg?.clip_duration  != null ? String(summaryCfg.clip_duration)  : '1.2'

    return (
      <>
        <div className="topbar">
          <div className="brand"><span className="dot" /> Editor Corrida</div>
          <div className="sep" />
          <div className="spacer" />
          {status && <div className={`status ${status.level}`}>{status.msg}</div>}
        </div>

        {confirmDelete && (
          <div className="confirm-overlay">
            <div className="confirm-box">
              <p>Remover dados do editor para <strong>{confirmDelete}</strong>
                {confirmDelete === selectedProject ? ` e todas as ${children.length} sessões filhas` : ''}?
              </p>
              <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Remove plan.json, manifest, previews e arquivos de saída. Os vídeos originais não são apagados.
              </p>
              <div className="confirm-actions">
                <button className="ghost" onClick={() => setConfirmDelete(null)}>Cancelar</button>
                <button className="danger" onClick={async () => {
                  if (confirmDelete === selectedProject) {
                    for (const c of children) { try { await api.deleteSession(c.session_id) } catch {} }
                  }
                  await deleteProject(confirmDelete)
                }}>
                  <Trash2 size={13} /> Remover
                </button>
              </div>
            </div>
          </div>
        )}

        {confirmBatchDelete && (
          <div className="confirm-overlay">
            <div className="confirm-box">
              <p>Remover <strong>{selectedIds.size}</strong> sessão(ões)?</p>
              <ul style={{ fontSize: 12, color: 'var(--text-muted)', margin: '8px 0', paddingLeft: 16, maxHeight: 120, overflowY: 'auto' }}>
                {[...selectedIds].map((id) => <li key={id}>{id}</li>)}
              </ul>
              <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>Os vídeos originais não são apagados.</p>
              <div className="confirm-actions">
                <button className="ghost" onClick={() => setConfirmBatchDelete(false)}>Cancelar</button>
                <button className="danger" onClick={deleteBatch}><Trash2 size={13} /> Remover todos</button>
              </div>
            </div>
          </div>
        )}

        <div className="home">
          <div className="home-hero">
            <div>
              <button className="ghost proj-back" onClick={() => setSelectedProject(null)}>
                <ChevronLeft size={14} /> Projetos
              </button>
              <h1 style={{ marginTop: 8 }}>{selectedProject}</h1>
              <p className="home-sub">
                <Calendar size={11} style={{ display: 'inline', marginRight: 4 }} />
                {children.length} sessão{children.length === 1 ? '' : 'ões'} de treino
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <button className="ghost" onClick={refresh} disabled={busy}><RefreshCw size={14} /> Recarregar</button>
              <button className={`ghost${batchMode ? ' active' : ''}`} onClick={toggleBatchMode} disabled={busy} title="Seleção em lote">
                <CheckSquare size={14} /> {batchMode ? 'Cancelar seleção' : 'Selecionar'}
              </button>
              {batchMode && children.length > 0 && (
                <button className="ghost" onClick={() => selectAll(children.map((c) => c.session_id))} style={{ fontSize: 11 }}>
                  Tudo
                </button>
              )}
              {batchMode && selectedIds.size > 0 && (
                <>
                  <button className="ghost" onClick={() => {
                    const targets = children.filter((s) => selectedIds.has(s.session_id) && s.has_plan)
                    if (targets.length === 0) { setStatus('Nenhuma selecionada com plan pronto', 'error'); return }
                    setBatchMode(false); setSelectedIds(new Set()); renderAll(targets, null)
                  }} disabled={busy}>
                    <Play size={14} /> Renderizar ({[...selectedIds].filter((id) => children.find((c) => c.session_id === id)?.has_plan).length})
                  </button>
                  <button className="ghost" style={{ color: 'var(--danger)' }} onClick={() => setConfirmBatchDelete(true)} disabled={busy}>
                    <Trash2 size={13} /> Apagar ({selectedIds.size})
                  </button>
                </>
              )}
              <button className="ghost" style={{ color: 'var(--danger)' }} onClick={() => setConfirmDelete(selectedProject)} disabled={busy}>
                <Trash2 size={13} /> Apagar projeto
              </button>
              {hasSummary && readyCount > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <label style={{ fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>Duração total</label>
                  <input
                    type="number" min="5" max="120" step="1"
                    value={summaryParams.total_duration != null && summaryParams.total_duration !== ''
                           ? summaryParams.total_duration
                           : parseFloat(totalDurPlaceholder)}
                    onChange={(e) => setSummaryParams((p) => ({ ...p, total_duration: e.target.value }))}
                    onFocus={(e) => e.target.select()}
                    disabled={busy}
                    style={{ width: 52, fontSize: 12, padding: '2px 6px', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 4, color: 'var(--text)' }}
                    title="Duração total do resumo em segundos"
                  />
                  <label style={{ fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>Clip</label>
                  <input
                    type="number" min="0.3" max="5" step="0.1"
                    value={summaryParams.clip_duration != null && summaryParams.clip_duration !== ''
                           ? summaryParams.clip_duration
                           : parseFloat(clipDurPlaceholder)}
                    onChange={(e) => setSummaryParams((p) => ({ ...p, clip_duration: e.target.value }))}
                    onFocus={(e) => e.target.select()}
                    disabled={busy}
                    style={{ width: 48, fontSize: 12, padding: '2px 6px', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 4, color: 'var(--text)' }}
                    title="Duração de cada clip individual em segundos"
                  />
                  <button className="ghost" onClick={() => goToCuration(selectedProject, summaryCfg)} disabled={busy} title="Curadoria da seleção do resumo (preview + ajustes)">
                    <Eye size={14} /> Curadoria
                  </button>
                  <button className="ghost" onClick={() => renderSummary(selectedProject, summaryCfg)} disabled={busy}>
                    <Sparkles size={14} /> Resumo da semana
                  </button>
                </div>
              )}
              {pendingCount > 0 && (
                <button className="ghost" onClick={() => analyzeAll(children, selectedProject, summaryCfg)} disabled={busy}>
                  <RefreshCw size={14} />
                  {analyzing
                    ? `Sessão ${analyzeState.sessIdx}/${analyzeState.sessTotal}…`
                    : `Analisar tudo (${pendingCount})${summaryCfg?.enabled ? ' + resumo' : ''}`}
                </button>
              )}
              {readyCount > 0 && (
                <button className="primary lg" onClick={() => renderAll(children, selectedProject)} disabled={busy}>
                  <Play size={14} />
                  {rendering
                    ? `Sessão ${renderState.sessIdx}/${renderState.sessTotal}…`
                    : `Renderizar tudo (${readyCount})`}
                </button>
              )}
            </div>
          </div>

          {analyzing && <ProgressBlock state={analyzeState} mode="analyze" />}
          {rendering && <ProgressBlock state={renderState} mode="render" />}

          {children.length === 0 ? (
            <div className="home-empty" style={{ marginTop: 32 }}>
              <Film size={36} />
              <h3>Nenhuma sessão encontrada</h3>
              <p>As sessões ainda estão sendo analisadas, ou o projeto não foi dividido.</p>
            </div>
          ) : (
            <div className="home-grid">
              {children.map((s) => (
                <SessionChildCard
                  key={s.session_id}
                  session={s}
                  onOpen={() => batchMode ? toggleId(s.session_id) : openEditor(s.session_id, selectedProject)}
                  renderingNow={rendering && renderState.sessName === s.session_id}
                  analyzingNow={analyzing && analyzeState.sessName === s.session_id}
                  analyzeVidDone={analyzing && analyzeState.sessName === s.session_id ? (analyzeState.vidDone ?? 0) : 0}
                  analyzeVidTotal={s.video_count || 1}
                  onDelete={() => setConfirmDelete(s.session_id)}
                  batchMode={batchMode}
                  selected={selectedIds.has(s.session_id)}
                />
              ))}
            </div>
          )}
        </div>
      </>
    )
  }

  // ── Project list view ────────────────────────────────────────────────────
  const topLevel  = sessions.filter((s) => !s.is_child_session && (s.video_count > 0 || s.child_sessions?.length > 0))
  const hasPlan   = topLevel.filter((s) => s.has_plan || s.child_sessions?.length > 0)
  const needsAnalyze = topLevel.filter((s) => !s.has_plan && !s.child_sessions?.length)

  return (
    <>
      <div className="topbar">
        <div className="brand"><span className="dot" /> Editor Corrida</div>
        <div className="sep" />
        <div className="spacer" />
        {status && <div className={`status ${status.level}`}>{status.msg}</div>}
      </div>

      <div className="home">
        <div className="home-hero">
          <div>
            <h1>Projetos</h1>
            <p className="home-sub">{topLevel.length} projeto{topLevel.length === 1 ? '' : 's'} · edição automática de vídeos de treino</p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button className="ghost" onClick={refresh}><RefreshCw size={14} /> Recarregar</button>
            <button className="ghost" onClick={() => setView('library')} title="Biblioteca de clips renderizados">
              <BookOpen size={14} /> Biblioteca
            </button>
            {topLevel.length > 0 && (
              <button className={`ghost${batchMode ? ' active' : ''}`} onClick={toggleBatchMode} title="Seleção em lote">
                <CheckSquare size={14} /> {batchMode ? 'Cancelar' : 'Selecionar'}
              </button>
            )}
            {batchMode && topLevel.length > 0 && (
              <button className="ghost" onClick={() => selectAll(topLevel.map((s) => s.session_id))} style={{ fontSize: 11 }}>Tudo</button>
            )}
            {batchMode && selectedIds.size > 0 && (
              <button className="ghost" style={{ color: 'var(--danger)' }} onClick={() => setConfirmBatchDelete(true)}>
                <Trash2 size={13} /> Apagar ({selectedIds.size})
              </button>
            )}
            <button className="primary lg" onClick={() => setShowDialog(true)}>
              <Plus size={16} /> Novo Projeto
            </button>
          </div>
        </div>

        {topLevel.length === 0 && <EmptyState onCreate={() => setShowDialog(true)} />}

        {hasPlan.length > 0 && (
          <section className="home-section">
            <h2 className="home-section-title">Projetos ativos</h2>
            <div className="home-grid">
              {hasPlan.map((s) => (
                <ProjectCard key={s.session_id} session={s} onClick={() => handleCardClick(s)}
                  onDelete={() => setConfirmDelete(s.session_id)}
                  batchMode={batchMode} selected={selectedIds.has(s.session_id)} />
              ))}
            </div>
          </section>
        )}

        {needsAnalyze.length > 0 && (
          <section className="home-section">
            <h2 className="home-section-title">Aguardando análise</h2>
            <div className="home-grid">
              {needsAnalyze.map((s) => (
                <ProjectCard key={s.session_id} session={s} onClick={() => handleCardClick(s)} disabled
                  onDelete={() => setConfirmDelete(s.session_id)}
                  batchMode={batchMode} selected={selectedIds.has(s.session_id)} />
              ))}
            </div>
          </section>
        )}
      </div>

      {confirmDelete && (
        <div className="confirm-overlay">
          <div className="confirm-box">
            <p>Remover dados do editor para <strong>{confirmDelete}</strong>?</p>
            <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Remove plan.json, manifest, previews e arquivos de saída. Os vídeos originais não são apagados.
            </p>
            <div className="confirm-actions">
              <button className="ghost" onClick={() => setConfirmDelete(null)}>Cancelar</button>
              <button className="danger" onClick={() => deleteProject(confirmDelete)}>
                <Trash2 size={13} /> Remover
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmBatchDelete && (
        <div className="confirm-overlay">
          <div className="confirm-box">
            <p>Remover <strong>{selectedIds.size}</strong> projeto(s)?</p>
            <ul style={{ fontSize: 12, color: 'var(--text-muted)', margin: '8px 0', paddingLeft: 16, maxHeight: 120, overflowY: 'auto' }}>
              {[...selectedIds].map((id) => <li key={id}>{id}</li>)}
            </ul>
            <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>Os vídeos originais não são apagados.</p>
            <div className="confirm-actions">
              <button className="ghost" onClick={() => setConfirmBatchDelete(false)}>Cancelar</button>
              <button className="danger" onClick={deleteBatch}><Trash2 size={13} /> Remover todos</button>
            </div>
          </div>
        </div>
      )}

      {showDialog && <NewProjectDialog onClose={() => setShowDialog(false)} />}
    </>
  )
}

/* ─── Cards ─────────────────────────────────────────────────────────────── */

function EmptyState({ onCreate }) {
  return (
    <div className="home-empty">
      <Film size={48} />
      <h3>Nenhum projeto ainda</h3>
      <p>Crie seu primeiro projeto pra começar a editar vídeos automaticamente</p>
      <button className="primary lg" onClick={onCreate}>
        <Plus size={16} /> Criar projeto
      </button>
    </div>
  )
}

function ProjectCard({ session, onClick, disabled, onDelete, batchMode, selected }) {
  const s = session
  const isContainer = s.child_sessions?.length > 0
  const thumbSrc = isContainer && s.video_count === 0
    ? api.sessionThumb(s.child_sessions[0])
    : api.sessionThumb(s.session_id)

  return (
    <div className={`home-card-wrap${selected ? ' batch-selected' : ''}`}>
      {batchMode && (
        <div className="home-card-check" onClick={(e) => { e.stopPropagation(); onClick() }}>
          {selected ? <CheckSquare size={16} /> : <Square size={16} />}
        </div>
      )}
      <button
        className={`home-card${disabled && !batchMode ? ' disabled' : ''}${selected ? ' selected' : ''}`}
        onClick={onClick}
        disabled={disabled && !batchMode}
      >
        <div className="home-card-thumb">
          <img src={thumbSrc} alt="" onError={(e) => { e.target.style.display = 'none' }} loading="lazy" />
          {batchMode && selected && <div className="home-card-overlay" style={{ background: 'rgba(var(--primary-rgb),0.35)' }}><CheckSquare size={24} /></div>}
          {!disabled && !batchMode && (
            <div className="home-card-overlay">
              {isContainer
                ? <><Calendar size={16} /> Ver sessões</>
                : <><Edit3 size={18} /> Abrir</>}
            </div>
          )}
        </div>
        <div className="home-card-body">
          <div className="home-card-name">{s.session_id}</div>
          <div className="home-card-meta">
            {isContainer
              ? <><Calendar size={11} /> {s.child_sessions.length} sessão{s.child_sessions.length === 1 ? '' : 'ões'}</>
              : <><Film size={11} /> {s.video_count} vídeo{s.video_count === 1 ? '' : 's'}</>}
          </div>
          <div className="home-card-badges">
            {s.has_plan      && <span className="badge ok"><CheckCircle2 size={9} /> plan</span>}
            {s.has_overlay   && <span className="badge ok"><ImageIcon size={9} /> overlay</span>}
            {s.has_output    && <span className="badge ok">render ✓</span>}
            {isContainer     && <span className="badge info"><Calendar size={9} /> semana</span>}
            {!s.has_plan && !isContainer && <span className="badge warn">pendente</span>}
          </div>
        </div>
      </button>
      {!batchMode && <button className="home-card-delete" onClick={(e) => { e.stopPropagation(); onDelete?.() }} title="Apagar projeto">
        <Trash2 size={12} />
      </button>}
    </div>
  )
}

function SessionChildCard({ session, onOpen, renderingNow, analyzingNow, analyzeVidDone, analyzeVidTotal, onDelete, batchMode, selected }) {
  const s = session
  const label = formatSessionLabel(s.session_id)
  // Per-card progress: how many videos of THIS session are done
  // analyzeVidDone is the global running count — we approximate per-card via vidDone mod sessTotal
  const cardPct = analyzeVidTotal > 0
    ? Math.min(100, Math.round((analyzeVidDone / analyzeVidTotal) * 100))
    : 0
  const isIndeterminate = analyzingNow && cardPct === 0
  const isActive = analyzingNow || renderingNow

  return (
    <div className={`home-card-wrap${selected ? ' batch-selected' : ''}`}>
      {batchMode && (
        <div className="home-card-check" onClick={(e) => { e.stopPropagation(); onOpen() }}>
          {selected ? <CheckSquare size={16} /> : <Square size={16} />}
        </div>
      )}
      <button
        className={`home-card${!s.has_plan && !batchMode ? ' disabled' : ''}${renderingNow ? ' rendering-now' : ''}${analyzingNow ? ' analyzing-now' : ''}${selected ? ' selected' : ''}`}
        onClick={onOpen}
        disabled={!s.has_plan && !batchMode}
        style={{ position: 'relative' }}
      >
        <div className="home-card-thumb">
          <img src={api.sessionThumb(s.session_id)} alt="" onError={(e) => { e.target.style.display = 'none' }} loading="lazy" />
          {batchMode && selected && <div className="home-card-overlay" style={{ background: 'rgba(var(--primary-rgb),0.35)' }}><CheckSquare size={24} /></div>}
          {renderingNow  && !batchMode && <div className="home-card-overlay rendering"><Film size={18} /> Renderizando...</div>}
          {analyzingNow  && !batchMode && <div className="home-card-overlay analyzing"><RefreshCw size={18} /> Analisando {cardPct}%</div>}
          {!isActive && s.has_plan && !batchMode && <div className="home-card-overlay"><Edit3 size={18} /> Abrir</div>}
        </div>

        {/* Barra de progresso na base do card */}
        {isActive && (
          <div className="card-progress-track">
            <div
              className={`card-progress-fill${isIndeterminate ? ' indeterminate' : ''}`}
              style={{
                width: isIndeterminate ? '40%' : `${analyzingNow ? cardPct : 100}%`,
                background: analyzingNow ? 'var(--accent)' : 'var(--primary)',
              }}
            />
          </div>
        )}

        <div className="home-card-body">
          <div className="home-card-name">{label}</div>
          <div className="home-card-meta"><Film size={11} /> {s.video_count} vídeo{s.video_count === 1 ? '' : 's'}</div>
          <div className="home-card-badges">
            {s.has_plan    && <span className="badge ok"><CheckCircle2 size={9} /> pronto</span>}
            {s.has_output  && <span className="badge ok">render ✓</span>}
            {renderingNow  && <span className="badge busy">renderizando</span>}
            {analyzingNow  && <span className="badge busy">analisando {cardPct}%</span>}
            {!s.has_plan && !isActive && <span className="badge warn">pendente</span>}
          </div>
        </div>
      </button>
      {!batchMode && <button className="home-card-delete" onClick={(e) => { e.stopPropagation(); onDelete?.() }} title="Apagar sessão">
        <Trash2 size={12} />
      </button>}
    </div>
  )
}

/* ─── Progress block (global bar + ETA) ─────────────────────────────────── */

function fmtEta(sec) {
  if (sec == null || sec < 0) return null
  if (sec < 60)  return `~${sec}s`
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return s > 0 ? `~${m}m ${s}s` : `~${m}m`
}

function ProgressBlock({ state, mode }) {
  const isAnalyze = mode === 'analyze'
  const pct = state.vidTotal > 0
    ? Math.min(100, Math.round((state.vidDone ?? state.sessIdx ?? 0) / (state.vidTotal ?? state.sessTotal ?? 1) * 100))
    : Math.min(100, Math.round((state.sessIdx / state.sessTotal) * 100))
  const eta  = fmtEta(state.etaSec)
  const label = isAnalyze
    ? `${formatSessionLabel(state.sessName || '')}  •  vídeo ${state.vidDone ?? '?'}/${state.vidTotal ?? '?'}${state.currentFile ? `  •  ${state.currentFile}` : ''}`
    : `${formatSessionLabel(state.sessName || '')}  •  sessão ${state.sessIdx}/${state.sessTotal}`
  const color = isAnalyze ? 'var(--accent)' : 'var(--primary)'

  return (
    <div className="progress-block">
      <div className="progress-block-header">
        <span className="progress-block-label">{label}</span>
        <span className="progress-block-right">
          <span className="progress-block-pct">{pct}%</span>
          {eta && <span className="progress-block-eta">{eta}</span>}
        </span>
      </div>
      <div className="progress-block-track">
        <div className="progress-block-fill" style={{ width: `${pct}%`, background: color }} />
      </div>
    </div>
  )
}

/* ─── Helpers ────────────────────────────────────────────────────────────── */

const DAY_MAP = { seg: 'Seg', ter: 'Ter', qua: 'Qua', qui: 'Qui', sex: 'Sex', sab: 'Sáb', dom: 'Dom' }

function formatSessionLabel(id) {
  // "S5_qui_corrida_z2" → "Qui · Corrida Z2"
  const parts = id.split('_')
  if (parts.length >= 3 && DAY_MAP[parts[1]?.toLowerCase()]) {
    const day  = DAY_MAP[parts[1].toLowerCase()]
    const rest = parts.slice(2).map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(' ')
    return `${day} · ${rest}`
  }
  return id
}
