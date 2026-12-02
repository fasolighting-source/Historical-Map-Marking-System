import type { Notebook } from '../models/types'

export function compareNotebooks(a: Notebook, b: Notebook): number {
  return (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id)
}

/** Normalize legacy flat directories and validate every parent before any write. */
export function normalizeNotebooks(input: unknown[]): Notebook[] {
  const ids = new Set<string>(), names = new Set<string>()
  const books = input.map((value, index) => {
    if (!value || typeof value !== 'object') throw new Error('记事本目录无效')
    const b = value as Record<string, unknown>
    if (typeof b.id !== 'string' || !b.id.trim() || typeof b.name !== 'string' || !b.name.trim()
      || b.name.trim() === '总记事本' || ids.has(b.id) || names.has(b.name.trim())) throw new Error('记事本目录无效或名称、ID 重复')
    if (b.parentId !== undefined && (typeof b.parentId !== 'string' || !b.parentId)) throw new Error('记事本上级无效')
    if (b.sortOrder !== undefined && (typeof b.sortOrder !== 'number' || !Number.isSafeInteger(b.sortOrder) || b.sortOrder < 0)) throw new Error('记事本排序无效')
    ids.add(b.id); names.add(b.name.trim())
    return { id: b.id, name: b.name.trim(), sortOrder: b.sortOrder as number | undefined ?? index,
      ...(b.parentId ? { parentId: b.parentId as string } : {}) }
  })
  const byId = new Map(books.map(b => [b.id, b]))
  const completed = new Set<string>()
  for (const book of books) {
    const path = new Set<string>()
    let current: Notebook | undefined = book
    while (current && !completed.has(current.id)) {
      if (path.has(current.id)) throw new Error('记事本不能循环嵌套')
      path.add(current.id)
      if (current.parentId && !byId.has(current.parentId)) throw new Error('记事本目录缺少上级')
      current = current.parentId ? byId.get(current.parentId) : undefined
    }
    for (const id of path) completed.add(id)
  }
  return books
}

export function notebookScope(books: Notebook[], id: string): Set<string> {
  if (!id) return new Set(books.map(b => b.id))
  const children = new Map<string, string[]>()
  for (const book of books) if (book.parentId) children.set(book.parentId, [...children.get(book.parentId) ?? [], book.id])
  const result = new Set<string>(), pending = [id]
  while (pending.length) {
    const current = pending.pop()!
    if (result.has(current)) continue
    result.add(current)
    pending.push(...children.get(current) ?? [])
  }
  return result
}

export function notebookPath(books: Notebook[], id?: string): string {
  const byId = new Map(books.map(b => [b.id, b])), path: string[] = [], seen = new Set<string>()
  let book = id ? byId.get(id) : undefined
  while (book && !seen.has(book.id)) {
    seen.add(book.id); path.unshift(book.name)
    book = book.parentId ? byId.get(book.parentId) : undefined
  }
  return path.join(' / ')
}

export function flattenNotebooks(books: Notebook[]): { book: Notebook; depth: number }[] {
  const children = new Map<string, Notebook[]>()
  const ids = new Set(books.map(b => b.id))
  for (const book of books) {
    const parent = book.parentId && ids.has(book.parentId) ? book.parentId : ''
    children.set(parent, [...children.get(parent) ?? [], book])
  }
  for (const rows of children.values()) rows.sort(compareNotebooks)
  const stack = [...children.get('') ?? []].reverse().map(book => ({ book, depth: 0 }))
  const result: { book: Notebook; depth: number }[] = [], seen = new Set<string>()
  while (stack.length) {
    const row = stack.pop()!
    if (seen.has(row.book.id)) continue
    seen.add(row.book.id); result.push(row)
    stack.push(...[...children.get(row.book.id) ?? []].reverse().map(book => ({ book, depth: row.depth + 1 })))
  }
  return result
}
