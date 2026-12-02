import { db } from '../data/database'
import { saveRecoveryPoint } from '../data/backupService'
import type { Notebook } from '../models/types'
import { compareNotebooks, normalizeNotebooks, notebookScope } from './notebookTree'
export { compareNotebooks, normalizeNotebooks, notebookScope, notebookPath, flattenNotebooks } from './notebookTree'

export async function createNotebook(name: string, parentId?: string): Promise<string> {
  return db.transaction('rw', db.notebooks, async () => {
    const books = await db.notebooks.toArray(), id = crypto.randomUUID()
    const book = { id, name: name.trim(), sortOrder: Math.max(-1, ...books.filter(b => b.parentId === parentId).map(b => b.sortOrder ?? 0)) + 1,
      ...(parentId ? { parentId } : {}) }
    normalizeNotebooks([...books, book])
    await db.notebooks.add(book)
    return id
  })
}

export async function renameNotebook(id: string, name: string): Promise<void> {
  await db.transaction('rw', db.notebooks, async () => {
    const books = await db.notebooks.toArray()
    if (!books.some(b => b.id === id)) throw new Error('记事本已不存在')
    normalizeNotebooks(books.map(b => b.id === id ? { ...b, name: name.trim() } : b))
    await db.notebooks.update(id, { name: name.trim() })
  })
}

export async function changeNotebookParent(id: string, parentId?: string): Promise<void> {
  await db.transaction('rw', db.notebooks, db.events, db.annotations, db.backups, async () => {
    const books = await db.notebooks.toArray(), book = books.find(b => b.id === id)
    if (!book) throw new Error('记事本已不存在')
    if (book.parentId === parentId) return
    const changed: Notebook = { ...book, parentId, sortOrder: Math.max(-1, ...books.filter(b => b.parentId === parentId).map(b => b.sortOrder ?? 0)) + 1 }
    normalizeNotebooks(books.map(b => b.id === id ? changed : b))
    await saveRecoveryPoint()
    await db.notebooks.put(changed)
  })
}

export async function reorderNotebook(id: string, direction: -1 | 1): Promise<void> {
  await db.transaction('rw', db.notebooks, async () => {
    const books = await db.notebooks.toArray(), book = books.find(b => b.id === id)
    if (!book) throw new Error('记事本已不存在')
    const siblings = books.filter(b => b.parentId === book.parentId).sort(compareNotebooks)
    const index = siblings.findIndex(b => b.id === id), next = index + direction
    if (next < 0 || next >= siblings.length) return
    ;[siblings[index], siblings[next]] = [siblings[next], siblings[index]]
    await db.notebooks.bulkPut(siblings.map((b, sortOrder) => ({ ...b, sortOrder })))
  })
}

export async function deleteNotebook(id: string): Promise<void> {
  await db.transaction('rw', db.notebooks, db.events, db.annotations, db.backups, async () => {
    const books = await db.notebooks.toArray(), book = books.find(b => b.id === id)
    if (!book) throw new Error('记事本已不存在')
    if (books.length < 2) throw new Error('请至少保留一个记事本')
    await saveRecoveryPoint()
    const siblings = books.filter(b => b.parentId === book.parentId).sort(compareNotebooks)
    const promoted = books.filter(b => b.parentId === id).sort(compareNotebooks)
    const rows = siblings.flatMap(b => b.id === id ? promoted.map(child => ({ ...child, parentId: book.parentId })) : [b])
    await db.notebooks.bulkPut(rows.map((b, sortOrder) => ({ ...b, sortOrder })))
    await db.events.where('notebookId').equals(id).delete()
    await db.annotations.where('notebookId').equals(id).delete()
    await db.notebooks.delete(id)
  })
}

export async function notebookCounts(id: string) {
  const books = await db.notebooks.toArray(), scope = [...notebookScope(books, id)]
  const [events, annotations, totalEvents, totalAnnotations] = await Promise.all([
    db.events.where('notebookId').equals(id).count(), db.annotations.where('notebookId').equals(id).count(),
    db.events.where('notebookId').anyOf(scope).count(), db.annotations.where('notebookId').anyOf(scope).count(),
  ])
  return { events, annotations, totalEvents, totalAnnotations, children: books.filter(b => b.parentId === id).length }
}
