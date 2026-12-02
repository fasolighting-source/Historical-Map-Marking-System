import { db } from './database'
import type { CalendarDay, Notebook } from '../models/types'
import { dateInputText, dayNumber, parseCalendarInput } from '../services/calendar'
import { dateWindow } from '../services/dateService'

export interface AppSettings {
  startupDate: CalendarDay
  timeMode: 'point' | 'period'
  periodYears: number
  startupNotebook: string
  sidebar: 'expanded' | 'compact'
}

export const DEFAULT_SETTINGS: AppSettings = {
  startupDate: { year: 1789, month: 1, day: 1 },
  timeMode: 'point', periodYears: 20, startupNotebook: 'last', sidebar: 'expanded',
}

export function validateSettings(value: AppSettings): AppSettings {
  const date = value.startupDate
  const parsed = date && parseCalendarInput(dateInputText(date))
  if (!parsed || parsed.year !== date.year || parsed.month !== date.month || parsed.day !== date.day) {
    throw new Error('请填写有效的启动日期，例如 1911-10-10 或 -44-03-15')
  }
  if (value.timeMode !== 'point' && value.timeMode !== 'period') throw new Error('请选择启动显示方式')
  if (!Number.isSafeInteger(value.periodYears) || value.periodYears < 1) throw new Error('前后年数须为有效的正整数')
  const range = dateWindow(parsed, value.periodYears)
  if (!Number.isSafeInteger(dayNumber(range.start)) || !Number.isSafeInteger(dayNumber(range.end))) throw new Error('前后年数超出可计算范围')
  if (typeof value.startupNotebook !== 'string' || !value.startupNotebook.trim()) throw new Error('请选择启动记事本')
  if (!['expanded', 'compact'].includes(value.sidebar)) throw new Error('请选择侧栏初始状态')
  return { startupDate: parsed, timeMode: value.timeMode, periodYears: value.periodYears,
    startupNotebook: value.startupNotebook, sidebar: value.sidebar }
}

export function normalizeSettings(raw: unknown): AppSettings {
  const value = raw && typeof raw === 'object' ? raw as Partial<AppSettings> : {}
  const result: AppSettings = { ...DEFAULT_SETTINGS, startupDate: { ...DEFAULT_SETTINGS.startupDate } }
  for (const key of ['startupDate', 'timeMode', 'periodYears', 'startupNotebook', 'sidebar'] as const) {
    if (value[key] === undefined) continue
    try { Object.assign(result, validateSettings({ ...result, [key]: value[key] })) } catch { /* Invalid stored preferences fall back individually. */ }
  }
  return result
}

export async function loadSettings(): Promise<AppSettings> {
  const stored = await db.settings.get('application')
  return normalizeSettings(stored?.value)
}

export async function saveSettings(settings: AppSettings): Promise<AppSettings> {
  const value = validateSettings(settings)
  await db.settings.put({ key: 'application', value })
  return value
}

export function resolveStartupNotebook(settings: AppSettings, books: Notebook[], lastChosen?: string | null): string {
  const id = settings.startupNotebook === 'last' ? lastChosen ?? 'default'
    : settings.startupNotebook === 'all' ? '' : settings.startupNotebook.startsWith('book:') ? settings.startupNotebook.slice(5) : settings.startupNotebook
  return books.some(book => book.id === id) ? id : ''
}
