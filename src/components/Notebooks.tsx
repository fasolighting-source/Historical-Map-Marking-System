import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../data/database'
import type { Notebook, MapAnnotation } from '../models/types'
import { changeNotebookParent, createNotebook, deleteNotebook, flattenNotebooks, notebookCounts, notebookPath, notebookScope, renameNotebook, reorderNotebook } from '../services/notebookService'

export const BookContext = createContext<{ books: Notebook[]; active: string }>({ books: [], active: '' })
export function BookSelect({ value, onChange, label = '所属记事本', allowRoot = false, exclude = [], placeholder, disabled }: {
  value: string; onChange: (value: string) => void; label?: string; allowRoot?: boolean; exclude?: string[]; placeholder?: string; disabled?: boolean
}) {
  const { books } = useContext(BookContext)
  return <label className="field">{label}<select aria-label={label} value={value} disabled={disabled} onChange={e => onChange(e.target.value)}>
    <option value="">{placeholder ?? (allowRoot ? '顶层' : '请选择记事本')}</option>
    {flattenNotebooks(books).filter(({ book }) => !exclude.includes(book.id)).map(({ book }) =>
      <option key={book.id} value={book.id}>{notebookPath(books, book.id)}</option>)}
  </select></label>
}
export function BookName({ id }: { id?: string }) {
  const { active, books } = useContext(BookContext)
  return active && notebookScope(books, active).size === 1 ? null : <small className="book-name" title="所属记事本">{notebookPath(books, id)}</small>
}
export function useOwner(initial?: string) {
  const { active } = useContext(BookContext)
  return useState(initial ?? active)
}

export function NotebookTree({ select, disabled = false }: { select: (id: string) => void; disabled?: boolean }) {
  const { books, active } = useContext(BookContext)
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    try { const value = JSON.parse(localStorage.getItem('expandedNotebooks') ?? '[]'); return new Set(Array.isArray(value) ? value.filter(v => typeof v === 'string') : []) }
    catch { return new Set() }
  })
  const [focus, setFocus] = useState(active)
  const refs = useRef(new Map<string, HTMLDivElement>())
  useEffect(() => {
    setFocus(active)
    setExpanded(previous => {
      const ids = new Set(books.map(b => b.id)), next = new Set([...previous].filter(id => ids.has(id))), seen = new Set<string>()
      let current = books.find(b => b.id === active)
      while (current?.parentId && !seen.has(current.parentId)) {
        seen.add(current.parentId); next.add(current.parentId); current = books.find(b => b.id === current!.parentId)
      }
      return next.size === previous.size && [...next].every(id => previous.has(id)) ? previous : next
    })
  }, [active, books])
  useEffect(() => { try { localStorage.setItem('expandedNotebooks', JSON.stringify([...expanded])) } catch { /* View state can be regenerated. */ } }, [expanded])
  const visible = flattenNotebooks(books).filter(({ book }) => {
    let parent = book.parentId
    const seen = new Set<string>()
    while (parent && !seen.has(parent)) {
      if (!expanded.has(parent)) return false
      seen.add(parent); parent = books.find(b => b.id === parent)?.parentId
    }
    return true
  })
  const rows = [{ book: { id: '', name: '总记事本' } as Notebook, depth: -1 }, ...visible]
  const moveFocus = (id: string) => { setFocus(id); refs.current.get(id)?.focus() }
  const toggle = (id: string) => setExpanded(previous => { const next = new Set(previous); next.has(id) ? next.delete(id) : next.add(id); return next })
  return <div className="notebook-tree" role="tree" aria-label="记事本目录" aria-disabled={disabled}>
    {rows.map(({ book, depth }, index) => {
      const children = !!book.id && books.some(b => b.parentId === book.id)
      return <div key={book.id} ref={el => { if (el) refs.current.set(book.id, el); else refs.current.delete(book.id) }}
        role="treeitem" aria-label={book.name} aria-level={depth + 2} aria-selected={active === book.id}
        aria-expanded={children ? expanded.has(book.id) : undefined} aria-disabled={disabled}
        data-notebook-id={book.id} tabIndex={focus === book.id && !disabled ? 0 : -1}
        className={'notebook-tree-row' + (active === book.id ? ' selected' : '')}
        style={{ paddingInlineStart: `${Math.max(0, depth + 1) * 14 + 5}px` }} title={book.id ? notebookPath(books, book.id) : '汇总所有记事本'}
        onFocus={() => setFocus(book.id)} onClick={() => { if (!disabled) select(book.id) }}
        onKeyDown={event => {
          if (disabled) return
          if (['ArrowDown','ArrowUp','Home','End','ArrowLeft','ArrowRight','Enter',' '].includes(event.key)) event.preventDefault()
          if (event.key === 'ArrowDown') moveFocus(rows[Math.min(rows.length - 1, index + 1)].book.id)
          if (event.key === 'ArrowUp') moveFocus(rows[Math.max(0, index - 1)].book.id)
          if (event.key === 'Home') moveFocus('')
          if (event.key === 'End') moveFocus(rows[rows.length - 1].book.id)
          if (event.key === 'Enter' || event.key === ' ') select(book.id)
          if (event.key === 'ArrowRight' && children) {
            if (!expanded.has(book.id)) toggle(book.id)
            else if (rows[index + 1]) moveFocus(rows[index + 1].book.id)
          }
          if (event.key === 'ArrowLeft') {
            if (children && expanded.has(book.id)) toggle(book.id)
            else moveFocus(book.parentId ?? '')
          }
        }}>
        {children ? <button type="button" className="notebook-expander" tabIndex={-1} disabled={disabled}
          aria-label={(expanded.has(book.id) ? '收起' : '展开') + book.name}
          onClick={event => { event.stopPropagation(); toggle(book.id) }}>{expanded.has(book.id) ? '▾' : '▸'}</button>
          : <span className="notebook-expander" aria-hidden="true">{book.id ? '·' : '▦'}</span>}
        <span className="notebook-tree-label">{book.name}</span>
      </div>
    })}
  </div>
}

