import { db } from '../data/database'
import { saveRecoveryPoint } from '../data/backupService'
import type { HistoricalEvent } from '../models/types'

export interface TagSummary { name: string; count: number; notebookIds: string[] }

export function summarizeTags(events: HistoricalEvent[]): TagSummary[] {
  const summaries = new Map<string, { count: number; books: Set<string> }>()
  for (const event of events) {
    for (const name of new Set(event.tags ?? [])) {
      if (!name) continue
      const summary = summaries.get(name) ?? { count: 0, books: new Set<string>() }
      summary.count++
      if (event.notebookId) summary.books.add(event.notebookId)
      summaries.set(name, summary)
    }
  }
  return [...summaries].map(([name, value]) => ({ name, count: value.count, notebookIds: [...value.books] }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
}

/** Only tags are changed; event IDs, ownership, content and unrelated tags are retained. */
export function changedTags(tags: string[], name: string, replacement?: string): string[] {
  return [...new Set(tags.flatMap(tag => tag === name ? replacement ? [replacement] : [] : [tag]))]
}

export async function changeTag(name: string, replacement?: string): Promise<number> {
  if (!name) throw new Error('请选择要管理的标签')
  const next = replacement?.trim()
  if (replacement !== undefined && (!next || /[,，、]/.test(next))) throw new Error('请填写单个有效标签名称，不要包含分隔逗号')
  if (next === name) return 0
  return db.transaction('rw', db.events, db.annotations, db.notebooks, db.backups, async () => {
    const rows = await db.events.where('tags').equals(name).toArray()
    if (!rows.length) return 0
    await saveRecoveryPoint()
    const now = Date.now()
    await db.events.bulkPut(rows.map(row => ({ ...row, tags: changedTags(row.tags ?? [], name, next), updatedAt: now })))
    return rows.length
  })
}
