import { create } from 'zustand'

export const useStore = create((set, get) => ({
  view: 'sessions',
  sessions: [],
  formats: [],
  activeSessionId: null,
  activeProjectId: null,   // projeto pai da sessão aberta no editor
  plan: null,
  activeVideoIdx: null,
  status: null,
  renderJob: null,

  // Editor UX state
  cropEditing: false,
  setCropEditing: (v) => set({ cropEditing: !!v }),
  toggleCropEditing: () => set((s) => ({ cropEditing: !s.cropEditing })),

  // NLE timeline
  timelineZoom: 60,            // px per second
  setTimelineZoom: (z) => set({ timelineZoom: Math.max(10, Math.min(400, z)) }),

  // Multi-clip selection
  selectedClips: new Set(),
  toggleClipSelected: (vidx) => {
    const s = new Set(get().selectedClips)
    if (s.has(vidx)) s.delete(vidx)
    else s.add(vidx)
    set({ selectedClips: s })
  },
  clearSelection: () => set({ selectedClips: new Set() }),
  selectAll: () => {
    const plan = get().plan
    if (!plan) return
    const all = new Set(plan.videos.filter((v) => v.clip && v.clip.enabled !== false).map((v) => v.video_idx))
    set({ selectedClips: all })
  },
  applyBulkDuration: (durSec) => {
    const { plan, selectedClips } = get()
    if (!plan || !selectedClips.size) return
    const dur = parseFloat(durSec)
    if (!isFinite(dur) || dur <= 0) return
    const videos = plan.videos.map((v) => {
      if (!v.clip || !selectedClips.has(v.video_idx)) return v
      const maxEnd = v.duration || (v.clip.start + dur)
      const newEnd = Math.min(v.clip.start + dur, maxEnd)
      return { ...v, clip: { ...v.clip, end: Math.round(newEnd * 100) / 100 } }
    })
    set({ plan: { ...plan, videos }, selectedClips: new Set() })
  },

  /** Set ALL enabled clips to the same duration (no selection needed). */
  setAllClipsDuration: (durSec) => {
    const plan = get().plan
    if (!plan) return
    const dur = parseFloat(durSec)
    if (!isFinite(dur) || dur <= 0) return
    const videos = plan.videos.map((v) => {
      if (!v.clip || v.clip.enabled === false) return v
      const maxEnd = v.duration || (v.clip.start + dur)
      const newEnd = Math.min(v.clip.start + dur, maxEnd)
      return { ...v, clip: { ...v.clip, end: Math.round(newEnd * 100) / 100 } }
    })
    set({ plan: { ...plan, videos } })
  },

  /** Set individual clip duration (keeps start, adjusts end). */
  setClipDuration: (vidx, durSec) => {
    const plan = get().plan
    if (!plan) return
    const dur = parseFloat(durSec)
    if (!isFinite(dur) || dur <= 0) return
    const videos = plan.videos.map((v) => {
      if (v.video_idx !== vidx || !v.clip) return v
      const maxEnd = v.duration || (v.clip.start + dur)
      const newEnd = Math.min(v.clip.start + dur, maxEnd)
      return { ...v, clip: { ...v.clip, end: Math.round(newEnd * 100) / 100 } }
    })
    set({ plan: { ...plan, videos } })
  },

  /** Set target total duration — distributes proportionally across enabled clips. */
  setTotalDuration: (targetSec) => {
    const plan = get().plan
    if (!plan) return
    const target = parseFloat(targetSec)
    if (!isFinite(target) || target <= 0) return

    // Collect enabled clips with their current durations
    const enabled = plan.videos
      .map((v, i) => ({ v, i, dur: v.clip && v.clip.enabled !== false ? Math.max(0, v.clip.end - v.clip.start) : 0 }))
      .filter((e) => e.dur > 0)
    const currentTotal = enabled.reduce((a, e) => a + e.dur, 0)
    if (currentTotal <= 0) return

    const ratio = target / currentTotal
    const vidxSet = new Set(enabled.map((e) => e.v.video_idx))

    const videos = plan.videos.map((v) => {
      if (!v.clip || !vidxSet.has(v.video_idx)) return v
      const oldDur = Math.max(0, v.clip.end - v.clip.start)
      const newDur = Math.max(0.2, oldDur * ratio)
      const maxEnd = v.duration || (v.clip.start + newDur)
      const newEnd = Math.min(v.clip.start + newDur, maxEnd)
      return { ...v, clip: { ...v.clip, end: Math.round(newEnd * 100) / 100 } }
    })
    set({ plan: { ...plan, videos } })
  },

  // Upload / new project flow
  uploadProgress: null,        // { files: [{name, size, uploaded}], status }
  setUploadProgress: (p) => set({ uploadProgress: p }),
  newProjectTemplate: null,
  setNewProjectTemplate: (t) => set({ newProjectTemplate: t }),

  setStatus: (msg, level = 'ok') => set({ status: msg ? { msg, level } : null }),

  setView: (view) => set({ view }),
  setSessions: (sessions) => set({ sessions }),
  setFormats: (formats) => set({ formats }),

  openEditor: (session_id, project_id = null) =>
    set({ view: 'editor', activeSessionId: session_id, activeProjectId: project_id, plan: null, activeVideoIdx: null, cropEditing: false, selectedClips: new Set() }),
  closeEditor: () => {
    const projectId = get().activeProjectId
    set({ view: 'sessions', activeSessionId: null, activeProjectId: null, plan: null, activeVideoIdx: null, cropEditing: false, selectedClips: new Set(), returnToProject: projectId })
  },
  returnToProject: null,
  clearReturnToProject: () => set({ returnToProject: null }),

  // Summary curation view — keyed to the parent project id
  openSummary: (project_id) =>
    set({ view: 'summary', activeProjectId: project_id }),
  closeSummary: () => {
    const projectId = get().activeProjectId
    set({ view: 'sessions', activeProjectId: null, returnToProject: projectId })
  },

  setPlan: (plan) => {
    if (plan?.videos) {
      plan.videos.forEach((v) => {
        const c = v?.clip
        if (c && c.crop_size != null && c.crop_w == null) {
          c.crop_w = c.crop_size
          c.crop_h = c.crop_size
        }
      })
    }
    set({
      plan,
      activeVideoIdx:
        plan?.videos?.find((v) => v.clip)?.video_idx ?? null,
    })
  },

  setActiveVideo: (idx) => set({ activeVideoIdx: idx }),

  updateClip: (vidx, patch) => {
    const plan = get().plan
    if (!plan) return
    const videos = plan.videos.map((v) =>
      v.video_idx === vidx && v.clip ? { ...v, clip: { ...v.clip, ...patch } } : v
    )
    set({ plan: { ...plan, videos } })
  },

  updateConfig: (patch) => {
    const plan = get().plan
    if (!plan) return
    set({ plan: { ...plan, config: { ...plan.config, ...patch } } })
  },

  setOutputFormat: (fmt) => {
    const plan = get().plan
    if (!plan) return
    set({ plan: { ...plan, output_format: fmt } })
  },

  setOverlayEnabled: (v) => {
    const plan = get().plan
    if (!plan) return
    set({ plan: { ...plan, overlay_enabled: !!v } })
  },

  setPlanOverlay: (overlay) => {
    const plan = get().plan
    if (!plan) return
    set({ plan: { ...plan, overlay: overlay || null, overlay_bust: Date.now() } })
  },

  // Per-video overlay/profile/day mutations (Fase 2 + 5)
  setVideoOverlay: (vidx, overlay) => {
    const plan = get().plan
    if (!plan) return
    const videos = plan.videos.map((v) =>
      v.video_idx === vidx ? { ...v, overlay: overlay || null } : v
    )
    set({ plan: { ...plan, videos } })
  },

  setVideoProfile: (vidx, profile) => {
    const plan = get().plan
    if (!plan) return
    const videos = plan.videos.map((v) =>
      v.video_idx === vidx ? { ...v, profile } : v
    )
    set({ plan: { ...plan, videos } })
  },

  setVideoDay: (vidx, day) => {
    const plan = get().plan
    if (!plan) return
    const videos = plan.videos.map((v) =>
      v.video_idx === vidx ? { ...v, day } : v
    )
    set({ plan: { ...plan, videos } })
  },

  replaceVideoClip: (vidx, newClip) => {
    const plan = get().plan
    if (!plan) return
    const videos = plan.videos.map((v) =>
      v.video_idx === vidx ? { ...v, clip: newClip } : v
    )
    set({ plan: { ...plan, videos } })
  },

  setRenderJob: (j) => set({ renderJob: j }),

  // Reorder: move fromVidx before insertBeforeVidx (null = to end)
  reorderVideos: (fromVidx, insertBeforeVidx) => {
    const plan = get().plan
    if (!plan) return
    const videos  = [...plan.videos]
    const fromPos = videos.findIndex((v) => v.video_idx === fromVidx)
    if (fromPos === -1) return
    const [item] = videos.splice(fromPos, 1)
    if (insertBeforeVidx == null) {
      videos.push(item)
    } else {
      const toPos = videos.findIndex((v) => v.video_idx === insertBeforeVidx)
      videos.splice(toPos === -1 ? videos.length : toPos, 0, item)
    }
    set({ plan: { ...plan, videos } })
  },

  removeVideo: (vidx) => {
    const plan = get().plan
    if (!plan) return
    const videos = plan.videos.filter((v) => v.video_idx !== vidx)
    // Se removeu o ativo, ativa o próximo habilitado ou qualquer outro
    const stillActive = videos.find((v) => v.video_idx === get().activeVideoIdx)
    const nextActive = stillActive
      ? get().activeVideoIdx
      : (videos.find((v) => v.clip && v.clip.enabled !== false)?.video_idx ?? null)
    set({ plan: { ...plan, videos }, activeVideoIdx: nextActive })
  },

  duplicateVideo: (vidx, insertBeforeVidx = null) => {
    const plan = get().plan
    if (!plan) return
    const src = plan.videos.find((v) => v.video_idx === vidx)
    if (!src) return
    const newIdx   = Math.max(...plan.videos.map((v) => v.video_idx)) + 1
    const newVideo = { ...src, video_idx: newIdx, clip: src.clip ? { ...src.clip } : null }
    const videos   = [...plan.videos]
    const insertAt = insertBeforeVidx != null
      ? videos.findIndex((v) => v.video_idx === insertBeforeVidx)
      : videos.length
    videos.splice(insertAt === -1 ? videos.length : insertAt, 0, newVideo)
    set({ plan: { ...plan, videos }, activeVideoIdx: newIdx })
  },
}))

