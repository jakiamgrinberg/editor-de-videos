import React, { useRef, useCallback, useState } from 'react'
import { GripHorizontal } from 'lucide-react'
import { useStore } from './store.js'
import { api } from './api.js'

export default function Timeline() {
  const plan           = useStore((s) => s.plan)
  const activeIdx      = useStore((s) => s.activeVideoIdx)
  const setActive      = useStore((s) => s.setActiveVideo)
  const updateClip     = useStore((s) => s.updateClip)
  const reorderVideos  = useStore((s) => s.reorderVideos)
  const duplicateVideo = useStore((s) => s.duplicateVideo)

  // dropHint: { vidx, side: 'before'|'after' }
  const [draggingVidx, setDraggingVidx] = useState(null)
  const [dropHint,     setDropHint]     = useState(null)

  if (!plan) return null

  function calcSide(e) {
    const rect = e.currentTarget.getBoundingClientRect()
    return (e.clientX - rect.left) < rect.width / 2 ? 'before' : 'after'
  }

  function onCardDragOver(e, vidx) {
    e.preventDefault()
    e.dataTransfer.dropEffect = e.dataTransfer.types.includes('Files') ? 'none' : 'move'
    setDropHint({ vidx, side: calcSide(e) })
  }

  function onCardDrop(e, vidx) {
    e.preventDefault()
    const type = e.dataTransfer.getData('drag_type')
    const from = parseInt(e.dataTransfer.getData('video_idx'))
    if (isNaN(from)) { setDropHint(null); return }

    const side = calcSide(e)
    const videos = plan.videos
    const targetPos = videos.findIndex((v) => v.video_idx === vidx)
    // insertBefore: if 'before' → this card; if 'after' → next card (or null = end)
    const insertBeforeVidx = side === 'before'
      ? vidx
      : (targetPos + 1 < videos.length ? videos[targetPos + 1].video_idx : null)

    if (type === 'reorder') {
      reorderVideos(from, insertBeforeVidx)
    } else if (type === 'duplicate') {
      duplicateVideo(from, insertBeforeVidx)
    }
    setDropHint(null)
    setDraggingVidx(null)
  }

  // Drop zone at the very end (after all cards)
  function onEndZoneDragOver(e) {
    e.preventDefault()
    setDropHint({ vidx: '__end__', side: 'before' })
  }
  function onEndZoneDrop(e) {
    e.preventDefault()
    const type = e.dataTransfer.getData('drag_type')
    const from = parseInt(e.dataTransfer.getData('video_idx'))
    if (isNaN(from)) { setDropHint(null); return }
    if (type === 'reorder')   reorderVideos(from, null)
    if (type === 'duplicate') duplicateVideo(from, null)
    setDropHint(null)
    setDraggingVidx(null)
  }

  function onWrapDragLeave(e) {
    // only clear when leaving the whole wrap, not just moving between children
    if (!e.currentTarget.contains(e.relatedTarget)) setDropHint(null)
  }

  return (
    <div className="tl-wrap" onDragLeave={onWrapDragLeave}>
      <div className="tl-header">
        <span>Timeline · {plan.videos.length} vídeos</span>
        <span>arraste grip pra reordenar · arraste da sidebar pra duplicar</span>
      </div>

      <div className="tl-cards">
        {plan.videos.map((v, i) => (
          <Card
            key={v.video_idx}
            sessionId={plan.session_id}
            video={v}
            index={i}
            active={v.video_idx === activeIdx}
            dragging={draggingVidx === v.video_idx}
            dropSide={dropHint?.vidx === v.video_idx ? dropHint.side : null}
            onSelect={() => setActive(v.video_idx)}
            onChange={(patch) => updateClip(v.video_idx, patch)}
            onDragStart={() => setDraggingVidx(v.video_idx)}
            onDragEnd={() => { setDraggingVidx(null); setDropHint(null) }}
            onDragOver={(e) => onCardDragOver(e, v.video_idx)}
            onDrop={(e) => onCardDrop(e, v.video_idx)}
          />
        ))}

        {/* End drop zone */}
        <div
          className={`tl-end-zone${dropHint?.vidx === '__end__' ? ' active' : ''}`}
          onDragOver={onEndZoneDragOver}
          onDrop={onEndZoneDrop}
        />
      </div>
    </div>
  )
}

