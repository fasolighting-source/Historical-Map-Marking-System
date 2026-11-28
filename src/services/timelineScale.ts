import { astronomicalYear, calendarDay, dayNumber, historicalYear } from './calendar'
import { formatCurrentTime } from './dateService'

export interface DayRange { min: number; max: number }
export interface TimelineTick { index: number; label: string }

export const ALL_DATES: DayRange = {
  min: dayNumber({ year: -3000, month: 1, day: 1 }),
  max: dayNumber({ year: 2100, month: 12, day: 31 }),
}

export function centeredRange(index: number, span: number, fraction = 0.5): DayRange {
  const min = Math.round(index - span * fraction)
  return { min, max: min + span }
}

export function timelineTicks(range: DayRange, width: number): TimelineTick[] {
  const { min, max } = range
  const first = calendarDay(min)
  const spacing = (max - min) / Math.max(2, Math.floor(width / 94))
  const ticks: TimelineTick[] = []
  if (spacing <= 14) {
    const step = [1, 2, 3, 5, 7, 14].find((n) => n >= spacing)!
    for (let i = Math.ceil(min / step) * step; i <= max; i += step) {
      const date = calendarDay(i)
      ticks.push({ index: i, label: date.month + '月' + date.day + '日' })
    }
  } else if (spacing <= 183) {
    const step = [1, 2, 3, 6].find((n) => n * 30.5 >= spacing)!
    const monthIndex = astronomicalYear(first.year) * 12 + first.month - 1
    for (let i = Math.ceil(monthIndex / step) * step; ; i += step) {
      const y = Math.floor(i / 12)
      const date = { year: historicalYear(y), month: i - y * 12 + 1, day: 1 }
      const index = dayNumber(date)
      if (index > max) break
      if (index >= min) ticks.push({ index, label: date.month === 1 ? formatCurrentTime({ year: date.year }) + '1月' : date.month + '月' })
    }
  } else {
    const years = Math.max(1, spacing / 365.2425)
    const magnitude = 10 ** Math.floor(Math.log10(years))
    const step = magnitude * ([1, 2, 5, 10].find((n) => n * magnitude >= years) ?? 10)
    const last = calendarDay(max).year
    for (let y = Math.ceil(first.year / step) * step; y <= last; y += step) {
      if (y === 0) continue
      const index = dayNumber({ year: y, month: 1, day: 1 })
      if (index >= min) ticks.push({ index, label: formatCurrentTime({ year: y }) })
    }
  }
  if (!ticks.length) ticks.push({ index: min, label: formatCurrentTime(first) })
  return ticks
}
