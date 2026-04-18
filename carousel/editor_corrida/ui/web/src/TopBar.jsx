import React from 'react'
import { ArrowLeft, Save, Film, Image as ImageIcon, Link as LinkIcon, Plus } from 'lucide-react'
import { useStore, fitCropLocal } from './store.js'

export default function TopBar({ onSave, onRender, onRenderClip, saving, rendering, autoSaveState, onToggleReference, referenceOpen, onAddVideo, onEditOverlay }) {
  const plan            = useStore((s) => s.plan)
  const closeEditor     = useStore((s) => s.closeEditor)
  const formats         = useStore((s) => s.formats)
  const setOutputFormat = useStore((s) => s.setOutputFormat)
  const setOverlayEnabled = useStore((s) => s.setOverlayEnabled)
  const updateClip      = useStore((s) => s.updateClip)
  const setStatus       = useStore((s) => s.setStatus)
  const status          = useStore((s) => s.status)

  if (!plan) return null

  const fmt       = plan.output_format || 'feed_1x1'
  const overlayOn = !!plan.overlay_enabled
  const fmtInfo   = formats.find((f) => f.key === fmt)
  const hasDays   = plan.videos?.some((v) => v.day)

  /** Client-side format switch: fit cada clip no novo formato sem barras. */
  function switchFormat(newFmt) {
    if (newFmt === fmt) return
    const info = formats.find((f) => f.key === newFmt)
    if (!info) return
    const aspect = info.w / info.h
    setOutputFormat(newFmt)
    plan.videos.forEach((v) => {
      if (!v.clip) return
      const rect = fitCropLocal(v.clip, aspect)
      updateClip(v.video_idx, rect)
    })
    setStatus(`Formato: ${info.label}`, 'ok')
  }

  return (
    <div className="topbar">
      <button className="ghost" onClick={closeEditor}><ArrowLeft size={14} /> Projetos</button>
      <div className="sep" />
      <div className="session-label">
        {plan.session_id}
        <span className="sub">{plan.videos.length} vídeos</span>
        {fmtInfo && <span className="sub">{fmtInfo.w}×{fmtInfo.h}</span>}
      </div>
      <div className="sep" />
      <div className="format-switcher">
        {formats.map((f) => (
          <button
            key={f.key}
            className={fmt === f.key ? 'active' : ''}
            onClick={() => switchFormat(f.key)}
          >
            {f.label}
          </button>
        ))}
      </div>
      <label className={`toggle ${overlayOn ? 'on' : ''}`}>
        <input type="checkbox" checked={overlayOn} onChange={(e) => setOverlayEnabled(e.target.checked)} />
        <ImageIcon size={12} /> Overlay
      </label>
      <div className="spacer" />
      {autoSaveState && <div className="autosave-hint">{autoSaveState}</div>}
      {status && <div className={`status ${status.level}`}>{status.msg}</div>}
      {onAddVideo && (
        <button onClick={onAddVideo} title="Adicionar mais vídeos a este projeto">
          <Plus size={13} /> Vídeo
        </button>
      )}
      {onEditOverlay && (
        <button onClick={onEditOverlay} title="Criar / editar overlay PNG">
          <ImageIcon size={13} /> Editor Overlay
        </button>
      )}
      <button
        className={referenceOpen ? 'primary' : ''}
        onClick={onToggleReference}
        title="Referência de vídeo (clone ritmo/legendas)"
      >
        <LinkIcon size={13} /> Referência
      </button>
      <button onClick={onSave} disabled={saving} title="Salvar agora (Ctrl+S) — auto-save ligado">
        <Save size={13} /> {saving ? 'Salvando...' : 'Salvar'}
      </button>
      {onRenderClip && (
        <button onClick={onRenderClip} disabled={rendering} title="Renderizar só o clip ativo">
          <Film size={13} /> Renderizar vídeo
        </button>
      )}
      <button className="primary" onClick={onRender} disabled={rendering}
        title={hasDays ? 'Renderizar projeto completo (um MP4 por dia)' : 'Renderizar MP4 final'}>
        <Film size={13} /> {rendering ? 'Renderizando...' : hasDays ? 'Render projeto' : 'Renderizar'}
      </button>
    </div>
  )
}
