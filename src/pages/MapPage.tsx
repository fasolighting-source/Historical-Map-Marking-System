import { createPortal } from 'react-dom'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { CalendarDay, DrawingKind, DrawingOwner, DrawingRequest, HistoricalEvent, MapAnnotation, MapDrawing, MapPoint, TimeSelection } from '../models/types'
import { categoryLabel } from '../models/types'
import { DEFAULT_INK, DRAWING_TOOLS, isMapDrawing, samePoint } from '../models/drawings'
import HistoryMap, { type MapTarget } from '../components/Map/HistoryMap'
import Timeline from '../components/Timeline/Timeline'
import DrawingToolbar from '../components/Map/DrawingToolbar'
import EventDetailDrawer from '../components/EventCard/EventDetailDrawer'
import { deleteEvent } from '../services/eventService'
import { boundaryDay, dateWindow, formatDateRange, isActiveDuring } from '../services/dateService'
import { dayNumber } from '../services/calendar'
import { ALL_DATES } from '../services/timelineScale'
import { MAP_REGIONS, withinRegion, type MapRegion } from '../services/mapRegions'

interface MapPageProps {
  scope: string
  onSketchChange: (value: boolean) => void
  controlsHost: HTMLElement | null
  events: HistoricalEvent[]
  annotations: MapAnnotation[]
  currentTime: CalendarDay
  onTimeChange: (date: CalendarDay) => void
  timeSelection: TimeSelection
  onTimeSelectionChange: (selection: TimeSelection) => void
  request: DrawingRequest | null
  onDrawing: (drawing: MapDrawing, owner: DrawingOwner) => void
  onCancelRequest: () => void
  onEditAnnotation: (mark: MapAnnotation) => void
  onEdit: (ev: HistoricalEvent) => void
}

interface MapFilters {
  category: string
  region?: MapRegion
  tag: string
}

const EMPTY_FILTERS: MapFilters = { category: '', tag: '' }

function matchesFilters(event: HistoricalEvent, filters: MapFilters): boolean {
  const location = event.locations[0]
  return (!filters.category || event.category === filters.category)
    && (!filters.tag || event.tags.includes(filters.tag))
    && (!filters.region || (!!location && withinRegion(location, filters.region)))
}

