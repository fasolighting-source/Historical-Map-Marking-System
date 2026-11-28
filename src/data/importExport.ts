import { db } from './database'
import { restoreBackupFile, saveRecoveryPoint } from './backupService'
import type { HistoricalEvent, MapAnnotation } from '../models/types'
import { isRecord, validateAnnotation, validateEvent } from '../models/eventValidation'
import type { Table } from 'dexie'

export { validateEvent } from '../models/eventValidation'

const APP_KEY = 'historical-map'
export function serializeBackup(events: HistoricalEvent[], exportedAt = new Date().toISOString(), annotations?: MapAnnotation[]): string {
  return JSON.stringify({
    app: APP_KEY,
    version: annotations === undefined ? 1 : 2,
    exportedAt,
    events,
    annotations,
  }, null, 2)
}

export async function exportAll(): Promise<string> {
  return db.transaction('r', db.events, db.annotations, async () => {
    const [events, annotations] = await Promise.all([db.events.toArray(), db.annotations.toArray()])
    return serializeBackup(events, undefined, annotations)
  })
}

/** 触发浏览器下载 */
export function downloadJSON(json: string, filename: string): void {
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

export interface ParsedEventFile {
  events: HistoricalEvent[]
  annotations?: MapAnnotation[]
  invalid: number
  duplicates: number
  isBackup: boolean
}

function collectRecords<T extends { id: string }>(rows: unknown[], validate: (row: unknown) => row is T) {
  const unique = new Map<string, T>()
  let invalid = 0
  let duplicates = 0
  for (const row of rows) {
    if (!validate(row)) invalid++
    else if (unique.has(row.id)) duplicates++
    else unique.set(row.id, row)
  }
  return { rows: [...unique.values()], invalid, duplicates }
}

export function parseEventFile(text: string): ParsedEventFile {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('无法解析 JSON 文件')
  }

  const backup = isRecord(data) ? data : undefined
  const rawEvents = Array.isArray(data) ? data : backup?.events
  if (!Array.isArray(rawEvents)) {
    throw new Error('数据格式不正确：缺少 events 数组')
  }
  if (backup && (
    (backup.app !== undefined && backup.app !== APP_KEY)
    || (backup.version !== undefined && backup.version !== 1 && backup.version !== 2)
  )) {
    throw new Error('备份的应用标识或版本不受支持')
  }

  if ((backup?.version === 2 || backup?.annotations !== undefined) && !Array.isArray(backup?.annotations)) {
    throw new Error('数据格式不正确：缺少有效的 annotations 标记数组')
  }
  const events = collectRecords(rawEvents, validateEvent)
  const marks = Array.isArray(backup?.annotations) ? collectRecords(backup.annotations, validateAnnotation) : undefined
  return {
    events: events.rows,
    ...(marks && { annotations: marks.rows }),
    invalid: events.invalid + (marks?.invalid ?? 0),
    duplicates: events.duplicates + (marks?.duplicates ?? 0),
    isBackup: backup?.app === APP_KEY && (backup.version === 1 || backup.version === 2),
  }
}

export interface ImportConflict {
  kind: '事件' | '独立标记'
  id: string
  incomingTitle: string
  localTitle: string
  localUpdatedAt: number | null
}

async function matchExistingRecords<T extends HistoricalEvent | MapAnnotation>(table: Table<T, string>, entries: T[], kind: ImportConflict['kind']) {
  const records = await table.bulkGet(entries.map((entry) => entry.id))
  const additions: T[] = []
  const conflicts: ImportConflict[] = []
  const replacements: T[] = []
  for (const [index, event] of entries.entries()) {
    const local = records[index]
    if (local === undefined) {
      additions.push(event)
    } else {
      conflicts.push({
        kind,
        id: event.id,
        incomingTitle: event.title,
        localTitle: typeof local.title === 'string' ? local.title : event.id,
        localUpdatedAt: Number.isFinite(local.updatedAt) ? local.updatedAt : null,
      })
      replacements.push(event)
    }
  }
  return { additions, conflicts, replacements }
}

async function matchFile(file: ParsedEventFile) {
  const [events, annotations] = await Promise.all([
    matchExistingRecords(db.events, file.events, '事件'),
    matchExistingRecords(db.annotations, file.annotations ?? [], '独立标记'),
  ])
  return { events, annotations, conflicts: [...events.conflicts, ...annotations.conflicts] }
}

export async function inspectImport(file: ParsedEventFile): Promise<ImportConflict[]> {
  return (await matchFile(file)).conflicts
}

/** 默认保留已有 ID。替换必须提供用户预览过的冲突列表。 */
export async function mergeImport(file: ParsedEventFile, reviewedConflicts?: ImportConflict[]) {
  return db.transaction('rw', db.events, db.annotations, db.backups, async () => {
    const { events, annotations, conflicts } = await matchFile(file)
    if (reviewedConflicts && JSON.stringify(reviewedConflicts) !== JSON.stringify(conflicts)) {
      throw new Error('本地记录已有变动，请重新检查冲突后再导入')
    }

    const replaced = reviewedConflicts ? conflicts.length : 0
    if (replaced > 0) {
      await saveRecoveryPoint()
      await db.events.bulkPut(events.replacements)
      await db.annotations.bulkPut(annotations.replacements)
    }
    await db.events.bulkAdd(events.additions)
    await db.annotations.bulkAdd(annotations.additions)
    const duplicates = file.duplicates + conflicts.length - replaced
    return {
      imported: events.additions.length + annotations.additions.length,
      replaced,
      duplicates,
      invalid: file.invalid,
      skipped: duplicates + file.invalid,
    }
  })
}

export async function importJSON(text: string) {
  return mergeImport(parseEventFile(text))
}

export async function restoreImport(file: ParsedEventFile): Promise<number> {
  if (!file.isBackup) throw new Error('完整恢复需要本系统导出的 JSON 备份')
  if (file.invalid > 0 || file.duplicates > 0) {
    throw new Error('备份含无效或重复记录，请修正文件后再执行完整恢复')
  }
  return restoreBackupFile(file.events, file.annotations)
}
