import { db } from '../data/database'
import { readStoredEvent } from '../models/eventValidation'
import type { HistoricalEvent } from '../models/types'
import { toSortValue } from './dateService'

export function createId(prefix = 'event'): string {
  return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
}

export async function listEvents(): Promise<{ events: HistoricalEvent[]; invalidCount: number }> {
  const all = await db.events.toArray()
  const events: HistoricalEvent[] = []
  for (const value of all) {
    const event = readStoredEvent(value)
    if (event) events.push(event)
  }
  events.sort((a, b) => toSortValue(a.startDate) - toSortValue(b.startDate))
  return { events, invalidCount: all.length - events.length }
}

export async function getEvent(id: string): Promise<HistoricalEvent | undefined> {
  return readStoredEvent(await db.events.get(id))
}

export async function saveEvent(ev: HistoricalEvent): Promise<HistoricalEvent> {
  const now = Date.now()
  if (!ev.createdAt) ev.createdAt = now
  ev.updatedAt = now
  await db.events.put(ev)
  return ev
}

export async function deleteEvent(id: string): Promise<void> {
  await db.events.delete(id)
}

export async function countEvents(): Promise<number> {
  return db.events.count()
}

/** 全局搜索：名称 / 别名 / 地点 / 摘要 / 详细介绍 / 标签 / 来源 */
export function searchEvents(events: HistoricalEvent[], query: string): HistoricalEvent[] {
  const k = query.trim().toLowerCase()
  if (!k) return events
  return events.filter((ev) => {
    const haystack = [
      ev.title,
      ...(ev.aliases ?? []),
      ev.summary ?? '',
      ev.description ?? '',
      ev.category ?? '',
      ...(ev.tags ?? []),
      ...(ev.locations ?? []).map((l) => l.name),
      ...(ev.sources ?? []).flatMap(({ title, author, chapter, page, url, note }) => [title, author, chapter, page, url, note]),
    ]
      .join(' ')
      .toLowerCase()
    return haystack.includes(k)
  })
}

/** 按分类过滤 */
export function filterByCategory(events: HistoricalEvent[], category?: string): HistoricalEvent[] {
  if (!category || category === 'all') return events
  return events.filter((ev) => ev.category === category)
}

/** 批量删除事件 */
export async function batchDeleteEvents(ids: string[]): Promise<void> {
  if (ids.length === 0) return
  await db.events.bulkDelete(ids)
}

/** 在同一事务内读取事件并批量更新字段。 */
export async function batchUpdateEvents(
  ids: string[],
  change: Partial<HistoricalEvent> | ((event: HistoricalEvent) => Partial<HistoricalEvent>),
): Promise<void> {
  if (ids.length === 0) return
  await db.transaction('rw', db.events, async () => {
    const list = await db.events.bulkGet(ids)
    const now = Date.now()
    const updated = list
      .filter((e): e is HistoricalEvent => !!e)
      .map((event) => {
        const patch = typeof change === 'function' ? change(event) : change
        return { ...event, ...patch, updatedAt: now }
      })
    await db.events.bulkPut(updated)
  })
}

/** 批量为事件追加标签（合并去重） */
export async function batchAddTags(ids: string[], tags: string[]): Promise<void> {
  if (ids.length === 0 || tags.length === 0) return
  await db.transaction('rw', db.events, async () => {
    const list = await db.events.bulkGet(ids)
    const now = Date.now()
    const updated = list
      .filter((e): e is HistoricalEvent => !!e)
      .map((e) => {
        const merged = Array.from(new Set([...(e.tags ?? []), ...tags]))
        return { ...e, tags: merged, updatedAt: now }
      })
    await db.events.bulkPut(updated)
  })
}
