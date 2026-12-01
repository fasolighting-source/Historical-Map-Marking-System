import { useEffect, useRef } from 'react'
import L from 'leaflet'
import { leafletLayer } from 'protomaps-leaflet'
import type { CalendarRange, HistoricalEvent, MapAnnotation, MapDrawing, MapPoint } from '../../models/types'
import { categoryColor, categoryLabel } from '../../models/types'
import { formatDateRange, isActiveDuring } from '../../services/dateService'
import type { MapBounds } from '../../services/mapRegions'
import { addDrawing, type MapFeature } from './drawingLayers'

export type MapTarget = { kind: 'world' } | { kind: 'region'; bounds: MapBounds }
  | { kind: 'event' | 'annotation'; id: string; location: MapPoint }

const WORLD_BOUNDS: MapBounds = [[-85, -180], [85, 180]]

interface HistoryMapProps {
  events: HistoricalEvent[]
  annotations: MapAnnotation[]
  period: CalendarRange
  target?: MapTarget
  sketch: MapDrawing | null
  onSelectEvent: (id: string) => void
  onSelectAnnotation: (annotation: MapAnnotation) => void
  onMapClick: (point: MapPoint) => void
}

function makeEventCards(events: HistoricalEvent[], onSelect: (id: string) => void): HTMLElement {
  const list = document.createElement('div')
  list.className = 'hm-marker-choices'
  for (const event of events) {
    const button = document.createElement('button')
    button.type = 'button'
    const title = document.createElement('span')
    title.className = 'hm-card-title'
    title.textContent = event.title
    const time = document.createElement('span')
    time.className = 'hm-marker-time'
    time.textContent = formatDateRange(event.startDate, event.endDate)
    const location = document.createElement('span')
    location.className = 'hm-marker-time'
    location.textContent = `${event.locations[0]?.name || '未命名地点'} · ${categoryLabel(event.category)}`
    button.append(title, time, location)
    if (event.summary) {
      const summary = document.createElement('span')
      summary.className = 'hm-card-summary'
      summary.textContent = event.summary
      button.append(summary)
    }
    const details = document.createElement('span')
    details.className = 'hm-card-link'
    details.textContent = '查看详情'
    button.append(details)
    button.addEventListener('click', () => onSelect(event.id))
    list.append(button)
  }
  return list
}


