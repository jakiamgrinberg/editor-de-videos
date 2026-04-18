import React, { useEffect, useRef, useState, useMemo, useCallback, forwardRef } from 'react'
import { Play, Pause, Film, Crop, Maximize2 } from 'lucide-react'
import { useStore, activeVideo, fitCropLocal } from './store.js'
import { api } from './api.js'
import CropBox from './CropBox.jsx'

const MAX_STAGE = 720
const STAGE_PAD = 24

/**
 * Unified preview — default shows the CROPPED result (what final output looks like).
 * Toggle `cropEditing` to expand to full frame with dim mask + CropBox handles.
 *
 * Rendering model:
 *   • "effective frame" = dispEffW × dispEffH (post-rotation logical dims)
 *   • innerScale       = px-on-screen per px-in-effective-frame
 *   • The inner <div> is sized dispEffW × dispEffH, scaled by innerScale, and
 *     positioned with translate(-crop_x * innerScale, -crop_y * innerScale) in
 *     crop mode so the crop region aligns to (0,0) of the stage.
 *   • Video element is srcW × srcH inside the effective-frame div, rotated
 *     around center with translate(-50%,-50%) so the rotated footprint fills
 *     the effective-frame box.
 */
const PreviewCanvas = forwardRef(function PreviewCanvas(_props, videoRefExternal) {
  const plan       = useStore((s) => s.plan)
  const sessionId  = useStore((s) => s.activeSessionId)
  const activeIdx  = useStore((s) => s.activeVideoIdx)
  const setActive  = useStore((s) => s.setActiveVideo)
  const updateClip = useStore((s) => s.updateClip)
  const setStatus  = useStore((s) => s.setStatus)
  const formats    = useStore((s) => s.formats)
  const cropEditing    = useStore((s) => s.cropEditing)
  const toggleCropEdit = useStore((s) => s.toggleCropEditing)

  const v              = activeVideo({ plan, activeVideoIdx: activeIdx })
  const innerVideoRef  = useRef(null)
  const videoRef       = videoRefExternal || innerVideoRef
  // Buffer alternativo para pré-carregar o próximo clip
  const bufferRef      = useRef(null)
  const wrapRef        = useRef(null)
  const rafRef         = useRef(null)

  const [playing, setPlaying]     = useState(false)
  const [currentTime, setTime]    = useState(0)
  const [stageSize, setStageSize] = useState(600)
  const [ffmpegUrl, setFfmpegUrl] = useState(null)
  const [showFfmpeg, setShowFfmpeg] = useState(false)

  // Espelha `playing` sem closure stale — usado no seek effect
  const playingRef = useRef(false)
  useEffect(() => { playingRef.current = playing }, [playing])

  // Ref pra avançar pro próximo clip ao final — sem closure stale
  const advanceRef = useRef(null)

  // Pré-carrega o próximo clip no buffer oculto
  const preloadNext = useCallback(() => {
    if (!plan || !bufferRef.current) return
    const videos = plan.videos
    const pos = videos.findIndex((x) => x.video_idx === activeIdx)
    for (let i = pos + 1; i < videos.length; i++) {
      const nv = videos[i]
      if (nv.clip && nv.clip.enabled !== false) {
        const nextSrc = api.videoUrl(sessionId, nv.source)
        if (bufferRef.current.src !== nextSrc) {
          bufferRef.current.src = nextSrc
          bufferRef.current.preload = 'auto'
          bufferRef.current.load()
        }
        return
      }
    }
  }, [plan, activeIdx, sessionId])

  // Mantém advanceRef sempre atualizado sem closure stale no rAF
  useEffect(() => {
    advanceRef.current = () => {
      if (!plan) return
      const videos = plan.videos
      const pos = videos.findIndex((x) => x.video_idx === activeIdx)
      for (let i = pos + 1; i < videos.length; i++) {
        const nv = videos[i]
        if (nv.clip && nv.clip.enabled !== false) {
          setActive(nv.video_idx)
          return
        }
      }
      // Fim da playlist — pausa
      videoRef.current?.pause()
    }
  }, [plan, activeIdx, setActive])

  // Responsive stage sizing
  useEffect(() => {
    if (!wrapRef.current) return
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        const r = e.contentRect
        const s = Math.min(MAX_STAGE, Math.max(300, Math.min(r.width, r.height) - STAGE_PAD))
        setStageSize(s)
      }
    })
    ro.observe(wrapRef.current)
    return () => ro.disconnect()
  }, [])

  // Ao trocar clip: atualiza src, busca clip.start, retoma play se estava tocando
  useEffect(() => {
    const el = videoRef.current
    const c  = v?.clip
    if (!el || !c) return
    const shouldPlay = playingRef.current
    const newSrc = api.videoUrl(sessionId, v.source)

    const doSeekAndPlay = () => {
      try { el.currentTime = c.start } catch {}
      if (shouldPlay) el.play().catch(() => {})
      // Pré-carrega o próximo após iniciar o atual
      preloadNext()
    }

    const elSrcNormalized = el.src ? new URL(el.src).pathname + new URL(el.src).search : ''
    const newSrcNormalized = new URL(newSrc, window.location.href).pathname + new URL(newSrc, window.location.href).search

    if (elSrcNormalized !== newSrcNormalized) {
      // Verifica se o buffer já pré-carregou esse src
      const bufEl = bufferRef.current
      if (bufEl && bufEl.src) {
        const bufSrcNorm = new URL(bufEl.src).pathname + new URL(bufEl.src).search
        if (bufSrcNorm === newSrcNormalized && bufEl.readyState >= 1) {
          // Swap: copia src já carregado diretamente
          el.src = newSrc
          el.load()
          el.addEventListener('loadedmetadata', doSeekAndPlay, { once: true })
        } else {
          el.src = newSrc
          el.load()
          el.addEventListener('loadedmetadata', doSeekAndPlay, { once: true })
        }
      } else {
        el.src = newSrc
        el.load()
        el.addEventListener('loadedmetadata', doSeekAndPlay, { once: true })
      }
    } else if (el.readyState < 1) {
      el.addEventListener('loadedmetadata', doSeekAndPlay, { once: true })
    } else {
      doSeekAndPlay()
    }
  }, [v?.video_idx])

  // rAF — scrubber + clip bound enforcement + pré-carrega próximo quando próximo do fim
  useEffect(() => {
    const el = videoRef.current
    if (!el) return
    let preloaded = false
    function tick() {
      const t = el.currentTime
      setTime(t)
      const c = v?.clip
      if (c && !el.paused) {
        if (t >= c.end) {
          preloaded = false
          advanceRef.current?.()
        } else if (t < c.start) {
          el.currentTime = c.start
        } else if (!preloaded && c.end - t < 2) {
          // Pré-carrega próximo 2s antes do fim
          preloaded = true
          preloadNext()
        }
      }
      rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafRef.current)
  }, [v?.video_idx, v?.clip?.start, v?.clip?.end, preloadNext])

  if (!plan) return null
  if (!v)       return <div className="preview-wrap" ref={wrapRef}><div className="pv-empty">Selecione um clip</div></div>
  if (!v.clip)  return <div className="preview-wrap" ref={wrapRef}><div className="pv-empty">Nenhum clip detectado nesse vídeo</div></div>

  const c       = v.clip
  const dur     = v.duration || 1
  const fmt     = plan.output_format || 'feed_1x1'
  const fmtInfo = formats.find((f) => f.key === fmt) || { aspect: 1, w: 1080, h: 1080 }
  const aspect  = fmtInfo.w / fmtInfo.h

  // Orientation
  const rotDeg = { 0: 0, 1: 90, 2: 180, 3: -90 }[c.orient_code] ?? 0
  const srcW = v.width, srcH = v.height
  const isSwapped = rotDeg === 90 || rotDeg === -90
  const dispEffW  = isSwapped ? srcH : srcW
  const dispEffH  = isSwapped ? srcW : srcH
  const flip      = c.inverted ? ' scale(-1,-1)' : ''

  // Stage size — target aspect differs between modes
  const stageAspect = cropEditing ? (dispEffW / dispEffH) : (c.crop_w / c.crop_h)
  const stageW = stageAspect >= 1 ? stageSize : stageSize * stageAspect
  const stageH = stageAspect >= 1 ? stageSize / stageAspect : stageSize

  // Scale from effective px → on-screen px
  const innerScale = cropEditing
    ? Math.min(stageW / dispEffW, stageH / dispEffH)
    : stageW / c.crop_w

  // Translate so crop region sits at (0,0) in CROP mode; no offset in EDIT mode
  const tx = cropEditing ? 0 : -c.crop_x * innerScale
  const ty = cropEditing ? 0 : -c.crop_y * innerScale

  function setCrop(rect) {
    updateClip(v.video_idx, { crop_x: rect.x, crop_y: rect.y, crop_w: rect.w, crop_h: rect.h })
  }

  function togglePlay() {
    const el = videoRef.current
    if (!el) return
    if (el.paused) { el.play().catch(() => {}); setPlaying(true) }
    else           { el.pause(); setPlaying(false) }
  }
  function doSeek(t) {
    const el = videoRef.current
    if (el) { try { el.currentTime = t } catch {} }
  }
  function applyFit() {
    const rect = fitCropLocal(c, aspect)
    updateClip(v.video_idx, rect)
    if (cropEditing) toggleCropEdit()   // sai do modo edição pra ver preview limpo
    setStatus('Fit aplicado ao formato', 'ok')
  }
  async function genFfmpegPreview() {
    setStatus('Gerando preview ffmpeg...', 'busy')
    try {
      const r = await api.preview(sessionId, v.video_idx)
      setFfmpegUrl(`${api.previewUrl(sessionId, v.video_idx)}?t=${r.mtime}`)
      setShowFfmpeg(true)
      setStatus('Preview ffmpeg pronto', 'ok')
    } catch (e) {
      setStatus('Preview falhou: ' + e.message, 'error')
    }
  }

  // Per-video overlay > global session overlay
  const overlayPath = v.overlay || plan.overlay
  const overlayUrl = useMemo(() => {
    if (!plan.overlay_enabled || !overlayPath) return null
    const base = api.overlayUrlFromPath(overlayPath)
    return plan.overlay_bust ? `${base}?v=${plan.overlay_bust}` : base
  }, [plan.overlay_enabled, overlayPath, plan.overlay_bust])

  return (
    <>
      {/* Buffer oculto para pré-carregar próximo clip */}
      <video ref={bufferRef} style={{ display: 'none' }} preload="auto" />
      <div className="preview-wrap" ref={wrapRef}>
        <div
          className={`preview-stage ${cropEditing ? 'editing' : ''}`}
          style={{ width: stageW, height: stageH }}
        >
          {/* Effective-frame layer (dispEffW x dispEffH), scaled & translated */}
          <div style={{
            position: 'absolute',
            left: 0, top: 0,
            width:  dispEffW,
            height: dispEffH,
            transformOrigin: '0 0',
            transform: `translate(${tx}px, ${ty}px) scale(${innerScale})`,
            overflow: 'visible',
          }}>
            {/*
              O <video> é srcW×srcH (dimensões físicas do arquivo).
              Para orient 1/3 (90°/270°), srcW e srcH são trocados em relação ao
              espaço efetivo. Centramos em (dispEffW/2, dispEffH/2) e rotacionamos
              em torno desse ponto para que o vídeo rotacionado preencha exatamente
              dispEffW×dispEffH sem clipar.
            */}
            <video
              ref={videoRef}
              src={api.videoUrl(sessionId, v.source)}
              playsInline preload="metadata"
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              style={{
                position: 'absolute',
                width:  srcW + 'px',
                height: srcH + 'px',
                top:  dispEffH / 2 + 'px',
                left: dispEffW / 2 + 'px',
                transformOrigin: 'center center',
                transform: `translate(-50%, -50%) rotate(${rotDeg}deg)${flip}`,
              }}
            />
          </div>

          {/* Overlay PNG over the cropped output */}
          {!cropEditing && overlayUrl && (
            <img
              src={overlayUrl}
              alt=""
              className="preview-overlay-png"
              onError={(e) => { e.target.style.display = 'none' }}
            />
          )}

          {/* Dim mask + CropBox in edit mode */}
          {cropEditing && (
            <>
              <CropDimMask
                rect={{
                  x: c.crop_x * innerScale,
                  y: c.crop_y * innerScale,
                  w: c.crop_w * innerScale,
                  h: c.crop_h * innerScale,
                }}
                stageW={stageW}
                stageH={stageH}
              />
              <div style={{
                position: 'absolute',
                left: 0, top: 0,
                width:  dispEffW,
                height: dispEffH,
                transformOrigin: '0 0',
                transform: `scale(${innerScale})`,
              }}>
                <CropBox
                  x={c.crop_x} y={c.crop_y} w={c.crop_w} h={c.crop_h}
                  effW={dispEffW} effH={dispEffH}
                  scale={innerScale}
                  aspect={aspect}
                  onChange={setCrop}
                />
              </div>
            </>
          )}

          {/* ffmpeg modal preview */}
          {showFfmpeg && ffmpegUrl && (
            <div className="ffmpeg-preview-overlay" onClick={() => setShowFfmpeg(false)}>
              <video src={ffmpegUrl} autoPlay controls loop style={{ maxWidth: '100%', maxHeight: '100%' }} />
              <button className="ffmpeg-close" onClick={(e) => { e.stopPropagation(); setShowFfmpeg(false) }}>×</button>
            </div>
          )}

          {/* Scrubber */}
          <Scrubber
            dur={dur} start={c.start} end={c.end} now={currentTime}
            stageW={stageW}
            onSeek={doSeek}
            onChangeStart={(t) => updateClip(v.video_idx, { start: Math.min(t, c.end - 0.1) })}
            onChangeEnd={(t)   => updateClip(v.video_idx, { end:   Math.max(t, c.start + 0.1) })}
          />
        </div>
      </div>

      <div className="preview-toolbar">
        <button className="icon" onClick={togglePlay} title="Play/Pause (espaço)">
          {playing ? <Pause size={14} /> : <Play size={14} />}
        </button>
        <div className="pv-time">
          {currentTime.toFixed(2)}s / {dur.toFixed(2)}s
        </div>
        <div className="pv-crop-info">
          <span className="pv-crop-dim">{c.crop_w}×{c.crop_h}</span>
          <span className="pv-crop-arrow">→</span>
          <span className="pv-crop-out">{fmtInfo.w}×{fmtInfo.h}</span>
        </div>
        <div className="spacer" />
        <button
          className={`sm ${cropEditing ? 'primary' : ''}`}
          onClick={toggleCropEdit}
          title="Ajustar crop (E)"
        >
          <Crop size={12} /> {cropEditing ? 'Concluir' : 'Ajustar crop'}
        </button>
        <button className="sm" onClick={applyFit} title="Fit ao formato (F)">
          <Maximize2 size={12} /> Fit
        </button>
        <button className="sm ghost" onClick={genFfmpegPreview} title="Preview ffmpeg real">
          <Film size={12} /> FFmpeg
        </button>
      </div>
    </>
  )
})