export const activeVideo = (state) =>
  state.plan?.videos.find((v) => v.video_idx === state.activeVideoIdx) ?? null

/** Global timeline map — concats enabled clips in plan order. */
export function globalTimeMap(plan) {
  if (!plan) return []
  let offset = 0
  const out = []
  for (const v of plan.videos) {
    const c = v.clip
    if (!c || !c.enabled) continue
    const dur = Math.max(0, c.end - c.start)
    out.push({ video_idx: v.video_idx, globalStart: offset, globalEnd: offset + dur, dur, clip: c, video: v })
    offset += dur
  }
  return out
}

export function totalDuration(plan) {
  return globalTimeMap(plan).reduce((a, b) => a + b.dur, 0)
}

/** Effective display dims — eff_w/eff_h já são pós-rotação (detect.py faz o swap). */
export function effDims(clip) {
  return {
    effW: +(clip?.eff_w || 0),
    effH: +(clip?.eff_h || 0),
  }
}

/** Client-side crop compute — mirrors pipeline/detect.py `compute_crop`. */
export function computeCropLocal({ eff_w, eff_h, subject_x, subject_y }, aspect, zoom) {
  const effW = +eff_w, effH = +eff_h
  const sx = +subject_x || effW / 2
  const sy = +subject_y || effH / 2
  let maxW, maxH
  if (effW / effH > aspect) { maxH = effH; maxW = effH * aspect }
  else                      { maxW = effW; maxH = effW / aspect }
  const cw = Math.round(Math.max(40, maxW * zoom))
  const ch = Math.round(Math.max(40, maxH * zoom))
  const cx = Math.round(Math.max(0, Math.min(sx - cw / 2, effW - cw)))
  const cy = Math.round(Math.max(0, Math.min(sy - ch / 2, effH - ch)))
  return { crop_w: cw, crop_h: ch, crop_x: cx, crop_y: cy }
}

