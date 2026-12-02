import { BookContext, BookSelect } from './Notebooks'
import { useContext, useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { AUTO_BACKUP_LIMIT, getBackup, listBackups, restoreLocalBackup } from '../data/backupService'
import {
  downloadJSON, exportAll, inspectImport, mergeImport, parseEventFile, prepareSubtreeImport, restoreImport, serializeBackup,
  type ImportConflict, type ParsedEventFile,
} from '../data/importExport'
import { notebookPath } from '../services/notebookService'
import type { HistoricalEvent } from '../models/types'

interface DataManagerProps {
  events: HistoricalEvent[]
  annotationCount: number
  file: File | null
  backupError: string | null
  onChooseFile: () => void
  onClose: () => void
  embedded?: boolean
  onBusyChange?: (busy: boolean) => void
  archiveBlocked?: boolean
}

export default function DataManager({ events, annotationCount, file, backupError, onChooseFile, onClose, embedded = false, onBusyChange, archiveBlocked = false }: DataManagerProps) {
  const { active, books } = useContext(BookContext)
  const [target, setTarget] = useState(active)
  const [exportTarget, setExportTarget] = useState(active)
  const [exportMode, setExportMode] = useState<'single' | 'subtree'>('subtree')
  const [fileScope, setFileScope] = useState<ParsedEventFile['scope']>()
  const targetName = notebookPath(books, target)
  const backups = useLiveQuery(listBackups, []) ?? []
  const [preview, setPreview] = useState<{ file: ParsedEventFile; conflicts: ImportConflict[] } | null>(null)
  const [replace, setReplace] = useState(false)
  const [reading, setReading] = useState(false)
  const [writing, setWriting] = useState(false)
  const [archiveBusy, setArchiveBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean } | null>(null)
  const busy = writing || reading || archiveBusy

  useEffect(() => { onBusyChange?.(busy); return () => onBusyChange?.(false) }, [busy, onBusyChange])
  useEffect(() => { setExportTarget(active) }, [active])

  const counts = useMemo(() => {
    const places = new Set<string>()
    const tags = new Set<string>()
    let sources = 0
    for (const event of events) {
      for (const location of event.locations) places.add(`${location.latitude},${location.longitude}`)
      for (const tag of event.tags) tags.add(tag)
      sources += event.sources?.length ?? 0
    }
    return { places: places.size, tags: tags.size, sources }
  }, [events])

  useEffect(() => {
    if (!file) return
    let live = true
    setReading(true); setPreview(null); setFeedback(null); setReplace(false)
    void (async () => {
      try {
        let parsed = parseEventFile(await file.text())
        if (live) setFileScope(parsed.scope)
        if (parsed.scope === 'subtree') parsed = await prepareSubtreeImport(parsed, target || undefined)
        else if (parsed.scope !== 'all') {
          parsed.notebooks = undefined
          parsed.events = parsed.events.map(row => ({ ...row, notebookId: target }))
          parsed.annotations = parsed.annotations?.map(row => ({ ...row, notebookId: target }))
        }
        const conflicts = await inspectImport(parsed)
        if (live) setPreview({ file: parsed, conflicts })
      } catch (error) {
        if (live) setFeedback({ message: (error as Error).message, error: true })
      } finally { if (live) setReading(false) }
    })()
    return () => { live = false }
  }, [file, target])

  async function perform(action: () => Promise<string>) {
    setWriting(true); setFeedback(null)
    try { setFeedback({ message: await action() }) }
    catch (error) { setFeedback({ message: (error as Error).message, error: true }) }
    finally { setWriting(false) }
  }

  function mergeSelected() {
    if (!preview) return
    if (replace && !confirm(`用文件版本替换 ${preview.conflicts.length} 条同 ID 的本地记录？系统会先保存一份操作前备份。`)) return
    void perform(async () => {
      const keepsDirectory = preview.file.scope === 'all' || preview.file.scope === 'subtree'
      const result = await mergeImport({ ...preview.file, notebooks: keepsDirectory ? preview.file.notebooks : undefined }, replace ? preview.conflicts : undefined)
      setPreview(null)
      return `已新增 ${result.imported} 条，替换 ${result.replaced} 条，跳过重复 ID ${result.duplicates} 条和无效记录 ${result.invalid} 条。`
    })
  }

  function recover(label: string, count: number, marks: number | undefined, restore: () => Promise<number>) {
    const scope = marks === undefined ? '旧版备份只恢复事件，现有独立标记将保留。' : `备份中有 ${marks} 个独立标记，也将一并恢复。`
    if (!confirm(`将「${label}」替换为备份中的 ${count} 条事件？${scope}系统会先保存一份操作前备份。`)) return
    void perform(async () => {
      const restored = await restore()
      setPreview(null)
      return `已恢复 ${restored} 条事件${marks === undefined ? '' : '和 ' + marks + ' 个独立标记'}。`
    })
  }

  function download(id: number) {
    void perform(async () => {
      const snapshot = await getBackup(id)
      const date = new Date(snapshot.createdAt).toISOString()
      downloadJSON(serializeBackup(snapshot.events, date, snapshot.annotations, snapshot.notebooks), `history-data-${date.slice(0, 10)}-${id}.json`)
      return '已导出本地备份。'
    })
  }

  function exportSelected() {
    void perform(async () => {
      if (exportTarget && !books.some(book => book.id === exportTarget)) throw new Error('导出记事本已不存在，请重新选择')
      const json = await exportAll(exportTarget || undefined, exportMode)
      const name = (books.find(book => book.id === exportTarget)?.name ?? 'all').replace(/[<>:"/\\|?*]/g, '_')
      downloadJSON(json, `history-${name}-${new Date().toISOString().slice(0, 10)}.json`)
      return '已导出 JSON 资料。'
    })
  }

  async function archive(kind: 'backup' | 'restore') {
    if (!window.historyDesktop) return
    if (archiveBlocked) { setFeedback({ message: '基础设置有未保存的更改，请先保存或放弃更改，再执行完整备份或恢复。', error: true }); return }
    setArchiveBusy(true); setFeedback(null)
    try {
      const result = kind === 'backup' ? await window.historyDesktop.fullBackup() : await window.historyDesktop.fullRestore()
      setFeedback({ message: result.cancelled ? '已取消。' : result.scheduled ? '已安排操作，程序将关闭并重新启动，请稍候。' : '操作已完成。' })
    } catch (error) { setFeedback({ message: (error as Error).message, error: true }) }
    finally { setArchiveBusy(false) }
  }

  const requiresTarget = preview?.file.scope !== 'all' && preview?.file.scope !== 'subtree'
  const canRestore = preview?.file.isBackup && preview.file.invalid === 0 && preview.file.duplicates === 0 && preview.file.scope !== 'subtree'
  const body = <div className="data-body">
    <p>当前统计范围 · {active ? notebookPath(books, active) + '（含下级）' : '总记事本'}</p>
    <dl className="data-stats">
      <div><dt>事件</dt><dd>{events.length}</dd></div><div><dt>独立标记</dt><dd>{annotationCount}</dd></div>
      <div><dt>不同地点</dt><dd>{counts.places}</dd></div><div><dt>标签</dt><dd>{counts.tags}</dd></div><div><dt>来源条目</dt><dd>{counts.sources}</dd></div>
    </dl>
    <section className="archive-actions" aria-labelledby="archive-heading">
      <h4 id="archive-heading">完整备份／完整恢复</h4>
      <p className="data-note">ZIP 压缩包保存全部资料、设置和历史备份。操作时程序会关闭并自动重新启动。完整恢复将替换当前整套数据，并保留操作前的数据副本。</p>
      <div className="data-actions"><button className="btn btn-primary" disabled={busy || !window.historyDesktop || archiveBlocked} onClick={() => void archive('backup')}>完整备份</button><button className="btn btn-danger" disabled={busy || !window.historyDesktop || archiveBlocked} onClick={() => void archive('restore')}>完整恢复</button></div>
      {archiveBlocked && <p className="data-note">基础设置有未保存的更改，请先保存或放弃更改，再执行完整备份或恢复。</p>}
      {!window.historyDesktop && <p className="data-note">请在 Windows 桌面程序中使用 ZIP 完整备份与恢复。</p>}
    </section>
    <section className="data-section" aria-labelledby="export-heading">
      <h4 id="export-heading">资料导出</h4><p className="data-note">分享一个记事本、一支记事本或全部研究资料，保留资料所属与目录层级。</p>
      <div className="export-controls"><BookSelect value={exportTarget} onChange={setExportTarget} label="导出记事本" allowRoot placeholder="全部记事本" disabled={busy} />
        <label className="field">导出范围<select aria-label="导出范围" value={exportTarget ? exportMode : 'all'} disabled={busy || !exportTarget} onChange={event => setExportMode(event.target.value as 'single' | 'subtree')}>{!exportTarget && <option value="all">全部记事本及资料</option>}<option value="subtree">当前记事本及下级</option><option value="single">仅本级</option></select></label></div>
      <button className="btn btn-ghost" disabled={busy} onClick={exportSelected}>导出 JSON 资料</button>
    </section>
    <section className="data-section" aria-labelledby="import-heading">
      <div className="data-section-heading"><h4 id="import-heading">资料导入</h4><button className="btn btn-ghost btn-sm" disabled={busy} onClick={onChooseFile}>选择 JSON 文件</button></div>
      <BookSelect value={target} onChange={setTarget} label={fileScope === 'subtree' ? '子树挂接位置' : '单本或旧版资料的目标记事本'} allowRoot={fileScope === 'subtree'} placeholder={fileScope === 'subtree' ? '顶层' : '请选择记事本'} disabled={writing || archiveBusy} />
      {reading && <p role="status">正在检查文件…</p>}
      {preview && <>
        <p>{preview.file.scope === 'all' ? '文件内全部记事本' : preview.file.scope === 'subtree' ? '整支记事本，挂接到 · ' + (targetName || '顶层') : '导入到 · ' + (targetName || '请选择记事本')}{preview.file.notebooks?.length ? '（' + preview.file.notebooks.map(book => book.name).join('、') + '）' : ''}</p>
        <p className="data-filename">{file?.name}</p><p>文件含 {preview.file.events.length} 条事件、{preview.file.annotations?.length ?? 0} 个独立标记。可新增 {preview.file.events.length + (preview.file.annotations?.length ?? 0) - preview.conflicts.length} 条，同 ID {preview.conflicts.length} 条，文件内重复 {preview.file.duplicates} 条，无效 {preview.file.invalid} 条。</p>
        {preview.file.locationWarnings && <details open className="import-location-notes"><summary>地点检查（{preview.file.locationWarnings.length}）</summary><ul>{preview.file.locationWarnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}
        {preview.conflicts.length > 0 && <><ul className="import-conflicts" aria-label="同 ID 记录">{preview.conflicts.map(conflict => <li key={conflict.kind + conflict.id}><span>本地{conflict.kind} · {conflict.localTitle}{conflict.foreign && '（其他记事本，不能覆盖）'}</span><span>文件 · {conflict.incomingTitle}</span></li>)}</ul>
          <label className="import-choice"><input type="checkbox" checked={replace} disabled={busy || preview.conflicts.some(conflict => conflict.foreign)} onChange={event => setReplace(event.target.checked)} />合并时以文件版本替换同 ID 的记录</label></>}
        <div className="data-actions"><button className="btn btn-primary btn-sm" disabled={busy || (requiresTarget && !target)} onClick={mergeSelected}>合并导入</button></div>
        {canRestore && <div className="json-compatibility"><h5>从旧 JSON 备份恢复</h5><p className="data-note">兼容已有 JSON 备份。此操作替换指定范围的研究资料；应用偏好设置保持不变。恢复前会保存操作前快照。</p>
          <button className="btn btn-danger btn-sm" disabled={busy || (requiresTarget && !target)} onClick={() => recover(preview.file.scope === 'all' ? '全部记事本' : targetName, preview.file.events.length, preview.file.annotations?.length, () => restoreImport(preview.file, target))}>{preview.file.scope === 'all' ? '恢复全部记事本' : '恢复目标记事本'}</button></div>}
        {preview.file.scope === 'subtree' && <p className="data-note">整支记事本通过合并导入保留内部结构。同 ID 的已有记事本保留本地名称和上级，挂接位置仅用于新导入的根本。整套应用状态可通过上方 ZIP 完整恢复。</p>}
        {!canRestore && preview.file.scope !== 'subtree' && <p className="data-note">JSON 替换恢复需要本系统导出的有效备份，记录 ID 必须唯一。</p>}
      </>}
    </section>
    {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'data-error' : 'data-note'}>{feedback.message}</p>}
    <section className="data-section" aria-labelledby="backups-heading"><h4 id="backups-heading">自动备份与操作前快照</h4>
      <p className="data-note">应用运行时定期检查，库内自动备份间隔为 24 小时，保留最近 {AUTO_BACKUP_LIMIT} 份；操作前快照保留最近 5 份。桌面版另按日保存全库 JSON 文件。</p>
      {backupError && <p role="alert" className="data-error">{backupError}</p>}
      {backups.length === 0 ? <p className="data-note">暂无本地备份</p> : <ul className="backup-list">{backups.map(backup => <li key={backup.id}><div><strong>{backup.kind === 'automatic' ? '自动备份' : '操作前备份'}</strong><p className="data-note">{new Date(backup.createdAt).toLocaleString('zh-CN')} · {backup.count} 条事件{backup.annotationCount !== undefined && ` · ${backup.annotationCount} 个独立标记`}</p></div><div className="data-actions"><button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => download(backup.id)}>下载</button><button className="btn btn-ghost btn-sm" disabled={busy || (!backup.allBooks && !target)} onClick={() => recover(backup.allBooks ? '全部记事本' : targetName, backup.count, backup.annotationCount, () => restoreLocalBackup(backup.id, target))}>{backup.allBooks ? '恢复全部记事本' : '恢复到目标本'}</button></div></li>)}</ul>}
    </section>
  </div>

  if (embedded) return body
  return <div className="overlay center" onMouseDown={event => event.currentTarget === event.target && !busy && onClose()}><div className="modal data-modal" role="dialog" aria-modal="true" aria-labelledby="data-title"><div className="modal-header"><h3 id="data-title">数据管理</h3><button className="close-btn" aria-label="关闭数据管理" disabled={busy} onClick={onClose}>×</button></div><div className="modal-body">{body}</div></div></div>
}
