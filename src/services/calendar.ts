import type { CalendarDay } from '../models/types'

// 以天文纪年计算公历的 400 年周期，界面和存储使用没有 0 年的历史纪年。
export const astronomicalYear = (year: number) => year < 0 ? year + 1 : year
export const historicalYear = (year: number) => year <= 0 ? year - 1 : year

export function daysInMonth(year: number, month: number) {
  const y = astronomicalYear(year)
  if (month === 2) return y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}

export function shiftYears(date: CalendarDay, years: number): CalendarDay {
  const year = historicalYear(astronomicalYear(date.year) + years)
  return { year, month: date.month, day: Math.min(date.day, daysInMonth(year, date.month)) }
}

// 三月作为计算年的首月，使闰日总是位于计算年的末尾。
export function dayNumber({ year, month, day }: CalendarDay): number {
  const y = astronomicalYear(year) - (month <= 2 ? 1 : 0)
  const era = Math.floor(y / 400)
  const yearInEra = y - era * 400
  const dayInYear = Math.floor((153 * (month > 2 ? month - 3 : month + 9) + 2) / 5) + day - 1
  return era * 146097 + yearInEra * 365 + Math.floor(yearInEra / 4) - Math.floor(yearInEra / 100) + dayInYear
}

export function calendarDay(index: number): CalendarDay {
  const era = Math.floor(index / 146097)
  const dayInEra = index - era * 146097
  const y = Math.floor((dayInEra - Math.floor(dayInEra / 1460) + Math.floor(dayInEra / 36524) - Math.floor(dayInEra / 146096)) / 365)
  const dayInYear = dayInEra - (365 * y + Math.floor(y / 4) - Math.floor(y / 100))
  const m = Math.floor((5 * dayInYear + 2) / 153)
  const month = m < 10 ? m + 3 : m - 9
  return {
    year: historicalYear(era * 400 + y + (month <= 2 ? 1 : 0)),
    month,
    day: dayInYear - Math.floor((153 * m + 2) / 5) + 1,
  }
}

export function dateInputText(date: CalendarDay): string {
  return [date.year, String(date.month).padStart(2, '0'), String(date.day).padStart(2, '0')].join('-')
}

export function parseCalendarInput(text: string, end = false): CalendarDay | undefined {
  const parts = /^(-?\d+)(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec(text.trim())
  if (!parts) return
  const year = Number(parts[1])
  const month = parts[2] ? Number(parts[2]) : end ? 12 : 1
  if (!Number.isSafeInteger(year) || !year || month < 1 || month > 12) return
  const lastDay = daysInMonth(year, month)
  const day = parts[3] ? Number(parts[3]) : end ? lastDay : 1
  const result = { year, month, day }
  if (day >= 1 && day <= lastDay && Number.isSafeInteger(dayNumber(result))) return result
}
