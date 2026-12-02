import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { BookContext, BookManager } from './Notebooks'
import DataManager from './DataManager'
import { DEFAULT_SETTINGS, loadSettings, saveSettings, type AppSettings } from '../data/settingsService'
import { dateInputText, parseCalendarInput } from '../services/calendar'
import { changeTag, summarizeTags } from '../services/tagService'
import { notebookPath } from '../services/notebookService'
import type { HistoricalEvent, MapAnnotation } from '../models/types'
import '../settings.css'

type SettingsTab = 'general' | 'books' | 'tags' | 'data' | 'about'
const TABS: { id: SettingsTab; title: string; description: string }[] = [
  { id: 'general', title: '基础设置', description: '设置下一次启动时的默认浏览方式。' },
  { id: 'books', title: '记事本管理', description: '组织记事本层级，管理本级资料。' },
  { id: 'tags', title: '标签管理', description: '在全部记事本中统一整理已有标签。' },
  { id: 'data', title: '数据与备份', description: '完整保存应用数据，或导入、导出研究资料。' },
  { id: 'about', title: '关于', description: '版本、数据位置与使用说明。' },
]

interface SettingsProps {
  events: HistoricalEvent[]
  annotations: MapAnnotation[]
  allEvents: HistoricalEvent[]
  allMarks: MapAnnotation[]
  file: File | null
  backupError: string | null
  onChooseFile: () => void
  onClose: () => void
  selectBook: (id: string) => void
  initialTab?: SettingsTab
}