export default function MapPage({ scope, onSketchChange, controlsHost, events, annotations, currentTime, onTimeChange, timeSelection, onTimeSelectionChange, request, onDrawing, onCancelRequest, onEdit, onEditAnnotation }: MapPageProps) {
  const [sketch, setSketch] = useState<MapDrawing | null>(null)
  const [owner, setOwner] = useState<DrawingOwner>('event')
  const [color, setColor] = useState(DEFAULT_INK)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [filters, setFilters] = useState(EMPTY_FILTERS)
  const [mapTarget, setMapTarget] = useState<MapTarget>()
  const [searchParams, setSearchParams] = useSearchParams()
  useEffect(() => {
    setSketch(null); setSelectedId(null); setFilters(EMPTY_FILTERS); setMapTarget(undefined)
  }, [scope])
  useEffect(() => { onSketchChange(!!sketch); return () => onSketchChange(false) }, [sketch, onSketchChange])
  const period = useMemo(() => dateWindow(currentTime, timeSelection.mode === 'period' ? timeSelection.years : 0), [currentTime, timeSelection])
  const extent = useMemo(() => {
    let { min, max } = ALL_DATES
    for (const row of [...events, ...annotations]) {
      const start = dayNumber(boundaryDay(row.startDate)), end = dayNumber(boundaryDay(row.endDate, true))
      if (Number.isSafeInteger(start)) min = Math.min(min, start)
      if (Number.isSafeInteger(end)) max = Math.max(max, end)
    }
    return { min, max }
  }, [events, annotations])

  useEffect(() => {
    if (!request) { setSketch(null); return }
    setOwner(request.owner)
    setColor(request.color)
    setSketch({ kind: request.kind, color: request.color, points: [] })
  }, [request])

  function startTool(kind: DrawingKind) { setSketch({ kind, color, points: [] }) }
  function finish(drawing: MapDrawing) {
    if (!isMapDrawing(drawing)) return
    setSketch(null)
    onDrawing(drawing, owner)
  }
  function cancel() {
    setSketch(null)
    if (request) onCancelRequest()
  }
  function mapClick(point: MapPoint) {
    const draft = sketch ?? { kind: 'pin', color, points: [] }
    const last = draft.points[draft.points.length - 1]
    if (last && samePoint(last, point)) return
    const next = { ...draft, points: [...draft.points, point] }
    if (DRAWING_TOOLS[next.kind].fixed && isMapDrawing(next)) finish(next)
    else setSketch(next)
  }

  const selected = events.find((e) => e.id === selectedId)
  const filtered = useMemo(() => events.filter((event) => matchesFilters(event, filters)), [events, filters])
  const [categories, tags, locatedEvents] = useMemo(() => [
    [...new Set(events.flatMap((event) => event.category ? [event.category] : []))],
    [...new Set(events.flatMap((event) => event.tags))].filter(Boolean).sort(),
    events.filter((event) => event.locations.length > 0 || event.drawings?.length),
  ] as const, [events])

  useEffect(() => {
    if (filters.tag && !tags.includes(filters.tag)) setFilters(previous => ({ ...previous, tag: '' }))
  }, [tags, filters.tag])

  const locateEvent = useCallback((event: HistoricalEvent) => {
    const location = event.drawings?.[0]?.points[0] ?? event.locations[0]
    if (!location) return
    if (!matchesFilters(event, filters)) setFilters(EMPTY_FILTERS)
    if (!isActiveDuring(event.startDate, event.endDate, period)) onTimeChange(boundaryDay(event.startDate))
    setSelectedId(null)
    setMapTarget({ kind: 'event', id: event.id, location })
  }, [filters, period, onTimeChange])

  const requestedId = searchParams.get('event')
  useEffect(() => {
    if (!requestedId) return
    const event = events.find((entry) => entry.id === requestedId)
    if (!event) return
    locateEvent(event)
    setSearchParams({}, { replace: true })
  }, [requestedId, events, locateEvent, setSearchParams])

  async function handleDelete(ev: HistoricalEvent) {
    if (confirm(`确定删除「${ev.title}」吗？此操作不可恢复。`)) {
      await deleteEvent(ev.id)
      setSelectedId(null)
    }
  }

  return (
    <div className="map-page">
      {controlsHost && createPortal(<div className="map-controls">
        <h2>地图筛选</h2>
        <div className="map-filter-controls" aria-label="地图筛选">
          <select aria-label="按分类筛选" value={filters.category} onChange={(event) => setFilters({ ...filters, category: event.target.value })}>
            <option value="">全部分类</option>
            {categories.map((category) => <option key={category} value={category}>{categoryLabel(category)}</option>)}
          </select>
          <select aria-label="按地区筛选" title="按预设经纬度范围筛选" value={filters.region?.id ?? ''} onChange={(event) => setFilters({ ...filters, region: MAP_REGIONS.find((region) => region.id === event.target.value) })}>
            <option value="">全部地区</option>
            {MAP_REGIONS.map((region) => <option key={region.id} value={region.id}>{region.label}</option>)}
          </select>
          <select aria-label="按标签筛选" value={filters.tag} onChange={(event) => setFilters({ ...filters, tag: event.target.value })}>
            <option value="">全部标签</option>
            {tags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
          </select>
          {(filters.category || filters.region || filters.tag) && (
            <button className="btn btn-ghost btn-sm" onClick={() => setFilters(EMPTY_FILTERS)}>清除筛选</button>
          )}
        </div>
        <h2>快速定位</h2>
        <div className="map-location-controls">
          <select className="map-event-select" aria-label="定位事件" value="" onChange={(change) => {
            const event = locatedEvents.find((entry) => entry.id === change.target.value)
            if (event) locateEvent(event)
          }}>
            <option value="">定位事件…</option>
            {locatedEvents.map((event) => <option key={event.id} value={event.id}>{event.title} · {formatDateRange(event.startDate, event.endDate)}</option>)}
          </select>
          {annotations.length > 0 && <select aria-label="定位独立标记" className="map-annotation-select" value="" onChange={(change) => {
            const mark = annotations.find((item) => item.id === change.target.value)
            if (!mark) return
            if (!isActiveDuring(mark.startDate, mark.endDate, period)) onTimeChange(boundaryDay(mark.startDate))
            setMapTarget({ kind: 'annotation', id: mark.id, location: mark.drawing.points[0] })
          }}>
            <option value="">定位独立标记…</option>
            {annotations.map((mark) => <option value={mark.id} key={mark.id}>{mark.title}</option>)}
          </select>}
          <button className="btn btn-ghost btn-sm" disabled={!filters.region} onClick={() => {
            if (filters.region) setMapTarget({ kind: 'region', bounds: filters.region.bounds })
          }}>定位地区</button>
          <button className="btn btn-ghost btn-sm" onClick={() => setMapTarget({ kind: 'world' })}>世界视图</button>
        </div>
      </div>, controlsHost)}
      <HistoryMap
        events={filtered}
        annotations={annotations}
        period={period}
        sketch={sketch}
        target={mapTarget}
        onSelectEvent={(id) => setSelectedId(id)}
        onSelectAnnotation={onEditAnnotation}
        onMapClick={mapClick}
      />
      <div className="map-area">
        <DrawingToolbar owner={owner} sketch={sketch} color={color} locked={!!request}
          onOwner={(next) => { setOwner(next); startTool(sketch?.kind ?? 'pin') }}
          onTool={startTool} onColor={(next) => { setColor(next); setSketch((prev) => prev && { ...prev, color: next }) }} />
        {sketch && <div className="sketch-controls">
          <span role="status">{DRAWING_TOOLS[sketch.kind].hint}{sketch.points.length > 0 && ' · 已选 ' + sketch.points.length + ' 点'}</span>
          <div>
            {sketch.points.length > 0 && <button className="btn btn-ghost btn-sm" onClick={() => setSketch({ ...sketch, points: sketch.points.slice(0, -1) })}>撤销上一个点</button>}
            {!DRAWING_TOOLS[sketch.kind].fixed && <button className="btn btn-primary btn-sm" disabled={!isMapDrawing(sketch)} onClick={() => finish(sketch)}>完成绘制</button>}
            <button className="btn btn-ghost btn-sm" onClick={cancel}>取消绘制</button>
          </div>
        </div>}
      </div>

      {selected && (
        <EventDetailDrawer
          event={selected}
          onClose={() => setSelectedId(null)}
          onEdit={onEdit}
          onDelete={handleDelete}
        />
      )}

      <Timeline value={currentTime} extent={extent} onChange={onTimeChange}
        selection={timeSelection} period={period} onSelectionChange={onTimeSelectionChange} />
    </div>
  )
}