export default function HistoryMap({ events, annotations, period, target, sketch, onSelectEvent, onSelectAnnotation, onMapClick }: HistoryMapProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const markerLayerRef = useRef<L.LayerGroup | null>(null)
  const features = useRef(new Map<string, MapFeature>())
  const displayed = useRef<{ events: HistoricalEvent[]; annotations: MapAnnotation[] }>()
  const focusedId = useRef<string>()
  const onMapClickRef = useRef(onMapClick)
  const selections = useRef({ onSelectEvent, onSelectAnnotation })
  useEffect(() => { onMapClickRef.current = onMapClick }, [onMapClick])
  useEffect(() => { selections.current = { onSelectEvent, onSelectAnnotation } }, [onSelectEvent, onSelectAnnotation])

  // 初始化地图（仅一次）
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return

    const map = L.map(containerRef.current, {
      center: [30, 10],
      zoom: 3,
      minZoom: 0,
      maxZoom: 13,
      worldCopyJump: true,
      zoomControl: false,
    })

    L.control.zoom({ position: 'topright', zoomInTitle: '放大地图', zoomOutTitle: '缩小地图' }).addTo(map)

    // 离线矢量底图：读取本地 PMTiles 文件
    const baseLayer = leafletLayer({
      url: `${import.meta.env.BASE_URL}world_z8.pmtiles`,
      flavor: 'light',
      lang: 'zh-Hans',
      maxDataZoom: 8,
      backgroundColor: '#dbe7f3',
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://protomaps.com">Protomaps</a>',
    })
    baseLayer.addTo(map)

    const layer = L.layerGroup().addTo(map)
    markerLayerRef.current = layer

    map.on('click', (e: L.LeafletMouseEvent) => {
      const location = map.wrapLatLng(e.latlng)
      onMapClickRef.current({ latitude: location.lat, longitude: location.lng })
    })

    mapRef.current = map
    const resize = new ResizeObserver(() => map.invalidateSize({ pan: false }))
    resize.observe(containerRef.current)

    return () => {
      resize.disconnect()
      map.remove()
      mapRef.current = null
      markerLayerRef.current = null
      displayed.current = undefined
    }
  }, [])


  useEffect(() => {
    const map = mapRef.current, layer = markerLayerRef.current
    if (!map || !layer) return
    const activeEvents = events.filter((r) => isActiveDuring(r.startDate, r.endDate, period))
    const activeAnnotations = annotations.filter((r) => isActiveDuring(r.startDate, r.endDate, period))
    const prev = displayed.current
    if (prev && prev.events.length === activeEvents.length && prev.annotations.length === activeAnnotations.length
      && activeEvents.every((r, i) => r === prev.events[i]) && activeAnnotations.every((r, i) => r === prev.annotations[i])) return
    displayed.current = { events: activeEvents, annotations: activeAnnotations }
    layer.clearLayers()
    features.current.clear()

    function bindEvents(feature: MapFeature, records: HistoricalEvent[], label: string) {
      const tooltip = document.createElement('span')
      tooltip.textContent = label
      feature.bindTooltip(tooltip, { direction: 'top' })
      feature.bindPopup(() => {
        const preferred = records.find((event) => event.id === focusedId.current)
        const cards = preferred ? [preferred, ...records.filter((event) => event !== preferred)] : records
        return makeEventCards(cards, (id) => { feature.closePopup(); selections.current.onSelectEvent(id) })
      }, { maxWidth: 248, maxHeight: 218 })
    }

    type Site = { event: HistoricalEvent; point: MapPoint; drawing?: MapDrawing; primary: boolean }
    const sites = new Map<string, Site[]>()
    for (const event of activeEvents) {
      const drawings = event.drawings?.length ? event.drawings : [undefined]
      for (const [i, drawing] of drawings.entries()) {
        const point = drawing?.points[0] ?? event.locations[0]
        if (!point) continue
        if (drawing && drawing.kind !== 'pin' && drawing.kind !== 'flag') {
          const feature = addDrawing(map, layer, drawing, true, event.title)
          bindEvents(feature, [event], event.title)
          if (i === 0) features.current.set('event:' + event.id, feature)
        } else {
          const key = point.latitude + ',' + point.longitude
          const site = { event, point, drawing, primary: i === 0 }
          const group = sites.get(key)
          if (group) group.push(site)
          else sites.set(key, [site])
        }
      }
    }

    for (const group of sites.values()) {
      const { event, point, drawing } = group[0]
      const records = [...new Map(group.map((site) => [site.event.id, site.event])).values()]
      const grouped = records.length > 1
      const label = grouped ? '同一坐标的 ' + records.length + ' 个事件' : event.title
      let feature: MapFeature
      if (!grouped && drawing) {
        feature = addDrawing(map, layer, drawing, true, label)
      } else {
        const size = grouped ? 32 : 16
        const dot = document.createElement('span')
        dot.className = grouped ? 'hm-marker hm-marker-group' : 'hm-marker'
        if (grouped) dot.textContent = records.length > 99 ? '99+' : String(records.length)
        else dot.style.backgroundColor = categoryColor(event.category)
        const icon = L.divIcon({ className: 'hm-marker-wrap', html: dot, iconSize: [size, size],
          iconAnchor: [size / 2, size / 2], popupAnchor: [0, -size / 2] })
        feature = L.marker([point.latitude, point.longitude], { icon, title: label }).addTo(layer)
      }
      bindEvents(feature, records, label)
      for (const site of group) if (site.primary) features.current.set('event:' + site.event.id, feature)
    }

    for (const mark of activeAnnotations) {
      const feature = addDrawing(map, layer, mark.drawing, true, mark.title)
      const tooltip = document.createElement('span')
      tooltip.textContent = mark.title
      feature.bindTooltip(tooltip)
      feature.bindPopup(() => {
        const card = document.createElement('div')
        card.className = 'hm-marker-choices'
        const title = document.createElement('strong')
        title.textContent = mark.title
        const dates = document.createElement('span')
        dates.className = 'hm-marker-time'
        dates.textContent = '独立标记 · ' + formatDateRange(mark.startDate, mark.endDate)
        const edit = document.createElement('button')
        edit.className = 'hm-card-link'
        edit.textContent = '编辑标记'
        edit.onclick = () => { feature.closePopup(); selections.current.onSelectAnnotation(mark) }
        card.append(title, dates, edit)
        return card
      }, { maxWidth: 248 })
      features.current.set('annotation:' + mark.id, feature)
    }
  }, [events, annotations, period])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !target) return
    map.closePopup()
    focusedId.current = target.kind === 'event' ? target.id : undefined
    if (target.kind === 'world' || target.kind === 'region') {
      map.fitBounds(target.kind === 'world' ? WORLD_BOUNDS : target.bounds, { padding: [16, 16], animate: false })
      return
    }
    const feature = features.current.get(target.kind + ':' + target.id)
    if (feature instanceof L.Polyline) {
      map.fitBounds(feature.getBounds(), { padding: [40, 32], maxZoom: 10, animate: false })
      feature.openPopup(feature.getCenter())
    } else {
      map.setView([target.location.latitude, target.location.longitude], Math.max(6, map.getZoom()), { animate: false })
      feature?.openPopup()
    }
  }, [target])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !sketch) return
    map.closePopup()
    map.doubleClickZoom.disable()
    const layer = L.layerGroup().addTo(map)
    const preview = L.layerGroup().addTo(layer)
    const { points, kind, color } = sketch
    for (const point of points) {
      L.circleMarker([point.latitude, point.longitude], { radius: 4, color, fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(layer)
    }
    function paint(cursor?: MapPoint) {
      preview.clearLayers()
      const path = cursor ? [...points, cursor] : points
      if (path.length >= 2 || (path.length === 1 && (kind === 'pin' || kind === 'flag'))) {
        addDrawing(map!, preview, { kind, color, points: path }, false)
      }
    }
    paint()
    let frame = 0
    function move(e: L.LeafletMouseEvent) {
      const pos = map!.wrapLatLng(e.latlng)
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => paint({ latitude: pos.lat, longitude: pos.lng }))
    }
    function leave() { cancelAnimationFrame(frame); paint() }
    map.on('mousemove', move)
    map.on('mouseout', leave)
    return () => {
      cancelAnimationFrame(frame)
      map.off('mousemove', move)
      map.off('mouseout', leave)
      map.doubleClickZoom.enable()
      layer.remove()
    }
  }, [sketch])

  return <div ref={containerRef} className={'history-map' + (sketch ? ' is-drawing' : '')} />
}
