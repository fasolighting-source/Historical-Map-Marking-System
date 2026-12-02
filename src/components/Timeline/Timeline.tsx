import Icon from '../Icon'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CalendarDay, CalendarRange, TimeSelection } from '../../models/types'
import { calendarDay, dateInputText, dayNumber, parseCalendarInput } from '../../services/calendar'
import { dateWindow, formatCurrentTime } from '../../services/dateService'
import { centeredRange, timelineTicks, type DayRange } from '../../services/timelineScale'
import { fitTimelinePeriod, projectTimelineSelection, railDayAt } from '../../services/timelineSelection'
import './LiquidTimeline.css'

interface TimelineProps {
  value: CalendarDay
  extent: DayRange
  onChange: (date: CalendarDay) => void
  selection: TimeSelection
  period: CalendarRange
  onSelectionChange: (selection: TimeSelection) => void
}

export default function Timeline({ value, extent, onChange, selection, period, onSelectionChange }: TimelineProps) {
  const index = dayNumber(value)
  const selectedRange = { min: dayNumber(period.start), max: dayNumber(period.end) }
  const [range, setRange] = useState<DayRange>(() => {
    const year = { min: dayNumber({ year: value.year, month: 1, day: 1 }), max: dayNumber({ year: value.year, month: 12, day: 31 }) }
    return selection.mode === 'period' ? fitTimelinePeriod(year, selectedRange) : year
  })
  const [jump, setJump] = useState('')
  const [rangeOpen, setRangeOpen] = useState(false)
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [error, setError] = useState('')
  const [yearsText, setYearsText] = useState(String(selection.years))
  const track = useRef<HTMLDivElement>(null)
  const slider = useRef<HTMLInputElement>(null)
  const lens = useRef<HTMLDivElement>(null)
  const sliderDrag = useRef<{ id: number; x: number; day: number; range: DayRange; width: number } | null>(null)
  const [sliding, setSliding] = useState(false)
  const [width, setWidth] = useState(700)
  const drag = useRef<{ id: number; x: number; day: number; range: DayRange } | null>(null)
  const dragged = useRef(false)

  useEffect(() => { setYearsText(String(selection.years)) }, [selection.years])

  useEffect(() => {
    if (selection.mode === 'period') setRange(previous => fitTimelinePeriod(previous, selectedRange))
    // Date movement and manual zoom must not repeatedly refit the observation window.
  }, [selection.mode, selection.years])

  useEffect(() => {
    setRange((prev) => index < prev.min || index > prev.max ? centeredRange(index, prev.max - prev.min) : prev)
  }, [index])

  const zoom = useCallback((factor: number) => {
    setRange((prev) => {
      const span = prev.max - prev.min
      const minBound = Math.min(extent.min, prev.min, index)
      const maxBound = Math.max(extent.max, prev.max, index)
      const maxSpan = maxBound - minBound
      const next = Math.max(1, Math.min(maxSpan, Math.round(Math.max(1, span) * factor)))
      if (next === span) return prev
      const anchor = centeredRange(index, next, span > 0 ? Math.max(0, Math.min(1, (index - prev.min) / span)) : 0.5)
      const min = Math.max(minBound, Math.min(maxBound - next, anchor.min))
      return { min, max: min + next }
    })
  }, [index, extent])

  useEffect(() => {
    const el = track.current
    if (!el) return
    const resize = new ResizeObserver(() => setWidth(el.clientWidth))
    resize.observe(el)
    function wheel(event: WheelEvent) {
      event.preventDefault()
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY
      zoom(Math.exp(Math.max(-1, Math.min(1, delta / 400))))
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => { resize.disconnect(); el.removeEventListener('wheel', wheel) }
  }, [zoom])

  function applyRange(next: DayRange) {
    setRange(next)
    onChange(calendarDay(Math.max(next.min, Math.min(next.max, index))))
    setError('')
    setRangeOpen(false)
  }

  function toggleRange() {
    setStart(dateInputText(calendarDay(range.min)))
    setEnd(dateInputText(calendarDay(range.max)))
    setRangeOpen(!rangeOpen)
    setError('')
  }

  const ticks = timelineTicks(range, width)
  const span = range.max - range.min
  const projection = projectTimelineSelection(range, selectedRange, index)
  const periodMode = selection.mode === 'period'
  const selectionText = periodMode ? `中心 ${formatCurrentTime(value)}，${formatCurrentTime(period.start)} 至 ${formatCurrentTime(period.end)}` : formatCurrentTime(value)
  return (
    <section className="timeline timeline-with-glass" aria-label="历史时间轴">
      <div className="timeline-controls">
        <div className="timeline-title"><Icon name="time" /><h2>历史时间轴</h2></div>
        <div className="date-navigation">
          <button className="step" aria-label="前一天" title="前一天" onClick={() => onChange(calendarDay(index - 1))}>‹</button>
          <output className="current-time">{formatCurrentTime(value)}</output>
          <button className="step" aria-label="后一天" title="后一天" onClick={() => onChange(calendarDay(index + 1))}>›</button>
        </div>
        <div className="time-zoom">
          <button className="step" aria-label="缩小时间轴" title="缩小时间轴，查看更多日期" onClick={() => zoom(2)}>−</button>
          <button className="step" aria-label="放大时间轴" title="放大时间轴，查看更细刻度" disabled={span <= 1} onClick={() => zoom(0.5)}>＋</button>
          <button className="step" title="显示全部时间刻度" onClick={() => applyRange(extent)}>全览</button>
          <button className="step" aria-expanded={rangeOpen} onClick={toggleRange}>刻度范围</button>
        </div>
        <form className="jump-form" onSubmit={(event) => {
          event.preventDefault()
          const date = parseCalendarInput(jump)
          if (!date) { setError('请输入有效日期，如 1789-07-14 或 -44-03-15'); return }
          onChange(date)
          setError('')
          setJump('')
        }}>
          <input aria-label="跳转日期" value={jump} onChange={(e) => setJump(e.target.value)} placeholder="年-月-日" title="可只填年份，公元前用负数" />
          <button className="btn btn-ghost btn-sm">跳转</button>
        </form>
      </div>
      <div className="timeline-selection">
        <div className="owner-switch time-mode" role="group" aria-label="事件显示方式">
          <button aria-pressed={selection.mode === 'point'} onClick={() => {
            onSelectionChange({ ...selection, mode: 'point' })
            setError('')
          }}>时间点</button>
          <button aria-pressed={selection.mode === 'period'} onClick={() => {
            onSelectionChange({ ...selection, mode: 'period' })
            setError('')
          }}>时间段</button>
        </div>
        {selection.mode === 'period' && <>
          <form className="period-years" noValidate onSubmit={(event) => {
            event.preventDefault()
            const years = Number(yearsText)
            const next = dateWindow(value, years)
            if (!Number.isSafeInteger(years) || years < 1
              || !Number.isSafeInteger(dayNumber(next.start)) || !Number.isSafeInteger(dayNumber(next.end))) {
              setError('请输入有效的正整数年数')
              return
            }
            onSelectionChange({ mode: 'period', years })
            setYearsText(String(years))
            setError('')
          }}>
            <label>前后各 <input type="number" min="1" step="1" aria-label="前后各多少年"
              value={yearsText} onChange={(event) => setYearsText(event.target.value)} /> 年</label>
            <button className="btn btn-ghost btn-sm" aria-label="应用时间段">应用</button>
          </form>
          <output className="period-summary" aria-label="当前显示时间段"
            title="显示与此时间段重叠的事件和独立标记，包含起止日期">
            {formatCurrentTime(period.start)} – {formatCurrentTime(period.end)}
          </output>
        </>}
      </div>
      {rangeOpen && (
        <form className="timeline-range" onSubmit={(event) => {
          event.preventDefault()
          const a = parseCalendarInput(start)
          const b = parseCalendarInput(end, true)
          if (!a || !b || dayNumber(a) > dayNumber(b)) { setError('请填写有效的起止日期，结束日期须等于或晚于起点'); return }
          applyRange({ min: dayNumber(a), max: dayNumber(b) })
        }}>
          <label>从 <input aria-label="范围起始日期" value={start} onChange={(e) => setStart(e.target.value)} /></label>
          <label>至 <input aria-label="范围结束日期" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
          <button className="btn btn-ghost btn-sm">应用范围</button>
        </form>
      )}
      {error && <p role="alert" className="data-error">{error}</p>}
      <div className="timeline-track" ref={track} title="拖动滑条选择日期，拖动刻度平移，滚轮缩放">
        <div className={'timeline-lens-surface' + (sliding ? ' is-sliding' : '')}
          data-view-min={range.min} data-view-max={range.max} data-dragging={sliding}
          onPointerDown={event => {
            if (event.button !== 0 || !event.isPrimary || !span) return
            event.preventDefault()
            slider.current?.focus({ preventScroll: true })
            const rect = event.currentTarget.getBoundingClientRect()
            if (!rect.width) return
            const grabbedLens = (event.target as Element).closest('.timeline-glass-lens')
            const day = grabbedLens ? index : railDayAt((event.clientX - rect.left) / rect.width, range)
            sliderDrag.current = { id: event.pointerId, x: event.clientX, day, range, width: rect.width }
            event.currentTarget.setPointerCapture(event.pointerId)
            setSliding(true)
            if (!grabbedLens) onChange(calendarDay(day))
          }}
          onPointerMove={event => {
            const glass = lens.current
            if (glass) {
              const rect = glass.getBoundingClientRect()
              glass.style.setProperty('--liquid-focus', `${Math.max(0, Math.min(100, (event.clientX - rect.left) / Math.max(1, rect.width) * 100))}%`)
            }
            const start = sliderDrag.current
            if (!start || start.id !== event.pointerId || !start.width) return
            const next = Math.max(start.range.min, Math.min(start.range.max,
              start.day + Math.round((event.clientX - start.x) / start.width * (start.range.max - start.range.min))))
            onChange(calendarDay(next))
          }}
          onPointerUp={event => {
            if (sliderDrag.current?.id !== event.pointerId) return
            sliderDrag.current = null; setSliding(false)
            if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
          }}
          onPointerCancel={() => { sliderDrag.current = null; setSliding(false) }}
          onLostPointerCapture={() => { sliderDrag.current = null; setSliding(false) }}>
          <div className="timeline-glass-rail" aria-hidden="true" />
          <input ref={slider} className="timeline-date-input" type="range" min={range.min} max={range.max} step={1} value={index} disabled={!span}
          aria-label="时间轴日期" aria-valuetext={selectionText}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
            e.preventDefault()
            onChange(calendarDay(index + (e.key === 'ArrowRight' ? 1 : -1)))
          }}
          onChange={(e) => onChange(calendarDay(e.target.valueAsNumber))} />
          <div ref={lens} className={'timeline-glass-lens ' + (periodMode ? 'timeline-glass-period' : 'timeline-glass-point')}
            aria-hidden="true" data-mode={selection.mode} data-start={selectedRange.min} data-end={selectedRange.max}
            data-clipped-start={periodMode && projection.clippedStart} data-clipped-end={periodMode && projection.clippedEnd}
            style={periodMode ? { left: `${projection.start}%`, width: `${projection.end - projection.start}%`, visibility: projection.visible ? undefined : 'hidden' }
              : { left: `${projection.point}%` }}>
            <span className="timeline-glass-caustic" />
            {periodMode && <><span className="timeline-glass-edge edge-start" /><span className="timeline-glass-edge edge-end" /></>}
          </div>
        </div>
        <div className="ticks"
          onPointerDown={(e) => {
            if (e.button !== 0 || !e.isPrimary) return
            drag.current = { id: e.pointerId, x: e.clientX, day: index, range }
            dragged.current = false
          }}
          onPointerMove={(e) => {
            const start = drag.current
            if (!start || e.pointerId !== start.id || (!dragged.current && Math.abs(e.clientX - start.x) < 4)) return
            if (!dragged.current) e.currentTarget.setPointerCapture(e.pointerId)
            dragged.current = true
            const shift = Math.round((start.x - e.clientX) * Math.max(1, start.range.max - start.range.min) / e.currentTarget.clientWidth)
            const min = start.range.min + shift, max = start.range.max + shift
            if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max)) return
            setRange({ min, max })
            onChange(calendarDay(start.day + shift))
          }}
          onPointerLeave={() => { if (!dragged.current) drag.current = null }}
          onPointerUp={() => { drag.current = null }}
          onPointerCancel={() => { drag.current = null }}
          onClickCapture={(e) => { if (dragged.current && e.detail) { e.stopPropagation(); dragged.current = false } }}
        >{ticks.map((tick) => {
          const percent = span ? (tick.index - range.min) / span * 100 : 50
          return <button key={tick.index} type="button" style={{ left: percent + '%' }}
            title={formatCurrentTime(calendarDay(tick.index))} onClick={() => onChange(calendarDay(tick.index))}>
            <span style={{ transform: 'translateX(-' + percent + '%)' }}>{tick.label}</span>
          </button>
        })}</div>
      </div>
    </section>
  )
}
