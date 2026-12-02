import { inCoordinateRange } from '../services/locationService'
import { db } from './database'
import { restoreRecords, saveRecoveryPoint } from './backupService'
import type { HistoricalEvent, MapAnnotation, Notebook } from '../models/types'
import { isRecord, readStoredEvent, validateAnnotation, validateEvent } from '../models/eventValidation'
import type { Table } from 'dexie'
import { normalizeNotebooks, notebookScope } from '../services/notebookTree'

export { validateEvent } from '../models/eventValidation'

const APP_KEY = 'historical-map'
export type BackupScope = 'all' | 'single' | 'subtree'
export function serializeBackup(events: HistoricalEvent[], exportedAt = new Date().toISOString(), annotations?: MapAnnotation[], notebooks?: Notebook[], scope: BackupScope = 'all', rootId?: string): string {
  return JSON.stringify({
    app: APP_KEY,
    version: notebooks ? 4 : annotations === undefined ? 1 : 2,
    ...(notebooks && { notebooks: normalizeNotebooks(notebooks), scope, ...(scope === 'subtree' && { rootId }) }),
    exportedAt,
    events: events.map((event) => readStoredEvent(event) ?? event),
    annotations: notebooks ? annotations ?? [] : annotations,
  }, null, 2)
}

export async function exportAll(target?: string, mode: 'single' | 'subtree' = 'subtree'): Promise<string> {
  return db.transaction('r', db.events, db.annotations, db.notebooks, async () => {
    const directory = normalizeNotebooks(await db.notebooks.toArray())
    if (target && !directory.some(book => book.id === target)) throw new Error('所选记事本已不存在')
    const scope = target ? mode === 'single' ? new Set([target]) : notebookScope(directory, target) : new Set(directory.map(b => b.id))
    const [events, annotations] = await Promise.all([
      target ? db.events.where('notebookId').anyOf([...scope]).toArray() : db.events.toArray(),
      target ? db.annotations.where('notebookId').anyOf([...scope]).toArray() : db.annotations.toArray(),
    ])
    const notebooks = directory.filter(book => scope.has(book.id)).map(book => {
      const { parentId, ...rest } = book
      return parentId && scope.has(parentId) ? book : rest
    })
    return serializeBackup(events, undefined, annotations, notebooks, target ? mode : 'all', target)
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
  locationWarnings?: string[]
  notebooks?: Notebook[]
  scope?: BackupScope
  rootId?: string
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
    || (backup.version !== undefined && ![1,2,3,4].some(version => version === backup.version))
  )) {
    throw new Error('备份的应用标识或版本不受支持')
  }

  let notebooks: Notebook[] | undefined
  if (backup?.version === 3 || backup?.version === 4) {
    if (backup.app !== APP_KEY || !Array.isArray(backup.notebooks) || !backup.notebooks.length
      || !(backup.version === 4 ? ['single','all','subtree'] : ['single','all']).includes(String(backup.scope)) || (backup.scope === 'single' && backup.notebooks.length !== 1)
      || !Array.isArray(backup.annotations)) throw new Error('备份版本不受支持或记事本目录不完整')
    notebooks = normalizeNotebooks(backup.notebooks.map((book: unknown) => backup.version === 3 && isRecord(book) ? { id: book.id, name: book.name } : book))
    const ids = new Set(notebooks.map(book => book.id))
    if (backup.scope === 'subtree' && (typeof backup.rootId !== 'string' || !ids.has(backup.rootId)
      || notebooks.filter(book => !book.parentId).length !== 1 || notebooks.find(book => book.id === backup.rootId)?.parentId
      || notebookScope(notebooks, backup.rootId).size !== notebooks.length)) throw new Error('子树备份的根记事本或目录不完整')
    if ([...rawEvents, ...backup.annotations].some(row => !isRecord(row) || typeof row.notebookId !== 'string' || !ids.has(row.notebookId))) throw new Error('有记录缺少有效的所属记事本')
  }
  if ((backup?.version === 2 || backup?.annotations !== undefined) && !Array.isArray(backup?.annotations)) {
    throw new Error('数据格式不正确：缺少有效的 annotations 标记数组')
  }
  const isBackup = backup?.app === APP_KEY && [1,2,3,4].some(version => version === backup.version)
  const locationWarnings: string[] = []
  const candidates = rawEvents.map((row: unknown, index: number) => {
    const title = isRecord(row) && typeof row.title === 'string' ? row.title : `第 ${index + 1} 条`
    if (isBackup) {
      const legacy = readStoredEvent(row)
      if (legacy?.pendingLocations?.length) locationWarnings.push(`「${title}」含越界旧坐标，原值保留在待补录地点中。`)
      else if (legacy && !legacy.locations.length) locationWarnings.push(`「${title}」尚无地点，可以恢复后补录。`)
      return legacy
    }
    if (isRecord(row) && (!Array.isArray(row.locations) || !row.locations.length
      || row.locations.some((p) => !isRecord(p) || typeof p.name !== 'string' || !p.name.trim()
        || typeof p.latitude !== 'number' || typeof p.longitude !== 'number' || !inCoordinateRange(p.latitude, p.longitude)))) {
      locationWarnings.push(`「${title}」需填写地点名称和有效坐标（纬度 −90～90，经度 −180～180）。`)
      return undefined
    }
    return row
  })
  const events = collectRecords(candidates, validateEvent)
  const marks = Array.isArray(backup?.annotations) ? collectRecords(backup.annotations, validateAnnotation) : undefined
  return {
    events: events.rows,
    ...(marks && { annotations: marks.rows }),
    invalid: events.invalid + (marks?.invalid ?? 0),
    duplicates: events.duplicates + (marks?.duplicates ?? 0),
    ...(locationWarnings.length && { locationWarnings }),
    ...(notebooks && { notebooks, scope: backup!.scope as BackupScope, ...(backup!.scope === 'subtree' && { rootId: backup!.rootId as string }) }),
    isBackup,
  }
}

