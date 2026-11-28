import { db, type BackupSnapshot } from './database'
import type { HistoricalEvent, MapAnnotation } from '../models/types'

export const AUTO_BACKUP_INTERVAL = 24 * 60 * 60 * 1000
export const AUTO_BACKUP_LIMIT = 7
const RECOVERY_BACKUP_LIMIT = 5

async function saveSnapshot(kind: BackupSnapshot['kind'], createdAt: number): Promise<void> {
  const [events, annotations] = await Promise.all([db.events.toArray(), db.annotations.toArray()])
  await db.backups.add({ kind, createdAt, events, annotations })
  const ids = await db.backups.where('kind').equals(kind).primaryKeys()
  const limit = kind === 'automatic' ? AUTO_BACKUP_LIMIT : RECOVERY_BACKUP_LIMIT
  const expired = ids.slice(0, -limit)
  if (expired.length > 0) await db.backups.bulkDelete(expired)
}

export async function automaticBackup(now = Date.now()): Promise<void> {
  await db.transaction('rw', db.events, db.annotations, db.backups, async () => {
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
  return snapshots.map(({ id, kind, createdAt, events, annotations }) => ({
    id: id!, kind, createdAt, count: events.length, annotationCount: annotations?.length,
  }))
}

export async function getBackup(id: number): Promise<BackupSnapshot> {
  const snapshot = await db.backups.get(id)
  if (!snapshot) throw new Error('这份本地备份已不存在，请刷新后重试')
  return snapshot
}

async function restoreRecords(events: HistoricalEvent[], annotations?: MapAnnotation[]): Promise<number> {
  await saveRecoveryPoint()
  await db.events.clear()
  if (events.length > 0) await db.events.bulkAdd(events)
  if (annotations !== undefined) {
    await db.annotations.clear()
    if (annotations.length) await db.annotations.bulkAdd(annotations)
  }
  return events.length
}

export function restoreBackupFile(events: HistoricalEvent[], annotations?: MapAnnotation[]): Promise<number> {
  return db.transaction('rw', db.events, db.annotations, db.backups, () => restoreRecords(events, annotations))
}

export function restoreLocalBackup(id: number): Promise<number> {
  return db.transaction('rw', db.events, db.annotations, db.backups, async () => {
    const snapshot = await getBackup(id)
    return restoreRecords(snapshot.events, snapshot.annotations)
  })
}
