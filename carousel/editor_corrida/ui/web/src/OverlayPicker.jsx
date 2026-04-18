import React, { useEffect, useRef, useState } from 'react'
import { Image as ImageIcon, Upload, X } from 'lucide-react'
import { api } from './api.js'

/**
 * Reusable dropdown for picking an overlay PNG.
 * - `value` = name (e.g. 'S2_ter_corrida_regenerativo.png') or null
 * - `onChange(name | null)`
 *
 * Lists all overlays from `/api/overlays` and supports inline upload.
 * Shows tiny thumbnail of selected overlay.
 */
export default function OverlayPicker({ value, onChange, compact = false, allowNone = true }) {
  const [overlays, setOverlays] = useState([])
  const [busy, setBusy]         = useState(false)
  const fileRef = useRef(null)

  useEffect(() => { refresh() }, [])

  async function refresh() {
    try {
      const list = await api.listOverlays()
      // Server returns either [{name, url, label}] (new) or [name] (old).
      const norm = list.map((o) => typeof o === 'string'
        ? { name: o, url: api.overlayUrlByName(o), label: o.replace(/\.png$/i, '') }
        : o
      )
      setOverlays(norm)
    } catch {}
  }

  async function onPick(e) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    setBusy(true)
    try {
      const r = await api.uploadOverlay(f)
      await refresh()
      onChange(r.name)
    } catch (err) {
      alert('Falha no upload: ' + err.message)
    } finally { setBusy(false) }
  }

  const selected = overlays.find((o) => o.name === value)

  return (
    <div className={`overlay-picker ${compact ? 'compact' : ''}`}>
      <div className="overlay-picker-row">
        <select
          value={value || ''}
          onChange={(e) => {
            const v = e.target.value
            if (v === '__upload__') {
              fileRef.current?.click()
              return
            }
            onChange(v || null)
          }}
        >
          {allowNone && <option value="">— sem overlay —</option>}
          {overlays.map((o) => (
            <option key={o.name} value={o.name}>{o.label}</option>
          ))}
          <option value="__upload__">+ Upload PNG novo…</option>
        </select>
        {value && (
          <button
            type="button"
            className="icon ghost"
            title="Remover overlay"
            onClick={() => onChange(null)}
          ><X size={12} /></button>
        )}
      </div>
      {selected && !compact && (
        <div className="overlay-picker-preview">
          <img src={selected.url} alt={selected.label} />
        </div>
      )}
      {busy && <div className="overlay-picker-busy">Enviando PNG…</div>}
      <input
        ref={fileRef}
        type="file"
        accept="image/png"
        onChange={onPick}
        style={{ display: 'none' }}
      />
    </div>
  )
}

/** Helper to find overlay name from a path stored in plan.json. */
export function overlayNameFromPath(p) {
  if (!p) return null
  return p.split(/[\\/]/).pop()
}
