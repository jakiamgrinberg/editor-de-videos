import React, { useEffect, useRef, useState } from 'react'
import { useStore, activeVideo, fitCropLocal } from './store.js'
import { api, waitJob } from './api.js'
import TopBar from './TopBar.jsx'
import ClipsSidebar from './ClipsSidebar.jsx'
import PreviewCanvas from './PreviewCanvas.jsx'
import NLETimeline from './NLETimeline.jsx'
import Inspector from './Inspector.jsx'
import ReferencePanel from './ReferencePanel.jsx'
import AddVideoDialog from './AddVideoDialog.jsx'
import OverlayEditorModal from './OverlayEditorModal.jsx'
import { overlayNameFromPath } from './OverlayPicker.jsx'
import useKeyboardShortcuts from './useKeyboardShortcuts.js'

const AUTO_SAVE_MS = 1500

export default function Editor() {
  const activeSessionId = useStore((s) => s.activeSessionId)
  const plan            = useStore((s) => s.plan)
  const setPlan         = useStore((s) => s.setPlan)
  const setStatus       = useStore((s) => s.setStatus)
  const activeIdx       = useStore((s) => s.activeVideoIdx)
  const setActiveVideo  = useStore((s) => s.setActiveVideo)
  const updateClip      = useStore((s) => s.updateClip)
  const setCropEditing    = useStore((s) => s.setCropEditing)
  const toggleCropEditing = useStore((s) => s.toggleCropEditing)
  const formats           = useStore((s) => s.formats)
  const removeVideo       = useStore((s) => s.removeVideo)
  const setPlanOverlay    = useStore((s) => s.setPlanOverlay)

  const [saving, setSaving]             = useState(false)
  const [rendering, setRendering]       = useState(false)
  const [renderProgress, setRenderProg] = useState(null)
  const [autoSaveState, setAutoSaveState] = useState(null)
  const [showReference, setShowRef]          = useState(false)
  const [showAddVideo, setShowAddVideo]      = useState(false)
  const [showOverlayEditor, setShowOverlayEditor] = useState(false)

  const videoRef       = useRef(null)
  const autoSaveRef    = useRef(null)
  const lastSavedRef   = useRef(null)
  const pendingPlanRef = useRef(null)   // last unsaved plan snapshot
  const pendingSidRef  = useRef(null)   // session id for pending plan

  // Load plan on session change
  useEffect(() => {
    if (!activeSessionId) return
    api.getPlan(activeSessionId)
      .then((p) => {
        // Auto-enable overlay if session has overlay configured
        const plan = p.overlay ? { ...p, overlay_enabled: true } : p
        setPlan(plan)
        lastSavedRef.current = JSON.stringify(plan)
      })
      .catch((e) => setStatus(`Erro ao carregar plano: ${e.message}`, 'error'))
  }, [activeSessionId])

  // Flush pending save on unmount (catches editor close before 1.5s debounce fires)
  useEffect(() => {
    return () => {
      clearTimeout(autoSaveRef.current)
      if (pendingPlanRef.current && pendingSidRef.current) {
        api.putPlan(pendingSidRef.current, pendingPlanRef.current).catch(() => {})
      }
    }
  }, [])

  // Auto-save: 1.5s after last edit, save to backend
  useEffect(() => {
    if (!plan || !activeSessionId) return
    const snapshot = JSON.stringify(plan)
    if (snapshot === lastSavedRef.current) return
    setAutoSaveState('editando…')
    // Track latest unsaved state so unmount can flush it
    pendingPlanRef.current = plan
    pendingSidRef.current  = activeSessionId
    clearTimeout(autoSaveRef.current)
    autoSaveRef.current = setTimeout(async () => {
      try {
        await api.putPlan(activeSessionId, plan)
        lastSavedRef.current   = snapshot
        pendingPlanRef.current = null
        setAutoSaveState('✓ salvo')
        setTimeout(() => setAutoSaveState(null), 1400)
      } catch (e) {
        setAutoSaveState('⚠ erro ao salvar')
      }
    }, AUTO_SAVE_MS)
    return () => clearTimeout(autoSaveRef.current)
  }, [plan, activeSessionId])

  async function savePlan() {
    if (!plan) return
    setSaving(true)
    try {
      await api.putPlan(activeSessionId, plan)
      lastSavedRef.current = JSON.stringify(plan)
      setStatus('Plano salvo', 'ok')
    } catch (e) {
      setStatus(`Erro salvando: ${e.message}`, 'error')
      throw e
    } finally {
      setSaving(false)
    }
  }

  /**
   * Renderiza o projeto completo.
   * Passa render_all=true → backend agrupa por dia e produz um MP4 por dia.
   * Se o backend não suportar render_all, renderiza tudo concatenado normalmente.
   */
  async function render() {
    if (!plan) return
    try { await savePlan() } catch { return }
    setRendering(true)

    // Detecta se é template semanal (videos com day atribuído)
    const hasDays = plan.videos.some((v) => v.day)
    const opts = hasDays ? { render_all: true } : {}
    setStatus(hasDays ? 'Renderizando projeto (todos os dias)...' : 'Renderizando...', 'busy')

    try {
      const { job_id } = await api.render(activeSessionId, opts)
      const job = await waitJob(job_id, (j) => setRenderProg(j))
      if (job.status === 'error') throw new Error(job.error)

      // Resultado pode ser um único arquivo ou um objeto com múltiplos arquivos
      const result = job.result
      if (result?.outputs && Array.isArray(result.outputs)) {
        setStatus(`${result.outputs.length} vídeos renderizados`, 'ok')
      } else {
        setStatus(`Render concluído: ${result?.output || ''}`, 'ok')
      }
    } catch (e) {
      setStatus(`Erro no render: ${e.message}`, 'error')
    } finally {
      setRendering(false)
      setTimeout(() => setRenderProg(null), 3000)
    }
  }

  async function renderClip() {
    if (!plan) return
    try { await savePlan() } catch { return }
    setRendering(true)
    setStatus('Renderizando sessão...', 'busy')
    try {
      const { job_id } = await api.render(activeSessionId, {})
      const job = await waitJob(job_id, (j) => setRenderProg(j))
      if (job.status === 'error') throw new Error(job.error)
      setStatus(`Renderizado: ${job.result?.output || ''}`, 'ok')
    } catch (e) {
      setStatus(`Erro: ${e.message}`, 'error')
    } finally {
      setRendering(false)
      setTimeout(() => setRenderProg(null), 3000)
    }
  }

  function applyFitToActive() {
    if (!plan) return
    const v = plan.videos.find((x) => x.video_idx === activeIdx)
    if (!v?.clip) return
    const fmt = plan.output_format || 'feed_1x1'
    const info = formats.find((f) => f.key === fmt)
    if (!info) return
    const rect = fitCropLocal(v.clip, info.w / info.h)
    updateClip(v.video_idx, rect)
    setStatus('Fit aplicado', 'ok')
  }

  useKeyboardShortcuts({
    videoRef,
    plan,
    activeVideoIdx: activeIdx,
    setActiveVideo,
    updateClip,
    setCropEditing,
    toggleCropEditing,
    applyFit: applyFitToActive,
    onSave: savePlan,
    removeVideo,
  })

  if (!plan) {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
        Carregando plano…
      </div>
    )
  }

  return (
    <>
      <TopBar
        onSave={savePlan}
        onRender={render}
        onRenderClip={renderClip}
        saving={saving}
        rendering={rendering}
        autoSaveState={autoSaveState}
        onToggleReference={() => setShowRef((s) => !s)}
        referenceOpen={showReference}
        onAddVideo={() => setShowAddVideo(true)}
        onEditOverlay={() => setShowOverlayEditor(true)}
      />
      <div className="editor">
        <div className="editor-clips"><ClipsSidebar /></div>
        <div className="editor-preview"><PreviewCanvas ref={videoRef} /></div>
        <div className="editor-inspector">
          {showReference ? (
            <ReferencePanel onClose={() => setShowRef(false)} />
          ) : (
            <Inspector />
          )}
        </div>
        <div className="editor-timeline"><NLETimeline videoRef={videoRef} /></div>
      </div>
      {rendering && (
        <div className="toast-render">
          <h5>Renderizando MP4 final…</h5>
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            {renderProgress?.status || 'processando'}
          </div>
          <div className="progress-bar" style={{ marginTop: 8 }}>
            <div className="fill" style={{ width: '100%', animation: 'pulse 1s linear infinite' }} />
          </div>
        </div>
      )}
      {showAddVideo && <AddVideoDialog onClose={() => setShowAddVideo(false)} />}
      {showOverlayEditor && (
        <OverlayEditorModal
          onClose={() => setShowOverlayEditor(false)}
          initialOverlayName={overlayNameFromPath(plan?.overlay)}
          onExport={(name) => {
            setPlanOverlay(name)
            setShowOverlayEditor(false)
            setStatus(`Overlay aplicado: ${name}`, 'ok')
          }}
        />
      )}
    </>
  )
}