/* ── Card ───────────────────────────────────────────────────────────────── */
function Card({ sessionId, video, index, active, dragging, dropSide,
                onSelect, onChange, onDragStart, onDragEnd, onDragOver, onDrop }) {
  const trackRef   = useRef(null)
  const clipDragRef = useRef(null)
  const c   = video.clip
  const dur = video.duration || 1

  const onPointerMove = useCallback((ev) => {
    const st = clipDragRef.current
    if (!st || !trackRef.current) return
    const width = trackRef.current.getBoundingClientRect().width
    const dt = ((ev.clientX - st.clientX) / width) * dur
    let s = st.start, e = st.end
    if      (st.mode === 'move') { const l = e - s; s = clamp(s + dt, 0, dur - l); e = s + l }
    else if (st.mode === 'l')    { s = clamp(s + dt, 0, e - 0.5) }
    else if (st.mode === 'r')    { e = clamp(e + dt, s + 0.5, dur) }
    onChange({ start: r2(s), end: r2(e), duration: r2(e - s) })
  }, [dur, onChange])

  const onPointerUp = useCallback(() => {
    clipDragRef.current = null
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', onPointerUp)
  }, [onPointerMove])

  function beginClipDrag(ev, mode) {
    ev.stopPropagation(); ev.preventDefault()
    if (!c) return
    clipDragRef.current = { clientX: ev.clientX, start: c.start, end: c.end, mode }
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
  }

  function handleDragStart(e) {
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('drag_type', 'reorder')
    e.dataTransfer.setData('video_idx', String(video.video_idx))
    onDragStart()
  }

  const leftPct  = c ? (c.start / dur) * 100 : 0
  const widthPct = c ? ((c.end - c.start) / dur) * 100 : 0

  let borderStyle = '1px solid var(--border)'
  if (dropSide === 'before') borderStyle = '1px solid var(--border); border-left: 3px solid var(--accent)'
  if (dropSide === 'after')  borderStyle = '1px solid var(--border); border-right: 3px solid var(--accent)'

  return (
    <div
      className={[
        'tl-card',
        active   ? 'active'   : '',
        c && !c.enabled ? 'disabled' : '',
        dragging ? 'dragging' : '',
        dropSide ? `drop-${dropSide}` : '',
      ].filter(Boolean).join(' ')}
      onClick={onSelect}
      draggable
      onDragStart={handleDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
        <div className="tl-grip" title="Arraste para reordenar">
          <GripHorizontal size={12} />
        </div>
        <div className="tl-card-thumb" style={{ flex: 1 }}>
          <img
            src={api.clipThumb(sessionId, video.video_idx)}
            alt=""
            onError={(e) => { e.target.style.display = 'none' }}
          />
          <span className="tl-card-idx">#{index + 1}</span>
        </div>
      </div>

      <div className="tl-card-info">
        <div className="tl-card-name" title={video.source}>
          {video.source.replace(/\.MP4$/i, '').slice(-18)}
        </div>
        {c ? (
          <>
            <div className="tl-card-time">
              {c.start.toFixed(1)}–{c.end.toFixed(1)}s
              <span className="tl-card-dur"> ({(c.end - c.start).toFixed(1)}s)</span>
            </div>
            <div className="tl-mini-track" ref={trackRef}>
              <div
                className="tl-mini-clip"
                style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                onPointerDown={(e) => beginClipDrag(e, 'move')}
              >
                <div className="tl-mini-hl" onPointerDown={(e) => beginClipDrag(e, 'l')} />
                <div className="tl-mini-hr" onPointerDown={(e) => beginClipDrag(e, 'r')} />
              </div>
            </div>
          </>
        ) : (
          <div style={{ fontSize: 10, color: 'var(--text-dim)' }}>sem clip</div>
        )}
      </div>
    </div>
  )
}

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)) }
function r2(v) { return Math.round(v * 100) / 100 }
