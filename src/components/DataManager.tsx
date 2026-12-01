import { BookContext, BookSelect } from './Notebooks'
import { useContext, useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { AUTO_BACKUP_LIMIT, getBackup, listBackups, restoreLocalBackup } from '../data/backupService'
import {
  downloadJSON, inspectImport, mergeImport, parseEventFile, restoreImport, serializeBackup,
  type ImportConflict, type ParsedEventFile,
} from '../data/importExport'
import type { HistoricalEvent } from '../models/types'

interface DataManagerProps {
  events: HistoricalEvent[]
  annotationCount: number
  file: File | null
  backupError: string | null
  onChooseFile: () => void
  onClose: () => void
}

export default function DataManager({ events, annotationCount, file, backupError, onChooseFile, onClose }: DataManagerProps) {
  const { active, books } = useContext(BookContext)
  const [target, setTarget] = useState(active)
  const targetName = books.find(b => b.id === target)?.name ?? ''
  const backups = useLiveQuery(listBackups, []) ?? []
  const [preview, setPreview] = useState<{ file: ParsedEventFile; conflicts: ImportConflict[] } | null>(null)
  const [replace, setReplace] = useState(false)
  const [reading, setReading] = useState(false)
  const [writing, setWriting] = useState(false)
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean } | null>(null)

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
    let active = true
    setReading(true)
    setPreview(null)
    setFeedback(null)
    setReplace(false)
    void (async () => {
      try {
        const parsed = parseEventFile(await file.text())
        if (parsed.scope !== 'all') {
          parsed.events = parsed.events.map(row => ({ ...row, notebookId: target }))
          parsed.annotations = parsed.annotations?.map(row => ({ ...row, notebookId: target }))
        }
        const conflicts = await inspectImport(parsed)
        if (active) setPreview({ file: parsed, conflicts })
      } catch (error) {
        if (active) setFeedback({ message: (error as Error).message, error: true })
      } finally {
        if (active) setReading(false)
      }
    })()
    return () => { active = false }
  }, [file, target])

  async function perform(action: () => Promise<string>) {
    setWriting(true)
    setFeedback(null)
    try {
      setFeedback({ message: await action() })
    } catch (error) {
      setFeedback({ message: (error as Error).message, error: true })
    } finally {
      setWriting(false)
    }
  }

  function mergeSelected() {
    if (!preview) return
    if (replace && !confirm(`用文件版本替换 ${preview.conflicts.length} 条同 ID 的本地记录？系统会先保存一份操作前备份。`)) return
    void perform(async () => {
      const result = await mergeImport({ ...preview.file, notebooks: preview.file.scope === 'all' ? preview.file.notebooks : undefined }, replace ? preview.conflicts : undefined)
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

  const canRestore = preview?.file.isBackup && preview.file.invalid === 0 && preview.file.duplicates === 0

  return (
    <div className="overlay center" onMouseDown={(event) => event.currentTarget === event.target && !writing && onClose()}>
      <div className="modal data-modal" role="dialog" aria-modal="true" aria-labelledby="data-title">
        <div className="modal-header">
          <h3 id="data-title">数据管理</h3>
          <button className="close-btn" aria-label="关闭数据管理" disabled={writing} onClick={onClose}>×</button>
        </div>
        <div className="modal-body data-body">
          <p>当前统计范围 · {books.find(b => b.id === active)?.name ?? "总记事本"}</p>
          <dl className="data-stats">
            <div><dt>事件</dt><dd>{events.length}</dd></div>
            <div><dt>独立标记</dt><dd>{annotationCount}</dd></div>
            <div><dt>不同地点</dt><dd>{counts.places}</dd></div>
            <div><dt>标签</dt><dd>{counts.tags}</dd></div>
            <div><dt>来源条目</dt><dd>{counts.sources}</dd></div>
          </dl>

          <section className="data-section" aria-labelledby="import-heading">
            <div className="data-section-heading">
              <h4 id="import-heading">导入与完整恢复</h4>
              <button className="btn btn-ghost btn-sm" disabled={reading || writing} onClick={onChooseFile}>选择 JSON 文件</button>
            </div>
            <BookSelect value={target} onChange={setTarget} label="单本或旧版资料的目标记事本" />
            {reading && <p role="status">正在检查文件…</p>}
            {preview && (
              <>
                <p>{preview.file.scope === "all" ? "全部记事本 · " : "导入到 · " + (targetName || "请选择记事本")}{preview.file.notebooks?.map(b => b.name).join("、") && "（文件内：" + preview.file.notebooks.map(b => b.name).join("、") + "）"}</p>
                <p className="data-filename">{file?.name}</p>
                <p>文件含 {preview.file.events.length} 条事件、{preview.file.annotations?.length ?? 0} 个独立标记。可新增 {preview.file.events.length + (preview.file.annotations?.length ?? 0) - preview.conflicts.length} 条，同 ID {preview.conflicts.length} 条，文件内重复 {preview.file.duplicates} 条，无效 {preview.file.invalid} 条。</p>
                {preview.file.locationWarnings && <details open className="import-location-notes">
                  <summary>地点检查（{preview.file.locationWarnings.length}）</summary>
                  <ul>{preview.file.locationWarnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>
                </details>}
                {preview.conflicts.length > 0 && (
                  <>
                    <ul className="import-conflicts" aria-label="同 ID 记录">
                      {preview.conflicts.map((conflict) => (
                        <li key={conflict.kind + conflict.id}>
                          <span>本地{conflict.kind} · {conflict.localTitle}</span>
                          <span>文件 · {conflict.incomingTitle}</span>
                        </li>
                      ))}
                    </ul>
                    <label className="import-choice">
                      <input type="checkbox" checked={replace} disabled={writing} onChange={(event) => setReplace(event.target.checked)} />
                      合并时以文件版本替换同 ID 的记录
                    </label>
                  </>
                )}
                <div className="data-actions">
                  <button className="btn btn-primary btn-sm" disabled={writing || (preview.file.scope !== "all" && !target)} onClick={mergeSelected}>合并导入</button>
                  <button className="btn btn-danger btn-sm" disabled={writing || !canRestore || (preview.file.scope !== "all" && !target)} onClick={() => recover(preview.file.scope === "all" ? "全部记事本" : targetName, preview.file.events.length, preview.file.annotations?.length, () => restoreImport(preview.file, target))}>
                    {preview.file.scope === "all" ? "恢复全部记事本" : "恢复目标记事本"}
                  </button>
                </div>
                {!canRestore && <p className="data-note">完整恢复需要本系统导出的备份，且其中所有记录有效、ID 唯一。</p>}
              </>
            )}
            {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'data-error' : 'data-note'}>{feedback.message}</p>}
          </section>

          <section className="data-section" aria-labelledby="backups-heading">
            <h4 id="backups-heading">本地备份</h4>
            <p className="data-note">应用打开时每 24 小时自动备份，保留最近 {AUTO_BACKUP_LIMIT} 份。可下载 JSON 保存到其他位置。</p>
            {backupError && <p role="alert" className="data-error">{backupError}</p>}
            {backups.length === 0 ? <p className="data-note">暂无本地备份</p> : (
              <ul className="backup-list">
                {backups.map((backup) => (
                  <li key={backup.id}>
                    <div>
                      <strong>{backup.kind === 'automatic' ? '自动备份' : '操作前备份'}</strong>
                      <p className="data-note">{new Date(backup.createdAt).toLocaleString('zh-CN')} · {backup.count} 条事件{backup.annotationCount !== undefined && ` · ${backup.annotationCount} 个独立标记`}</p>
                    </div>
                    <div className="data-actions">
                      <button className="btn btn-ghost btn-sm" disabled={writing} onClick={() => download(backup.id)}>下载</button>
                      <button className="btn btn-ghost btn-sm" disabled={writing} onClick={() => recover(backup.allBooks ? "全部记事本" : targetName, backup.count, backup.annotationCount, () => restoreLocalBackup(backup.id, target))}>{backup.allBooks ? "恢复全部记事本" : "恢复到目标本"}</button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
