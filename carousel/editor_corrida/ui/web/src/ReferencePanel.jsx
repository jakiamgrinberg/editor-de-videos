import React, { useEffect, useState } from 'react'
import { Link as LinkIcon, Music, Type, Download, Play, Check, X, AlertCircle } from 'lucide-react'
import { useStore } from './store.js'
import { api, waitJob } from './api.js'

/**
 * Reference video panel: paste a URL → download → detect beats → optionally
 * transcribe for captions. User can apply rhythm to clip timings and customize
 * caption style (font, size, position, color) before final render.
 */
export default function ReferencePanel({ onClose }) {
  const sessionId = useStore((s) => s.activeSessionId)
  const plan      = useStore((s) => s.plan)
  const setPlan   = useStore((s) => s.setPlan)
  const setStatus = useStore((s) => s.setStatus)

  const [deps, setDeps]         = useState(null)
  const [refState, setRefState] = useState(null)
  const [url, setUrl]           = useState('')
  const [busy, setBusy]         = useState('')
  const [targetBeats, setBeats] = useState(1)

  // Caption style (stored on plan.caption_style)
  const capStyle = plan?.caption_style || {
    enabled: false,
    font: 'Inter',
    size: 48,
    color: '#ffffff',
    stroke: '#000000',
    strokeWidth: 4,
    positionY: 0.85,  // fraction of video height, 0=top, 1=bottom
    uppercase: true,
  }

  useEffect(() => {
    api.req('/api/reference/deps').then(setDeps).catch(() => setDeps({}))
    refresh()
  }, [sessionId])

  async function refresh() {
    if (!sessionId) return
    try {
      const r = await fetch(`/api/sessions/${sessionId}/reference`).then((x) => x.json())
      setRefState(r)
    } catch {}
  }

  async function download() {
    if (!url.trim()) return
    setBusy('download')
    setStatus('Baixando referência...', 'busy')
    try {
      const r = await fetch(`/api/sessions/${sessionId}/reference/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      }).then((x) => x.json())
      const job = await waitJob(r.job_id)
      if (job.status === 'error') throw new Error(job.error)
      setStatus('Referência baixada', 'ok')
      await refresh()
    } catch (e) {
      setStatus('Erro: ' + e.message, 'error')
    } finally { setBusy('') }
  }

  async function analyze() {
    setBusy('analyze')
    setStatus('Detectando batidas...', 'busy')
    try {
      const r = await fetch(`/api/sessions/${sessionId}/reference/analyze`, { method: 'POST' }).then((x) => x.json())
      const job = await waitJob(r.job_id)
      if (job.status === 'error') throw new Error(job.error)
      setStatus(`Batidas detectadas: ${Math.round(job.result.bpm)} BPM`, 'ok')
      await refresh()
    } catch (e) {
      setStatus('Erro: ' + e.message, 'error')
    } finally { setBusy('') }
  }

  async function transcribe() {
    setBusy('transcribe')
    setStatus('Transcrevendo (whisper)... pode levar minutos', 'busy')
    try {
      const r = await fetch(`/api/sessions/${sessionId}/reference/transcribe`, { method: 'POST' }).then((x) => x.json())
      const job = await waitJob(r.job_id)
      if (job.status === 'error') throw new Error(job.error)
      setStatus(`Transcrito em ${job.result.count} segmentos`, 'ok')
      await refresh()
    } catch (e) {
      setStatus('Erro: ' + e.message, 'error')
    } finally { setBusy('') }
  }

  async function applyRhythm() {
    setBusy('apply')
    setStatus('Aplicando ritmo ao plano...', 'busy')
    try {
      const r = await fetch(`/api/sessions/${sessionId}/reference/apply_rhythm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_beats: targetBeats }),
      }).then((x) => x.json())
      setPlan(r)
      setStatus('Ritmo aplicado', 'ok')
    } catch (e) {
      setStatus('Erro: ' + e.message, 'error')
    } finally { setBusy('') }
  }

  function updateCapStyle(patch) {
    const curr = plan.caption_style || capStyle
    setPlan({ ...plan, caption_style: { ...curr, ...patch } })
  }

  return (
    <div className="ref-panel">
      <div className="ref-head">
        <h3><LinkIcon size={14} /> Referência de vídeo</h3>
        <button className="icon ghost" onClick={onClose}><X size={14} /></button>
      </div>

      <div className="ref-body">
        {/* Dependency warnings */}
        {deps && (!deps.yt_dlp || !deps.librosa) && (
          <div className="ref-warn">
            <AlertCircle size={12} />
            <div>
              <strong>Dependências faltando:</strong>
              {!deps.yt_dlp   && <div>• <code>pip install yt-dlp</code></div>}
              {!deps.librosa  && <div>• <code>pip install librosa</code></div>}
              {!deps.whisper  && <div>• <code>pip install faster-whisper</code> (legendas)</div>}
            </div>
          </div>
        )}

        {/* URL input */}
        <div className="ref-section">
          <label>URL do vídeo (Instagram, TikTok, YouTube)</label>
          <div className="ref-url-row">
            <input
              type="text"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://instagram.com/p/..."
              disabled={busy === 'download'}
            />
            <button
              className="primary"
              onClick={download}
              disabled={!url.trim() || !!busy || !deps?.yt_dlp}
            >
              <Download size={12} /> {busy === 'download' ? 'Baixando...' : 'Baixar'}
            </button>
          </div>
        </div>

        {/* Reference state */}
        {refState?.has_video && (
          <div className="ref-section">
            <label>Referência atual</label>
            <div className="ref-meta">
              <div className="ref-meta-title">{refState.meta?.title || 'sem título'}</div>
              <div className="ref-meta-sub">
                {refState.meta?.uploader && <>{refState.meta.uploader} · </>}
                {refState.meta?.duration?.toFixed(1)}s
              </div>
            </div>
            <video
              src={`/api/sessions/${sessionId}/reference/video`}
              controls
              style={{ width: '100%', maxHeight: 200, borderRadius: 4, background: '#000', marginTop: 8 }}
            />
          </div>
        )}

        {/* Beats */}
        {refState?.has_video && (
          <div className="ref-section">
            <label>1. Detectar batidas</label>
            {refState.has_beats ? (
              <div className="ref-meta">
                <Music size={12} />
                <strong>{Math.round(refState.beats.bpm)} BPM</strong> ·
                {refState.beats.beats?.length || 0} batidas detectadas
              </div>
            ) : (
              <button onClick={analyze} disabled={!!busy || !deps?.librosa}>
                <Music size={12} /> {busy === 'analyze' ? 'Analisando...' : 'Detectar batidas'}
              </button>
            )}
          </div>
        )}

        {/* Apply rhythm */}
        {refState?.has_beats && (
          <div className="ref-section">
            <label>2. Aplicar ritmo aos clips</label>
            <div className="insp-slider-row">
              <div className="insp-slider-head">
                <label>Batidas por clip</label>
                <span className="insp-slider-val">{targetBeats}</span>
              </div>
              <input type="range" min={1} max={8} step={1} value={targetBeats}
                     onChange={(e) => setBeats(parseInt(e.target.value))} />
            </div>
            <div className="insp-hint">
              Cada clip dura {targetBeats} batida{targetBeats === 1 ? '' : 's'} da música de referência
            </div>
            <button onClick={applyRhythm} disabled={!!busy}>
              <Play size={12} /> {busy === 'apply' ? 'Aplicando...' : 'Aplicar ritmo'}
            </button>
          </div>
        )}

        {/* Transcription */}
        {refState?.has_video && (
          <div className="ref-section">
            <label>3. Legendas (opcional)</label>
            {refState.has_captions ? (
              <>
                <div className="ref-meta">
                  <Type size={12} /> {refState.captions.length} segmentos transcritos
                </div>
                <CaptionStylePanel style={capStyle} onChange={updateCapStyle} />
              </>
            ) : (
              <button onClick={transcribe} disabled={!!busy || !deps?.whisper}>
                <Type size={12} /> {busy === 'transcribe' ? 'Transcrevendo... (lento)' : 'Transcrever áudio'}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/* ─── Caption style customization ───────────────────────────────────────── */
function CaptionStylePanel({ style, onChange }) {
  const FONTS = ['Inter', 'Impact', 'Arial Black', 'Bebas Neue', 'Oswald', 'Poppins']
  return (
    <div className="caption-style">
      <label className="insp-checkbox">
        <input type="checkbox" checked={style.enabled} onChange={(e) => onChange({ enabled: e.target.checked })} />
        Ativar legendas no render
      </label>

      <div className="form-row">
        <label>Fonte</label>
        <select value={style.font} onChange={(e) => onChange({ font: e.target.value })}>
          {FONTS.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
      </div>

      <div className="insp-slider-row">
        <div className="insp-slider-head">
          <label>Tamanho</label>
          <span className="insp-slider-val">{style.size}px</span>
        </div>
        <input type="range" min={20} max={120} step={2} value={style.size}
               onChange={(e) => onChange({ size: parseInt(e.target.value) })} />
      </div>

      <div className="insp-slider-row">
        <div className="insp-slider-head">
          <label>Posição Y</label>
          <span className="insp-slider-val">{Math.round(style.positionY * 100)}%</span>
        </div>
        <input type="range" min={0.05} max={0.95} step={0.01} value={style.positionY}
               onChange={(e) => onChange({ positionY: parseFloat(e.target.value) })} />
      </div>

      <div className="insp-slider-row">
        <div className="insp-slider-head">
          <label>Contorno</label>
          <span className="insp-slider-val">{style.strokeWidth}px</span>
        </div>
        <input type="range" min={0} max={10} step={1} value={style.strokeWidth}
               onChange={(e) => onChange({ strokeWidth: parseInt(e.target.value) })} />
      </div>

      <div className="form-row" style={{ flexDirection: 'row', gap: 8 }}>
        <div style={{ flex: 1 }}>
          <label>Cor texto</label>
          <input type="color" value={style.color}
                 onChange={(e) => onChange({ color: e.target.value })}
                 style={{ width: '100%', height: 30 }} />
        </div>
        <div style={{ flex: 1 }}>
          <label>Contorno</label>
          <input type="color" value={style.stroke}
                 onChange={(e) => onChange({ stroke: e.target.value })}
                 style={{ width: '100%', height: 30 }} />
        </div>
      </div>

      <label className="insp-checkbox">
        <input type="checkbox" checked={style.uppercase}
               onChange={(e) => onChange({ uppercase: e.target.checked })} />
        CAIXA ALTA
      </label>

      <CaptionPreview style={style} />
    </div>
  )
}

function CaptionPreview({ style }) {
  const sample = style.uppercase ? 'LEGENDA DE EXEMPLO' : 'Legenda de exemplo'
  return (
    <div style={{
      height: 120, background: '#222', borderRadius: 4,
      position: 'relative', overflow: 'hidden', marginTop: 8,
    }}>
      <div style={{
        position: 'absolute',
        top: `${style.positionY * 100}%`,
        left: '50%',
        transform: 'translate(-50%, -50%)',
        fontFamily: style.font,
        fontSize: Math.min(style.size, 40) + 'px',
        fontWeight: 800,
        color: style.color,
        textAlign: 'center',
        whiteSpace: 'nowrap',
        WebkitTextStroke: `${Math.min(style.strokeWidth, 4)}px ${style.stroke}`,
        textTransform: style.uppercase ? 'uppercase' : 'none',
      }}>
        {sample}
      </div>
    </div>
  )
}