export function BookManager({ close, select, marks, embedded = false, onBusyChange }: {
  close: () => void; select: (id: string) => void; marks: MapAnnotation[]; embedded?: boolean; onBusyChange?: (busy: boolean) => void
}) {
  const { books, active } = useContext(BookContext)
  const [id, setId] = useState(active || books[0]?.id || '')
  const [name, setName] = useState(''), [parent, setParent] = useState('')
  const [error, setError] = useState(''), [feedback, setFeedback] = useState(''), [busy, setBusy] = useState(false)
  const [picked, setPicked] = useState<string[]>([]), [target, setTarget] = useState('')
  const book = books.find(b => b.id === id)
  const counts = useLiveQuery(() => id ? notebookCounts(id) : undefined, [id])
  useEffect(() => { onBusyChange?.(busy); return () => onBusyChange?.(false) }, [busy, onBusyChange])
  useEffect(() => { setParent(book?.parentId ?? ''); setPicked([]); setName('') }, [id, book?.parentId])
  useEffect(() => { if (books.length && !books.some(b => b.id === id)) setId(books[0].id) }, [books, id])
  async function action(kind: 'create' | 'child' | 'rename' | 'delete' | 'move' | 'parent' | 'up' | 'down') {
    setError(''); setFeedback(''); setBusy(true)
    try {
      if (kind === 'move') {
        await db.transaction('rw', db.annotations, db.notebooks, async () => {
          if (!await db.notebooks.get(target)) throw new Error('请选择目标记事本')
          await db.annotations.where('id').anyOf(picked).and(row => row.notebookId === id).modify({ notebookId: target, updatedAt: Date.now() })
        })
        setPicked([])
      } else if (kind === 'delete') {
        if (!book) throw new Error('请选择记事本')
        const current = await notebookCounts(id)
        if (!confirm(`删除「${book.name}」及其本级 ${current.events} 条事件、${current.annotations} 个独立标记？${current.children} 个子本及其资料将保留并提升一级。将保存操作前备份。`)) return
        await deleteNotebook(id)
        if (active === id) select('')
      } else if (kind === 'parent') await changeNotebookParent(id, parent || undefined)
      else if (kind === 'up' || kind === 'down') await reorderNotebook(id, kind === 'up' ? -1 : 1)
      else if (kind === 'rename') { await renameNotebook(id, name); setName('') }
      else {
        const newId = await createNotebook(name, kind === 'child' ? id : parent || undefined)
        setId(newId); select(newId); setName('')
        if (!embedded) close()
      }
      setFeedback('已保存。')
    } catch (err) { setError((err as Error).message) }
    finally { setBusy(false) }
  }
  const available = marks.filter(m => m.notebookId === id)
  const content = <section className={embedded ? 'book-manager' : 'modal'} {...(!embedded && { role: 'dialog', 'aria-label': '管理记事本' })}>
    {!embedded && <header className="modal-header"><h3>管理记事本</h3><button className="close-btn" onClick={close} aria-label="关闭记事本管理">×</button></header>}
    <div className={embedded ? 'book-form' : 'modal-body book-form'}>
      <BookSelect value={id} onChange={setId} label="管理的记事本" disabled={busy}/>
      {counts && <p className="data-note">本级：{counts.events} 条事件、{counts.annotations} 个独立标记；含下级：{counts.totalEvents} 条事件、{counts.totalAnnotations} 个独立标记。</p>}
      <label className="field">记事本名称<input value={name} disabled={busy} onChange={e => setName(e.target.value)} placeholder={book?.name} /></label>
      <BookSelect value={parent} onChange={setParent} label="上级记事本" allowRoot exclude={[...notebookScope(books, id)]} disabled={busy}/>
      <div className="data-actions"><button className="btn btn-primary" disabled={busy} onClick={() => action('create')}>新建记事本</button>
        <button className="btn" disabled={busy || !id} onClick={() => action('child')}>新建子记事本</button>
        <button className="btn" disabled={busy || !id} onClick={() => action('rename')}>重命名</button>
        <button className="btn" disabled={busy || !id || parent === (book?.parentId ?? '')} onClick={() => action('parent')}>保存上级</button>
        <button className="btn" disabled={busy || !id} onClick={() => action('up')}>同级上移</button>
        <button className="btn" disabled={busy || !id} onClick={() => action('down')}>同级下移</button>
        <button className="btn btn-danger" disabled={busy || !id || books.length < 2} onClick={() => action('delete')}>删除记事本</button></div>
      {available.length > 0 && <details><summary>移动独立标记（本级 {available.length}）</summary>{available.map(m => <label className="book-mark" key={m.id}><input type="checkbox" checked={picked.includes(m.id)} onChange={e => setPicked(e.target.checked ? [...picked,m.id] : picked.filter(v => v !== m.id))}/>{m.title}</label>)}
        <BookSelect value={target} onChange={setTarget} label="移入记事本"/><button className="btn" disabled={busy || !picked.length || !target || target === id} onClick={() => action('move')}>移动所选标记</button></details>}
      {error && <p role="alert" className="data-error">{error}</p>}
      {feedback && <p role="status" className="data-note">{feedback}</p>}
    </div></section>
  return embedded ? content : <div className="overlay center">{content}</div>
}
