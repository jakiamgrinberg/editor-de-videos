import React, { useCallback, useRef, useState } from 'react'
import { Upload, X, Film } from 'lucide-react'

export default function DropZone({ files, setFiles, accept = 'video/*,.mp4,.mov,.MP4,.MOV' }) {
  const inputRef = useRef(null)
  const [hover, setHover] = useState(false)

  const addFiles = useCallback((incoming) => {
    const arr = [...incoming].filter((f) => /\.(mp4|mov)$/i.test(f.name))
    if (!arr.length) return
    setFiles((prev) => {
      const existing = new Set(prev.map((f) => f.name + f.size))
      const merged = [...prev]
      for (const f of arr) {
        const k = f.name + f.size
        if (!existing.has(k)) { merged.push(f); existing.add(k) }
      }
      return merged
    })
  }, [setFiles])

  function onDrop(e) {
    e.preventDefault(); setHover(false)
    addFiles(e.dataTransfer.files)
  }
  function onPick(e) {
    addFiles(e.target.files)
    e.target.value = ''
  }
  function removeFile(idx) {
    setFiles((prev) => prev.filter((_, i) => i !== idx))
  }

  const totalSize = files.reduce((a, f) => a + f.size, 0)

  return (
    <div className="dropzone-wrap">
      <div
        className={`dropzone${hover ? ' hover' : ''}${files.length ? ' filled' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setHover(true) }}
        onDragLeave={() => setHover(false)}
        onDrop={onDrop}
        onClick={() => inputRef.current?.click()}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={accept}
          onChange={onPick}
          style={{ display: 'none' }}
        />
        {files.length === 0 ? (
          <div className="dropzone-empty">
            <Upload size={36} />
            <div className="dropzone-title">Arraste vídeos aqui</div>
            <div className="dropzone-sub">ou clique pra escolher arquivos · MP4, MOV</div>
          </div>
        ) : (
          <div className="dropzone-filled">
            <div className="dropzone-badge">
              <Film size={14} /> {files.length} vídeo{files.length === 1 ? '' : 's'} · {formatSize(totalSize)}
            </div>
            <div className="dropzone-sub">Clique pra adicionar mais</div>
          </div>
        )}
      </div>

      {files.length > 0 && (
        <div className="dropzone-files">
          {files.map((f, i) => (
            <div key={i} className="dropzone-file">
              <Film size={12} />
              <span className="name" title={f.name}>{f.name}</span>
              <span className="size">{formatSize(f.size)}</span>
              <button className="icon ghost sm" onClick={(e) => { e.stopPropagation(); removeFile(i) }}>
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + 'B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + 'KB'
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + 'MB'
  return (bytes / 1024 / 1024 / 1024).toFixed(2) + 'GB'
}