export default function Settings({ events, annotations, allEvents, allMarks, file, backupError,
  onChooseFile, onClose, selectBook, initialTab = 'general' }: SettingsProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab)
  const [draft, setDraft] = useState<AppSettings>({ ...DEFAULT_SETTINGS })
  const [dateText, setDateText] = useState(dateInputText(DEFAULT_SETTINGS.startupDate))
  const [loaded, setLoaded] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean } | null>(null)
  const [storage, setStorage] = useState<{ version: string; dataDirectory: string; backupDirectory: string } | null>(null)
  const dialog = useRef<HTMLElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const current = TABS.find(item => item.id === tab)!
  const { books } = useContext(BookContext)

  useEffect(() => {
    let live = true
    loadSettings().then(value => {
      if (!live) return
      setDraft(value); setDateText(dateInputText(value.startupDate)); setLoaded(true)
    }).catch(error => { if (live) setFeedback({ message: `设置读取失败：${(error as Error).message}`, error: true }) })
    if (window.historyDesktop) void window.historyDesktop.storageInfo().then(value => { if (live) setStorage(value) }).catch(() => {})
    closeButton.current?.focus()
    return () => { live = false }
  }, [])
  useEffect(() => { setTab(initialTab) }, [initialTab])
  useEffect(() => { if (content.current) content.current.scrollTop = 0 }, [tab])
  useEffect(() => { if (file) setTab('data') }, [file])

  function close() {
    if (busy) return
    if (dirty && !confirm('放弃尚未保存的基础设置并关闭？')) return
    onClose()
  }
  function update<K extends keyof AppSettings>(key: K, value: AppSettings[K]) {
    setDraft(old => ({ ...old, [key]: value })); setDirty(true); setFeedback(null)
  }
  async function save() {
    setFeedback(null)
    const date = parseCalendarInput(dateText)
    if (!date) { setFeedback({ message: '请填写有效日期，例如 1911-10-10 或 -44-03-15', error: true }); return }
    setBusy(true)
    try {
      const value = await saveSettings({ ...draft, startupDate: date })
      setDraft(value); setDateText(dateInputText(value.startupDate)); setDirty(false)
      setFeedback({ message: '已保存。默认值将在下次启动时采用，当前浏览范围保持不变。' })
    } catch (error) { setFeedback({ message: (error as Error).message, error: true }) }
    finally { setBusy(false) }
  }

  return <div className="settings-overlay">
    <section ref={dialog} className="settings-panel" role="dialog" aria-modal="true" aria-labelledby="settings-title"
      onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); close() }
        if (event.key !== 'Tab') return
        const items = [...(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]') ?? [])].filter(item => item.getClientRects().length)
        const first = items[0], last = items[items.length - 1]
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
      }}>
      <header className="settings-header"><div><span className="settings-eyebrow">历史地图 · 应用偏好与资料整理</span><h2 id="settings-title">设置</h2></div>
        <button ref={closeButton} className="close-btn" aria-label="关闭设置" onClick={close} disabled={busy}>×</button></header>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="设置栏目">{TABS.map(item => <button key={item.id} className={tab === item.id ? 'selected' : ''}
          aria-current={tab === item.id ? 'page' : undefined} disabled={busy} onClick={() => { setTab(item.id); setFeedback(null) }}>{item.title}</button>)}</nav>
        <div ref={content} className="settings-content">
          <div className="settings-section-title"><h3>{current.title}</h3><p>{current.description}</p></div>
          {tab === 'general' && <form className="settings-form" onSubmit={event => { event.preventDefault(); void save() }}>
            {!loaded && <p role="status">正在读取设置…</p>}
            <fieldset disabled={!loaded || busy}>
              <label className="field">启动默认日期<input aria-label="启动默认日期" value={dateText} placeholder="1911-10-10" onChange={event => { setDateText(event.target.value); setDirty(true); setFeedback(null) }} />
                <small>支持年份、年月、完整日期；公元前使用负数，例如 -44-03-15。</small></label>
              <label className="field">启动显示方式<select aria-label="启动显示方式" value={draft.timeMode} onChange={event => update('timeMode', event.target.value as AppSettings['timeMode'])}><option value="point">时间点</option><option value="period">时间段</option></select></label>
              <label className="field">默认前后各多少年<input aria-label="默认前后各多少年" type="number" min="1" step="1" value={draft.periodYears} onChange={event => update('periodYears', Number(event.target.value))} />
                <small>主界面仍可临时调整前后年数。临时调整不会改写这里的默认值。</small></label>
              <label className="field">启动记事本<select aria-label="启动记事本" value={['last', 'all'].includes(draft.startupNotebook) || draft.startupNotebook.startsWith('book:') ? draft.startupNotebook : 'book:' + draft.startupNotebook} onChange={event => update('startupNotebook', event.target.value)}>
                <option value="last">恢复上次选择</option><option value="all">总记事本</option>{books.map(book => <option key={book.id} value={'book:' + book.id}>{notebookPath(books, book.id)}</option>)}
                {!['last', 'all', ...books.flatMap(book => [book.id, 'book:' + book.id])].includes(draft.startupNotebook) && <option value={draft.startupNotebook.startsWith('book:') ? draft.startupNotebook : 'book:' + draft.startupNotebook}>已删除的记事本（启动时使用总记事本）</option>}
              </select></label>
              <label className="field">侧栏初始状态<select aria-label="侧栏初始状态" value={draft.sidebar} onChange={event => update('sidebar', event.target.value as AppSettings['sidebar'])}><option value="expanded">展开</option><option value="compact">收起</option></select></label>
              <div className="data-actions"><button type="submit" className="btn btn-primary">保存基础设置</button><button type="button" className="btn btn-ghost" onClick={() => { setDraft({ ...DEFAULT_SETTINGS, startupDate: { ...DEFAULT_SETTINGS.startupDate } }); setDateText(dateInputText(DEFAULT_SETTINGS.startupDate)); setDirty(true); setFeedback(null) }}>恢复默认值</button>{dirty && <span className="data-note">有未保存的更改</span>}</div>
            </fieldset>
          </form>}
          {tab === 'books' && <BookManager embedded close={() => {}} select={selectBook} marks={allMarks} onBusyChange={setBusy} />}
          {tab === 'tags' && <TagManager events={allEvents} onBusyChange={setBusy} />}
          {tab === 'data' && <DataManager embedded events={events} annotationCount={annotations.length} file={file} backupError={backupError}
            onChooseFile={onChooseFile} onClose={close} onBusyChange={setBusy} archiveBlocked={dirty} />}
          {tab === 'about' && <div className="settings-about"><h4>历史地图标记系统</h4><p>版本 {storage?.version ?? '2.4.0'} · Windows 桌面版</p>
            <p>地图、时间轴与资料管理器共同使用本地数据库。核心功能和随包地图可离线使用。</p>
            <dl><dt>数据位置</dt><dd>{storage?.dataDirectory ?? '浏览器调试环境：当前站点的本地数据库'}</dd>{storage && <><dt>每日 JSON 备份</dt><dd>{storage.backupDirectory}</dd></>}</dl>
            <p>关闭程序后可整体移动含 data 的完整程序文件夹。不同副本的数据独立保存；程序目录应放在当前用户可写的位置。</p>
            <p>完整备份和完整恢复会自动关闭并重新启动程序。分享部分资料时，请使用 JSON 资料导入／资料导出。</p>
          </div>}
          {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'data-error settings-feedback' : 'data-note settings-feedback'}>{feedback.message}</p>}
        </div>
      </div>
    </section>
  </div>
}

