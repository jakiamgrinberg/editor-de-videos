import React, { useRef, useState } from 'react'
import { Plus, X, Video, Sparkles } from 'lucide-react'
import { DAYS } from './templates.js'
import OverlayPicker from './OverlayPicker.jsx'

/**
 * Weekly calendar UI — modelo de sessões:
 *   Cada dia tem N sessões (padrão 1).
 *   Cada sessão tem: tipo (corrida/força), overlay, e lista de vídeos.
 *   O + do dia adiciona nova sessão. Dentro da sessão, + adiciona mais vídeos.
 *
 * State shape (retornado via `onChange`):
 *   {
 *     summary: { enabled, clip_duration, total_duration, overlay },
 *     days:    { seg: [{id, type, overlay, files:[File]}], ... },
 *   }
 */
export default function WeeklyCalendarStep({ value, onChange }) {
  const v = normalize(value)

  function setDay(dayId, sessions) {
    onChange({ ...v, days: { ...v.days, [dayId]: sessions } })
  }
  function setSummary(patch) {
    onChange({ ...v, summary: { ...v.summary, ...patch } })
  }

  return (
    <div className="weekly-cal">
      <div className="weekly-cal-row">
        <SummarySlot summary={v.summary} onChange={setSummary} />
        {DAYS.map((d) => (
          <DayColumn
            key={d.id}
            day={d}
            sessions={v.days[d.id] || []}
            setSessions={(s) => setDay(d.id, s)}
          />
        ))}
      </div>
      <div className="weekly-cal-hint">
        Cada sessão = tipo de treino + overlay compartilhado. Adicione quantos vídeos quiser por sessão.
      </div>
    </div>
  )
}

function DayColumn({ day, sessions, setSessions }) {
  const dropRef = useRef(null)
  const [drag, setDrag] = useState(false)

  function addSession() {
    setSessions([...sessions, makeSession(day.id)])
  }
  function updateSession(id, patch) {
    setSessions(sessions.map((s) => s.id === id ? { ...s, ...patch } : s))
  }
  function removeSession(id) {
    setSessions(sessions.filter((s) => s.id !== id))
  }
  function onDrop(e) {
    e.preventDefault(); setDrag(false)
    const files = Array.from(e.dataTransfer.files).filter(
      (f) => f.type.startsWith('video/') || /\.(mp4|mov|m4v)$/i.test(f.name)
    )
    if (!files.length) return
    if (sessions.length > 0) {
      const last = sessions[sessions.length - 1]
      updateSession(last.id, { files: [...(last.files || []), ...files] })
    } else {
      setSessions([{ ...makeSession(), files }])
    }
  }

  return (
    <div
      ref={dropRef}
      className={`day-col ${drag ? 'dragging' : ''}`}
      onDragOver={(e) => { e.preventDefault(); setDrag(true) }}
      onDragLeave={() => setDrag(false)}
      onDrop={onDrop}
    >
      <div className="day-col-head">{day.label}</div>
      {sessions.map((s) => (
        <SessionCard
          key={s.id}
          session={s}
          dayId={day.id}
          onChange={(patch) => updateSession(s.id, patch)}
          onRemove={() => removeSession(s.id)}
        />
      ))}
      <button type="button" className="day-col-add" onClick={addSession}>
        <Plus size={12} /> Sessão
      </button>
    </div>
  )
}

function SessionCard({ session, dayId, onChange, onRemove }) {
  const fileRef = useRef(null)
  const files = session.files || []

  function addFiles(newFiles) {
    onChange({ files: [...files, ...newFiles] })
  }
  function removeFile(idx) {
    const next = [...files]
    next.splice(idx, 1)
    onChange({ files: next })
  }

  return (
    <div className="session-card">
      <button type="button" className="slot-x" onClick={onRemove} title="Remover sessão">
        <X size={10} />
      </button>

      {/* Tipo: Corrida / Força */}
      <div className="session-type-row">
        <button
          type="button"
          className={`session-type-btn ${session.type !== 'strength' ? 'on' : ''}`}
          onClick={() => onChange({ type: 'running', overlay: defaultOverlay(dayId, 'running') })}
        >
          Corrida
        </button>
        <button
          type="button"
          className={`session-type-btn ${session.type === 'strength' ? 'on' : ''}`}
          onClick={() => onChange({ type: 'strength', overlay: defaultOverlay(dayId, 'strength') })}
        >
          Força
        </button>
      </div>

      {/* Overlay da sessão */}
      <OverlayPicker
        compact
        value={session.overlay}
        onChange={(name) => onChange({ overlay: name })}
      />

      {/* Lista de vídeos */}
      <div className="session-files">
        {files.map((f, i) => (
          <div key={i} className="session-file-row">
            <Video size={10} />
            <span className="session-file-name">{f.name}</span>
            <button
              type="button"
              className="session-file-rm"
              onClick={() => removeFile(i)}
              title="Remover vídeo"
            >
              <X size={8} />
            </button>
          </div>
        ))}
        <button
          type="button"
          className="session-add-file"
          onClick={() => fileRef.current?.click()}
        >
          <Plus size={11} /> {files.length > 0 ? 'Mais vídeos' : 'Vídeo'}
        </button>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="video/mp4,video/quicktime,.mp4,.mov,.m4v"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          const picked = Array.from(e.target.files || [])
          e.target.value = ''
          if (picked.length) addFiles(picked)
        }}
      />
    </div>
  )
}

