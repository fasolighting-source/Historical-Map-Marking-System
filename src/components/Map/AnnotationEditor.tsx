import { BookSelect, useOwner } from '../Notebooks'
import { useState } from 'react'
import { db } from '../../data/database'
import type { MapAnnotation } from '../../models/types'
import { DRAWING_TOOLS, type PickDrawing } from '../../models/drawings'
import { isDateRangeOrdered } from '../../services/dateService'
import DateEditor, { draftFromDate, parseDateDraft } from '../EventEditor/DateEditor'

interface Props {
  mark: MapAnnotation
  existing: boolean
  hidden: boolean
  onPick: PickDrawing
  onClose: () => void
}

export default function AnnotationEditor({ mark, existing, hidden, onPick, onClose }: Props) {
  const [owner, setOwner] = useOwner(mark.notebookId)
  const [title, setTitle] = useState(mark.title)
  const [notes, setNotes] = useState(mark.notes)
  const [drawing, setDrawing] = useState(mark.drawing)
  const [start, setStart] = useState(() => draftFromDate(mark.startDate))
  const [end, setEnd] = useState(() => draftFromDate(mark.endDate))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function save() {
    const startDate = parseDateDraft(start), endDate = parseDateDraft(end)
    if (!title.trim()) { setError('请填写标记名称'); return }
    if (!startDate || !endDate || !isDateRangeOrdered(startDate, endDate)) {
      setError('请填写有效的起止日期，结束日期须等于或晚于开始日期')
      return
    }
    setBusy(true)
    try {
      if (!owner) throw new Error("请选择所属记事本")
      const data = { ...mark, notebookId: owner, title: title.trim(), notes: notes.trim(), startDate, endDate, drawing, updatedAt: Date.now() }
      if (existing) {
        if (!await db.annotations.update(mark.id, data)) throw new Error('此标记已被删除')
      } else await db.annotations.add(data)
      onClose()
    } catch (err) { setError((err as Error).message); setBusy(false) }
  }

  async function remove() {
    if (!confirm('确定删除「' + mark.title + '」这个独立标记吗？')) return
    setBusy(true)
    try { await db.annotations.delete(mark.id); onClose() }
    catch (err) { setError((err as Error).message); setBusy(false) }
  }

  if (hidden) return null
  return <div className="overlay center" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
    <div className="modal annotation-editor" role="dialog" aria-modal="true" aria-labelledby="annotation-title">
      <header className="modal-header"><h3 id="annotation-title">{existing ? '编辑独立标记' : '新建独立标记'}</h3>
        <button className="close-btn" aria-label="关闭标记编辑" disabled={busy} onClick={onClose}>×</button></header>
      <div className="modal-body form-grid"><BookSelect value={owner} onChange={setOwner} />
        <label className="field full">标记名称<input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例如：古道遗址" /></label>
        <div className="field"><DateEditor label="开始时间" value={start} onChange={setStart} /></div>
        <div className="field"><DateEditor label="结束时间" value={end} onChange={setEnd} /></div>
        <div className="event-shape full">
          <span><i style={{ backgroundColor: drawing.color }} />{DRAWING_TOOLS[drawing.kind].label} · {drawing.points.length} 点</span>
          <button className="btn btn-ghost btn-sm" onClick={() => onPick(drawing.kind, drawing.color, setDrawing)}>在地图上重绘</button>
        </div>
        <label className="field full">备注<textarea value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
        {error && <p role="alert" className="data-error full">{error}</p>}
      </div>
      <footer className="modal-footer">
        {existing && <button className="btn btn-danger delete-mark" disabled={busy} onClick={remove}>删除标记</button>}
        <button className="btn btn-ghost" disabled={busy} onClick={onClose}>取消</button>
        <button className="btn btn-primary" disabled={busy} onClick={save}>保存标记</button>
      </footer>
    </div>
  </div>
}
