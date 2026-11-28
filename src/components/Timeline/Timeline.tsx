import { useCallback, useEffect, useRef, useState } from 'react'
import type { CalendarDay } from '../../models/types'
import { calendarDay, dateInputText, dayNumber, parseCalendarInput } from '../../services/calendar'
import { formatCurrentTime } from '../../services/dateService'
import { centeredRange, timelineTicks, type DayRange } from '../../services/timelineScale'

interface TimelineProps {
  value: CalendarDay
  extent: DayRange
  onChange: (date: CalendarDay) => void
}

export default function Timeline({ value, extent, onChange }: TimelineProps) {
  const index = dayNumber(value)
  const [range, setRange] = useState<DayRange>(() => ({
    min: dayNumber({ year: value.year, month: 1, day: 1 }),
    max: dayNumber({ year: value.year, month: 12, day: 31 }),
  }))
  const [jump, setJump] = useState('')
  const [rangeOpen, setRangeOpen] = useState(false)
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [error, setError] = useState('')
  const track = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(700)
  const drag = useRef<{ id: number; x: number; day: number; range: DayRange } | null>(null)
  const dragged = useRef(false)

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
  return (
    <section className="timeline" aria-label="历史时间轴">
      <div className="timeline-controls">
        <div className="date-navigation">
          <button className="step" aria-label="前一天" title="前一天" onClick={() => onChange(calendarDay(index - 1))}>‹</button>
          <output className="current-time">{formatCurrentTime(value)}</output>
          <button className="step" aria-label="后一天" title="后一天" onClick={() => onChange(calendarDay(index + 1))}>›</button>
        </div>
        <div className="time-zoom">
          <button className="step" aria-label="缩小时间轴" title="缩小时间轴，查看更多日期" onClick={() => zoom(2)}>−</button>
          <button className="step" aria-label="放大时间轴" title="放大时间轴，查看更细刻度" disabled={span <= 1} onClick={() => zoom(0.5)}>＋</button>
          <button className="step" onClick={() => applyRange(extent)}>全览</button>
          <button className="step" aria-expanded={rangeOpen} onClick={toggleRange}>范围</button>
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
        <input type="range" min={range.min} max={range.max} step={1} value={index} disabled={!span}
          aria-label="时间轴日期" aria-valuetext={formatCurrentTime(value)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
            e.preventDefault()
            onChange(calendarDay(index + (e.key === 'ArrowRight' ? 1 : -1)))
          }}
          onChange={(e) => onChange(calendarDay(e.target.valueAsNumber))} />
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
