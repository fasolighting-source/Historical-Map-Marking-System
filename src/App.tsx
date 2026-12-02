import { BookContext, NotebookTree } from './components/Notebooks'
import { DEFAULT_BOOK } from './data/database'
import GlobalSearch from './components/GlobalSearch'
import Icon from './components/Icon'
import appIcon from '../desktop/icon.png'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Routes, Route, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import Dexie from 'dexie'
import { createId, listEvents } from './services/eventService'
import { db } from './data/database'
import { validateAnnotation } from './models/eventValidation'
import { automaticBackup } from './data/backupService'
import { exportAll, downloadJSON } from './data/importExport'
import Settings from './components/Settings'
import { loadSettings, resolveStartupNotebook, type AppSettings } from './data/settingsService'
import { normalizeNotebooks, notebookScope } from './services/notebookService'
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
  const [startup, setStartup] = useState<{ settings: AppSettings; book: string } | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let mounted = true
    async function initialize() {
      try {
        const storage = await window.historyDesktop?.storageInfo()
        if (storage?.pendingRestore && !await Dexie.exists('historical-map-db')) throw new Error('完整备份中缺少研究资料数据库，已停止恢复。')
        await db.open()
        const settings = await loadSettings()
        const directory = normalizeNotebooks(await db.notebooks.toArray())
        const ids = new Set(directory.map(book => book.id))
        if (!ids.size) throw new Error('记事本目录为空，请从备份恢复。')
        const rows = [...await db.events.toArray(), ...await db.annotations.toArray()]
        if (rows.some(row => !row.notebookId || !ids.has(row.notebookId))) throw new Error('资料所属记事本无效，请从备份恢复。')
        if (mounted) setStartup({ settings, book: resolveStartupNotebook(settings, directory, localStorage.getItem('activeNotebook') ?? DEFAULT_BOOK.id) })
      } catch (err) {
        const message = (err as Error).message
        if (mounted) setError(message)
        await window.historyDesktop?.failRestore(message)
      }
    }
    void initialize()
    return () => { mounted = false }
  }, [])
  if (!startup) return <div className="startup-status" role={error ? 'alert' : 'status'}>{error ? `无法读取数据：${error}` : '正在读取资料与设置…'}</div>
  return <Application initialSettings={startup.settings} initialBook={startup.book} />
}

