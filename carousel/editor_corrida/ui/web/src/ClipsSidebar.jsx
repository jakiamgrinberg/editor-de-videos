import React from 'react'
import { useStore } from './store.js'
import { api } from './api.js'

export default function ClipsSidebar() {
  const plan = useStore((s) => s.plan)
  const activeIdx = useStore((s) => s.activeVideoIdx)
  const setActive = useStore((s) => s.setActiveVideo)
  const sessionId = useStore((s) => s.activeSessionId)

  if (!plan) return null

  return (
    <>
      <div className="clips-header">
        <span>Clips</span>
        <span>{plan.videos.filter((v) => v.clip?.enabled).length}/{plan.videos.length}</span>
      </div>
      <div className="clip-items">
        {plan.videos.map((v, i) => {
          const c = v.clip
          const disabled = !c?.enabled
          const label = ['', '90CW', '180', '90CCW'][c?.orient_code || 0]
          return (
            <div
              key={v.video_idx}
              className={
                'clip-card' +
                (v.video_idx === activeIdx ? ' active' : '') +
                (disabled ? ' disabled' : '')
              }
              onClick={() => setActive(v.video_idx)}
              draggable
              title="Arraste para a timeline para duplicar"
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'copy'
                e.dataTransfer.setData('drag_type', 'duplicate')
                e.dataTransfer.setData('video_idx', String(v.video_idx))
                e.dataTransfer.types // mark as sidebar drag
              }}
            >
              <div className="thumb">
                <span className="idx">#{i + 1}</span>
                <img
                  src={api.clipThumb(sessionId, v.video_idx, v.clip?.start)}
                  alt=""
                  onError={(e) => { e.target.style.display = 'none' }}
                  loading="lazy"
                />
              </div>
              <div className="info">
                <div className="name">{v.source}</div>
                <div className="sub">
                  {c ? `${c.start.toFixed(1)}s–${c.end.toFixed(1)}s · ${(c.end - c.start).toFixed(1)}s` : 'sem clip'}
                </div>
                {c && (
                  <div className="mini-badges">
                    {label && <span className="mini-badge rot">{label}</span>}
                    {c.inverted && <span className="mini-badge inv">INV</span>}
                    {!c.enabled && <span className="mini-badge off">OFF</span>}
                  </div>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </>
  )
}
