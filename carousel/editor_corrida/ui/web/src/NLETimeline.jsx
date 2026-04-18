import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckSquare, GripVertical, Square, X, ZoomIn, ZoomOut } from 'lucide-react'
import { useStore, globalTimeMap } from './store.js'
import { api } from './api.js'

/**
 * NLE-style single-track timeline.
 *   • clips are blocks proportional to duration * timelineZoom (px/sec)
 *   • drag clip body → reorder via insertion marker
 *   • drag clip edges → trim in/out
 *   • click ruler → seek active clip to that time
 *   • playhead animated via rAF reading videoRef.currentTime (no store thrash)
 */
export default function NLETimeline({ videoRef }) {
  const plan           = useStore((s) => s.plan)
  const activeIdx      = useStore((s) => s.activeVideoIdx)
  const setActive      = useStore((s) => s.setActiveVideo)
  const updateClip     = useStore((s) => s.updateClip)
  const reorderVideos  = useStore((s) => s.reorderVideos)
  const timelineZoom   = useStore((s) => s.timelineZoom)
  const setTimelineZoom = useStore((s) => s.setTimelineZoom)
  const selectedClips   = useStore((s) => s.selectedClips)
  const toggleSelected  = useStore((s) => s.toggleClipSelected)
  const clearSelection  = useStore((s) => s.clearSelection)
  const applyBulkDur      = useStore((s) => s.applyBulkDuration)
  const setTotalDuration  = useStore((s) => s.setTotalDuration)
  const setAllClipsDur    = useStore((s) => s.setAllClipsDuration)

  const playheadRef = useRef(null)
  const scrollRef   = useRef(null)
  const rafRef      = useRef(null)
  const [draggingVidx, setDraggingVidx] = useState(null)
  const [insertHint, setInsertHint]     = useState(null) // {before: vidx|null}
  const [bulkDur, setBulkDur]           = useState('')
  const [targetDur, setTargetDur]       = useState('')
  const [eachDur, setEachDur]           = useState('')

  const segments = useMemo(() => globalTimeMap(plan), [plan])
  const totalDur = segments.reduce((a, s) => a + s.dur, 0)
  const pxPerSec = timelineZoom
  const trackW   = Math.max(200, totalDur * pxPerSec)

  // Playhead animation — rAF reading videoRef.currentTime
  useEffect(() => {
    if (!videoRef?.current) return
    function tick() {
      const el = videoRef.current
      if (el && playheadRef.current) {
        // Find which segment this video+time belongs to in global space.
        // For now, we simply show the local time within the active video's clip.
        const active = segments.find((s) => s.video_idx === activeIdx)
        if (active) {
          const local = Math.max(active.clip.start, Math.min(active.clip.end, el.currentTime))
          const globalT = active.globalStart + (local - active.clip.start)
          playheadRef.current.style.transform = `translateX(${globalT * pxPerSec}px)`
        }
      }
      rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafRef.current)
  }, [segments, activeIdx, pxPerSec, videoRef])

  // ── Ruler click → seek active clip ──
  function onRulerClick(e) {
    const rect = e.currentTarget.getBoundingClientRect()
    const x    = e.clientX - rect.left + (scrollRef.current?.scrollLeft || 0)
    const t    = x / pxPerSec
    // Find which segment this time is in
    const seg = segments.find((s) => t >= s.globalStart && t <= s.globalEnd)
    if (!seg) return
    setActive(seg.video_idx)
    const el = videoRef?.current
    if (el) {
      try { el.currentTime = seg.clip.start + (t - seg.globalStart) } catch {}
    }
  }

  // ── Reorder drag state ──
  function onClipDragStart(e, vidx) {
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('video_idx', String(vidx))
    setDraggingVidx(vidx)
  }
  function onClipDragEnd() {
    setDraggingVidx(null)
    setInsertHint(null)
  }
  function onTrackDragOver(e) {
    if (draggingVidx == null) return
    e.preventDefault()
    const rect = scrollRef.current.getBoundingClientRect()
    const x    = e.clientX - rect.left + scrollRef.current.scrollLeft
    // Find which segment boundary is nearest
    let nearest = null
    let best = Infinity
    for (const s of segments) {
      const ds = Math.abs(x - s.globalStart * pxPerSec)
      if (ds < best) { best = ds; nearest = { before: s.video_idx } }
    }
    // End zone
    const endX = totalDur * pxPerSec
    if (Math.abs(x - endX) < best) nearest = { before: null }
    setInsertHint(nearest)
  }
  function onTrackDrop(e) {
    e.preventDefault()
    if (draggingVidx == null || !insertHint) return
    reorderVideos(draggingVidx, insertHint.before)
    setDraggingVidx(null)
    setInsertHint(null)
  }

  if (!plan) return null

  return (
    <div className="nle-wrap">
      <div className="nle-header">
        <div className="nle-stats">
          {segments.length}/{plan.videos.length} clips
        </div>
        <div className="nle-dur-controls">
          <span className="nle-dur-group">
            <label>Total:</label>
            <input
              type="number" min="0.5" step="0.5"
              className="nle-dur-input"
              value={targetDur !== '' ? targetDur : parseFloat(totalDur.toFixed(1))}
              onChange={(e) => setTargetDur(e.target.value)}
              onFocus={(e) => e.target.select()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  setTotalDuration(targetDur !== '' ? targetDur : totalDur)
                  setTargetDur('')
                }
              }}
              title="Duração total do vídeo — distribui proporcional"
            />
            <span className="nle-dur-unit">s</span>
            {targetDur !== '' && (
              <button className="sm primary nle-dur-apply" onClick={() => { setTotalDuration(targetDur); setTargetDur('') }}>OK</button>
            )}
          </span>
          <span className="nle-dur-sep">|</span>
          <span className="nle-dur-group">
            <label>Cada clip:</label>
            <input
              type="number" min="0.2" step="0.1"
              className="nle-dur-input"
              value={eachDur !== '' ? eachDur : (segments.length ? parseFloat((totalDur / segments.length).toFixed(1)) : 0)}
              onChange={(e) => setEachDur(e.target.value)}
              onFocus={(e) => e.target.select()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  setAllClipsDur(eachDur !== '' ? eachDur : (totalDur / segments.length))
                  setEachDur('')
                }
              }}
              title="Mesma duração pra todos clips — Enter pra aplicar"
            />
            <span className="nle-dur-unit">s</span>
            {eachDur !== '' && (
              <button className="sm primary nle-dur-apply" onClick={() => { setAllClipsDur(eachDur); setEachDur('') }}>OK</button>
            )}
          </span>
        </div>
        {selectedClips.size > 0 ? (
          <div className="nle-bulk-bar">
            <span className="nle-bulk-count">{selectedClips.size} selecionado{selectedClips.size > 1 ? 's' : ''}</span>
            <span className="nle-bulk-sep">|</span>
            <label className="nle-bulk-label">Duração:</label>
            <input
              type="number" min="0.1" step="0.1"
              className="nle-bulk-input"
              value={bulkDur}
              onChange={(e) => setBulkDur(e.target.value)}
              placeholder="seg"
            />
            <span className="nle-bulk-unit">s</span>
            <button className="sm primary" onClick={() => { applyBulkDur(bulkDur); setBulkDur('') }} disabled={!bulkDur}>
              Aplicar
            </button>
            <button className="sm ghost" onClick={clearSelection}>
              <X size={11} /> Cancelar
            </button>
          </div>
        ) : (
          <div className="nle-zoom">
            <button className="ghost icon sm" onClick={() => setTimelineZoom(pxPerSec * 0.7)} title="Zoom -"><ZoomOut size={12} /></button>
            <span className="nle-zoom-val">{Math.round(pxPerSec)}px/s</span>
            <button className="ghost icon sm" onClick={() => setTimelineZoom(pxPerSec * 1.4)} title="Zoom +"><ZoomIn size={12} /></button>
          </div>
        )}
      </div>

      <div className="nle-scroll" ref={scrollRef}
           onDragOver={onTrackDragOver}
           onDrop={onTrackDrop}>
        {/* Ruler */}
        <div className="nle-ruler" style={{ width: trackW }} onClick={onRulerClick}>
          <Ticks totalDur={totalDur} pxPerSec={pxPerSec} />
        </div>

        {/* Track with clip blocks */}
        <div className="nle-track" style={{ width: trackW }}>
          {segments.map((seg) => (
            <ClipBlock
              key={seg.video_idx}
              seg={seg}
              pxPerSec={pxPerSec}
              active={seg.video_idx === activeIdx}
              sessionId={plan.session_id}
              dragging={draggingVidx === seg.video_idx}
              insertBefore={insertHint?.before === seg.video_idx}
              onSelect={() => setActive(seg.video_idx)}
              onTrim={(patch) => updateClip(seg.video_idx, patch)}
              onDragStart={(e) => onClipDragStart(e, seg.video_idx)}
              onDragEnd={onClipDragEnd}
              selected={selectedClips.has(seg.video_idx)}
              onToggleSelect={(e) => { e.stopPropagation(); toggleSelected(seg.video_idx) }}
            />
          ))}
          {/* End-insertion marker */}
          {insertHint?.before === null && (
            <div className="nle-insert" style={{ left: totalDur * pxPerSec - 2 }} />
          )}
          {/* Playhead */}
          <div ref={playheadRef} className="nle-playhead" />
        </div>

        {/* Disabled clips shown dim as pill-blocks at the end (not in main track) */}
        <DisabledPills />
      </div>
    </div>
  )
}

