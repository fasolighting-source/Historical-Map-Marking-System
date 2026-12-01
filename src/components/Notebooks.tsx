import { createContext, useContext, useState } from 'react'
import { db } from '../data/database'
import { saveRecoveryPoint } from '../data/backupService'
import type { Notebook, MapAnnotation } from '../models/types'

export const BookContext = createContext<{ books: Notebook[]; active: string }>({ books: [], active: '' })
export function BookSelect({ value, onChange, label = '所属记事本' }: {
  value: string; onChange: (value: string) => void; label?: string
}) {
  const { books } = useContext(BookContext)
  return <label className="field">{label}<select value={value} onChange={e => onChange(e.target.value)}>
    <option value="">请选择记事本</option>{books.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
  </select></label>
}
export function BookName({ id }: { id?: string }) {
  const { active, books } = useContext(BookContext)
  return active ? null : <small className="book-name">{books.find(b => b.id === id)?.name}</small>
}
export function useOwner(initial?: string) {
  const { active } = useContext(BookContext)
  return useState(initial ?? active)
}

export function BookManager({ close, select, marks }: {
  close: () => void; select: (id: string) => void; marks: MapAnnotation[]
}) {
  const { books, active } = useContext(BookContext)
  const [id, setId] = useState(active || books[0]?.id || '')
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [target, setTarget] = useState('')
  const book = books.find(b => b.id === id)
  async function action(kind: 'create' | 'rename' | 'delete' | 'move') {
    setError('')
    try {
      if (kind === 'move') {
        await db.transaction('rw', db.annotations, db.notebooks, async () => {
          if (!await db.notebooks.get(target)) throw new Error('请选择目标记事本')
          await db.annotations.where('id').anyOf(picked).and(row => row.notebookId === id).modify({ notebookId: target, updatedAt: Date.now() })
        })
        setPicked([]); return
      }
      if (kind === 'delete') {
        if (!book || books.length < 2) throw new Error('请至少保留一个记事本')
        const [events, annotations] = await Promise.all([db.events.where('notebookId').equals(id).count(), db.annotations.where('notebookId').equals(id).count()])
        if (!confirm('删除「' + book.name + '」及其中的 ' + events + ' 条事件和 ' + annotations + ' 个独立标记？将保存操作前备份。')) return
        await db.transaction('rw', db.notebooks, db.events, db.annotations, db.backups, async () => {
          if (await db.notebooks.count() < 2) throw new Error('请至少保留一个记事本')
          await saveRecoveryPoint()
          await db.events.where('notebookId').equals(id).delete()
          await db.annotations.where('notebookId').equals(id).delete()
          await db.notebooks.delete(id)
        })
        if (active === id) select('')
        close(); return
      }
      const title = name.trim()
      if (!title || title === '总记事本' || books.some(b => b.name === title && (kind === 'create' || b.id !== id))) throw new Error('请填写有效且未使用的记事本名称')
      if (kind === 'rename') await db.notebooks.update(id, { name: title })
      else {
        const newId = crypto.randomUUID()
        await db.notebooks.add({ id: newId, name: title })
        select(newId); close()
      }
      setName('')
    } catch (err) { setError((err as Error).message) }
  }
  const available = marks.filter(m => m.notebookId === id)
  return <div className="overlay center"><section className="modal" role="dialog" aria-label="管理记事本">
    <header className="modal-header"><h3>管理记事本</h3><button className="close-btn" onClick={close} aria-label="关闭记事本管理">×</button></header>
    <div className="modal-body book-form">
      <BookSelect value={id} onChange={v => {setId(v); setPicked([])}} label="管理的记事本" />
      <label className="field">记事本名称<input value={name} onChange={e => setName(e.target.value)} placeholder={book?.name} /></label>
      <div className="data-actions"><button className="btn btn-primary" onClick={() => action('create')}>新建记事本</button>
      <button className="btn" disabled={!id} onClick={() => action('rename')}>重命名</button>
      <button className="btn btn-danger" disabled={!id || books.length < 2} onClick={() => action('delete')}>删除记事本</button></div>
      {available.length > 0 && <details><summary>移动独立标记（{available.length}）</summary>{available.map(m => <label className="book-mark" key={m.id}><input type="checkbox" checked={picked.includes(m.id)} onChange={e => setPicked(e.target.checked ? [...picked,m.id] : picked.filter(v => v !== m.id))}/>{m.title}</label>)}
      <BookSelect value={target} onChange={setTarget} label="移入记事本"/><button className="btn" disabled={!picked.length || !target || target === id} onClick={() => action('move')}>移动所选标记</button></details>}
      {error && <p role="alert" className="data-error">{error}</p>}
    </div></section></div>
}