export interface ImportConflict {
  kind: '事件' | '独立标记'
  id: string
  incomingTitle: string
  foreign: boolean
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
        foreign: local.notebookId !== event.notebookId,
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
  await mergedDirectory(file)
  return (await matchFile(file)).conflicts
}

/** Existing notebook IDs retain their local name and parent. New directories must be unambiguous. */
async function mergedDirectory(file: ParsedEventFile) {
  const local = await db.notebooks.toArray(), byId = new Map(local.map(book => [book.id, book]))
  return normalizeNotebooks([...local, ...(file.notebooks ?? []).filter(book => !byId.has(book.id))])
}

export async function prepareSubtreeImport(file: ParsedEventFile, parent?: string): Promise<ParsedEventFile> {
  if (file.scope !== 'subtree' || !file.rootId || !file.notebooks) throw new Error('需要有效的子树资料文件')
  const local = await db.notebooks.toArray(), byId = new Map(local.map(book => [book.id, book]))
  if (parent && !byId.has(parent)) throw new Error('请选择有效的挂接记事本')
  const notebooks = file.notebooks.map(book => byId.get(book.id) ?? (book.id === file.rootId ? { ...book, parentId: parent } : book))
  const prepared = { ...file, notebooks }
  await mergedDirectory(prepared)
  return prepared
}

/** 默认保留已有 ID。替换必须提供用户预览过的冲突列表。 */
export async function mergeImport(file: ParsedEventFile, reviewedConflicts?: ImportConflict[]) {
  return db.transaction('rw', db.events, db.annotations, db.backups, db.notebooks, async () => {
    const directory = await mergedDirectory(file)
    for (const book of file.notebooks ?? []) {
      if (!await db.notebooks.get(book.id)) await db.notebooks.add(book)
    }
    for (const id of new Set([...file.events,...file.annotations ?? []].map(row => row.notebookId))) {
      if (!id || !directory.some(book => book.id === id)) throw new Error('请选择有效的目标记事本')
    }
    const { events, annotations, conflicts } = await matchFile(file)
    if (reviewedConflicts && JSON.stringify(reviewedConflicts) !== JSON.stringify(conflicts)) {
      throw new Error('本地记录已有变动，请重新检查冲突后再导入')
    }

    if (reviewedConflicts && conflicts.some(item => item.foreign)) throw new Error("与其他记事本的记录 ID 冲突，不能覆盖。可选择保留本地记录。")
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

export async function restoreImport(file: ParsedEventFile, target?: string): Promise<number> {
  if (file.scope === 'subtree') throw new Error('子树资料请使用合并导入；完整恢复请使用 ZIP 备份')
  if (!file.isBackup) throw new Error('完整恢复需要本系统导出的 JSON 备份')
  if (file.invalid > 0 || file.duplicates > 0) {
    throw new Error('备份含无效或重复记录，请修正文件后再执行完整恢复')
  }
  if (file.scope !== "all" && !target) throw new Error("请选择要恢复的记事本")
  return restoreRecords(file.events, file.annotations, file.notebooks, file.scope === "all" ? undefined : target)
}