function DisabledPills() {
  const plan       = useStore((s) => s.plan)
  const updateClip = useStore((s) => s.updateClip)
  const setActive  = useStore((s) => s.setActiveVideo)
  const disabled = (plan?.videos || []).filter((v) => v.clip && !v.clip.enabled)
  if (!disabled.length) return null
  return (
    <div className="nle-disabled">
      <span className="nle-disabled-label">Desabilitados:</span>
      {disabled.map((v) => (
        <button
          key={v.video_idx}
          className="nle-disabled-pill"
          onClick={() => { setActive(v.video_idx); updateClip(v.video_idx, { enabled: true }) }}
          title="Clique pra re-habilitar"
        >
          {v.source.replace(/\.MP4$/i, '').slice(-10)}
        </button>
      ))}
    </div>
  )
}

/* ── ClipBlock ─────────────────────────────────────────────────────────── */
function ClipBlock({ seg, pxPerSec, active, sessionId, dragging, insertBefore, onSelect, onTrim, onDragStart, onDragEnd, selected, onToggleSelect }) {
  const { video_idx, globalStart, dur, clip, video } = seg
  const widthPx = dur * pxPerSec
  const leftPx  = globalStart * pxPerSec

  const dragStateRef = useRef(null)

  const onMove = useCallback((ev) => {
    const st = dragStateRef.current
    if (!st) return
    const dt = (ev.clientX - st.clientX) / pxPerSec
    if (st.mode === 'trim-l') {
      const ns = Math.max(0, Math.min(clip.end - 0.2, st.start + dt))
      onTrim({ start: Math.round(ns * 100) / 100 })
    } else if (st.mode === 'trim-r') {
      const ne = Math.max(clip.start + 0.2, Math.min(video.duration || 9999, st.end + dt))
      onTrim({ end: Math.round(ne * 100) / 100 })
    }
  }, [pxPerSec, clip.end, clip.start, video.duration, onTrim])

  const onUp = useCallback(() => {
    dragStateRef.current = null
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
  }, [onMove])

  function beginTrim(ev, mode) {
    ev.stopPropagation()
    ev.preventDefault()
    dragStateRef.current = { clientX: ev.clientX, start: clip.start, end: clip.end, mode }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <>
      {insertBefore && <div className="nle-insert" style={{ left: leftPx - 2 }} />}
      <div
        className={`nle-clip${active ? ' active' : ''}${dragging ? ' dragging' : ''}${selected ? ' selected' : ''}`}
        style={{ left: leftPx, width: widthPx }}
        onClick={(e) => {
          if (e.ctrlKey || e.metaKey) { e.stopPropagation(); onToggleSelect(e) }
          else onSelect()
        }}
        draggable
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
      >
        {/* Trim handles */}
        <div className="nle-trim nle-trim-l" onPointerDown={(e) => beginTrim(e, 'trim-l')} />
        <div className="nle-trim nle-trim-r" onPointerDown={(e) => beginTrim(e, 'trim-r')} />

        {/* Body */}
        <div className="nle-clip-body">
          <button
            className={`nle-select-cb ${selected ? 'on' : ''}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={onToggleSelect}
            title="Selecionar para edição em lote (Ctrl+click)"
          >
            {selected ? <CheckSquare size={11} /> : <Square size={11} />}
          </button>
          <img
            src={api.clipThumb(sessionId, video_idx, clip?.start)}
            alt=""
            className="nle-clip-thumb"
            onError={(e) => { e.target.style.display = 'none' }}
            draggable={false}
          />
          <div className="nle-clip-info">
            <div className="nle-clip-name" title={video.source}>{video.source.replace(/\.MP4$/i, '')}</div>
            <div className="nle-clip-dur">{dur.toFixed(2)}s</div>
          </div>
          <div className="nle-clip-grip"><GripVertical size={10} /></div>
        </div>
      </div>
    </>
  )
}

/* ── Ticks ─────────────────────────────────────────────────────────────── */
function Ticks({ totalDur, pxPerSec }) {
  // Choose tick interval so labels don't overlap (min 60px between labels)
  const minPx = 60
  let step = 1
  while (step * pxPerSec < minPx) step *= 2
  const ticks = []
  for (let t = 0; t <= totalDur + 0.01; t += step) {
    ticks.push(t)
  }
  return (
    <>
      {ticks.map((t) => (
        <div key={t} className="nle-tick" style={{ left: t * pxPerSec }}>
          <span>{formatDur(t)}</span>
        </div>
      ))}
    </>
  )
}

function formatDur(sec) {
  if (sec < 60) return sec.toFixed(sec < 10 ? 1 : 0) + 's'
  const m = Math.floor(sec / 60)
  const s = Math.round(sec % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}
