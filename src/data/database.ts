import Dexie, { type Table } from 'dexie'
import type { HistoricalEvent, MapAnnotation, Notebook } from '../models/types'
import { seedEvents } from './seed'

export const DEFAULT_BOOK = { id: "default", name: "默认记事本", sortOrder: 0 }
export interface SettingRecord { key: string; value: unknown }

export interface BackupSnapshot {
  id?: number
  kind: 'automatic' | 'recovery'
  createdAt: number
  notebooks?: Notebook[]
  events: HistoricalEvent[]
  annotations?: MapAnnotation[]
}

/**
 * 本地优先数据存储：IndexedDB（通过 Dexie）。
 * 地图、时间轴、资源管理器读取的是同一份数据。
 */
export class HistoryDatabase extends Dexie {
  notebooks!: Table<Notebook, string>
  events!: Table<HistoricalEvent, string>
  annotations!: Table<MapAnnotation, string>
  backups!: Table<BackupSnapshot, number>
  settings!: Table<SettingRecord, string>

  constructor() {
    super('historical-map-db')
    this.version(1).stores({
      events: 'id, title, category, updatedAt, *tags',
    })
    this.version(2).stores({ backups: '++id, kind, createdAt' })
    this.version(3).stores({ annotations: 'id, updatedAt' })
    this.version(4).stores({
      notebooks: 'id, &name',
      events: 'id, notebookId, title, category, updatedAt, *tags',
      annotations: 'id, notebookId, updatedAt',
    }).upgrade(async tx => {
      const events = await tx.table('events').toArray()
      const annotations = await tx.table('annotations').toArray()
      await tx.table('backups').add({ kind: 'recovery', createdAt: Date.now(), events, annotations })
      await tx.table('notebooks').add({ id: DEFAULT_BOOK.id, name: DEFAULT_BOOK.name })
      for (const table of ['events', 'annotations']) {
        await tx.table(table).toCollection().modify({ notebookId: DEFAULT_BOOK.id })
      }
    })
    this.version(5).stores({ notebooks: 'id, &name, parentId, sortOrder', settings: 'key' }).upgrade(async tx => {
      const [notebooks, events, annotations] = await Promise.all([
        tx.table('notebooks').toArray(), tx.table('events').toArray(), tx.table('annotations').toArray(),
      ])
      await tx.table('backups').add({ kind: 'recovery', createdAt: Date.now(), notebooks, events, annotations })
      await tx.table('notebooks').bulkPut(notebooks.map((book, index) => ({ ...book, sortOrder: index })))
    })
    this.on('populate', async tx => {
      await tx.table('notebooks').add(DEFAULT_BOOK)
      await tx.table('events').bulkAdd(seedEvents.map(event => ({ ...event, notebookId: DEFAULT_BOOK.id })))
    })
  }
}

export const db = new HistoryDatabase()