function SummarySlot({ summary, onChange }) {
  return (
    <div className={`summary-col ${summary.enabled ? 'on' : 'off'}`}>
      <div className="day-col-head summary">
        <Sparkles size={11} /> Resumo
      </div>

      <label className="insp-checkbox">
        <input
          type="checkbox"
          checked={!!summary.enabled}
          onChange={(e) => onChange({ enabled: e.target.checked })}
        />
        Incluir resumo
      </label>

      <div className="insp-slider-row">
        <div className="insp-slider-head">
          <label>Por clip</label>
          <span className="insp-slider-val">{summary.clip_duration.toFixed(1)}s</span>
        </div>
        <input
          type="range" min={0.5} max={3} step={0.1}
          value={summary.clip_duration}
          onChange={(e) => onChange({ clip_duration: parseFloat(e.target.value) })}
          disabled={!summary.enabled}
        />
      </div>

      <div className="insp-slider-row">
        <div className="insp-slider-head">
          <label>Total</label>
          <span className="insp-slider-val">{summary.total_duration}s</span>
        </div>
        <input
          type="range" min={5} max={30} step={1}
          value={summary.total_duration}
          onChange={(e) => onChange({ total_duration: parseInt(e.target.value) })}
          disabled={!summary.enabled}
        />
      </div>

      <OverlayPicker
        compact
        value={summary.overlay}
        onChange={(name) => onChange({ overlay: name })}
      />

      <div className="summary-hint">
        ~{Math.max(1, Math.round(summary.total_duration / summary.clip_duration))} cortes dos melhores momentos
      </div>
    </div>
  )
}

/* ─── Helpers ──────────────────────────────────────────────────────────── */

const DEFAULT_OVERLAY_MAP = {
  seg: { running: null,                              strength: 'S1_seg_forca_superiores.png' },
  ter: { running: 'S2_ter_corrida_regenerativo.png', strength: 'S3_ter_forca_pernas.png' },
  qua: { running: 'S4_qua_corrida_lad.png',          strength: null },
  qui: { running: 'S5_qui_corrida_z2.png',           strength: 'S6_qui_forca_pliometria.png' },
  sex: { running: null,                              strength: null },
  sab: { running: 'S7_sab_corrida_longao1.png',      strength: null },
  dom: { running: 'S8_dom_corrida_longao2.png',      strength: null },
}

function defaultOverlay(dayId, type) {
  return DEFAULT_OVERLAY_MAP[dayId]?.[type] ?? null
}

function makeSession(dayId) {
  const type = 'running'
  return { id: Date.now() + Math.random(), type, overlay: defaultOverlay(dayId, type), files: [] }
}

function makeDefaultSession(dayId) {
  const type = 'running'
  return { id: `${dayId}_default`, type, overlay: defaultOverlay(dayId, type), files: [] }
}

export function normalize(v) {
  const days = {}
  for (const d of DAYS) {
    const existing = v?.days?.[d.id]
    if (existing && existing.length > 0) {
      days[d.id] = existing.map((s) => ({
        id: s.id,
        type: s.type || 'running',
        overlay: s.overlay || null,
        files: s.files || [],
      }))
    } else {
      // Padrão: 1 sessão por dia
      days[d.id] = [makeDefaultSession(d.id)]
    }
  }
  return {
    summary: {
      enabled:        v?.summary?.enabled ?? true,
      clip_duration:  v?.summary?.clip_duration ?? 1.2,
      total_duration: v?.summary?.total_duration ?? 15,
      overlay:        v?.summary?.overlay ?? 'S0_resumo_semana.png',
    },
    days,
  }
}

/**
 * Flatten calendar state →
 *   files: File[] (todos os vídeos, na ordem cronológica)
 *   manifest: { days: { day: [{file, overlay, profile}] }, summary }
 */
export function flatten(value) {
  const v = normalize(value)
  const files = []
  const manifest = { days: {}, summary: v.summary }

  for (const d of DAYS) {
    const sessions = v.days[d.id] || []
    const entries = []

    for (const session of sessions) {
      const validFiles = (session.files || []).filter(Boolean)
      for (const file of validFiles) {
        const fname = uniqueName(file.name, files)
        files.push(renameFile(file, fname))
        entries.push({
          file:    fname,
          overlay: session.overlay || null,
          profile: session.type === 'strength' ? 'strength' : 'running',
        })
      }
    }

    if (entries.length > 0) {
      manifest.days[d.id] = entries
    }
  }

  return { files, manifest }
}

function uniqueName(name, existingFiles) {
  const taken = new Set(existingFiles.map((f) => f.name))
  if (!taken.has(name)) return name
  const dot  = name.lastIndexOf('.')
  const stem = dot >= 0 ? name.slice(0, dot) : name
  const ext  = dot >= 0 ? name.slice(dot) : ''
  for (let i = 2; i < 99; i++) {
    const cand = `${stem}_${i}${ext}`
    if (!taken.has(cand)) return cand
  }
  return `${stem}_${Date.now()}${ext}`
}

function renameFile(file, newName) {
  if (file.name === newName) return file
  return new File([file], newName, { type: file.type, lastModified: file.lastModified })
}

export function totalSlotCount(value) {
  const v = normalize(value)
  return Object.values(v.days).reduce(
    (acc, sessions) => acc + sessions.reduce((a, s) => a + (s.files || []).filter(Boolean).length, 0),
    0
  )
}