function TagManager({ events, onBusyChange }: { events: HistoricalEvent[]; onBusyChange: (busy: boolean) => void }) {
  const { books } = useContext(BookContext)
  const tags = useMemo(() => summarizeTags(events), [events])
  const [name, setName] = useState('')
  const [replacement, setReplacement] = useState('')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean } | null>(null)
  const selected = tags.find(tag => tag.name === name)
  useEffect(() => { onBusyChange(busy); return () => onBusyChange(false) }, [busy, onBusyChange])
  useEffect(() => { if (!tags.some(tag => tag.name === name)) setName(tags[0]?.name ?? '') }, [tags, name])
  const matches = tags.filter(tag => tag.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  async function act(remove: boolean) {
    if (!selected) return
    const next = replacement.trim()
    if (!remove && (!next || next === selected.name)) { setFeedback({ message: '请填写不同的新标签名称', error: true }); return }
    const merging = !remove && tags.some(tag => tag.name === next)
    if (!confirm(`${remove ? '移除' : merging ? '合并' : '改名'}标签「${name}」${remove ? '' : ' → 「' + next + '」'}？将更新全库 ${selected.count} 条事件，并保存操作前备份。事件本身将保留。`)) return
    setBusy(true); setFeedback(null)
    try {
      const count = await changeTag(name, remove ? undefined : next)
      setFeedback({ message: `已更新 ${count} 条事件。${remove ? '标签已移除。' : merging ? '标签已合并并去重。' : '标签已改名。'}` })
      if (!remove) setName(next)
      setReplacement('')
    } catch (error) { setFeedback({ message: (error as Error).message, error: true }) }
    finally { setBusy(false) }
  }
  return <div className="tag-manager">
    <p className="data-note">管理范围为全部记事本。新标签可在事件编辑器中录入。</p>
    {!tags.length ? <p className="settings-empty">暂无标签。在事件中添加标签后，可在这里统一管理。</p> : <>
      <label className="field">查找标签<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <div className="tag-manager-layout"><div className="tag-list" aria-label="已有标签">{matches.map(tag => <button key={tag.name} disabled={busy} aria-pressed={name === tag.name} onClick={() => { setName(tag.name); setReplacement(''); setFeedback(null) }}><span>{tag.name}</span><small>{tag.count} 条</small></button>)}{!matches.length && <p className="data-note">没有匹配标签</p>}</div>
        <div className="tag-editor">{selected && <><h4>{selected.name}</h4><p>全库 {selected.count} 条事件使用此标签。</p><p className="data-note">涉及记事本：{selected.notebookIds.map(id => notebookPath(books, id)).join('、') || '未指定'}</p>
          <label className="field">新名称／合并到标签<input aria-label="新名称／合并到标签" value={replacement} disabled={busy} onChange={event => setReplacement(event.target.value)} placeholder="填写已有名称可合并标签" /></label>
          <div className="data-actions"><button className="btn btn-primary" disabled={busy} onClick={() => void act(false)}>改名／合并</button><button className="btn btn-danger" disabled={busy} onClick={() => void act(true)}>移除标签</button></div></>}</div></div>
    </>}
    {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'data-error' : 'data-note'}>{feedback.message}</p>}
  </div>
}
