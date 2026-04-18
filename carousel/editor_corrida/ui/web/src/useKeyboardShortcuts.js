import { useEffect } from 'react'

/**
 * Standard NLE keyboard shortcuts.
 *
 * Space       play/pause
 * J / K / L   rewind speed / pause / fwd speed (YouTube-style)
 * ← / →       ±1 frame (Shift: ±1s)
 * I / O       set clip in/out at playhead
 * Tab         next clip | Shift+Tab prev
 * F           Fit crop
 * E           toggle crop editing
 * Ctrl+S      save (even with auto-save)
 */
export default function useKeyboardShortcuts({
  videoRef,
  plan,
  activeVideoIdx,
  setActiveVideo,
  updateClip,
  setCropEditing,
  toggleCropEditing,
  applyFit,
  onSave,
  removeVideo,
}) {
  useEffect(() => {
    function isTyping(e) {
      const t = e.target
      if (!t) return false
      const tag = t.tagName
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable
    }

    function currentClip() {
      if (!plan) return null
      return plan.videos.find((v) => v.video_idx === activeVideoIdx)
    }

    function seekBy(delta) {
      const el = videoRef.current
      if (!el) return
      el.currentTime = Math.max(0, el.currentTime + delta)
    }

    function handler(e) {
      if (isTyping(e)) return
      const el = videoRef.current

      switch (e.key) {
        case ' ':
        case 'k':
          e.preventDefault()
          if (!el) return
          if (el.paused) { el.playbackRate = 1; el.play().catch(() => {}) }
          else el.pause()
          break

        case 'j':
          if (!el) return
          el.playbackRate = Math.max(0.25, (el.playbackRate === 1 ? 0.5 : el.playbackRate - 0.25))
          if (el.paused) el.play().catch(() => {})
          break
        case 'l':
          if (!el) return
          el.playbackRate = Math.min(4, (el.playbackRate === 1 ? 2 : el.playbackRate + 0.5))
          if (el.paused) el.play().catch(() => {})
          break

        case 'ArrowLeft':
          e.preventDefault()
          seekBy(e.shiftKey ? -1 : -1 / 30)
          break
        case 'ArrowRight':
          e.preventDefault()
          seekBy(e.shiftKey ? 1 : 1 / 30)
          break

        case 'i':
        case 'I': {
          const v = currentClip()
          if (!v?.clip || !el) return
          updateClip(v.video_idx, { start: Math.min(el.currentTime, v.clip.end - 0.1) })
          break
        }
        case 'o':
        case 'O': {
          const v = currentClip()
          if (!v?.clip || !el) return
          updateClip(v.video_idx, { end: Math.max(el.currentTime, v.clip.start + 0.1) })
          break
        }

        case 'Tab': {
          e.preventDefault()
          if (!plan) return
          const list = plan.videos.map((v) => v.video_idx)
          const i = list.indexOf(activeVideoIdx)
          const nextIdx = e.shiftKey
            ? list[(i - 1 + list.length) % list.length]
            : list[(i + 1) % list.length]
          setActiveVideo(nextIdx)
          break
        }

        case 'f':
        case 'F':
          applyFit?.()
          break
        case 'e':
        case 'E':
          toggleCropEditing?.()
          break
        case 'Escape':
          setCropEditing?.(false)
          break

        case 's':
        case 'S':
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault()
            onSave?.()
          }
          break

        case 'Delete':
        case 'Backspace':
          if (activeVideoIdx != null) {
            e.preventDefault()
            removeVideo?.(activeVideoIdx)
          }
          break

        default: break
      }
    }

    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [plan, activeVideoIdx, videoRef, setActiveVideo, updateClip, setCropEditing, toggleCropEditing, applyFit, onSave, removeVideo])
}