function Application({ initialSettings, initialBook }: { initialSettings: AppSettings; initialBook: string }) {
  const eventResult = useLiveQuery(listEvents, [])
  const { events: allEvents, invalidCount } = eventResult ?? { events: [], invalidCount: 0 }
  const markResult = useLiveQuery(async () => (await db.annotations.toArray()).filter(validateAnnotation), [])
  const allMarks = markResult ?? NO_ANNOTATIONS
  const books = useLiveQuery(() => db.notebooks.toArray(), [])
  const [chosen, setChosen] = useState(initialBook)
  const active = books && chosen && !books.some(b => b.id === chosen) ? '' : chosen
  const scopeIds = useMemo(() => notebookScope(books ?? [], active), [books, active])
  const scopeKey = active + ':' + [...scopeIds].sort().join(',')
  const events = active ? allEvents.filter(e => scopeIds.has(e.notebookId ?? '')) : allEvents
  const annotations = active ? allMarks.filter(m => scopeIds.has(m.notebookId ?? '')) : allMarks
  const [sketching, setSketching] = useState(false)
  function selectBook(id: string) {
    if (sketching && !confirm('放弃尚未完成的绘图并切换记事本？')) return
    setChosen(id)
    localStorage.setItem('activeNotebook', id)
    navigate(location.pathname, { replace: true })
  }
  const [currentTime, setCurrentTime] = useState<CalendarDay>(initialSettings.startupDate)
  const [timeSelection, setTimeSelection] = useState<TimeSelection>({ mode: initialSettings.timeMode, years: initialSettings.periodYears })
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [request, setRequest] = useState<(DrawingRequest & { returnTo: string }) | null>(null)
  const location = useLocation()
  const navigate = useNavigate()
  const params = new URLSearchParams(location.search)
  const [compact, setCompact] = useState(initialSettings.sidebar === 'compact')
  const [treeOpen, setTreeOpen] = useState(false)
  const treeTrigger = useRef<HTMLButtonElement>(null)
  const treePopup = useRef<HTMLElement>(null)
  const [controlsHost, setControlsHost] = useState<HTMLDivElement | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [dataFile, setDataFile] = useState<File | null>(null)
  const [backupError, setBackupError] = useState<string | null>(null)
  const restorationConfirmed = useRef(false)

  useEffect(() => { if (!compact || settingsOpen) setTreeOpen(false) }, [compact, settingsOpen])
  useEffect(() => {
    if (!treeOpen) return
    const frame = requestAnimationFrame(() => treePopup.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')?.focus())
    return () => cancelAnimationFrame(frame)
  }, [treeOpen])
  function closeTree() { setTreeOpen(false); treeTrigger.current?.focus() }

  useEffect(() => {
    if (restorationConfirmed.current || !books || !eventResult || !markResult) return
    const frame = requestAnimationFrame(() => {
      restorationConfirmed.current = true
      void window.historyDesktop?.completeRestore().catch(async error => {
        setBackupError(`恢复验证失败：${(error as Error).message}`)
        await window.historyDesktop?.failRestore((error as Error).message)
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [books, eventResult, markResult])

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
        <div className="book-tree-wrap">
          {compact ? <button ref={treeTrigger} className="compact-book-trigger" aria-label="选择记事本" title={'当前：' + (books?.find(book => book.id === active)?.name ?? '总记事本')}
            aria-haspopup="dialog" aria-expanded={treeOpen} disabled={!books || !!editor || !!request || settingsOpen} onClick={() => setTreeOpen(value => !value)}><Icon name="library" /></button>
            : <NotebookTree select={selectBook} disabled={!books || !!editor || !!request || settingsOpen} />}
          {compact && treeOpen && createPortal(<div className="notebook-popup-backdrop" onClick={closeTree}>
            <section ref={treePopup} className="notebook-popup" role="dialog" aria-modal="true" aria-label="选择记事本" onClick={event => event.stopPropagation()}
              onKeyDown={event => {
                if (event.key === 'Escape') { event.stopPropagation(); closeTree() }
                if (event.key === 'Tab') {
                  const items = [...(treePopup.current?.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]') ?? [])]
                  const first = items[0], last = items[items.length - 1]
                  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
                  if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
                }
              }}>
              <header><h3>记事本</h3><button className="close-btn" aria-label="关闭记事本选择" onClick={closeTree}>×</button></header>
              <NotebookTree select={id => { selectBook(id); closeTree() }} disabled={!books || !!editor || !!request || settingsOpen} />
            </section>
          </div>, document.body)}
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
          <button className="btn btn-ghost settings-entry" title="设置" aria-label="设置" disabled={!!editor || !!request || sketching} onClick={() => setSettingsOpen(true)}>
            <Icon name="settings" /><span className="rail-label">设置</span>
          </button>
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
              setSettingsOpen(true)
            }
            e.target.value = ''
          }}
        />
      </header>

      <main className="page" {...(settingsOpen ? { inert: '' } as Record<string, string> : {})} aria-hidden={settingsOpen || undefined}>
        <GlobalSearch key={active + location.pathname + location.search} events={events}
          initialQuery={params.get('q') ?? ''} disabled={!!request} />
        <Routes>
          <Route
            path="/"
            element={
              <MapPage scope={scopeKey} onSketchChange={setSketching}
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
            element={<ExplorerPage key={scopeKey + location.search} events={events} query={params.get('q') ?? ''} initialId={params.get('event')} onEdit={(ev) => openEditor(ev)} />}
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
      {settingsOpen && (
        <Settings
          events={events}
          annotations={annotations}
          allEvents={allEvents}
          allMarks={allMarks}
          selectBook={selectBook}
          initialTab={dataFile ? 'data' : 'general'}
          file={dataFile}
          backupError={backupError}
          onChooseFile={() => fileRef.current?.click()}
          onClose={() => {
            setSettingsOpen(false)
            setDataFile(null)
          }}
        />
      )}
    </div></BookContext.Provider>
  )
}
