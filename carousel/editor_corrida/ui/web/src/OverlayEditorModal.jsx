import React, { useState, useRef, useCallback, useEffect } from 'react'
import { X, Plus, Trash2, Download, ArrowUp, ArrowDown } from 'lucide-react'
import { api } from './api.js'

// ── Background presets (from the HTML file) ──────────────────────
const BG_PRESETS = [
  { key: 'sum',    label: 'Resumo',   css: 'radial-gradient(ellipse at 50% 50%, #141414 0%, #0c0c0c 60%, #080808 100%)' },
  { key: 'sup',    label: 'F.Sup',    css: 'radial-gradient(ellipse at 35% 40%, #0c0e18 0%, #08090e 50%, #050608 100%)' },
  { key: 'regen',  label: 'Regen',    css: 'radial-gradient(ellipse at 30% 40%, #0c1a0c 0%, #070e07 50%, #040804 100%)' },
  { key: 'pernas', label: 'F.Pernas', css: 'radial-gradient(ellipse at 40% 50%, #0e1018 0%, #080a10 50%, #05060c 100%)' },
  { key: 'lad',    label: 'Ladeira',  css: 'radial-gradient(ellipse at 60% 35%, #1c0e06 0%, #120804 50%, #080604 100%)' },
  { key: 'z2',     label: 'Z2',       css: 'radial-gradient(ellipse at 35% 45%, #0a180a 0%, #060e06 50%, #040804 100%)' },
  { key: 'plio',   label: 'Plio',     css: 'radial-gradient(ellipse at 60% 40%, #100c18 0%, #090810 50%, #06050c 100%)' },
  { key: 'b2b1',   label: 'B2B-1',    css: 'radial-gradient(ellipse at 50% 30%, #0c1018 0%, #070c12 50%, #04080e 100%)' },
  { key: 'b2b2',   label: 'B2B-2',    css: 'radial-gradient(ellipse at 30% 40%, #16100a 0%, #0c0a06 50%, #080604 100%)' },
]

const DAYS = ['SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SÁB', 'DOM', 'SEMANA']
const ZONE_TYPES = ['z1', 'z2', 'z3', 'z4']
const ZONE_LABELS = { z1: 'Z1', z2: 'Z2', z3: 'Z3', z4: 'Z4' }

function defaultSlide() {
  return {
    name: 'overlay_novo.png',
    type: 'running',
    bg: 'regen',
    chip: { day: 'TER', type: 'Regenerativo' },
    ghost: { text: '13K', subtext: '', opacity: 0.4, isStrength: false, seriesLabel: 'SÉRIES' },
    stats: [
      { id: 1, value: "5'48\"", unit: '', label: 'Pace médio', isAlt: false },
      { id: 2, value: '128', unit: 'm', label: 'D+', isAlt: true },
      { id: 3, value: '1h15', unit: '', label: 'Duração', isAlt: false },
    ],
    zone: { badges: ['z2'], bpm: '146 bpm' },
    hasZone: true,
    botLabel: '07 Abr',
    sumHead: 'Semana concluída',
  }
}

/** Extract slide index from names like "S0_resumo_semana.png" → 0 */
function slideIndexFromName(name) {
  const m = (name || '').match(/^S(\d+)[_\.]/i)
  return m ? parseInt(m[1], 10) : null
}

/** Fetch parsed HTML slides and return the slide matching the overlay name index. */
async function loadFromHtml(overlayName) {
  const idx = slideIndexFromName(overlayName)
  if (idx === null) return null
  const sources = await api.getHtmlSlides()
  for (const src of sources) {
    if (src.slides && src.slides[idx]) return src.slides[idx]
  }
  return null
}

function guessFromName(name) {
  const stem = (name || '').replace(/\.png$/i, '').toLowerCase()
  const isSummary  = /resumo|semana|recap|weekly/.test(stem)
  const isStrength = /forca|força|strength|gym|treino_f/.test(stem)

  const overrides = { name }

  if (isSummary) {
    overrides.type    = 'summary'
    overrides.chip    = { day: 'SEMANA', type: 'Semana' }
    overrides.sumHead = 'Semana concluída'
    overrides.ghost   = { text: '', subtext: '', opacity: 0.35, isStrength: false, seriesLabel: 'SÉRIES' }
    overrides.stats   = [
      { id: 1, value: '5', unit: '', label: 'Corridas', isAlt: false },
      { id: 2, value: '0', unit: 'm', label: 'Maior subida', isAlt: true },
      { id: 3, value: '0', unit: '', label: 'Força', isAlt: false },
    ]
    overrides.hasZone = false
  } else if (isStrength) {
    overrides.type = 'strength'
    overrides.chip = { day: 'SEG', type: 'Força' }
    overrides.ghost = { text: '4', subtext: '', opacity: 0.4, isStrength: true, seriesLabel: 'SÉRIES' }
  }

  return overrides
}

