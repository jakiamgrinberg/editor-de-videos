import React, { useEffect, useState } from 'react'
import { FlipVertical, Crosshair, Power, Maximize2, Crop, RefreshCw } from 'lucide-react'
import { useStore, activeVideo, computeCropLocal, fitCropLocal, zoomCropLocal, effDims } from './store.js'
import { api, waitJob } from './api.js'
import OverlayPicker, { overlayNameFromPath } from './OverlayPicker.jsx'
import { DAYS } from './templates.js'

const ORIENTS = [
  { code: 0, label: '0°' },
  { code: 1, label: '90°↻' },
  { code: 2, label: '180°' },
  { code: 3, label: '90°↺' },
]

function SliderRow({ label, value, min, max, step, onChange, fmt }) {
  const display = fmt ? fmt(value) : String(value)
  return (
    <div className="insp-slider-row">
      <div className="insp-slider-head">
        <label>{label}</label>
        <span className="insp-slider-val">{display}</span>
      </div>
      <input
        type="range" min={min} max={max} step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        style={{ width: '100%' }}
      />
    </div>
  )
}

export default function Inspector() {
  const plan       = useStore((s) => s.plan)
  const activeIdx  = useStore((s) => s.activeVideoIdx)
  const updateClip = useStore((s) => s.updateClip)
  const updateConfig = useStore((s) => s.updateConfig)
  const replaceVideoClip = useStore((s) => s.replaceVideoClip)
  const setStatus  = useStore((s) => s.setStatus)
  const formats    = useStore((s) => s.formats)
  const sessionId  = useStore((s) => s.activeSessionId)
  const cropEditing    = useStore((s) => s.cropEditing)
  const toggleCropEdit = useStore((s) => s.toggleCropEditing)
  const setCropEditing = useStore((s) => s.setCropEditing)
  const setVideoOverlay  = useStore((s) => s.setVideoOverlay)
  const setVideoProfile  = useStore((s) => s.setVideoProfile)
  const setVideoDay      = useStore((s) => s.setVideoDay)
  const setPlan          = useStore((s) => s.setPlan)
  const setPlanOverlay   = useStore((s) => s.setPlanOverlay)
  const setClipDuration  = useStore((s) => s.setClipDuration)

  const [profileOpts, setPOpts] = useState([])
  const [reanalyzing, setReanalyzing] = useState(false)

  useEffect(() => {
    api.listProfiles().then(setPOpts).catch(() => setPOpts([
      { id: 'running', label: 'Corrida' },
      { id: 'strength', label: 'Força' },
    ]))
  }, [])

  const v = activeVideo({ plan, activeVideoIdx: activeIdx })
  if (!plan) return null

  const c   = v?.clip
  const cfg = plan.config
  const fmt = plan.output_format || 'feed_1x1'
  const fmtInfo = formats.find((f) => f.key === fmt) || { w: 1080, h: 1080 }
  const aspect  = fmtInfo.w / fmtInfo.h

  /** Client-side zoom: keeps current crop center, no re-centering on subject. */
  function onZoomChange(val) {
    const zoom = parseFloat(val.toFixed(2))
    updateConfig({ ZOOM_FACTOR: zoom })
    if (!v || !c) return
    const rect = zoomCropLocal(c, aspect, zoom)
    updateClip(v.video_idx, rect)
  }

  /** Backend recompute (re-centers on MediaPipe subject). */
  async function recomputeFromBackend() {
    if (!v) return
    try {
      const newClip = await api.recomputeCrop(sessionId, v.video_idx, cfg.ZOOM_FACTOR)
      replaceVideoClip(v.video_idx, newClip)
      setStatus('Crop recentrado no sujeito', 'ok')
    } catch (e) {
      setStatus('Erro: ' + e.message, 'error')
    }
  }

  function applyFit() {
    if (!v || !c) return
    const rect = fitCropLocal(c, aspect)
    updateClip(v.video_idx, rect)
    setCropEditing(false)   // sai do modo edição pra ver o preview limpo
    setStatus('Fit aplicado', 'ok')
  }

  async function reanalyzeThisVideo() {
    if (!v) return
    setReanalyzing(true)
    setStatus(`Reanalisando ${v.source}...`, 'busy')
    try {
      const { job_id } = await api.reanalyzeVideo(sessionId, v.video_idx, {
        profile: v.profile,
        overlay: v.overlay,
        day:     v.day,
      })
      const job = await waitJob(job_id)
      if (job.status === 'error') throw new Error(job.error)
      // Re-fetch plan to get the merged result.
      const fresh = await api.getPlan(sessionId)
      setPlan(fresh)
      setStatus('Vídeo reanalisado', 'ok')
    } catch (e) {
      setStatus('Erro: ' + e.message, 'error')
    } finally {
      setReanalyzing(false)
    }
  }

  return (
    <>
      {/* ── Clip ── */}
      <div className="insp-section">
        <h5>Clip</h5>
        {c ? (
          <>
            <label className="insp-checkbox">
              <input
                type="checkbox"
                checked={!!c.enabled}
                onChange={(e) => updateClip(v.video_idx, { enabled: e.target.checked })}
              />
              <Power size={12} /> Habilitado no render
            </label>
            <div className="insp-meta" style={{ marginTop: 8 }}>
              <strong>{c.start.toFixed(2)}s → {c.end.toFixed(2)}s</strong>
            </div>
            <div className="insp-dur-row">
              <label>Duração clip:</label>
              <input
                type="number" min="0.2" step="0.1"
                className="insp-dur-input"
                value={parseFloat((c.end - c.start).toFixed(2))}
                onChange={(e) => {
                  const val = parseFloat(e.target.value)
                  if (isFinite(val) && val > 0) setClipDuration(v.video_idx, val)
                }}
              />
              <span className="insp-dur-unit">s</span>
              <span className="insp-dur-max">/ {v.duration?.toFixed(1)}s</span>
            </div>
            <div className="insp-hint">Arraste o scrubber do preview ou digite duração</div>
          </>
        ) : <div className="insp-muted">Sem clip detectado</div>}
      </div>

      {/* ── Overlay global do projeto ── */}
      <div className="insp-section">
        <h5>Overlay do projeto</h5>
        <OverlayPicker
          compact
          value={overlayNameFromPath(plan.overlay)}
          onChange={(name) => setPlanOverlay(name)}
        />
        <div className="insp-hint">
          Aplicado em todos os vídeos do projeto
        </div>
      </div>

      {/* ── Vídeo (perfil/dia individual) ── */}
      {v && (
        <div className="insp-section">
          <h5>Vídeo: <span style={{ fontWeight: 400 }}>{v.source}</span></h5>

          <div className="form-row two" style={{ marginTop: 8 }}>
            <div>
              <label>Perfil</label>
              <select
                value={v.profile || plan.profile || 'running'}
                onChange={(e) => setVideoProfile(v.video_idx, e.target.value)}
              >
                {profileOpts.map((p) => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label>Dia</label>
              <select
                value={v.day || ''}
                onChange={(e) => setVideoDay(v.video_idx, e.target.value || null)}
              >
                <option value="">—</option>
                {DAYS.map((d) => (
                  <option key={d.id} value={d.id}>{d.label}</option>
                ))}
              </select>
            </div>
          </div>

          <button
            className="sm"
            style={{ marginTop: 8, width: '100%' }}
            onClick={reanalyzeThisVideo}
            disabled={reanalyzing}
            title="Roda análise novamente com o perfil escolhido"
          >
            <RefreshCw size={12} /> {reanalyzing ? 'Reanalisando...' : 'Reanalisar este vídeo'}
          </button>
        </div>
      )}

      {/* ── Orientação ── */}
      {c && (
        <div className="insp-section">
          <h5>Orientação</h5>
          <div className="orient-grid">
            {ORIENTS.map((o) => (
              <button
                key={o.code}
                className={c.orient_code === o.code ? 'active' : ''}
                onClick={() => {
                  // Recalcula eff_w/eff_h baseado nas dims físicas do vídeo e no novo orient
                  const swapped = o.code === 1 || o.code === 3
                  const newEffW = swapped ? v.height : v.width
                  const newEffH = swapped ? v.width : v.height
                  const pseudoClip = { ...c, orient_code: o.code, eff_w: newEffW, eff_h: newEffH }
                  const fitRect = fitCropLocal(pseudoClip, aspect)
                  updateClip(v.video_idx, { orient_code: o.code, eff_w: newEffW, eff_h: newEffH, ...fitRect })
                }}
              >
                {o.label}
              </button>
            ))}
          </div>
          <label className="insp-checkbox" style={{ marginTop: 8 }}>
            <input
              type="checkbox"
              checked={!!c.inverted}
              onChange={(e) => updateClip(v.video_idx, { inverted: e.target.checked })}
            />
            <FlipVertical size={12} /> Invertido
          </label>
        </div>
      )}

      {/* ── Enquadramento (Zoom + Fit + Posição) ── */}
      {c && (
        <div className="insp-section">
          <h5>Enquadramento</h5>

          <div className="insp-btn-row">
            <button
              className={cropEditing ? 'primary sm' : 'sm'}
              onClick={toggleCropEdit}
              title="Toggle overlay pra arrastar as bordas do crop (E)"
            >
              <Crop size={12} /> {cropEditing ? 'Concluir' : 'Ajustar'}
            </button>
            <button className="sm" onClick={applyFit} title="Fit máximo com aspect do formato (F)">
              <Maximize2 size={12} /> Fit
            </button>
            <button className="sm ghost" onClick={recomputeFromBackend} title="Recentrar no sujeito (MediaPipe)">
              <Crosshair size={12} />
            </button>
          </div>

          <SliderRow
            label="Zoom"
            value={cfg.ZOOM_FACTOR}
            min={0.3} max={1.0} step={0.01}
            onChange={onZoomChange}
            fmt={(v) => (v * 100).toFixed(0) + '%'}
          />

          <div className="insp-hint">
            Zoom = tamanho do crop vs máximo possível.
            100% = Fit, 75% = quadro mais fechado no sujeito.
          </div>

          {(() => {
            const { effW: edW, effH: edH } = effDims(c)
            const maxX = Math.max(0, edW - c.crop_w)
            const maxY = Math.max(0, edH - c.crop_h)
            return (
              <>
                <SliderRow
                  label="Posição X"
                  value={c.crop_x}
                  min={0} max={maxX} step={1}
                  onChange={(val) => updateClip(v.video_idx, { crop_x: Math.round(val) })}
                  fmt={(v) => v + 'px'}
                />
                <SliderRow
                  label="Posição Y"
                  value={c.crop_y}
                  min={0} max={maxY} step={1}
                  onChange={(val) => updateClip(v.video_idx, { crop_y: Math.round(val) })}
                  fmt={(v) => v + 'px'}
                />
                <div className="insp-meta" style={{ marginTop: 8 }}>
                  Frame efetivo: {edW} × {edH} · Crop: {c.crop_w} × {c.crop_h}
                </div>
              </>
            )
          })()}
        </div>
      )}

      {/* ── Parâmetros de análise ── */}
      <div className="insp-section">
        <h5>Análise <span style={{ color: 'var(--text-dim)', fontWeight: 400, textTransform: 'none' }}>(reanalisar pra aplicar)</span></h5>
        <SliderRow
          label="Clip min"
          value={cfg.CLIP_MIN}
          min={0.5} max={10} step={0.1}
          onChange={(val) => updateConfig({ CLIP_MIN: parseFloat(val.toFixed(1)) })}
          fmt={(v) => v.toFixed(1) + 's'}
        />
        <SliderRow
          label="Clip max"
          value={cfg.CLIP_MAX}
          min={0.5} max={15} step={0.1}
          onChange={(val) => updateConfig({ CLIP_MAX: parseFloat(val.toFixed(1)) })}
          fmt={(v) => v.toFixed(1) + 's'}
        />
        <SliderRow
          label="Edge skip"
          value={cfg.VIDEO_EDGE_SKIP}
          min={0} max={10} step={0.5}
          onChange={(val) => updateConfig({ VIDEO_EDGE_SKIP: val })}
          fmt={(v) => v.toFixed(1) + 's'}
        />
        <SliderRow
          label="FPS saída"
          value={cfg.OUTPUT_FPS}
          min={15} max={60} step={1}
          onChange={(val) => updateConfig({ OUTPUT_FPS: Math.round(val) })}
          fmt={(v) => v + 'fps'}
        />
      </div>

      {/* ── Scores ── */}
      {c && (
        <div className="insp-section">
          <h5>Scores</h5>
          <div className="insp-meta">
            motion {c.motion?.toFixed?.(2)} · pose {c.pose?.toFixed?.(2)} · score {c.score?.toFixed?.(2)}
          </div>
        </div>
      )}
    </>
  )
}
