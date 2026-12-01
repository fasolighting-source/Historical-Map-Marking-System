import type { CalendarDay, CalendarRange, HistoricalDate, CurrentTime } from '../models/types'
import { astronomicalYear, dayNumber, daysInMonth, historicalYear, shiftYears } from './calendar'

export function boundaryDay(date: HistoricalDate, end = false): CalendarDay {
  const { precision } = date
  let year = date.year
  if (precision === 'century') {
    const first = year < 0 ? -Math.ceil(-year / 100) * 100 : Math.floor((year - 1) / 100) * 100 + 1
    year = historicalYear(astronomicalYear(first) + (end ? 99 : 0))
  } else if (precision === 'decade' && end) {
    year = historicalYear(astronomicalYear(year) + 9)
  }
  const month = (precision === 'month' || precision === 'day') && date.month ? date.month : end ? 12 : 1
  const day = precision === 'day' && date.day ? date.day : end ? daysInMonth(year, month) : 1
  return { year, month, day }
}

export function toSortValue(date: HistoricalDate): number {
  return dayNumber(boundaryDay(date))
}

export function isValidHistoricalDate(date: HistoricalDate): boolean {
  if (!Number.isSafeInteger(date.year) || !date.year || !Number.isSafeInteger(toSortValue(date))) return false
  if (date.precision !== 'month' && date.precision !== 'day') return true
  const { month, day } = date
  if (!month || !Number.isInteger(month) || month < 1 || month > 12) return false
  return date.precision === 'month' || (day !== undefined && Number.isInteger(day) && day >= 1 && day <= daysInMonth(date.year, month))
}

export function isDateRangeOrdered(start: HistoricalDate, end: HistoricalDate): boolean {
  return toSortValue(start) <= dayNumber(boundaryDay(end, true))
}

export function isActiveAt(start: HistoricalDate, end: HistoricalDate, current: CurrentTime): boolean {
  const view = { ...current, precision: current.day != null ? 'day' : current.month != null ? 'month' : 'year' } as HistoricalDate
  return isActiveDuring(start, end, { start: boundaryDay(view), end: boundaryDay(view, true) })
}

export function dateWindow(center: CalendarDay, years = 0): CalendarRange {
  return { start: shiftYears(center, -years), end: shiftYears(center, years) }
}

export function isActiveDuring(start: HistoricalDate, end: HistoricalDate, period: CalendarRange): boolean {
  const first = toSortValue(start)
  const last = dayNumber(boundaryDay(end, true))
  const from = dayNumber(period.start)
  const to = dayNumber(period.end)
  return first <= last && from <= to && first <= to && last >= from
}

/** 公元前后缀 */
function bc(year: number): { y: number; suffix: string } {
  if (year < 0) return { y: -year, suffix: '公元前' }
  return { y: year, suffix: '' }
}

/** 格式化单个历史日期为可读文本 */
export function formatDate(d: HistoricalDate): string {
  const p = d.precision

  if (p === 'century') {
    // year 存世纪起始年（正数如 1701 = 18世纪；负数如 -100 = 公元前1世纪）
    if (d.year > 0) {
      const century = Math.floor((d.year - 1) / 100) + 1
      return `${century}世纪`
    }
    const century = Math.floor((-d.year - 1) / 100) + 1
    return `公元前${century}世纪`
  }

  if (p === 'decade') {
    if (d.year > 0) return `${d.year}年代`
    return `公元前${-d.year}年代`
  }

  const { y, suffix } = bc(d.year)
  const prefix = p === 'approximate' ? '约' : ''
  const yText = `${prefix}${y}年`

  if (p === 'month' && d.month != null) {
    return `${suffix}${prefix}${y}年${d.month}月`
  }
  if (p === 'day' && d.month != null && d.day != null) {
    return `${suffix}${prefix}${y}年${d.month}月${d.day}日`
  }
  return `${suffix}${yText}`
}

/** 格式化时间范围，如 1789–1799 */
export function formatDateRange(start: HistoricalDate, end: HistoricalDate): string {
  const s = formatDate(start)
  const e = formatDate(end)
  if (s === e) return s
  return `${s} – ${e}`
}

export function formatCurrentTime(time: CurrentTime): string {
  return formatDate({ ...time, precision: time.day != null ? 'day' : time.month != null ? 'month' : 'year' })
}
