import { db, type BackupSnapshot } from './database'
import type { HistoricalEvent, MapAnnotation, Notebook } from '../models/types'
import { normalizeNotebooks } from '../services/notebookTree'

export const AUTO_BACKUP_INTERVAL = 24 * 60 * 60 * 1000
export const AUTO_BACKUP_LIMIT = 7
const RECOVERY_BACKUP_LIMIT = 5

async function saveSnapshot(kind: BackupSnapshot['kind'], createdAt: number): Promise<void> {
  const [events, annotations] = await Promise.all([db.events.toArray(), db.annotations.toArray()])
  const notebooks = await db.notebooks.toArray()
  await db.backups.add({ kind, createdAt, events, annotations, notebooks })
  const ids = await db.backups.where('kind').equals(kind).primaryKeys()
  const limit = kind === 'automatic' ? AUTO_BACKUP_LIMIT : RECOVERY_BACKUP_LIMIT
  const expired = ids.slice(0, -limit)
  if (expired.length > 0) await db.backups.bulkDelete(expired)
}

export async function automaticBackup(now = Date.now()): Promise<void> {
  await db.transaction('rw', db.events, db.annotations, db.notebooks, db.backups, async () => {
    const latest = await db.backups.where('kind').equals('automatic').last()
    if (latest && now - latest.createdAt < AUTO_BACKUP_INTERVAL) return
    await saveSnapshot('automatic', now)
  })
}

/** 与覆盖或恢复事件一起提交。 */
export function saveRecoveryPoint(): Promise<void> {
  return saveSnapshot('recovery', Date.now())
}

export async function listBackups() {
  const snapshots = await db.backups.orderBy('createdAt').reverse().toArray()
  return snapshots.map(({ id, kind, createdAt, events, annotations, notebooks }) => ({
    allBooks: !!notebooks, id: id!, kind, createdAt, count: events.length, annotationCount: annotations?.length,
  }))
}

export async function getBackup(id: number): Promise<BackupSnapshot> {
  const snapshot = await db.backups.get(id)
  if (!snapshot) throw new Error('这份本地备份已不存在，请刷新后重试')
  return snapshot
}

/** A target limits every delete and write to one notebook. */
export async function restoreRecords(events: HistoricalEvent[], annotations: MapAnnotation[] | undefined, notebooks: Notebook[] | undefined, target?: string) {
  return db.transaction('rw', db.events, db.annotations, db.notebooks, db.backups, async () => {
    if (target && !await db.notebooks.get(target)) throw new Error('请选择目标记事本')
    await saveRecoveryPoint()
    if (target) {
      await db.events.where('notebookId').equals(target).delete()
      if (annotations) await db.annotations.where('notebookId').equals(target).delete()
    } else {
      if (!notebooks?.length) throw new Error('缺少记事本目录')
      await db.events.clear()
      await db.annotations.clear()
      await db.notebooks.clear()
      const directory = normalizeNotebooks(notebooks)
      const ids = new Set(directory.map(book => book.id))
      if ([...events, ...annotations ?? []].some(row => !row.notebookId || !ids.has(row.notebookId))) throw new Error('备份资料缺少有效的所属记事本')
      await db.notebooks.bulkAdd(directory)
    }
    // bulkAdd rejects collisions with another book, rolling back the entire operation.
    await db.events.bulkAdd(events.map(row => ({ ...row, notebookId: target ?? row.notebookId })))
    if (annotations) await db.annotations.bulkAdd(annotations.map(row => ({ ...row, notebookId: target ?? row.notebookId })))
    return events.length
  })
}

export async function restoreLocalBackup(id: number, target?: string) {
  const snapshot = await getBackup(id)
  if (!snapshot.notebooks && !target) throw new Error('恢复旧快照前请选择目标记事本')
  return restoreRecords(snapshot.events, snapshot.annotations, snapshot.notebooks, snapshot.notebooks ? undefined : target)
}
