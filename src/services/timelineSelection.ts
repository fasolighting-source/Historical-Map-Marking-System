import type { DayRange } from './timelineScale'

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

/** All three positions use the same inset rail as the calendar ticks. */
export function projectTimelineSelection(view: DayRange, selected: DayRange, index: number) {
  const span = view.max - view.min
  const percent = (day: number) => span > 0 ? clamp((day - view.min) / span * 100, 0, 100) : 50
  return {
    point: percent(index),
    start: span > 0 ? percent(selected.min) : selected.min <= view.min ? 0 : 100,
    end: span > 0 ? percent(selected.max) : selected.max >= view.max ? 100 : 0,
    clippedStart: selected.min < view.min, clippedEnd: selected.max > view.max,
    visible: selected.max >= view.min && selected.min <= view.max,
  }
}

/** Expand only when necessary; later manual zooming remains under user control. */
export function fitTimelinePeriod(view: DayRange, selected: DayRange): DayRange {
  if (selected.min >= view.min && selected.max <= view.max) return view
  const padding = Math.max(1, Math.ceil((selected.max - selected.min) * .1))
  return {
    min: clamp(selected.min - padding, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
    max: clamp(selected.max + padding, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
  }
}

export function railDayAt(fraction: number, view: DayRange): number {
  return clamp(Math.round(view.min + clamp(fraction, 0, 1) * (view.max - view.min)), view.min, view.max)
}
