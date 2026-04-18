/**
 * Project templates — preset pipeline configs for common project types.
 * Each template defines the default analysis config, output format, default
 * detection profile, and UI behaviour (calendar vs flat dropzone).
 */

export const TEMPLATES = {
  workout_week: {
    id: 'workout_week',
    label: 'Semana de Treinos',
    icon: '🗓️',
    description: 'Calendário 7 dias, 1+ treinos por dia, overlay por treino',
    config: { CLIP_MIN: 2.5, CLIP_MAX: 3.5, VIDEO_EDGE_SKIP: 3.0, ZOOM_FACTOR: 0.9 },
    output_format: 'feed_1x1',
    default_profile: 'running',
    overlay_required: true,
    weekly_calendar: true,
    has_summary: true,
    skip_pose: true,
    min_videos: 1,
    hint: 'Cada treino tem seu overlay. Resumo da semana é gerado automático',
  },
  single_video: {
    id: 'single_video',
    label: 'Vídeo Único',
    icon: '🎬',
    description: 'Melhores momentos de 1 vídeo só, vertical pra stories',
    config: { CLIP_MIN: 1.5, CLIP_MAX: 4.0, VIDEO_EDGE_SKIP: 2.0, ZOOM_FACTOR: 0.85 },
    output_format: 'stories_9x16',
    default_profile: 'running',
    overlay_required: false,
    min_videos: 1,
    max_videos: 1,
    hint: 'Manda 1 vídeo, pipeline corta nos melhores momentos',
  },
  quick_reel: {
    id: 'quick_reel',
    label: 'Reel Rápido',
    icon: '⚡',
    description: 'Cortes curtos, ritmo acelerado pra Reels/TikTok',
    config: { CLIP_MIN: 0.8, CLIP_MAX: 1.8, VIDEO_EDGE_SKIP: 1.5, ZOOM_FACTOR: 0.8 },
    output_format: 'stories_9x16',
    default_profile: 'running',
    overlay_required: false,
    skip_pose: true,
    min_videos: 2,
    hint: 'Vários vídeos, cortes de ~1s cada, energia alta',
  },
  strength_session: {
    id: 'strength_session',
    label: 'Sessão de Força',
    icon: '💪',
    description: 'Treino de academia — pose nítida, filtra câmera tremida',
    config: { CLIP_MIN: 3.0, CLIP_MAX: 6.0, VIDEO_EDGE_SKIP: 3.0 },
    output_format: 'feed_1x1',
    default_profile: 'strength',
    overlay_required: false,
    min_videos: 1,
    hint: 'Perfil força: detecta pose nítida e filtra movimento global de câmera',
  },
  youtube_montage: {
    id: 'youtube_montage',
    label: 'Montagem YouTube',
    icon: '📺',
    description: 'Formato 16:9 pra vídeos longos do YouTube',
    config: { CLIP_MIN: 3.0, CLIP_MAX: 6.0, VIDEO_EDGE_SKIP: 3.0, ZOOM_FACTOR: 0.95 },
    output_format: 'youtube_16x9',
    default_profile: 'running',
    overlay_required: false,
    min_videos: 2,
    hint: 'Clips mais longos, 16:9 widescreen',
  },
}

export const DEFAULT_TEMPLATE = 'workout_week'

export const DAYS = [
  { id: 'seg', label: 'Seg' },
  { id: 'ter', label: 'Ter' },
  { id: 'qua', label: 'Qua' },
  { id: 'qui', label: 'Qui' },
  { id: 'sex', label: 'Sex' },
  { id: 'sab', label: 'Sáb' },
  { id: 'dom', label: 'Dom' },
]

export function templateList() {
  return Object.values(TEMPLATES)
}

export function getTemplate(id) {
  return TEMPLATES[id] || TEMPLATES[DEFAULT_TEMPLATE]
}
