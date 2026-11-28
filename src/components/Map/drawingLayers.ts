import L from 'leaflet'
import type { DrawingKind, MapDrawing, MapPoint } from '../../models/types'

export const ICON_PATHS: Record<DrawingKind, string> = {
  pin: 'M19 10c0 5-7 12-7 12S5 15 5 10a7 7 0 1 1 14 0ZM14.5 10a2.5 2.5 0 1 0-5 0 2.5 2.5 0 0 0 5 0Z',
  flag: 'M5 22V3m0 1c5-5 9 5 15 0v10c-6 5-10-5-15 0',
  arrow: 'M4 20 20 4M9 4h11v11',
  line: 'm2 18 7-11 6 9 7-12',
  curve: 'M2 18C6-8 14 33 22 5',
  area: 'm3 18 3-13 11-2 5 13-10 5Z',
}

export type MapFeature = L.Marker | L.Path

function wrappedPath(points: MapPoint[]): L.LatLng[] {
  let previous = points[0].longitude
  return points.map(({ latitude, longitude }) => {
    const lng = longitude + Math.round((previous - longitude) / 360) * 360
    previous = lng
    return L.latLng(latitude, lng)
  })
}

// Catmull–Rom 在投影平面穿过每个选定点，缩放后仍沿用相同路径。
function smoothPath(map: L.Map, line: L.LatLng[]): L.LatLng[] {
  if (line.length < 3) return line
  const points = line.map((point) => map.project(point, 0))
  const out: L.LatLng[] = []
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[Math.max(0, i - 1)], b = points[i]
    const c = points[i + 1], d = points[Math.min(points.length - 1, i + 2)]
    for (let j = 0; j < 16; j++) {
      const t = j / 16, t2 = t * t, t3 = t2 * t
      const coordinate = (k: 'x' | 'y') => 0.5 * (2 * b[k] + (-a[k] + c[k]) * t +
        (2*a[k] - 5*b[k] + 4*c[k] - d[k]) * t2 + (-a[k] + 3*b[k] - 3*c[k] + d[k]) * t3)
      out.push(map.unproject(L.point(coordinate('x'), coordinate('y')), 0))
    }
  }
  return [...out, line[line.length - 1]]
}

function symbolSvg(path: string, color: string, fill: boolean) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const shape = document.createElementNS(ns, 'path')
  shape.setAttribute('d', path)
  shape.setAttribute('stroke', color)
  shape.setAttribute('fill', fill ? color : 'none')
  shape.setAttribute('fill-rule', 'evenodd')
  shape.setAttribute('stroke-width', '2')
  shape.setAttribute('stroke-linejoin', 'round')
  shape.setAttribute('stroke-linecap', 'round')
  svg.append(shape)
  return svg
}

export function addDrawing(map: L.Map, layer: L.LayerGroup, drawing: MapDrawing, interactive: boolean, title = ''): MapFeature {
  const { kind, color } = drawing
  const points = wrappedPath(drawing.points)
  const className = 'hm-drawing hm-' + kind
  if (kind === 'pin' || kind === 'flag') {
    const svg = symbolSvg(ICON_PATHS[kind], color, true)
    const icon = L.divIcon({ html: svg.outerHTML, iconSize: [28, 28], iconAnchor: [kind === 'pin' ? 14 : 6, 26],
      popupAnchor: [0, -24], className: className + ' hm-symbol' })
    return L.marker(points[0], { icon, title, interactive, keyboard: interactive, bubblingMouseEvents: false }).addTo(layer)
  }
  const style = { color, weight: 5, opacity: 0.9, interactive, bubblingMouseEvents: false, className,
    dashArray: interactive ? undefined : '7 5', smoothFactor: 0.5 }
  if (kind === 'area' && points.length > 2) return L.polygon(points, { ...style, fillOpacity: 0.2 }).addTo(layer)
  const path = L.polyline(kind === 'curve' ? smoothPath(map, points) : points, style).addTo(layer)
  if (kind === 'arrow' && points.length >= 2) {
    const tip = points[points.length - 1]
    const delta = map.project(tip, 0).subtract(map.project(points[points.length - 2], 0))
    const head = symbolSvg('M1 5 14 12 1 19l4-7Z', color, true)
    head.style.transform = 'rotate(' + (Math.atan2(delta.y, delta.x) * 180 / Math.PI) + 'deg)'
    const icon = L.divIcon({ html: head.outerHTML, className: 'hm-arrow-head', iconSize: [25, 25], iconAnchor: [13, 13] })
    L.marker(tip, { icon, keyboard: false, interactive: false }).addTo(layer)
  }
  return path
}
