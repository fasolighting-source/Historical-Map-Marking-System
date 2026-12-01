import { BookContext, BookManager } from './components/Notebooks'
import { DEFAULT_BOOK } from './data/database'
import GlobalSearch from './components/GlobalSearch'
import Icon from './components/Icon'
import appIcon from '../desktop/icon.png'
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
import type { CalendarDay, DrawingOwner, DrawingRequest, HistoricalEvent, MapAnnotation, MapDrawing, TimeSelection } from './models/types'
import type { PickDrawing } from './models/drawings'

type EditorState = { kind: 'event'; initial: HistoricalEvent | null; drawing?: MapDrawing }
  | { kind: 'annotation'; mark: MapAnnotation; existing: boolean }
const NO_ANNOTATIONS: MapAnnotation[] = []

export default function App() {
  const { events: allEvents, invalidCount } = useLiveQuery(listEvents, []) ?? { events: [], invalidCount: 0 }
  const allMarks = useLiveQuery(async () => (await db.annotations.toArray()).filter(validateAnnotation), []) ?? NO_ANNOTATIONS
  const books = useLiveQuery(() => db.notebooks.toArray(), [])
  const [chosen, setChosen] = useState(() => localStorage.getItem('activeNotebook') ?? DEFAULT_BOOK.id)
  const active = books && chosen && !books.some(b => b.id === chosen) ? '' : chosen
  const events = active ? allEvents.filter(e => e.notebookId === active) : allEvents
  const annotations = active ? allMarks.filter(m => m.notebookId === active) : allMarks
  const [manageBooks, setManageBooks] = useState(false)
  const [sketching, setSketching] = useState(false)
  function selectBook(id: string) {
    if (sketching && !confirm('放弃尚未完成的绘图并切换记事本？')) return
    setChosen(id)
    localStorage.setItem('activeNotebook', id)
    navigate(location.pathname, { replace: true })
  }
  const [currentTime, setCurrentTime] = useState<CalendarDay>({ year: 1789, month: 1, day: 1 })
  const [timeSelection, setTimeSelection] = useState<TimeSelection>({ mode: 'point', years: 20 })
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [request, setRequest] = useState<(DrawingRequest & { returnTo: string }) | null>(null)
  const location = useLocation()
  const navigate = useNavigate()
  const params = new URLSearchParams(location.search)
  const [compact, setCompact] = useState(() => window.innerWidth < 760)
  const [controlsHost, setControlsHost] = useState<HTMLDivElement | null>(null)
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

  async function handleExport(target?: string) {
    try {
      const json = await exportAll(target)
      const date = new Date().toISOString().slice(0, 10)
      downloadJSON(json, `history-${target ? books?.find(b => b.id === target)?.name ?? "notebook" : "all"}-${date}.json`)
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
    <BookContext.Provider value={{ books: books ?? [], active }}><div className={'app-shell' + (compact ? ' compact' : '')}>
      <header className="sidebar">
        <div className="sidebar-brand">
          <img src={appIcon} width="36" height="36" alt="" />
          <div className="brand-copy"><strong>历史地图</strong><span>时间轴标记系统</span></div>
          <button className="sidebar-toggle" aria-label={compact ? '展开侧栏' : '收起侧栏'}
            title={compact ? '展开侧栏' : '收起侧栏'} aria-expanded={!compact} onClick={() => setCompact(!compact)}>
            <Icon name="sidebar" />
          </button>
        </div>
        <div className="book-switch">
          <select aria-label="当前记事本" title="当前记事本" value={active} disabled={!books || !!editor || !!request} onChange={e => selectBook(e.target.value)}>
            <option value="">总记事本</option>{books?.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select><button className="btn btn-ghost" title="管理记事本" aria-label="管理记事本" disabled={!books || !!editor || sketching} onClick={() => setManageBooks(true)}>管理</button>
        </div>
        <nav className="nav" aria-label="主导航" onClick={() => { if (request) setRequest(null) }}>
          <NavLink to="/" end title="地图主页" aria-label="地图主页" className="nav-link">
            <span className="nav-icon"><Icon name="map" /></span><span className="rail-label">地图主页</span>
          </NavLink>
          <NavLink to="/explorer" title="资料管理器" aria-label="资料管理器" className="nav-link">
            <span className="nav-icon"><Icon name="library" /></span><span className="rail-label">资料管理器</span>
          </NavLink>
        </nav>
        <div className="sidebar-context" ref={setControlsHost} />
        <div className="sidebar-actions">
          <span className="event-count">{events.length} 个事件</span>
          <button className="btn btn-primary add-event" aria-label="+ 添加事件" title="添加事件" disabled={!!request} onClick={() => openEditor(null)}>
            <Icon name="plus" /><span className="rail-label">添加事件</span>
          </button>
          <div className="file-actions">
            <button className="btn btn-ghost" title="导入" aria-label="导入" onClick={() => fileRef.current?.click()}>
              <Icon name="import" /><span className="rail-label">导入</span>
            </button>
            <button className="btn btn-ghost" title="导出" aria-label="导出" onClick={() => handleExport(active || undefined)}>
              <Icon name="export" /><span className="rail-label">导出</span>
            </button>
            <button className="btn btn-ghost manage-data" title="数据管理" aria-label="数据管理" onClick={() => setDataOpen(true)}>
              <Icon name="database" /><span className="rail-label">数据管理</span>
            </button>
          </div>
          {invalidCount > 0 && <span role="status" className="data-error">{invalidCount} 条旧记录格式异常</span>}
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
        <GlobalSearch key={active + location.pathname + location.search} events={events}
          initialQuery={params.get('q') ?? ''} disabled={!!request} />
        <Routes>
          <Route
            path="/"
            element={
              <MapPage scope={active} onSketchChange={setSketching}
                controlsHost={controlsHost}
                events={events}
                annotations={annotations}
                currentTime={currentTime}
                onTimeChange={setCurrentTime}
                timeSelection={timeSelection}
                onTimeSelectionChange={setTimeSelection}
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
            element={<ExplorerPage key={active + location.search} events={events} query={params.get('q') ?? ''} initialId={params.get('event')} onEdit={(ev) => openEditor(ev)} />}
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
      {manageBooks && <BookManager marks={allMarks} select={selectBook} close={() => setManageBooks(false)} />}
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
    </div></BookContext.Provider>
  )
}
