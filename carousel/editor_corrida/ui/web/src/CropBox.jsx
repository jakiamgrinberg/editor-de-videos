import React, { useRef, useCallback } from 'react'

/**
 * CropBox overlay. Uses the parent's coordinate system (effective post-rotation
 * pixels). Parent applies a uniform scale so dx/dy in screen space need to be
 * divided by `scale` to get effective-pixel deltas.
 *
 * Aspect is locked when resizing via corner/edge handles. Center-drag moves.
 */
const HANDLES = [
  { key: 'nw', cls: 'h-nw', resize: [-1, -1] },
  { key: 'n',  cls: 'h-n',  resize: [ 0, -1] },
  { key: 'ne', cls: 'h-ne', resize: [ 1, -1] },
  { key: 'w',  cls: 'h-w',  resize: [-1,  0] },
  { key: 'e',  cls: 'h-e',  resize: [ 1,  0] },
  { key: 'sw', cls: 'h-sw', resize: [-1,  1] },
  { key: 's',  cls: 'h-s',  resize: [ 0,  1] },
  { key: 'se', cls: 'h-se', resize: [ 1,  1] },
]

export default function CropBox({
  x, y, w, h,
  effW, effH, scale,
  aspect,                 // target w/h
  onChange,               // ({x,y,w,h}) => void
}) {
  const startRef = useRef(null)

  const pointerMove = useCallback((ev) => {
    const st = startRef.current
    if (!st) return
    const dx = (ev.clientX - st.clientX) / scale
    const dy = (ev.clientY - st.clientY) / scale
    let { x, y, w, h } = st.rect

    if (st.mode === 'move') {
      x = clamp(st.rect.x + dx, 0, effW - st.rect.w)
      y = clamp(st.rect.y + dy, 0, effH - st.rect.h)
      onChange({ x: Math.round(x), y: Math.round(y), w: st.rect.w, h: st.rect.h })
      return
    }

    // Resize — preserve aspect = w/h, handle-relative
    const [hx, hy] = st.resize
    // compute desired new width & height, using the dominant axis.
    let nw = st.rect.w + dx * hx
    let nh = st.rect.h + dy * hy
    if (hx === 0) {
      nh = st.rect.h + dy * hy
      nw = nh * aspect
    } else if (hy === 0) {
      nw = st.rect.w + dx * hx
      nh = nw / aspect
    } else {
      // corner — pick larger intent magnitude
      const dW = dx * hx
      const dH = dy * hy
      if (dW / aspect > dH) {
        nw = st.rect.w + dW
        nh = nw / aspect
      } else {
        nh = st.rect.h + dH
        nw = nh * aspect
      }
    }
    // clamp minimum
    const minSide = 40
    nw = Math.max(minSide, nw)
    nh = Math.max(minSide / aspect, nh)

    // anchor stays at the opposite corner/edge
    let nx = st.rect.x
    let ny = st.rect.y
    if (hx < 0) nx = st.rect.x + (st.rect.w - nw)
    if (hy < 0) ny = st.rect.y + (st.rect.h - nh)

    // clamp to bounds while preserving aspect
    if (nx < 0) { nw += nx; nx = 0; nh = nw / aspect; if (hy < 0) ny = st.rect.y + st.rect.h - nh }
    if (ny < 0) { nh += ny; ny = 0; nw = nh * aspect; if (hx < 0) nx = st.rect.x + st.rect.w - nw }
    if (nx + nw > effW) { nw = effW - nx; nh = nw / aspect }
    if (ny + nh > effH) { nh = effH - ny; nw = nh * aspect }

    onChange({
      x: Math.round(nx), y: Math.round(ny),
      w: Math.round(nw), h: Math.round(nh),
    })
  }, [effW, effH, scale, aspect, onChange])

  const pointerUp = useCallback(() => {
    startRef.current = null
    window.removeEventListener('pointermove', pointerMove)
    window.removeEventListener('pointerup', pointerUp)
  }, [pointerMove])

  function beginDrag(ev, mode, resize = null) {
    ev.stopPropagation()
    ev.preventDefault()
    startRef.current = {
      clientX: ev.clientX, clientY: ev.clientY,
      rect: { x, y, w, h }, mode, resize,
    }
    window.addEventListener('pointermove', pointerMove)
    window.addEventListener('pointerup', pointerUp)
  }

  return (
    <div
      className="crop-box"
      style={{ left: x, top: y, width: w, height: h }}
      onPointerDown={(e) => beginDrag(e, 'move')}
    >
      {HANDLES.map((hv) => (
        <div
          key={hv.key}
          className={`handle ${hv.cls}`}
          onPointerDown={(e) => beginDrag(e, 'resize', hv.resize)}
        />
      ))}
      <div className="label-dim">{Math.round(w)}×{Math.round(h)}</div>
    </div>
  )
}

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)) }