export default function OverlayEditorModal({ onClose, initialOverlayName, onExport }) {
  const [slide, setSlide] = useState(defaultSlide)
  const [exporting, setExporting] = useState(false)
  const [exportStatus, setExportStatus] = useState(null)
  const [loadingMeta, setLoadingMeta] = useState(!!initialOverlayName)
  const previewRef = useRef(null)
  const statIdRef = useRef(10)

  useEffect(() => {
    if (!initialOverlayName) return
    let cancelled = false
    ;(async () => {
      try {
        let meta = await api.getOverlayMeta(initialOverlayName)
        if (!cancelled && meta && typeof meta === 'object') {
          if (!meta.name) meta = { ...meta, name: initialOverlayName }
          setSlide(meta)
        }
      } catch {
        // No saved JSON — try HTML source slide, then filename guess
        try {
          const htmlSlide = await loadFromHtml(initialOverlayName)
          if (!cancelled) {
            if (htmlSlide) {
              setSlide({ ...defaultSlide(), ...htmlSlide, name: initialOverlayName })
            } else {
              setSlide({ ...defaultSlide(), ...guessFromName(initialOverlayName) })
            }
          }
        } catch {
          if (!cancelled) setSlide({ ...defaultSlide(), ...guessFromName(initialOverlayName) })
        }
      } finally {
        if (!cancelled) setLoadingMeta(false)
      }
    })()
    return () => { cancelled = true }
  }, [initialOverlayName])

  const update = useCallback((path, value) => {
    setSlide((prev) => {
      const next = { ...prev }
      const keys = path.split('.')
      let obj = next
      for (let i = 0; i < keys.length - 1; i++) {
        obj[keys[i]] = { ...obj[keys[i]] }
        obj = obj[keys[i]]
      }
      obj[keys[keys.length - 1]] = value
      return next
    })
  }, [])

  function addStat() {
    statIdRef.current++
    setSlide((prev) => ({
      ...prev,
      stats: [...prev.stats, { id: statIdRef.current, value: '', unit: '', label: 'Novo stat', isAlt: false }],
    }))
  }

  function removeStat(id) {
    setSlide((prev) => ({ ...prev, stats: prev.stats.filter((s) => s.id !== id) }))
  }

  function updateStat(id, field, value) {
    setSlide((prev) => ({
      ...prev,
      stats: prev.stats.map((s) => s.id === id ? { ...s, [field]: value } : s),
    }))
  }

  function moveStat(id, dir) {
    setSlide((prev) => {
      const arr = [...prev.stats]
      const i = arr.findIndex((s) => s.id === id)
      const j = i + dir
      if (j < 0 || j >= arr.length) return prev
      ;[arr[i], arr[j]] = [arr[j], arr[i]]
      return { ...prev, stats: arr }
    })
  }

  function insertStatAfter(id) {
    statIdRef.current++
    setSlide((prev) => {
      const arr = [...prev.stats]
      const i = arr.findIndex((s) => s.id === id)
      const newStat = { id: statIdRef.current, value: '', unit: '', label: 'Novo stat', isAlt: false }
      arr.splice(i + 1, 0, newStat)
      return { ...prev, stats: arr }
    })
  }

  function toggleZoneBadge(z) {
    setSlide((prev) => {
      const cur = prev.zone?.badges || []
      const next = cur.includes(z) ? cur.filter((b) => b !== z) : [...cur, z]
      return { ...prev, zone: { ...prev.zone, badges: next } }
    })
  }

  async function exportPng() {
    setExporting(true)
    setExportStatus(null)
    try {
      await document.fonts.ready
      const canvas = await renderToCanvas(slide, 1080, 1080)
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'))
      const filename = slide.name.endsWith('.png') ? slide.name : slide.name + '.png'
      const file = new File([blob], filename, { type: 'image/png' })
      const result = await api.uploadOverlay(file)
      await api.putOverlayMeta(result.name, slide).catch(() => {})
      setExportStatus('\u2713 Salvo: ' + result.name)
      if (onExport) onExport(result.name)
    } catch (e) {
      setExportStatus('\u2717 Erro: ' + e.message)
    } finally {
      setExporting(false)
    }
  }

  const bgCss = BG_PRESETS.find((b) => b.key === slide.bg)?.css || BG_PRESETS[0].css
  const isStrength = slide.type === 'strength'
  const isSummary  = slide.type === 'summary'

  return (
    <div className="oved-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="oved-modal">
        {/* Header */}
        <div className="oved-header">
          <span className="oved-title">
            Editor de Overlay
            {initialOverlayName && (
              <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--text-muted)', marginLeft: 8 }}>
                {initialOverlayName.replace(/\.png$/i, '')}
              </span>
            )}
          </span>
          <button className="ghost icon" onClick={onClose}><X size={15} /></button>
        </div>

        <div className="oved-body">
          {loadingMeta && (
            <div style={{ padding: 24, color: 'var(--text-muted)', fontSize: 13 }}>Carregando dados do overlay…</div>
          )}
          {/* Left: Controls */}
          <div className="oved-controls" style={loadingMeta ? { display: 'none' } : undefined}>
            {/* Name + type */}
            <section className="oved-section">
              <div className="oved-row">
                <label>Nome do arquivo</label>
                <input type="text" value={slide.name}
                  onChange={(e) => update('name', e.target.value)} />
              </div>
              <div className="oved-row">
                <label>Tipo</label>
                <select value={slide.type} onChange={(e) => update('type', e.target.value)}>
                  <option value="running">Corrida</option>
                  <option value="strength">Força</option>
                  <option value="summary">Resumo</option>
                </select>
              </div>
            </section>

            {/* Chip */}
            <section className="oved-section">
              <div className="oved-section-title">Top Bar</div>
              <div className="oved-row">
                <label>Dia</label>
                <input type="text" value={slide.chip.day}
                  onChange={(e) => update('chip.day', e.target.value)}
                  placeholder="SEG, TER, SEMANA..." />
              </div>
              <div className="oved-row">
                <label>Tipo treino</label>
                <input type="text" value={slide.chip.type}
                  onChange={(e) => update('chip.type', e.target.value)} />
              </div>
            </section>

            {/* Background — apenas preview, não exportado */}
            <section className="oved-section">
              <div className="oved-section-title">
                Fundo do preview
                <span className="oved-bg-note">não vai no PNG</span>
              </div>
              <div className="oved-bg-grid">
                {BG_PRESETS.map((b) => (
                  <button
                    key={b.key}
                    className={`oved-bg-swatch ${slide.bg === b.key ? 'on' : ''}`}
                    style={{ background: b.css }}
                    title={b.label}
                    onClick={() => update('bg', b.key)}
                  >
                    <span>{b.label}</span>
                  </button>
                ))}
              </div>
            </section>

            {/* Ghost text */}
            <section className="oved-section">
              <div className="oved-section-title">Texto fantasma</div>
              <div className="oved-row">
                <label>Texto principal</label>
                <input type="text" value={slide.ghost.text}
                  onChange={(e) => update('ghost.text', e.target.value)} placeholder="13K" />
              </div>
              {!isStrength && (
                <div className="oved-row">
                  <label>Sub (corrida)</label>
                  <input type="text" value={slide.ghost.subtext || ''}
                    onChange={(e) => update('ghost.subtext', e.target.value)} placeholder="D+ 2684m" />
                </div>
              )}
              {isStrength && (
                <div className="oved-row">
                  <label>Label séries</label>
                  <input type="text" value={slide.ghost.seriesLabel || 'SÉRIES'}
                    onChange={(e) => update('ghost.seriesLabel', e.target.value)}
                    placeholder="SÉRIES" />
                </div>
              )}
              <div className="oved-row">
                <label>Opacidade ({Math.round(slide.ghost.opacity * 100)}%)</label>
                <input type="range" min="0" max="1" step="0.05"
                  value={slide.ghost.opacity}
                  onChange={(e) => update('ghost.opacity', parseFloat(e.target.value))} />
              </div>
            </section>

            {/* Summary header */}
            {isSummary && (
              <section className="oved-section">
                <div className="oved-section-title">Resumo header</div>
                <div className="oved-row">
                  <label>Título</label>
                  <input type="text" value={slide.sumHead || ''}
                    onChange={(e) => update('sumHead', e.target.value)} placeholder="Semana concluída" />
                </div>
              </section>
            )}

            {/* Stats */}
            <section className="oved-section">
              <div className="oved-section-title">
                Stats
              </div>
              {slide.stats.map((st, idx) => (
                <div key={st.id} className="oved-stat-row">
                  <div className="oved-stat-order">
                    <button className="ghost icon" onClick={() => moveStat(st.id, -1)} disabled={idx === 0}><ArrowUp size={9} /></button>
                    <button className="ghost icon" onClick={() => moveStat(st.id, 1)} disabled={idx === slide.stats.length - 1}><ArrowDown size={9} /></button>
                  </div>
                  <input type="text" value={st.value} onChange={(e) => updateStat(st.id, 'value', e.target.value)}
                    className="oved-stat-val" placeholder="Valor" />
                  <input type="text" value={st.unit}  onChange={(e) => updateStat(st.id, 'unit', e.target.value)}
                    className="oved-stat-unit" placeholder="un" />
                  <input type="text" value={st.label} onChange={(e) => updateStat(st.id, 'label', e.target.value)}
                    className="oved-stat-lbl" placeholder="Label" />
                  <label className="oved-stat-alt" title="Destaque">
                    <input type="checkbox" checked={st.isAlt} onChange={(e) => updateStat(st.id, 'isAlt', e.target.checked)} />
                    Alt
                  </label>
                  <button className="ghost icon" title="Inserir após" onClick={() => insertStatAfter(st.id)}><Plus size={11} /></button>
                  <button className="ghost icon" onClick={() => removeStat(st.id)}><Trash2 size={11} /></button>
                </div>
              ))}
            </section>

            {/* Zone */}
            <section className="oved-section">
              <div className="oved-section-title">
                Zona cardíaca
                <label style={{ textTransform: 'none', letterSpacing: 0 }}>
                  <input type="checkbox" checked={slide.hasZone}
                    onChange={(e) => update('hasZone', e.target.checked)} />
                </label>
              </div>
              {slide.hasZone && (
                <>
                  <div className="oved-zone-badges">
                    {ZONE_TYPES.map((z) => (
                      <button
                        key={z}
                        className={`oved-zbadge ${z} ${slide.zone?.badges?.includes(z) ? 'on' : ''}`}
                        onClick={() => toggleZoneBadge(z)}
                      >
                        {ZONE_LABELS[z]}
                      </button>
                    ))}
                  </div>
                  <div className="oved-row">
                    <label>BPM</label>
                    <input type="text" value={slide.zone?.bpm || ''}
                      onChange={(e) => setSlide((p) => ({ ...p, zone: { ...p.zone, bpm: e.target.value } }))}
                      placeholder="146 bpm" />
                  </div>
                </>
              )}
            </section>

            {/* Bot label */}
            <section className="oved-section">
              <div className="oved-row">
                <label>Data / rodapé</label>
                <input type="text" value={slide.botLabel}
                  onChange={(e) => update('botLabel', e.target.value)} placeholder="07 Abr" />
              </div>
            </section>

            {/* Export */}
            <div className="oved-actions">
              {exportStatus && <span className="oved-export-status">{exportStatus}</span>}
              <button className="primary" onClick={exportPng} disabled={exporting}>
                <Download size={13} /> {exporting ? 'Exportando...' : 'Exportar PNG'}
              </button>
            </div>
          </div>

          {/* Right: Preview */}
          <div className="oved-preview-wrap" style={loadingMeta ? { display: 'none' } : undefined}>
            <div className="oved-preview-label">Preview (360×360) — arraste os elementos</div>
            <div className="oved-frame" ref={previewRef}>
              <SlidePreview
                slide={slide} bgCss={bgCss} isStrength={isStrength} isSummary={isSummary}
                onPositionChange={(key, offset) =>
                  setSlide((p) => ({ ...p, positions: { ...(p.positions || {}), [key]: offset } }))
                }
              />
            </div>
            <div className="oved-preview-hint">
              PNG exportado é transparente no topo — o fundo acima é só pra visualizar. Gradiente escuro na base é parte do overlay.
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ── Draggable preview ───────────────────────────────────────────── */
// 540px canonical space. Preview=360px (×2/3). Canvas=1080px (×2).
const PV_SCALE = 360 / 540

function useDrag(onPositionChange) {
  const dragging = useRef(null)
  useEffect(() => {
    function onMove(e) {
      if (!dragging.current) return
      const { key, startX, startY, origDx, origDy } = dragging.current
      onPositionChange(key, {
        dx: Math.round(origDx + (e.clientX - startX) / PV_SCALE),
        dy: Math.round(origDy + (e.clientY - startY) / PV_SCALE),
      })
    }
    function onUp() { dragging.current = null }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp) }
  }, [onPositionChange])

  return useCallback((key, rawPos) => (e) => {
    e.preventDefault()
    e.stopPropagation()
    dragging.current = { key, startX: e.clientX, startY: e.clientY, origDx: rawPos.dx, origDy: rawPos.dy }
  }, [])
}

