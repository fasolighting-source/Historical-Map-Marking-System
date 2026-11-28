import Dexie, { type Table } from 'dexie'
import type { HistoricalEvent, MapAnnotation } from '../models/types'
import { seedEvents } from './seed'

export interface BackupSnapshot {
  id?: number
  kind: 'automatic' | 'recovery'
  createdAt: number
  events: HistoricalEvent[]
  annotations?: MapAnnotation[]
}

/**
 * 本地优先数据存储：IndexedDB（通过 Dexie）。
 * 地图、时间轴、资源管理器读取的是同一份数据。
 */
export class HistoryDatabase extends Dexie {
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
    this.on('populate', (transaction) => transaction.table('events').bulkAdd(seedEvents))
  }
}

export const db = new HistoryDatabase()
