import React, { useEffect, useState, useCallback } from 'react'
import { ArrowLeft, Trash2, Play, RefreshCw, Film, Filter } from 'lucide-react'
import { useStore } from './store.js'
import { api, waitJob } from './api.js'

const DAYS = [
  { id: '', label: 'Todos' },
  { id: 'seg', label: 'Seg' },
  { id: 'ter', label: 'Ter' },
  { id: 'qua', label: 'Qua' },
  { id: 'qui', label: 'Qui' },
  { id: 'sex', label: 'Sex' },
  { id: 'sab', label: 'Sáb' },
  { id: 'dom', label: 'Dom' },
]

const SPORTS = [
  { id: '', label: 'Todos' },
  { id: 'running', label: 'Corrida' },
  { id: 'strength', label: 'Força' },
]

export default function LibraryPage() {
  const setView      = useStore((s) => s.setView)
  const setSessions  = useStore((s) => s.setSessions)
  const openEditor   = useStore((s) => s.openEditor)
  const setStatus    = useStore((s) => s.setStatus)

  const [clips,       setClips]     = useState([])
  const [loading,     setLoading]   = useState(true)
  const [selected,    setSelected]  = useState(new Set())
  const [dayFilter,   setDayFilter] = useState('')
  const [sportFilter, setSportFilter] = useState('')
  const [creating,    setCreating]  = useState(false)
  const [preview,     setPreview]   = useState(null)  // clip_id being previewed
  const [newName,     setNewName]   = useState('')

  const fetchClips = useCallback(async () => {
    setLoading(true)
    try {
      const filters = {}
      if (dayFilter)   filters.day = dayFilter
      if (sportFilter) filters.sport_type = sportFilter
      const data = await api.library.list(filters)
      setClips(data)
    } catch (e) {
      setStatus(e.message, 'error')
    } finally {
      setLoading(false)
    }
  }, [dayFilter, sportFilter])

  useEffect(() => { fetchClips() }, [fetchClips])

  function toggleSelect(id) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function deleteClip(id, e) {
    e.stopPropagation()
    if (!confirm('Remover clip da biblioteca?')) return
    try {
      await api.library.remove(id)
      setClips((prev) => prev.filter((c) => c.clip_id !== id))
      setSelected((prev) => { const n = new Set(prev); n.delete(id); return n })
    } catch (e) {
      setStatus(e.message, 'error')
    }
  }

  async function createProject() {
    if (selected.size === 0) return
    const name = newName.trim() || `reel_${Date.now()}`
    setCreating(true)
    setStatus('Criando projeto...', 'busy')
    try {
      const result = await api.library.project([...selected], {
        session_name: name,
      })
      setStatus(`Projeto "${result.session_id}" criado`, 'ok')
      const sessions = await api.listSessions()
      setSessions(sessions)
      openEditor(result.session_id)
    } catch (e) {
      setStatus(e.message, 'error')
    } finally {
      setCreating(false)
    }
  }

  const sortedClips = [...clips].sort((a, b) => {
    const da = a.date || ''
    const db = b.date || ''
    if (da !== db) return db.localeCompare(da)  // newest first
    return (b.score || 0) - (a.score || 0)
  })

  return (
    <div className="library-page">
      <div className="library-header">
        <button className="ghost" onClick={() => setView('sessions')}>
          <ArrowLeft size={14} /> Projetos
        </button>
        <h2>Biblioteca de Clips</h2>
        <span className="library-count">{clips.length} clips</span>
        <div className="spacer" />
        <button className="sm ghost" onClick={fetchClips} title="Atualizar">
          <RefreshCw size={13} />
        </button>
      </div>

      <div className="library-filters">
        <Filter size={12} style={{ opacity: 0.5 }} />
        <div className="filter-group">
          {DAYS.map((d) => (
            <button
              key={d.id}
              className={`filter-chip ${dayFilter === d.id ? 'active' : ''}`}
              onClick={() => setDayFilter(d.id)}
            >
              {d.label}
            </button>
          ))}
        </div>
        <div className="filter-sep" />
        <div className="filter-group">
          {SPORTS.map((s) => (
            <button
              key={s.id}
              className={`filter-chip ${sportFilter === s.id ? 'active' : ''}`}
              onClick={() => setSportFilter(s.id)}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {selected.size > 0 && (
        <div className="library-action-bar">
          <span>{selected.size} selecionado{selected.size > 1 ? 's' : ''}</span>
          <input
            className="lib-name-input"
            placeholder="Nome do projeto..."
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
          />
          <button className="primary" onClick={createProject} disabled={creating}>
            <Film size={13} /> {creating ? 'Criando...' : `Criar projeto (${selected.size})`}
          </button>
          <button className="ghost sm" onClick={() => setSelected(new Set())}>
            Limpar
          </button>
        </div>
      )}

      {loading ? (
        <div className="library-empty">Carregando...</div>
      ) : sortedClips.length === 0 ? (
        <div className="library-empty">
          Nenhum clip na biblioteca. Renderize um projeto para popular.
        </div>
      ) : (
        <div className="library-grid">
          {sortedClips.map((c) => (
            <ClipCard
              key={c.clip_id}
              clip={c}
              selected={selected.has(c.clip_id)}
              onToggle={() => toggleSelect(c.clip_id)}
              onDelete={(e) => deleteClip(c.clip_id, e)}
              onPreview={() => setPreview(preview === c.clip_id ? null : c.clip_id)}
              previewing={preview === c.clip_id}
            />
          ))}
        </div>
      )}

      {preview && (
        <div className="lib-preview-overlay" onClick={() => setPreview(null)}>
          <video
            src={api.library.stream(preview)}
            autoPlay controls loop
            style={{ maxWidth: '90vw', maxHeight: '80vh' }}
            onClick={(e) => e.stopPropagation()}
          />
          <button className="ffmpeg-close" onClick={() => setPreview(null)}>×</button>
        </div>
      )}
    </div>
  )
}

function ClipCard({ clip, selected, onToggle, onDelete, onPreview, previewing }) {
  const DAY_LABEL = { seg: 'Seg', ter: 'Ter', qua: 'Qua', qui: 'Qui', sex: 'Sex', sab: 'Sáb', dom: 'Dom' }
  const SPORT_LABEL = { running: 'Corrida', strength: 'Força' }

  return (
    <div
      className={`lib-card ${selected ? 'selected' : ''}`}
      onClick={onToggle}
    >
      <div className="lib-thumb">
        <img
          src={api.library.thumb(clip.clip_id)}
          alt=""
          onError={(e) => { e.target.style.display = 'none' }}
        />
        <button
          className="lib-play-btn"
          onClick={(e) => { e.stopPropagation(); onPreview() }}
          title="Preview"
        >
          <Play size={14} fill="white" />
        </button>
        {selected && <div className="lib-check">✓</div>}
      </div>

      <div className="lib-meta">
        <div className="lib-tags">
          {clip.day && <span className="lib-tag day">{DAY_LABEL[clip.day] || clip.day}</span>}
          {clip.sport_type && <span className="lib-tag sport">{SPORT_LABEL[clip.sport_type] || clip.sport_type}</span>}
        </div>
        <div className="lib-info">
          <span className="lib-dur">{(clip.duration || 0).toFixed(1)}s</span>
          {clip.score > 0 && <span className="lib-score">★{(clip.score * 10).toFixed(0)}</span>}
        </div>
        {clip.date && <div className="lib-date">{clip.date} {clip.time?.slice(0, 5) || ''}</div>}
        <div className="lib-source">{clip.source_file || ''}</div>
      </div>

      <button
        className="lib-delete"
        onClick={onDelete}
        title="Remover da biblioteca"
      >
        <Trash2 size={11} />
      </button>
    </div>
  )
}