function SlidePreview({ slide, bgCss, isStrength, isSummary, onPositionChange }) {
  const chipClass    = isSummary ? 'ov-chip summary' : isStrength ? 'ov-chip forca' : 'ov-chip'
  const ghostOpacity = slide.ghost.opacity || 0.4
  const startDrag    = useDrag(onPositionChange)
  const pos          = slide.positions || {}

  // Returns inline style with transform + drag cursor for a given key
  function dragStyle(key, extra = {}) {
    const p = pos[key] || {}
    const dx = (p.dx || 0) * PV_SCALE
    const dy = (p.dy || 0) * PV_SCALE
    return { ...extra, transform: `translate(${dx}px,${dy}px)`, cursor: 'grab', userSelect: 'none' }
  }
  function raw(key) { return { dx: pos[key]?.dx || 0, dy: pos[key]?.dy || 0 } }

  return (
    <div className="ov-slide">
      <div className="ov-bg" style={{ background: bgCss }} />

      {/* Ghost — wrap with position:absolute inset:0 so children keep their own absolute coords */}
      <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
        <div style={dragStyle('ghost', { position: 'absolute', inset: 0, pointerEvents: 'all' })}
          onMouseDown={startDrag('ghost', raw('ghost'))}>
          {isStrength ? (
            <div className="ov-ghost-forca-wrap" style={{ opacity: ghostOpacity / 0.4 }}>
              <div className="ov-ghost-forca" style={{ opacity: ghostOpacity }}>{slide.ghost.text}</div>
              <div className="ov-ghost-series" style={{ opacity: ghostOpacity }}>{slide.ghost.seriesLabel || 'séries'}</div>
            </div>
          ) : (
            <>
              <div className="ov-ghost-main" style={{ opacity: ghostOpacity }}>{slide.ghost.text}</div>
              {slide.ghost.subtext && (
                <div className="ov-ghost-sub" style={{ opacity: ghostOpacity * 0.75 }}>{slide.ghost.subtext}</div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Chip */}
      <div className="ov-top-bar" style={dragStyle('chip')} onMouseDown={startDrag('chip', raw('chip'))}>
        <div className={chipClass}>
          <span className="ov-chip-day">{slide.chip.day}</span>
          <div className="ov-chip-sep" />
          <span className="ov-chip-type">{slide.chip.type}</span>
        </div>
        <div className="ov-isotipo">R</div>
      </div>

      {/* Bottom block */}
      <div className="ov-bot">
        {/* sumHead individually draggable */}
        {isSummary && slide.sumHead && (
          <div style={dragStyle('sumHead')} onMouseDown={startDrag('sumHead', raw('sumHead'))}>
            <div className="ov-sum-head">{slide.sumHead}</div>
          </div>
        )}

        {/* Stats row — each stat individually draggable */}
        <div className={`ov-stats${isSummary ? ' centered' : ''}`}>
          {slide.stats.map((st) => {
            const key = `stat_${st.id}`
            return (
              <div key={st.id}
                className={`ov-stat${st.isAlt ? ' alt' : ''}${isSummary ? ' centered-stat' : ''}`}
                style={dragStyle(key)}
                onMouseDown={startDrag(key, raw(key))}>
                <div className={`ov-sv${st.isAlt ? ' alt' : ''}`}>
                  {st.value}<span className="ov-u">{st.unit}</span>
                </div>
                <div className="ov-sl">{st.label}</div>
              </div>
            )
          })}
          {slide.hasZone && slide.zone && (
            <div className="ov-zone-col" style={dragStyle('zone')} onMouseDown={startDrag('zone', raw('zone'))}>
              {(slide.zone.badges || []).map((z) => (
                <div key={z} className={`ov-zbadge ${z}`}><div className="ov-zdot" />{z.toUpperCase()}</div>
              ))}
              {slide.zone.bpm && <div className="ov-zbpm">{slide.zone.bpm}</div>}
            </div>
          )}
        </div>

        {/* botLabel individually draggable */}
        <span className="ov-bot-label" style={dragStyle('botLabel')}
          onMouseDown={startDrag('botLabel', raw('botLabel'))}>
          {slide.botLabel}
        </span>
      </div>
    </div>
  )
}

/* ── Canvas renderer (exports 1080×1080 PNG) ───────────────────── */
function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = reject
    img.src = url
  })
}

