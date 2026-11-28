import { useEffect, useRef, useState } from 'react'
import { Routes, Route, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { createId, listEvents } from './services/eventService'
import { db } from './data/database'
import { validateAnnotation } from './models/eventValidation'
import { automaticBackup } from './data/backupService'
import { exportAll, downloadJSON } from './data/importExport'
import DataManager from './components/DataManager'
import EventEditorModal from './components/EventEditor/EventEditorModal'
import AnnotationEditor from './components/Map/AnnotationEditor'
import MapPage from './pages/MapPage'
import ExplorerPage from './pages/ExplorerPage'
import type { CalendarDay, DrawingOwner, DrawingRequest, HistoricalEvent, MapAnnotation, MapDrawing } from './models/types'
import type { PickDrawing } from './models/drawings'

type EditorState = { kind: 'event'; initial: HistoricalEvent | null; drawing?: MapDrawing }
  | { kind: 'annotation'; mark: MapAnnotation; existing: boolean }
const NO_ANNOTATIONS: MapAnnotation[] = []

export default function App() {
  const { events, invalidCount } = useLiveQuery(listEvents, []) ?? { events: [], invalidCount: 0 }
  const annotations = useLiveQuery(async () => (await db.annotations.toArray()).filter(validateAnnotation), []) ?? NO_ANNOTATIONS
  const [currentTime, setCurrentTime] = useState<CalendarDay>({ year: 1789, month: 1, day: 1 })
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [request, setRequest] = useState<(DrawingRequest & { returnTo: string }) | null>(null)
  const location = useLocation()
  const navigate = useNavigate()
  const fileRef = useRef<HTMLInputElement>(null)
  const [dataOpen, setDataOpen] = useState(false)
  const [dataFile, setDataFile] = useState<File | null>(null)
  const [backupError, setBackupError] = useState<string | null>(null)

  useEffect(() => {
    if (request && location.pathname !== '/') setRequest(null)
  }, [request, location.pathname])

  useEffect(() => {
    let active = true
    async function checkBackup() {
      try {
        await automaticBackup()
        if (window.historyDesktop) {
          await window.historyDesktop.saveDailyBackup(await exportAll())
        }
        if (active) setBackupError(null)
      } catch (error) {
        if (active) setBackupError(`自动备份失败。${(error as Error).message}`)
      }
    }
    void checkBackup()
    const interval = window.setInterval(checkBackup, 15 * 60 * 1000)
    window.addEventListener('focus', checkBackup)
    return () => {
      active = false
      window.clearInterval(interval)
      window.removeEventListener('focus', checkBackup)
    }
  }, [])

  function openEditor(initial: HistoricalEvent | null, drawing?: MapDrawing) {
    setEditor({ kind: 'event', initial, drawing })
  }

  const requestDrawing: PickDrawing = (kind, color, apply) => {
    if (!editor) return
    setRequest({ kind, color, owner: editor.kind, apply, returnTo: location.pathname + location.search })
    if (location.pathname !== '/') navigate('/')
  }

  function endRequest() {
    if (request && request.returnTo !== location.pathname + location.search) navigate(request.returnTo)
    setRequest(null)
  }

  function finishDrawing(drawing: MapDrawing, owner: DrawingOwner) {
    if (request) {
      request.apply(drawing)
      endRequest()
    } else if (owner === 'event') {
      openEditor(null, drawing)
    } else {
      const date = { ...currentTime, precision: 'day' } as const
      const now = Date.now()
      setEditor({ kind: 'annotation', existing: false, mark: {
        id: createId('mark'), title: '', drawing, startDate: date, endDate: date, notes: '', createdAt: now, updatedAt: now,
      } })
    }
  }

  async function handleExport() {
    try {
      const json = await exportAll()
      const date = new Date().toISOString().slice(0, 10)
      downloadJSON(json, `history-data-${date}.json`)
    } catch (err) {
      alert('导出失败：' + (err as Error).message)
    }
  }

  useEffect(() => {
    const onDesktopExport = () => { void handleExport() }
    window.addEventListener('history-desktop-export', onDesktopExport)
    return () => window.removeEventListener('history-desktop-export', onDesktopExport)
  }, [])

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">历史地理时间轴标记系统</div>
        <nav className="nav" onClick={() => { if (request) setRequest(null) }}>
          <NavLink to="/" end className={({ isActive }) => 'nav-link' + (isActive ? ' active' : '')}>
            地图主页
          </NavLink>
          <NavLink
            to="/explorer"
            className={({ isActive }) => 'nav-link' + (isActive ? ' active' : '')}
          >
            资料管理器
          </NavLink>
        </nav>
        <div className="topbar-actions">
          <span className="count-badge">{events.length} 个事件</span>
          <button className="btn btn-ghost btn-sm" onClick={() => fileRef.current?.click()}>
            导入
          </button>
          <button className="btn btn-ghost btn-sm" onClick={handleExport}>
            导出
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => setDataOpen(true)}>
            数据管理
          </button>
          <button className="btn btn-primary btn-sm" disabled={!!request} onClick={() => openEditor(null)}>
            + 添加事件
          </button>
          {invalidCount > 0 && (
            <span className="count-badge" role="status" title="这些记录仍可随 JSON 导出">
              {invalidCount} 条旧记录格式异常
            </span>
          )}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) {
              setDataFile(f)
              setDataOpen(true)
            }
            e.target.value = ''
          }}
        />
      </header>

      <main className="page">
        <Routes>
          <Route
            path="/"
            element={
              <MapPage
                events={events}
                annotations={annotations}
                currentTime={currentTime}
                onTimeChange={setCurrentTime}
                request={request}
                onDrawing={finishDrawing}
                onCancelRequest={endRequest}
                onEditAnnotation={(mark) => setEditor({ kind: 'annotation', mark, existing: true })}
                onEdit={(ev) => openEditor(ev)}
              />
            }
          />
          <Route
            path="/explorer"
            element={<ExplorerPage events={events} onEdit={(ev) => openEditor(ev)} />}
          />
        </Routes>
      </main>

      {editor?.kind === 'event' && (
        <EventEditorModal
          initial={editor.initial}
          date={currentTime}
          firstDrawing={editor.drawing}
          onPick={requestDrawing}
          hidden={!!request}
          onClose={() => setEditor(null)}
        />
      )}
      {editor?.kind === 'annotation' && <AnnotationEditor mark={editor.mark} existing={editor.existing}
        hidden={!!request} onPick={requestDrawing} onClose={() => setEditor(null)} />}
      {dataOpen && (
        <DataManager
          events={events}
          annotationCount={annotations.length}
          file={dataFile}
          backupError={backupError}
          onChooseFile={() => fileRef.current?.click()}
          onClose={() => {
            setDataOpen(false)
            setDataFile(null)
          }}
        />
      )}
    </div>
  )
}
