import React, { useEffect, useRef, useState } from 'react'
import { X, Check, ArrowRight, Play, StopCircle } from 'lucide-react'
import { useStore } from './store.js'
import { api, waitJob, pMap } from './api.js'
import { templateList, getTemplate, DEFAULT_TEMPLATE, DAYS } from './templates.js'
import DropZone from './DropZone.jsx'
import OverlayPicker from './OverlayPicker.jsx'
import WeeklyCalendarStep, { flatten as flattenCal, totalSlotCount, normalize as normalizeCalendar } from './WeeklyCalendarStep.jsx'

const UPLOAD_CONCURRENCY = 3

export default function NewProjectDialog({ onClose, onCreated }) {
  const formats     = useStore((s) => s.formats)
  const setSessions = useStore((s) => s.setSessions)
  const setStatus   = useStore((s) => s.setStatus)

  const [step, setStep]         = useState(1)  // 1=template, 2=files, 3=processing
  const [templateId, setTplId]  = useState(DEFAULT_TEMPLATE)
  const [files, setFiles]       = useState([])
  const [calendar, setCalendar] = useState(null)
  const [sessionName, setName]  = useState(() => `projeto_${new Date().toISOString().slice(0,10)}`)
  const [overlayName, setOv]    = useState(null)
  const [fmt, setFmt]           = useState(null)
  const [profile, setProfile]   = useState(null)
  const [profileOpts, setPOpts] = useState([])

  const [phase, setPhase]       = useState('idle')  // idle/uploading/analyzing/done/error
  const [uploadPct, setUpPct]   = useState(0)
  const [analyzeProg, setAProg] = useState({ done: 0, total: 0, current: '', phase: '' })
  const [jobId, setJobId]       = useState(null)
  const [tStart, setTStart]     = useState(null)

  // Calendar multi-session progress
  const [calProg, setCalProg] = useState({
    idx: 0, total: 0, sessName: '', uploadPct: 0, analyzeDone: 0, analyzeTotal: 0,
  })
  const cancelledRef = useRef(false)

  const template = getTemplate(templateId)
  const effFmt   = fmt || template.output_format
  const effProf  = profile || template.default_profile || 'running'

  // Load profiles once
  useEffect(() => {
    api.listProfiles().then(setPOpts).catch(() => setPOpts([
      { id: 'running', label: 'Corrida', default: true },
      { id: 'strength', label: 'Força' },
    ]))
  }, [])

  const isCalendar = !!template.weekly_calendar
  const slotCount  = isCalendar ? totalSlotCount(calendar) : files.length
  const canProceed = step === 1 || (step === 2 && slotCount >= (template.min_videos || 1)
        && (!template.max_videos || slotCount <= template.max_videos))

  async function create() {
    setStep(3); setPhase('uploading'); setStatus('Iniciando...', 'busy')
    setTStart(Date.now())
    cancelledRef.current = false

    try {
      if (isCalendar) {
        await createCalendarSessions()
      } else {
        await createSingleSession()
      }

      setPhase('done')
      setStatus(isCalendar ? 'Sessões criadas!' : 'Projeto criado!', 'ok')
      try { setSessions(await api.listSessions()) } catch {}
      onClose?.()
      onCreated?.()
    } catch (e) {
      setPhase('error')
      setStep(2)
      setStatus('Erro: ' + e.message, 'error')
    }
  }

  async function createCalendarSessions() {
    const v = normalizeCalendar(calendar)

    // Build list of child sessions: one per session-card in the calendar
    const calSessions = []
    const manifestDays = {}
    for (const d of DAYS) {
      for (const sess of (v.days[d.id] || [])) {
        const validFiles = (sess.files || []).filter(Boolean)
        if (!validFiles.length) continue

        // Session name derived from overlay stem (matches existing folder convention)
        const overlaySlug = sess.overlay ? sess.overlay.replace(/\.png$/i, '') : null
        const childName = overlaySlug || `${sessionName}_${d.id}_${sess.type === 'strength' ? 'forca' : 'corrida'}`
        const profile = sess.type === 'strength' ? 'strength' : 'running'

        calSessions.push({
          name: childName, files: validFiles,
          overlay: sess.overlay || null, profile, day: d.id,
        })

        // Build manifest for the parent project
        if (!manifestDays[d.id]) manifestDays[d.id] = []
        for (const f of validFiles) {
          manifestDays[d.id].push({ file: f.name, overlay: sess.overlay || null, profile })
        }
      }
    }

    if (!calSessions.length) throw new Error('Nenhum vídeo selecionado')

    // ── Create parent project (container — sem vídeos, só o manifest) ────
    const parentInit = await api.initSession(sessionName, templateId)
    await api.saveManifest(parentInit.session_id, { days: manifestDays, summary: v.summary || null })

    // ── Create + upload + analyze each child session ───────────────────────
    setCalProg({ idx: 0, total: calSessions.length, sessName: '', uploadPct: 0, analyzeDone: 0, analyzeTotal: 0 })

    for (let i = 0; i < calSessions.length; i++) {
      if (cancelledRef.current) break

      const cs = calSessions[i]

      // Upload
      setPhase('uploading')
      setCalProg({ idx: i + 1, total: calSessions.length, sessName: cs.name, uploadPct: 0, analyzeDone: 0, analyzeTotal: 0 })

      const init = await api.initSession(cs.name, templateId)
      const sid  = init.session_id

      const totals   = cs.files.map((f) => f.size)
      const loaded   = cs.files.map(() => 0)
      const sumTotal = totals.reduce((a, b) => a + b, 0) || 1

      await pMap(cs.files, (f, j) =>
        api.uploadFile(sid, f, (l) => {
          loaded[j] = l
          const sumLoaded = loaded.reduce((a, b) => a + b, 0)
          setCalProg((prev) => ({ ...prev, uploadPct: Math.round(sumLoaded / sumTotal * 100) }))
        }), UPLOAD_CONCURRENCY
      )
      setCalProg((prev) => ({ ...prev, uploadPct: 100 }))

      // Analyze
      if (cancelledRef.current) break
      setPhase('analyzing')

      const cfgOverrides = { ...template.config }
      if (template.skip_pose) cfgOverrides.SKIP_POSE = true

      const miniManifest = {
        days: {
          [cs.day]: cs.files.map((f) => ({
            file: f.name, overlay: cs.overlay || null, profile: cs.profile,
          })),
        },
      }

      const { job_id } = await api.analyze(sid, {
        output_format: effFmt, overlay_enabled: !!cs.overlay,
        profile: cs.profile, config: cfgOverrides,
        manifest: miniManifest, summary: null,
      })
      setJobId(job_id)

      const job = await waitJob(job_id, (j) => {
        const p = j.progress || {}
        setCalProg((prev) => ({ ...prev, analyzeDone: p.done || 0, analyzeTotal: p.total || 0 }))
      })

      if (job.status === 'error') throw new Error(job.error || 'Falha na análise')
    }
  }

  async function createSingleSession() {
    const init = await api.initSession(sessionName, templateId)
    const sid  = init.session_id

    const uploadFiles = files
    let manifest = null
    if (overlayName) {
      manifest = {
        days: {
          all: uploadFiles.map((f) => ({
            file: f.name, overlay: overlayName, profile: effProf,
          })),
        },
        summary: { enabled: false },
      }
    }

    if (!uploadFiles.length) throw new Error('Nenhum vídeo selecionado')

    const totals   = uploadFiles.map((f) => f.size)
    const loaded   = uploadFiles.map(() => 0)
    const sumTotal = totals.reduce((a, b) => a + b, 0) || 1

    await pMap(uploadFiles, (f, i) =>
      api.uploadFile(sid, f, (l) => {
        loaded[i] = l
        const sumLoaded = loaded.reduce((a, b) => a + b, 0)
        setUpPct(Math.round((sumLoaded / sumTotal) * 100))
      }), UPLOAD_CONCURRENCY)
    setUpPct(100)

    setPhase('analyzing'); setStatus('Analisando clips...', 'busy')
    const cfgOverrides = { ...template.config }
    if (template.skip_pose) cfgOverrides.SKIP_POSE = true

    const { job_id } = await api.analyze(sid, {
      output_format:   effFmt,
      overlay_enabled: !!overlayName,
      profile:         effProf,
      config:          cfgOverrides,
      manifest,
      summary:         null,
    })
    setJobId(job_id)

    const job = await waitJob(job_id, (j) => {
      const p = j.progress || {}
      setAProg({
        done:    p.done || 0,
        total:   p.total || 0,
        current: p.current_file || '',
        phase:   p.phase || '',
      })
    })

    if (job.status === 'error') throw new Error(job.error)
  }

  async function cancel() {
    cancelledRef.current = true
    if (!jobId) return
    try { await api.cancelJob(jobId) } catch {}
    setPhase('error')
    setStep(2)
    setStatus('Análise cancelada', 'error')
  }

  return (
    <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className={`modal ${isCalendar && step === 2 ? 'wide' : ''}`}>
        <div className="modal-head">
          <h3>Novo Projeto</h3>
          <button className="ghost icon" onClick={onClose} disabled={phase === 'uploading' || phase === 'analyzing'}>
            <X size={14} />
          </button>
        </div>

        <div className="modal-steps">
          <span className={step >= 1 ? 'active' : ''}>1. Template</span>
          <span className={step >= 2 ? 'active' : ''}>2. Vídeos</span>
          <span className={step >= 3 ? 'active' : ''}>3. Processar</span>
        </div>

        <div className="modal-body">
          {step === 1 && <TemplateStep templateId={templateId} setTplId={setTplId} />}

          {step === 2 && (
            <FilesStep
              template={template}
              sessionName={sessionName} setName={setName}
              files={files} setFiles={setFiles}
              calendar={calendar} setCalendar={setCalendar}
              overlayName={overlayName} setOv={setOv}
              fmt={effFmt} setFmt={setFmt}
              profile={effProf} setProfile={setProfile}
              profileOpts={profileOpts}
              formats={formats}
              isCalendar={isCalendar}
              slotCount={slotCount}
            />
          )}

          {step === 3 && (
            isCalendar
              ? <CalendarProcessingStep phase={phase} calProg={calProg} onCancel={cancel} />
              : <ProcessingStep
                  phase={phase}
                  uploadPct={uploadPct}
                  analyzeProg={analyzeProg}
                  tStart={tStart}
                  onCancel={cancel}
                />
          )}
        </div>

        <div className="modal-foot">
          {step === 1 && (
            <>
              <div style={{ flex: 1 }} />
              <button className="primary" onClick={() => setStep(2)}>
                Continuar <ArrowRight size={12} />
              </button>
            </>
          )}
          {step === 2 && (
            <>
              <button className="ghost" onClick={() => setStep(1)} disabled={phase === 'uploading' || phase === 'analyzing'}>
                Voltar
              </button>
              <div style={{ flex: 1 }} />
              <button className="primary" onClick={create} disabled={!canProceed}>
                <Play size={12} /> Criar e analisar
              </button>
            </>
          )}
          {step === 3 && phase === 'done' && (
            <>
              <div style={{ flex: 1 }} />
              <button className="primary" onClick={onClose}><Check size={12} /> Pronto</button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/* ─── Steps ──────────────────────────────────────────────────────────── */

function TemplateStep({ templateId, setTplId }) {
  return (
    <div className="tpl-grid">
      {templateList().map((t) => (
        <button
          key={t.id}
          className={`tpl-card ${templateId === t.id ? 'active' : ''}`}
          onClick={() => setTplId(t.id)}
        >
          <div className="tpl-icon">{t.icon}</div>
          <div className="tpl-label">{t.label}</div>
          <div className="tpl-desc">{t.description}</div>
          <div className="tpl-meta">{t.hint}</div>
        </button>
      ))}
    </div>
  )
}

function FilesStep({
  template, sessionName, setName, files, setFiles,
  calendar, setCalendar, overlayName, setOv,
  fmt, setFmt, profile, setProfile, profileOpts, formats,
  isCalendar, slotCount,
}) {
  return (
    <div className="files-step">
      <div className="form-row two">
        <div>
          <label>Nome do projeto</label>
          <input
            type="text"
            value={sessionName}
            onChange={(e) => setName(e.target.value.replace(/[^a-zA-Z0-9_\-]/g, '_'))}
            placeholder="meu_projeto"
          />
        </div>
        <div>
          <label>Formato de saída</label>
          <div className="format-switcher">
            {formats.map((f) => (
              <button
                key={f.key}
                type="button"
                className={fmt === f.key ? 'active' : ''}
                onClick={() => setFmt(f.key)}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {!isCalendar && (
        <div className="form-row">
          <label>Perfil de detecção</label>
          <div className="format-switcher">
            {profileOpts.map((p) => (
              <button
                key={p.id}
                type="button"
                className={profile === p.id ? 'active' : ''}
                onClick={() => setProfile(p.id)}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="form-hint">
            Corrida: detecta movimento contínuo. Força: pose nítida + filtra câmera tremida.
          </div>
        </div>
      )}

      {isCalendar ? (
        <WeeklyCalendarStep
          value={calendar}
          onChange={setCalendar}
        />
      ) : (
        <>
          <DropZone files={files} setFiles={setFiles} />
          {template.overlay_required && (
            <div className="form-row" style={{ marginTop: 12 }}>
              <label>Overlay (aplicado em todos os clips)</label>
              <OverlayPicker value={overlayName} onChange={setOv} />
            </div>
          )}
        </>
      )}

      {template.max_videos && slotCount > template.max_videos && (
        <div className="form-warn">
          Esse template aceita no máximo {template.max_videos} vídeo{template.max_videos === 1 ? '' : 's'}.
        </div>
      )}
      {slotCount < (template.min_videos || 1) && (
        <div className="form-hint">
          Mínimo {template.min_videos || 1} vídeo{(template.min_videos || 1) === 1 ? '' : 's'} pra esse template.
        </div>
      )}
    </div>
  )
}

/* ─── Calendar processing step ──────────────────────────────────────────── */

function CalendarProcessingStep({ phase, calProg, onCancel }) {
  const { idx, total, sessName, uploadPct, analyzeDone, analyzeTotal } = calProg

  return (
    <div className="processing-step">
      {total > 0 && (
        <div className="proc-cal-header">
          Sessão {idx}/{total}
          {sessName && <span className="proc-cal-name"> · {sessName}</span>}
        </div>
      )}

      <ProcessingRow
        active={phase === 'uploading'}
        done={phase !== 'uploading' && phase !== 'idle'}
        label={
          phase === 'uploading'
            ? `Enviando vídeos... ${uploadPct}%`
            : phase === 'idle' ? 'Aguardando' : 'Vídeos enviados'
        }
        pct={uploadPct}
      />

      <ProcessingRow
        active={phase === 'analyzing'}
        done={phase === 'done'}
        label={
          phase === 'analyzing'
            ? `Analisando ${analyzeDone}/${analyzeTotal || '?'}`
            : phase === 'done'
              ? `${total} sessão${total === 1 ? '' : 'ões'} criada${total === 1 ? '' : 's'}`
              : 'Aguardando upload'
        }
        pct={analyzeTotal ? Math.round(analyzeDone / analyzeTotal * 100) : 0}
      />

      {phase === 'analyzing' && (
        <div style={{ marginTop: 14, textAlign: 'right' }}>
          <button className="ghost" type="button" onClick={onCancel}>
            <StopCircle size={12} /> Cancelar
          </button>
        </div>
      )}
    </div>
  )
}

/* ─── Single-session processing step ────────────────────────────────────── */

function ProcessingStep({ phase, uploadPct, analyzeProg, tStart, onCancel }) {
  const elapsed = tStart ? (Date.now() - tStart) / 1000 : 0
  const eta = analyzeProg.done > 0
    ? Math.max(0, Math.round((elapsed / analyzeProg.done) * (analyzeProg.total - analyzeProg.done)))
    : null

  return (
    <div className="processing-step">
      <ProcessingRow
        active={phase === 'uploading'}
        done={phase !== 'uploading' && uploadPct > 0}
        label={phase === 'uploading' ? `Enviando vídeos... ${uploadPct}%` : 'Vídeos enviados'}
        pct={uploadPct}
      />
      <ProcessingRow
        active={phase === 'analyzing'}
        done={phase === 'done'}
        label={
          phase === 'analyzing'
            ? `Analisando ${analyzeProg.done}/${analyzeProg.total || '?'}`
            : phase === 'done' ? 'Análise concluída' : 'Aguardando upload'
        }
        sub={
          phase === 'analyzing'
            ? `${analyzeProg.current || ''}${analyzeProg.phase ? ' — ' + analyzeProg.phase : ''}${eta != null ? ` · ETA ${eta}s` : ''}`
            : ''
        }
        pct={analyzeProg.total ? Math.round(analyzeProg.done / analyzeProg.total * 100) : 0}
      />
      {phase === 'analyzing' && (
        <div style={{ marginTop: 14, textAlign: 'right' }}>
          <button className="ghost" type="button" onClick={onCancel}>
            <StopCircle size={12} /> Cancelar
          </button>
        </div>
      )}
    </div>
  )
}

function ProcessingRow({ done, active, label, sub, pct }) {
  return (
    <div className={`proc-row ${done ? 'done' : ''} ${active ? 'active' : ''}`}>
      <div className="proc-dot">{done ? '✓' : active ? '⟳' : '○'}</div>
      <div className="proc-main">
        <div className="proc-label">{label}</div>
        {sub && <div className="proc-sub">{sub}</div>}
        {active && (
          <div className="progress-bar" style={{ marginTop: 6 }}>
            <div className="fill" style={{ width: `${pct}%`, transition: 'width 0.3s ease' }} />
          </div>
        )}
      </div>
    </div>
  )
}
