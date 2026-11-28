import type { DatePrecision, HistoricalDate, HistoricalEvent, MapAnnotation } from './types'
import { isDateRangeOrdered, isValidHistoricalDate } from '../services/dateService'
import { isMapDrawing } from './drawings'

const DATE_PRECISIONS: ReadonlySet<string> = new Set<DatePrecision>([
  'year', 'month', 'day', 'decade', 'century', 'approximate',
])

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string'
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isOptionalInteger(value: unknown, max: number): boolean {
  return value === undefined || (
    typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max
  )
}

function isHistoricalDate(value: unknown): value is HistoricalDate {
  return isRecord(value) && Number.isSafeInteger(value.year)
    && typeof value.precision === 'string' && DATE_PRECISIONS.has(value.precision)
    && isOptionalInteger(value.month, 12) && isOptionalInteger(value.day, 31)
}

function isLocation(value: unknown): boolean {
  return isRecord(value) && typeof value.name === 'string'
    && isFiniteNumber(value.latitude) && isFiniteNumber(value.longitude)
}

function isSource(value: unknown): boolean {
  return isRecord(value) && typeof value.title === 'string'
    && ['author', 'chapter', 'page', 'url', 'note'].every((key) => isOptionalString(value[key]))
}

export function validateEvent(value: unknown): value is HistoricalEvent {
  return isRecord(value)
    && typeof value.id === 'string' && value.id.trim().length > 0
    && typeof value.title === 'string' && value.title.trim().length > 0
    && isHistoricalDate(value.startDate) && isHistoricalDate(value.endDate)
    && isValidHistoricalDate(value.startDate) && isValidHistoricalDate(value.endDate)
    && isDateRangeOrdered(value.startDate, value.endDate)
    && Array.isArray(value.locations) && value.locations.every(isLocation)
    && (value.drawings === undefined || (Array.isArray(value.drawings) && value.drawings.every(isMapDrawing)))
    && isStringArray(value.tags)
    && (value.aliases === undefined || isStringArray(value.aliases))
    && (value.sources === undefined || (Array.isArray(value.sources) && value.sources.every(isSource)))
    && ['category', 'summary', 'description', 'notes'].every((key) => isOptionalString(value[key]))
    && isFiniteNumber(value.createdAt) && isFiniteNumber(value.updatedAt)
}

export function validateAnnotation(value: unknown): value is MapAnnotation {
  return isRecord(value)
    && typeof value.id === 'string' && value.id.trim().length > 0
    && typeof value.title === 'string' && value.title.trim().length > 0 && typeof value.notes === 'string'
    && isMapDrawing(value.drawing)
    && isHistoricalDate(value.startDate) && isHistoricalDate(value.endDate)
    && isValidHistoricalDate(value.startDate) && isValidHistoricalDate(value.endDate)
    && isDateRangeOrdered(value.startDate, value.endDate)
    && isFiniteNumber(value.createdAt) && isFiniteNumber(value.updatedAt)
}

/** 旧版导入可能漏存标签。读取时补空数组，原始记录仍可原样导出。 */
export function readStoredEvent(value: unknown): HistoricalEvent | undefined {
  const event = isRecord(value) && value.tags === undefined ? { ...value, tags: [] } : value
  return validateEvent(event) ? event : undefined
}