/**
 * Zoom keeping current crop CENTER fixed — no re-centering on subject.
 * Uses orientation-aware effective dims.
 */
export function zoomCropLocal(clip, aspect, zoom) {
  const { effW, effH } = effDims(clip)
  let maxW, maxH
  if (effW / effH > aspect) { maxH = effH; maxW = effH * aspect }
  else                      { maxW = effW; maxH = effW / aspect }
  const cw = Math.round(Math.max(40, maxW * zoom))
  const ch = Math.round(Math.max(40, maxH * zoom))
  const centerX = (+(clip.crop_x) || 0) + (+(clip.crop_w) || cw) / 2
  const centerY = (+(clip.crop_y) || 0) + (+(clip.crop_h) || ch) / 2
  const cx = Math.round(Math.max(0, Math.min(centerX - cw / 2, effW - cw)))
  const cy = Math.round(Math.max(0, Math.min(centerY - ch / 2, effH - ch)))
  return { crop_w: cw, crop_h: ch, crop_x: cx, crop_y: cy }
}

/**
 * Fit = largest centered crop with target aspect.
 * Uses orientation-aware effective dims from clip.orient_code.
 */
export function fitCropLocal(clip, aspect) {
  const { effW, effH } = effDims(clip)
  let fitW, fitH
  if (effW / effH > aspect) { fitH = effH; fitW = Math.round(effH * aspect) }
  else                      { fitW = effW; fitH = Math.round(effW / aspect) }
  return {
    crop_w: fitW,
    crop_h: fitH,
    crop_x: Math.round((effW - fitW) / 2),
    crop_y: Math.round((effH - fitH) / 2),
  }
}