export default PreviewCanvas

/* ─ Dim mask: 4 rects around the crop region, everything outside is darkened ─ */
function CropDimMask({ rect, stageW, stageH }) {
  const { x, y, w, h } = rect
  const bg = 'rgba(0,0,0,.6)'
  return (
    <>
      <div className="crop-dim" style={{ left: 0, top: 0, width: stageW, height: y, background: bg }} />
      <div className="crop-dim" style={{ left: 0, top: y + h, width: stageW, height: Math.max(0, stageH - y - h), background: bg }} />
      <div className="crop-dim" style={{ left: 0, top: y, width: x, height: h, background: bg }} />
      <div className="crop-dim" style={{ left: x + w, top: y, width: Math.max(0, stageW - x - w), height: h, background: bg }} />
    </>
  )
}

/* ─ Scrubber ─ */
function Scrubber({ dur, start, end, now, stageW, onSeek, onChangeStart, onChangeEnd }) {
  const trackRef = useRef(null)
  const dragRef  = useRef(null)
  const H = 28, HANDLE = 8

  const toX   = (t) => (t / dur) * stageW
  const fromX = (x) => Math.max(0, Math.min(dur, (x / stageW) * dur))

  function onPointerDown(ev, what) {
    ev.stopPropagation(); ev.preventDefault()
    dragRef.current = what
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }
  function onMove(ev) {
    if (!trackRef.current || !dragRef.current) return
    const rect = trackRef.current.getBoundingClientRect()
    const t    = fromX(ev.clientX - rect.left)
    if      (dragRef.current === 'start') { onChangeStart(t); onSeek(t) }
    else if (dragRef.current === 'end')   { onChangeEnd(t);   onSeek(t) }
    else                                   { onSeek(t) }
  }
  function onUp() {
    dragRef.current = null
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
  }

  const sx = toX(start), ex = toX(end), nx = toX(now)
  return (
    <div
      ref={trackRef}
      className="pv-scrub"
      style={{ width: stageW, height: H }}
      onPointerDown={(e) => onPointerDown(e, 'seek')}
    >
      <div className="pv-scrub-track" />
      <div className="pv-scrub-range" style={{ left: sx, width: ex - sx }} />
      <div className="pv-scrub-handle" style={{ left: sx - HANDLE }}
           onPointerDown={(e) => onPointerDown(e, 'start')}><span>◀</span></div>
      <div className="pv-scrub-handle" style={{ left: ex - HANDLE }}
           onPointerDown={(e) => onPointerDown(e, 'end')}><span>▶</span></div>
      <div className="pv-scrub-now" style={{ left: nx - 1 }} />
      <div className="pv-scrub-label" style={{ left: Math.min(sx + 2, stageW - 36) }}>{start.toFixed(1)}s</div>
      <div className="pv-scrub-label" style={{ left: Math.min(ex + 2, stageW - 36) }}>{end.toFixed(1)}s</div>
    </div>
  )
}
