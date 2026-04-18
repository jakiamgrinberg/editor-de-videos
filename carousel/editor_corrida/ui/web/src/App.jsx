import React, { useEffect } from 'react'
import { useStore } from './store.js'
import { api } from './api.js'
import ProjectHome from './ProjectHome.jsx'
import Editor from './Editor.jsx'
import LibraryPage from './LibraryPage.jsx'
import SummaryCuration from './SummaryCuration.jsx'

export default function App() {
  const view        = useStore((s) => s.view)
  const setSessions = useStore((s) => s.setSessions)
  const setFormats  = useStore((s) => s.setFormats)
  const setStatus   = useStore((s) => s.setStatus)

  useEffect(() => {
    api.listSessions().then(setSessions).catch((e) => setStatus(e.message, 'error'))
    api.listFormats().then(setFormats).catch(() => {})
  }, [])

  return (
    <div className="layout">
      {view === 'sessions' ? <ProjectHome />
        : view === 'library' ? <LibraryPage />
        : view === 'summary' ? <SummaryCuration />
        : <Editor />}
    </div>
  )
}
