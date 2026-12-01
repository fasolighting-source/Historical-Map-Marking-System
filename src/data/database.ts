import Dexie, { type Table } from 'dexie'
import type { HistoricalEvent, MapAnnotation, Notebook } from '../models/types'
import { seedEvents } from './seed'

export const DEFAULT_BOOK = { id: "default", name: "默认记事本" }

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
      await tx.table('notebooks').add(DEFAULT_BOOK)
      for (const table of ['events', 'annotations']) {
        await tx.table(table).toCollection().modify({ notebookId: DEFAULT_BOOK.id })
      }
    })
    this.on('populate', async tx => {
      await tx.table('notebooks').add(DEFAULT_BOOK)
      await tx.table('events').bulkAdd(seedEvents.map(event => ({ ...event, notebookId: DEFAULT_BOOK.id })))
    })
  }
}

export const db = new HistoryDatabase()