async function renderToCanvas(slide, W, H) {
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  const S = W / 540  // 1080/540 = 2

  const _pos = slide.positions || {}
  function off(key) {
    const p = _pos[key] || {}
    return { dx: (p.dx || 0) * S, dy: (p.dy || 0) * S }
  }

  // Load logo (non-fatal)
  const logoImg = await loadImage('/api/brand/logo-icon-green.png').catch(() => null)

  ctx.clearRect(0, 0, W, H)

  // Bottom gradient
  const botGrad = ctx.createLinearGradient(0, H * 0.5, 0, H)
  botGrad.addColorStop(0,    'rgba(7,7,7,0)')
  botGrad.addColorStop(0.32, 'rgba(7,7,7,0.30)')
  botGrad.addColorStop(0.62, 'rgba(7,7,7,0.78)')
  botGrad.addColorStop(1,    'rgba(7,7,7,0.95)')
  ctx.fillStyle = botGrad
  ctx.fillRect(0, 0, W, H)

  const isStrength = slide.type === 'strength'
  const isSummary  = slide.type === 'summary'
  const op = slide.ghost.opacity ?? 0.4

  // Ghost text
  if (slide.ghost.text) {
    const gOff = off('ghost')
    ctx.save()
    if (isStrength) {
      ctx.textAlign = 'right'
      ctx.font = `700 ${130 * S}px 'Space Grotesk', 'Inter', sans-serif`
      ctx.fillStyle = `rgba(255,255,255,${op})`
      ctx.fillText(slide.ghost.text, W + 4 * S + gOff.dx, H - 108 * S + gOff.dy)
      ctx.font = `700 ${19 * S}px 'Space Grotesk', sans-serif`
      ctx.fillText((slide.ghost.seriesLabel || 'SÉRIES').toUpperCase(), W + 0 * S + gOff.dx, H - 108 * S + 25 * S + gOff.dy)
    } else {
      ctx.textAlign = 'right'
      ctx.font = `700 ${150 * S}px 'Space Grotesk', 'Inter', sans-serif`
      ctx.fillStyle = `rgba(255,255,255,${op})`
      ctx.fillText(slide.ghost.text, W + 8 * S + gOff.dx, H - 215 * S + gOff.dy)
      if (slide.ghost.subtext) {
        ctx.font = `700 ${64 * S}px 'Space Grotesk', sans-serif`
        ctx.fillStyle = `rgba(255,255,255,${op * 0.75})`
        ctx.fillText(slide.ghost.subtext, W + 8 * S + gOff.dx, H - 148 * S + gOff.dy)
      }
    }
    ctx.restore()
  }

  // Chip (top-left pill) + isotipo logo (top-right)
  {
    const cOff = off('chip')
    const chipX = 18 * S + cOff.dx, chipY = 18 * S + cOff.dy
    const chipH = 36 * S, chipPadX = 13 * S
    const chipR = chipH / 2

    ctx.save()
    ctx.font = `700 ${11 * S}px 'Space Grotesk', sans-serif`
    const dayW = ctx.measureText(slide.chip.day).width
    ctx.font = `500 ${10.5 * S}px 'Inter', sans-serif`
    const typeW = ctx.measureText(slide.chip.type).width
    const dotR = 1.5 * S  // separator dot radius
    const sepW = dotR * 2 + 6 * S  // dot + margins
    const totalW = chipPadX + dayW + sepW + typeW + chipPadX
    const chipW = Math.max(totalW, 80 * S)

    ctx.fillStyle = isSummary ? 'rgba(34,197,94,0.22)' : 'rgba(8,8,8,0.6)'
    roundRect(ctx, chipX, chipY, chipW, chipH, chipR)
    ctx.fill()
    ctx.strokeStyle = isSummary ? 'rgba(34,197,94,0.6)' : 'rgba(255,255,255,0.09)'
    ctx.lineWidth = 1
    roundRect(ctx, chipX, chipY, chipW, chipH, chipR)
    ctx.stroke()

    const dayColor = isSummary ? '#4ade80' : isStrength ? '#60a5fa' : '#22c55e'
    ctx.fillStyle = dayColor
    ctx.font = `700 ${11 * S}px 'Space Grotesk', sans-serif`
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillText(slide.chip.day, chipX + chipPadX, chipY + chipH / 2)

    // separator dot
    const dotX = chipX + chipPadX + dayW + 3 * S + dotR
    ctx.fillStyle = 'rgba(255,255,255,0.22)'
    ctx.beginPath()
    ctx.arc(dotX, chipY + chipH / 2, dotR, 0, Math.PI * 2)
    ctx.fill()

    ctx.fillStyle = 'rgba(255,255,255,0.6)'
    ctx.font = `500 ${10.5 * S}px 'Inter', sans-serif`
    ctx.fillText(slide.chip.type, chipX + chipPadX + dayW + sepW, chipY + chipH / 2)
    ctx.restore()

    // Logo isotipo (top-right, white tinted)
    if (logoImg) {
      const logoSize = 32 * S
      const logoX = W - 18 * S - logoSize + cOff.dx
      const logoY = chipY
      ctx.save()
      ctx.globalAlpha = 0.9
      // Tint white: draw colored filter via composite
      ctx.filter = 'brightness(0) invert(1)'
      ctx.drawImage(logoImg, logoX, logoY, logoSize, logoSize)
      ctx.filter = 'none'
      ctx.restore()
    }
  }

  // Stats row
  {
    ctx.save()
    const botPad = 17 * S
    const statsH = 50 * S
    const baseY  = H - botPad - 14 * S - statsH

    // Measure each stat block width for centering (summary) or equal spacing
    const statFontVal = (isAlt) => `700 ${(isAlt ? 32 : 21) * S}px 'Space Grotesk', sans-serif`
    const statFontLbl = `400 ${9 * S}px 'Inter', sans-serif`

    // For summary: measure content widths to center the whole block
    let statWidths = []
    if (isSummary) {
      slide.stats.forEach((st) => {
        ctx.font = statFontVal(st.isAlt)
        const vw = ctx.measureText(st.value).width
        let uw = 0
        if (st.unit) {
          ctx.font = `700 ${12 * S}px 'Space Grotesk', sans-serif`
          uw = ctx.measureText(st.unit).width + 2
        }
        ctx.font = statFontLbl
        const lw = ctx.measureText(st.label.toUpperCase()).width
        statWidths.push(Math.max(vw + uw, lw) + 10 * S)
      })
    }

    const statCount = slide.stats.length + (slide.hasZone ? 0.6 : 0)
    const equalStatW = (W - 36 * S) / statCount
    let baseX
    if (isSummary) {
      const sepTotalW = (slide.stats.length - 1) * 1  // 1px separators
      const totalStatsW = statWidths.reduce((a, b) => a + b, 0) + sepTotalW + 32 * S * (slide.stats.length - 1)
      baseX = (W - totalStatsW) / 2
    } else {
      baseX = 18 * S
    }

    let curX = baseX
    slide.stats.forEach((st, i) => {
      const sOff = off(`stat_${st.id}`)
      const colW = isSummary ? (statWidths[i] + 32 * S) : equalStatW
      const x    = (isSummary ? curX : baseX + i * equalStatW) + sOff.dx
      const y    = baseY + sOff.dy
      if (isSummary) curX += colW

      if (i > 0) {
        ctx.strokeStyle = 'rgba(255,255,255,0.09)'
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(x, y + 5 * S)
        ctx.lineTo(x, y + statsH - 5 * S)
        ctx.stroke()
      }

      const isAlt = st.isAlt
      ctx.fillStyle = '#fff'
      ctx.font = statFontVal(isAlt)
      ctx.textAlign = isSummary ? 'center' : 'left'
      ctx.textBaseline = 'top'
      const cx = isSummary ? x + (statWidths[i] || equalStatW) / 2 : x + 5 * S
      ctx.fillText(st.value, cx, y + (isAlt ? 0 : 5 * S))
      if (st.unit && !isSummary) {
        ctx.font = `700 ${12 * S}px 'Space Grotesk', sans-serif`
        ctx.fillStyle = 'rgba(255,255,255,0.38)'
        ctx.textAlign = 'left'
        ctx.fillText(st.unit, x + 5 * S + ctx.measureText(st.value).width + 2, y + 10 * S)
      }
      ctx.font = statFontLbl
      ctx.fillStyle = 'rgba(255,255,255,0.36)'
      ctx.textAlign = isSummary ? 'center' : 'left'
      ctx.textBaseline = 'top'
      ctx.fillText(st.label.toUpperCase(), cx, y + (isAlt ? 38 * S : 27 * S))
    })

    // Zone badges
    if (slide.hasZone && slide.zone?.badges?.length) {
      const zOff = off('zone')
      const zoneColors = {
        z1: { bg: 'rgba(96,165,250,.13)', border: 'rgba(96,165,250,.3)', text: '#93c5fd', dot: '#60a5fa' },
        z2: { bg: 'rgba(34,197,94,.13)',  border: 'rgba(34,197,94,.3)',  text: '#4ade80', dot: '#22c55e' },
        z3: { bg: 'rgba(251,191,36,.13)', border: 'rgba(251,191,36,.3)', text: '#fde68a', dot: '#fbbf24' },
        z4: { bg: 'rgba(249,115,22,.13)', border: 'rgba(249,115,22,.3)', text: '#fdba74', dot: '#f97316' },
      }
      const zx = (isSummary ? curX : baseX + slide.stats.length * equalStatW) + zOff.dx
      let zy = baseY + zOff.dy
      slide.zone.badges.forEach((z) => {
        const c = zoneColors[z] || zoneColors.z2
        const bW = 40 * S, bH = 18 * S
        ctx.fillStyle = c.bg
        roundRect(ctx, zx + 13 * S, zy, bW, bH, bH / 2); ctx.fill()
        ctx.strokeStyle = c.border; ctx.lineWidth = 1
        roundRect(ctx, zx + 13 * S, zy, bW, bH, bH / 2); ctx.stroke()
        ctx.fillStyle = c.dot
        ctx.beginPath(); ctx.arc(zx + 21 * S, zy + bH / 2, 2 * S, 0, Math.PI * 2); ctx.fill()
        ctx.fillStyle = c.text
        ctx.font = `600 ${10 * S}px 'Inter', sans-serif`
        ctx.textBaseline = 'middle'; ctx.textAlign = 'left'
        ctx.fillText(z.toUpperCase(), zx + 26 * S, zy + bH / 2)
        zy += bH + 3 * S
      })
      if (slide.zone.bpm) {
        ctx.fillStyle = 'rgba(255,255,255,0.38)'
        ctx.font = `700 ${10 * S}px 'Space Grotesk', sans-serif`
        ctx.textAlign = 'right'; ctx.textBaseline = 'top'
        ctx.fillText(slide.zone.bpm, zx + 71 * S, zy + 3 * S)
      }
    }

    // sumHead
    if (isSummary && slide.sumHead) {
      const shOff = off('sumHead')
      ctx.fillStyle = '#22c55e'
      ctx.font = `700 ${9.5 * S}px 'Space Grotesk', sans-serif`
      ctx.textAlign = 'center'; ctx.textBaseline = 'bottom'
      ctx.globalAlpha = 0.85
      ctx.fillText(slide.sumHead.toUpperCase(), W / 2 + shOff.dx, baseY - 8 * S + shOff.dy)
      ctx.globalAlpha = 1
    }

    ctx.restore()
  }

  // Bot label
  {
    const blOff = off('botLabel')
    ctx.save()
    ctx.fillStyle = 'rgba(255,255,255,0.20)'
    ctx.font = `400 ${9 * S}px 'Inter', sans-serif`
    ctx.textAlign = 'left'; ctx.textBaseline = 'bottom'
    ctx.fillText(slide.botLabel.toUpperCase(), 18 * S + blOff.dx, H - 17 * S + blOff.dy)
    ctx.restore()
  }

  return canvas
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + w - r, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + r)
  ctx.lineTo(x + w, y + h - r)
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  ctx.lineTo(x + r, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}
