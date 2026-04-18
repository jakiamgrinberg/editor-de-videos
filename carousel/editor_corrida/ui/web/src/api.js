const base = ''

async function req(path, opts = {}) {
  const r = await fetch(base + path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  })
  if (!r.ok) {
    const text = await r.text().catch(() => '')
    throw new Error(`${r.status} ${r.statusText}${text ? ': ' + text : ''}`)
  }
  const ct = r.headers.get('content-type') || ''
  return ct.includes('application/json') ? r.json() : r.text()
}

function basename(p) {
  if (!p) return ''
  return p.split(/[\\/]/).pop()
}

export const api = {
  req,
  listSessions:  () => req('/api/sessions'),
  listOverlays:  () => req('/api/overlays'),
  listFormats:   () => req('/api/formats'),
  listProfiles:  () => req('/api/profiles'),
  defaultConfig: () => req('/api/config/defaults'),

  getPlan: (id) => req(`/api/sessions/${id}/plan`),
  putPlan: (id, plan) => req(`/api/sessions/${id}/plan`, {
    method: 'PUT', body: JSON.stringify(plan),
  }),

  analyze: (id, opts = {}) => req(`/api/sessions/${id}/analyze`, {
    method: 'POST',
    body: JSON.stringify({
      config:          opts.config || {},
      output_format:   opts.output_format,
      overlay_enabled: opts.overlay_enabled,
      profile:         opts.profile,
      manifest:        opts.manifest,
      summary:         opts.summary,
    }),
  }),

  reanalyzeVideo: (id, vidx, { profile, overlay, day } = {}) =>
    req(`/api/sessions/${id}/reanalyze_video`, {
      method: 'POST',
      body: JSON.stringify({ video_idx: vidx, profile, overlay, day }),
    }),

  cancelJob: (jobId) => req(`/api/jobs/${jobId}/cancel`, { method: 'POST' }),

  render: (id, opts = {}) => req(`/api/sessions/${id}/render`, {
    method: 'POST',
    body: JSON.stringify(opts),
  }),
  preview: (id, vidx) => req(`/api/sessions/${id}/preview/${vidx}`, { method: 'POST' }),
  recomputeCrop: (id, vidx, zoom) => req(`/api/sessions/${id}/recompute_crop`, {
    method: 'POST', body: JSON.stringify({ video_idx: vidx, zoom }),
  }),
  jobStatus: (jobId) => req(`/api/jobs/${jobId}`),

  // ─── Project creation: parallel upload flow ─────────────────────────
  initSession: (sessionName, template) => req('/api/sessions/init', {
    method: 'POST',
    body: JSON.stringify({ session_name: sessionName, template }),
  }),

  /** Upload a single file with progress callback. Returns Promise. */
  uploadFile: (sessionId, file, onProgress) => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const fd = new FormData()
    fd.append('file', file, file.name)
    xhr.open('POST', `/api/sessions/${sessionId}/upload_file`)
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(e.loaded, e.total)
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try { resolve(JSON.parse(xhr.responseText)) } catch { resolve({}) }
      } else {
        reject(new Error(`HTTP ${xhr.status}: ${xhr.responseText}`))
      }
    }
    xhr.onerror = () => reject(new Error('Falha de rede'))
    xhr.send(fd)
  }),

  /** Upload PNG overlay → appears in dropdown for any project. */
  uploadOverlay: (file) => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const fd = new FormData()
    fd.append('overlay', file, file.name)
    xhr.open('POST', '/api/overlays/upload')
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try { resolve(JSON.parse(xhr.responseText)) } catch { resolve({}) }
      } else {
        reject(new Error(`HTTP ${xhr.status}: ${xhr.responseText}`))
      }
    }
    xhr.onerror = () => reject(new Error('Falha de rede'))
    xhr.send(fd)
  }),

  analyzeIncremental: (sessionId, files, manifest) =>
    req(`/api/sessions/${sessionId}/analyze_incremental`, {
      method: 'POST',
      body: JSON.stringify({ files, manifest }),
    }),

  splitByManifest: (sessionId) =>
    req(`/api/sessions/${sessionId}/split_by_manifest`, { method: 'POST' }),

  saveManifest: (sessionId, manifest) =>
    req(`/api/sessions/${sessionId}/save_manifest`, {
      method: 'POST',
      body: JSON.stringify(manifest),
    }),

  renderSummary: (sessionId, summaryCfg) =>
    req(`/api/sessions/${sessionId}/render_summary`, {
      method: 'POST',
      body: JSON.stringify({ summary_cfg: summaryCfg }),
    }),

  // Summary curation — dry-run preview, persist curation, thumbs, clip previews
  summaryPreview: (sessionId, body) =>
    req(`/api/sessions/${sessionId}/summary_preview`, {
      method: 'POST',
      body: JSON.stringify(body || {}),
    }),

  saveSummaryCuration: (sessionId, curation) =>
    req(`/api/sessions/${sessionId}/summary_curation`, {
      method: 'POST',
      body: JSON.stringify(curation || {}),
    }),

  buildSummarySession: (sessionId, payload) =>
    req(`/api/sessions/${sessionId}/build_summary_session`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),

  summaryThumbUrl: (childId, vidx, at) =>
    `/api/sessions/${encodeURIComponent(childId)}/summary_thumb`
    + `?video_idx=${vidx}&at=${Number(at).toFixed(2)}`,

  summaryClipPreviewUrl: (childId, vidx, start, end) =>
    `/api/sessions/${encodeURIComponent(childId)}/summary_clip_preview`
    + `?video_idx=${vidx}&start=${Number(start).toFixed(2)}&end=${Number(end).toFixed(2)}`,

  deleteSession: (sessionId) =>
    req(`/api/sessions/${sessionId}`, { method: 'DELETE' }),

  // Legacy single-shot create — kept for back-compat if anything still uses it.
  createSession: async (files, { template, session_name, output_format, overlay_file }) => {
    const form = new FormData()
    form.append('session_name', session_name)
    form.append('template', template)
    if (output_format) form.append('output_format', output_format)
    for (const f of files) form.append('files', f, f.name)
    if (overlay_file) form.append('overlay', overlay_file, overlay_file.name)
    const r = await fetch('/api/sessions/create', { method: 'POST', body: form })
    if (!r.ok) throw new Error(`${r.status}: ${await r.text()}`)
    return r.json()
  },

  // ─── Clip library ────────────────────────────────────────────────────────
  library: {
    list:    (filters = {}) => req(`/api/library?${new URLSearchParams(
      Object.fromEntries(Object.entries(filters).filter(([, v]) => v))
    )}`),
    stream:  (id) => `/api/library/${id}/stream`,
    thumb:   (id) => `/api/library/${id}/thumb`,
    project: (clipIds, opts = {}) => req('/api/library/project', {
      method: 'POST',
      body: JSON.stringify({ clip_ids: clipIds, ...opts }),
    }),
    remove:  (id) => req(`/api/library/${id}`, { method: 'DELETE' }),
    clearCache: () => req('/api/library/cache', { method: 'DELETE' }),
  },

  videoUrl:           (id, filename) => `/api/sessions/${id}/video/${encodeURIComponent(filename)}`,
  previewUrl:         (id, vidx) => `/api/sessions/${id}/preview_file/${vidx}`,
  outputUrl:          (id, fmt) => `/api/sessions/${id}/output${fmt ? `?format=${fmt}` : ''}`,
  getOverlayMeta:  (name) => req(`/api/overlays/meta/${encodeURIComponent(name)}`),
  putOverlayMeta:  (name, data) => req(`/api/overlays/meta/${encodeURIComponent(name)}`, {
    method: 'PUT', body: JSON.stringify(data),
  }),
  getHtmlSlides:   () => req('/api/overlays/html-slides'),

  overlayUrl:         (session_id) => `/api/overlays/${session_id}.png`,
  overlayUrlByName:   (name) => `/api/overlays/${encodeURIComponent(name)}`,
  overlayUrlFromPath: (absPath) => absPath ? `/api/overlays/${encodeURIComponent(basename(absPath))}` : null,
  sessionThumb:       (id) => `/api/sessions/${id}/preview_thumb`,
  clipThumb:          (id, vidx, start) => `/api/sessions/${id}/thumb/${vidx}${start != null ? `?t=${Math.round(start * 100)}` : ''}`,
}

/** Poll a job until it completes. `onUpdate` fires every tick. */
export async function waitJob(jobId, onUpdate) {
  while (true) {
    const j = await api.jobStatus(jobId)
    if (onUpdate) onUpdate(j)
    if (j.status !== 'running') return j
    await new Promise((r) => setTimeout(r, 600))
  }
}

/** Concurrency-limited Promise.all. */
export async function pMap(items, mapper, concurrency = 3) {
  const results = new Array(items.length)
  let cursor = 0
  async function worker() {
    while (true) {
      const i = cursor++
      if (i >= items.length) return
      results[i] = await mapper(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker))
  return results
}
