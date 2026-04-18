import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft, Save, Sparkles, Eye, EyeOff, X, Pin, PinOff, RefreshCw,
  ChevronDown, ChevronRight, Film, Info, Scissors,
} from 'lucide-react'
import {
  DndContext, closestCenter, PointerSensor, useSensor, useSensors,
} from '@dnd-kit/core'
import {
  SortableContext, useSortable, arrayMove, verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useStore } from './store.js'
import { api, waitJob } from './api.js'

/**
 * Summary curation view — visualizes which clips the pipeline picked for the
 * weekly summary, why they scored high, and lets the user tweak:
 *   • duration params + weights (motion/pose) → instant re-rank
 *   • exclude / pin / reorder clips
 *   • preview each clip as video or thumbnail
 */
export default function SummaryCuration() {
  const projectId     = useStore((s) => s.activeProjectId)
  const closeSummary  = useStore((s) => s.closeSummary)
  const openEditor    = useStore((s) => s.openEditor)
  const setStatus     = useStore((s) => s.setStatus)

  const [preview, setPreview]     = useState(null)   // server response
  const [loading, setLoading]     = useState(true)
  const [errMsg,  setErrMsg]      = useState(null)
  const [saving,  setSaving]      = useState(false)
  const [rendering, setRendering] = useState(false)
  const [building, setBuilding]   = useState(false)

  // Editable params / curation (local; debounced-flushed to server on preview refetch)
  const [clipDur,    setClipDur]    = useState(1.2)
  const [totalDur,   setTotalDur]   = useState(15)
  const [overlay,    setOverlay]    = useState(null)
  const [wMotion,    setWMotion]    = useState(0.6)
  const [wPose,      setWPose]      = useState(0.4)
  const [exclusions, setExclusions] = useState([])      // [{session_id,video_idx,start,end}]
  const [pins,       setPins]       = useState([])
  const [manualOrder,setManualOrder]= useState(null)    // array of keys, or null

  const [showRejected, setShowRejected] = useState(false)
  const [showCriteria, setShowCriteria] = useState(true)
  const [activeKey, setActiveKey] = useState(null)     // card focus → right panel
  const [playVideo, setPlayVideo] = useState(false)    // true = video player, false = still thumb

  const debounceRef = useRef(null)
  const firstLoadRef = useRef(true)

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }))

  // Re-fetch preview from server with the current curation state
  const refetch = useCallback(async (opts = {}) => {
    if (!projectId) return
    setLoading(true)
    setErrMsg(null)
    try {
      const body = {
        summary_cfg: {
          enabled: true,
          clip_duration: Number(clipDur),
          total_duration: Number(totalDur),
          overlay: overlay || undefined,
        },
        weights: { motion: Number(wMotion), pose: Number(wPose) },
        exclusions,
        pins,
        manual_order: manualOrder || [],
        ...opts,
      }
      const r = await api.summaryPreview(projectId, body)
      setPreview(r)
      // On first load, adopt server-echoed config as the truth
      if (firstLoadRef.current && r.effective_cfg) {
        firstLoadRef.current = false
        const ec = r.effective_cfg
        if (ec.clip_duration  != null) setClipDur(ec.clip_duration)
        if (ec.total_duration != null) setTotalDur(ec.total_duration)
        if (ec.overlay)               setOverlay(ec.overlay)
        if (ec.weights) {
          if (ec.weights.motion != null) setWMotion(ec.weights.motion)
          if (ec.weights.pose   != null) setWPose(ec.weights.pose)
        } else if (r.params) {
          setWMotion(r.params.score_w_motion)
          setWPose(r.params.score_w_pose)
        }
        if (Array.isArray(ec.exclusions)) setExclusions(ec.exclusions)
        if (Array.isArray(ec.pins))       setPins(ec.pins)
        if (Array.isArray(ec.manual_order) && ec.manual_order.length > 0)
          setManualOrder(ec.manual_order)
      }
    } catch (e) {
      setErrMsg(e.message || String(e))
      setPreview(null)
    } finally {
      setLoading(false)
    }
  }, [projectId, clipDur, totalDur, overlay, wMotion, wPose,
      exclusions, pins, manualOrder])

  // Initial load
  useEffect(() => { refetch() }, [projectId]) // eslint-disable-line

  // Debounced re-fetch on any curation change
  useEffect(() => {
    if (firstLoadRef.current) return
    clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => refetch(), 300)
    return () => clearTimeout(debounceRef.current)
  }, [clipDur, totalDur, overlay, wMotion, wPose, exclusions, pins])

  // Local-only reordering — no refetch needed
  const onDragEnd = useCallback((event) => {
    const { active, over } = event
    if (!over || active.id === over.id) return
    if (!preview?.selected) return
    const ids = preview.selected.map((c) => c.key)
    const fromIdx = ids.indexOf(active.id)
    const toIdx   = ids.indexOf(over.id)
    if (fromIdx < 0 || toIdx < 0) return
    const newOrder = arrayMove(ids, fromIdx, toIdx)
    setManualOrder(newOrder)
    // Apply optimistically
    setPreview((p) => {
      if (!p) return p
      const reordered = newOrder.map((k) => p.selected.find((c) => c.key === k)).filter(Boolean)
      return { ...p, selected: reordered }
    })
  }, [preview])

  const addExclusion = (cand) => {
    setExclusions((xs) => [...xs, pickKeyFields(cand)])
    setPins((ps) => ps.filter((p) => !sameCand(p, cand)))  // also unpin if was pinned
    setManualOrder(null)
  }
  const removeExclusion = (cand) => {
    setExclusions((xs) => xs.filter((x) => !sameCand(x, cand)))
  }
  const togglePin = (cand) => {
    const isPinned = pins.some((p) => sameCand(p, cand))
    if (isPinned) {
      setPins((ps) => ps.filter((p) => !sameCand(p, cand)))
    } else {
      setPins((ps) => [...ps, pickKeyFields(cand)])
      setExclusions((xs) => xs.filter((x) => !sameCand(x, cand)))
    }
    setManualOrder(null)
  }
  const resetWeights = () => {
    if (preview?.params) {
      // Use the backend-reported baseline = plan.config values (not overridden)
      // but we don't know the raw plan values; fall back to profile defaults.
      const profile = preview.params.profile
      if (profile === 'strength') { setWMotion(0.4); setWPose(0.6) }
      else                         { setWMotion(0.6); setWPose(0.4) }
    }
  }
  const resetCuration = () => {
    setExclusions([])
    setPins([])
    setManualOrder(null)
  }

  const saveCuration = async () => {
    if (!projectId) return
    setSaving(true)
    try {
      await api.saveSummaryCuration(projectId, {
        clip_duration: Number(clipDur),
        total_duration: Number(totalDur),
        overlay: overlay || undefined,
        weights: { motion: Number(wMotion), pose: Number(wPose) },
        exclusions,
        pins,
        manual_order: manualOrder || [],
      })
      setStatus('Curadoria salva', 'ok')
    } catch (e) {
      setStatus('Erro ao salvar curadoria: ' + e.message, 'error')
    } finally {
      setSaving(false)
    }
  }

  const buildEditableSession = async () => {
    if (!projectId) return
    // Make sure the curation state is persisted so the new session reflects it
    await saveCuration()
    setBuilding(true)
    setStatus('Criando sessão editável do resumo...', 'busy')
    try {
      const r = await api.buildSummarySession(projectId, {
        summary_cfg: {
          enabled: true,
          clip_duration: Number(clipDur),
          total_duration: Number(totalDur),
          overlay: overlay || undefined,
        },
        weights: { motion: Number(wMotion), pose: Number(wPose) },
        exclusions,
        pins,
        manual_order: manualOrder || [],
      })
      if (!r?.session_id) throw new Error('sem session_id no retorno')
      setStatus(`Sessão "${r.session_id}" criada com ${r.n_clips} clips`, 'ok')
      // Jump straight into the editor for the new session
      openEditor(r.session_id, projectId)
    } catch (e) {
      setStatus('Erro ao criar sessão: ' + e.message, 'error')
    } finally {
      setBuilding(false)
    }
  }

  const renderFinal = async () => {
    if (!projectId) return
    // Save curation first so the render honors it
    await saveCuration()
    setRendering(true)
    setStatus('Renderizando resumo...', 'busy')
    try {
      const { job_id } = await api.renderSummary(projectId, {
        enabled: true,
        clip_duration: Number(clipDur),
        total_duration: Number(totalDur),
        overlay: overlay || undefined,
        weights: { motion: Number(wMotion), pose: Number(wPose) },
        exclusions,
        pins,
        manual_order: manualOrder || [],
      })
      const job = await waitJob(job_id)
      if (job.status === 'error') throw new Error(job.error || 'render falhou')
      setStatus('Resumo renderizado', 'ok')
    } catch (e) {
      setStatus('Erro ao renderizar: ' + e.message, 'error')
    } finally {
      setRendering(false)
    }
  }

  const params = preview?.params
  const stats  = preview?.stats || {}
  const active = useMemo(() => {
    if (!activeKey || !preview) return null
    return preview.selected?.find((c) => c.key === activeKey)
        || preview.rejected?.find((c) => c.key === activeKey)
        || null
  }, [activeKey, preview])

  if (!projectId) {
    return <div className="sum-view"><div className="sum-empty">Nenhum projeto selecionado</div></div>
  }

  return (
    <div className="sum-view">
      {/* ── Top bar ──────────────────────────────────────────────────── */}
      <div className="sum-topbar">
        <button className="ghost" onClick={closeSummary}>
          <ArrowLeft size={14} /> Voltar
        </button>
        <div className="sum-title">
          <Sparkles size={14} /> Curadoria do resumo · <span className="sum-dim">{projectId}</span>
        </div>
        <div className="sum-spacer" />
        <div className="sum-statline">
          {stats.n_selected ?? 0}/{params?.n_target ?? 0} clips · {(params?.total_duration || 0)}s
        </div>
        <button className="sm" onClick={() => refetch()} disabled={loading}>
          <RefreshCw size={12} /> Recalcular
        </button>
        <button className="sm" onClick={saveCuration} disabled={saving || loading}>
          <Save size={12} /> {saving ? 'Salvando...' : 'Salvar'}
        </button>
        <button className="sm primary" onClick={buildEditableSession}
                disabled={building || loading}
                title="Cria uma nova sessão editável com esses clips — ajuste crop, orient, duração individualmente">
          <Scissors size={12} /> {building ? 'Criando...' : 'Criar sessão editável'}
        </button>
        <button className="sm" onClick={renderFinal} disabled={rendering || loading}
                title="Renderiza direto o summary.mp4 (sem sessão intermediária)">
          <Film size={12} /> {rendering ? 'Renderizando...' : 'Renderizar direto'}
        </button>
      </div>

      {errMsg && (
        <div className="sum-error">
          Erro ao gerar preview: {errMsg}
        </div>
      )}

      {/* ── 3-column body ────────────────────────────────────────────── */}
      <div className="sum-body">
        {/* Left sidebar: params + weights + criteria */}
        <aside className="sum-sidebar left">
          <div className="sum-section">
            <h5>Parâmetros</h5>
            <div className="sum-field">
              <label>Duração total</label>
              <input type="number" min="1" step="0.5" value={totalDur}
                     onChange={(e) => setTotalDur(parseFloat(e.target.value) || 0)} />
              <span className="sum-unit">s</span>
            </div>
            <div className="sum-field">
              <label>Cada clip</label>
              <input type="number" min="0.3" step="0.1" value={clipDur}
                     onChange={(e) => setClipDur(parseFloat(e.target.value) || 0)} />
              <span className="sum-unit">s</span>
            </div>
            <div className="sum-hint">
              Alvo: <strong>{params?.n_target ?? '—'}</strong> clips
            </div>
          </div>

          <div className="sum-section">
            <div className="sum-section-head">
              <h5>Pesos</h5>
              <button className="sm ghost" onClick={resetWeights} title="Reset para o default do perfil">
                <RefreshCw size={10} /> Reset
              </button>
            </div>
            <div className="sum-slider">
              <div className="sum-slider-head">
                <label>Motion</label>
                <span>{wMotion.toFixed(2)}</span>
              </div>
              <input type="range" min="0" max="1" step="0.01" value={wMotion}
                     onChange={(e) => setWMotion(parseFloat(e.target.value))} />
            </div>
            <div className="sum-slider">
              <div className="sum-slider-head">
                <label>Pose</label>
                <span>{wPose.toFixed(2)}</span>
              </div>
              <input type="range" min="0" max="1" step="0.01" value={wPose}
                     onChange={(e) => setWPose(parseFloat(e.target.value))} />
            </div>
            <div className="sum-hint">
              Score = {wMotion.toFixed(2)}·motion + {wPose.toFixed(2)}·pose
            </div>
          </div>

          <div className="sum-section">
            <button className="sum-section-toggle"
                    onClick={() => setShowCriteria((s) => !s)}>
              {showCriteria ? <ChevronDown size={12}/> : <ChevronRight size={12}/>}
              <Info size={12} /> Critérios
            </button>
            {showCriteria && params && (
              <ul className="sum-crit-list">
                <li>Perfil: <strong>{params.profile || '—'}</strong></li>
                <li>Score = {params.score_w_motion}·motion + {params.score_w_pose}·pose</li>
                <li>Clips editados: ×{params.edited_boost} boost</li>
                <li>Candidatos avaliados: {stats.n_candidates ?? 0}</li>
                <li>Vídeos habilitados: {stats.n_enabled_videos ?? 0}</li>
                <li>Exclusões: {stats.n_excluded ?? 0} · Pinados: {stats.n_pinned ?? 0}</li>
              </ul>
            )}
          </div>

          <div className="sum-section">
            <button className="sm ghost" onClick={resetCuration} style={{ width: '100%' }}>
              <RefreshCw size={12} /> Limpar curadoria
            </button>
          </div>
        </aside>

        {/* Main grid: selected + rejected */}
        <section className="sum-main">
          {loading && !preview ? (
            <div className="sum-empty">Calculando seleção...</div>
          ) : preview ? (
            <>
              <div className="sum-grid-head">
                <h4>Selecionados <span className="sum-count">{preview.selected?.length || 0}</span></h4>
                <div className="sum-hint-row">Arraste para reordenar · × exclui · 📌 fixa</div>
              </div>
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
                <SortableContext items={(preview.selected || []).map((c) => c.key)}
                                 strategy={verticalListSortingStrategy}>
                  <div className="sum-cards">
                    {(preview.selected || []).map((c, i) => (
                      <SortableClipCard
                        key={c.key}
                        cand={c}
                        index={i + 1}
                        active={activeKey === c.key}
                        onClick={() => { setActiveKey(c.key); setPlayVideo(false) }}
                        onExclude={() => addExclusion(c)}
                        onPin={() => togglePin(c)}
                        isPinned={c.pinned}
                        status="selected"
                      />
                    ))}
                  </div>
                </SortableContext>
              </DndContext>

              <div className="sum-grid-head" style={{ marginTop: 16 }}>
                <button className="sum-section-toggle"
                        onClick={() => setShowRejected((s) => !s)}>
                  {showRejected ? <ChevronDown size={12}/> : <ChevronRight size={12}/>}
                  <h4 style={{ display: 'inline' }}>Rejeitados</h4>
                  <span className="sum-count">{preview.rejected?.length || 0}</span>
                </button>
              </div>
              {showRejected && (
                <div className="sum-cards">
                  {(preview.rejected || []).map((c) => (
                    <ClipCard
                      key={c.key}
                      cand={c}
                      active={activeKey === c.key}
                      onClick={() => { setActiveKey(c.key); setPlayVideo(false) }}
                      onPin={() => togglePin(c)}
                      onRestore={c.excluded_reason === 'user_excluded'
                        ? () => removeExclusion(c) : null}
                      status={c.excluded_reason === 'user_excluded' ? 'excluded' : 'rejected'}
                    />
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="sum-empty">Sem dados</div>
          )}
        </section>

        {/* Right panel: preview */}
        <aside className="sum-sidebar right">
          <div className="sum-section">
            <h5>Preview</h5>
            {active ? (
              <>
                <div className="sum-preview-media">
                  {playVideo ? (
                    <video
                      src={api.summaryClipPreviewUrl(active.session_id, active.video_idx,
                                                      active.start, active.end)}
                      autoPlay loop muted playsInline
                      style={{ width: '100%', borderRadius: 4, background: '#000' }}
                    />
                  ) : (
                    <img
                      src={api.summaryThumbUrl(active.session_id, active.video_idx, active.start)}
                      alt=""
                      style={{ width: '100%', borderRadius: 4, background: '#000' }}
                      onError={(e) => { e.target.style.opacity = 0.2 }}
                    />
                  )}
                </div>
                <button className="sm" style={{ width: '100%', marginTop: 6 }}
                        onClick={() => setPlayVideo((p) => !p)}>
                  {playVideo ? 'Ver thumbnail' : 'Tocar vídeo'}
                </button>
                <div className="sum-preview-meta">
                  <div><strong>{active.session_id}</strong> / v{active.video_idx}</div>
                  <div className="sum-dim">{active.source}</div>
                  <div>{active.start.toFixed(2)}s → {active.end.toFixed(2)}s ({(active.end - active.start).toFixed(2)}s)</div>
                  <div className="sum-score-row">
                    <ScoreBar label="motion" value={active.motion} />
                    <ScoreBar label="pose" value={active.pose} />
                  </div>
                  <div className="sum-score-final">
                    Score final: <strong>{active.score?.toFixed?.(3) || active.score}</strong>
                    {active.edited_boosted && <span className="sum-badge boost">+50% editado</span>}
                    {active.pinned && <span className="sum-badge pin">📌 pinado</span>}
                  </div>
                </div>
              </>
            ) : (
              <div className="sum-hint">Clique num card para ver o preview</div>
            )}
          </div>
        </aside>
      </div>
    </div>
  )
}

/* ── Sortable card (for selected, supports drag) ─────────────────────── */
function SortableClipCard(props) {
  const {attributes, listeners, setNodeRef, transform, transition, isDragging} =
    useSortable({ id: props.cand.key })
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
  }
  return (
    <div ref={setNodeRef} style={style} {...attributes}>
      <ClipCard {...props} dragHandleListeners={listeners} draggable />
    </div>
  )
}

/* ── Clip card ────────────────────────────────────────────────────────── */
function ClipCard({ cand, index, active, onClick, onExclude, onPin, onRestore,
                    isPinned, status, draggable, dragHandleListeners }) {
  const thumb = api.summaryThumbUrl(cand.session_id, cand.video_idx, cand.start)
  const statusClass = status === 'selected' ? 'selected'
                     : status === 'excluded' ? 'excluded'
                     : 'rejected'
  return (
    <div className={`sum-card ${statusClass} ${active ? 'active' : ''}`}
         onClick={onClick}>
      {draggable && (
        <div className="sum-card-grab" {...(dragHandleListeners || {})}
             title="Arrastar para reordenar">⋮⋮</div>
      )}
      <div className="sum-card-thumb">
        <img src={thumb} alt=""
             onError={(e) => { e.target.style.opacity = 0.15 }} />
        {index && <span className="sum-card-idx">{index}</span>}
      </div>
      <div className="sum-card-meta">
        <div className="sum-card-title">
          <strong>{cand.session_id}</strong> / v{cand.video_idx}
        </div>
        <div className="sum-card-time">
          {cand.start.toFixed(2)}–{cand.end.toFixed(2)}s
        </div>
        <div className="sum-card-scores">
          <span className="sum-kv"><i>motion</i> {cand.motion.toFixed(2)}</span>
          <span className="sum-kv"><i>pose</i> {cand.pose.toFixed(2)}</span>
          <span className="sum-kv final">score <strong>{cand.score.toFixed(2)}</strong></span>
        </div>
        <div className="sum-card-badges">
          {cand.edited_boosted && <span className="sum-badge boost">×1.5</span>}
          {cand.pinned         && <span className="sum-badge pin">📌</span>}
          {status === 'excluded' && <span className="sum-badge excl">excluído</span>}
        </div>
      </div>
      <div className="sum-card-actions" onClick={(e) => e.stopPropagation()}>
        {onExclude && (
          <button className="icon" title="Excluir do resumo" onClick={onExclude}>
            <X size={12} />
          </button>
        )}
        {onPin && (
          <button className={`icon ${isPinned ? 'active' : ''}`}
                  title={isPinned ? 'Desfixar' : 'Fixar neste resumo'}
                  onClick={onPin}>
            {isPinned ? <PinOff size={12} /> : <Pin size={12} />}
          </button>
        )}
        {onRestore && (
          <button className="icon" title="Restaurar" onClick={onRestore}>
            <Eye size={12} />
          </button>
        )}
      </div>
    </div>
  )
}

/* ── Tiny score bar ───────────────────────────────────────────────────── */
function ScoreBar({ label, value }) {
  const pct = Math.max(0, Math.min(1, value || 0)) * 100
  return (
    <div className="sum-scorebar">
      <div className="sum-scorebar-label">{label}</div>
      <div className="sum-scorebar-track">
        <div className="sum-scorebar-fill" style={{ width: pct + '%' }} />
      </div>
      <div className="sum-scorebar-val">{(value || 0).toFixed(2)}</div>
    </div>
  )
}

/* ── Helpers ──────────────────────────────────────────────────────────── */
function pickKeyFields(c) {
  return {
    session_id: c.session_id,
    video_idx:  c.video_idx,
    start:      c.start,
    end:        c.end,
  }
}
function sameCand(a, b) {
  const EPS = 0.05
  return a.session_id === b.session_id
      && Number(a.video_idx) === Number(b.video_idx)
      && Math.abs(Number(a.start) - Number(b.start)) < EPS
      && Math.abs(Number(a.end)   - Number(b.end))   < EPS
}
