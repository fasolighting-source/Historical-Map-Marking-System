import type { DrawingKind, MapDrawing, MapPoint } from './types'

export const DEFAULT_INK = '#2563eb'
export const DRAWING_TOOLS = {
  pin: { label: '图钉', min: 1, fixed: true, hint: '点击地图放置图钉' },
  flag: { label: '旗帜', min: 1, fixed: true, hint: '点击地图放置旗帜' },
  arrow: { label: '箭头', min: 2, fixed: true, hint: '依次点击箭尾和箭头的位置' },
  line: { label: '折线', min: 2, fixed: false, hint: '依次点击折线经过的位置，然后完成绘制' },
  curve: { label: '曲线', min: 3, fixed: false, hint: '选择至少三个经过点，然后完成绘制' },
  area: { label: '区域', min: 3, fixed: false, hint: '依次点击边界上至少三个点，然后完成绘制' },
} as const

export function samePoint(a: MapPoint, b: MapPoint) {
  return a.latitude === b.latitude && a.longitude === b.longitude
}

export function isMapDrawing(value: unknown): value is MapDrawing {
  if (!value || typeof value !== 'object') return false
  const { kind, color, points } = value as Partial<MapDrawing>
  if (typeof kind !== 'string' || !Object.prototype.hasOwnProperty.call(DRAWING_TOOLS, kind) || typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color) || !Array.isArray(points)) return false
  const tool = DRAWING_TOOLS[kind]
  if (points.length < tool.min || (tool.fixed && points.length !== tool.min)) return false
  if (!points.every((p) => p && Number.isFinite(p.latitude) && Math.abs(p.latitude) <= 90 && Number.isFinite(p.longitude) && Math.abs(p.longitude) <= 180)) return false
  return new Set(points.map((p) => p.latitude + ',' + p.longitude)).size >= tool.min
}

export function alignFirstDrawing(drawings: MapDrawing[] | undefined, point: MapPoint): MapDrawing[] | undefined {
  if (!drawings?.length || samePoint(drawings[0].points[0], point)) return drawings
  const { latitude, longitude } = point
  return [{ ...drawings[0], points: [{ latitude, longitude }, ...drawings[0].points.slice(1)] }, ...drawings.slice(1)]
}

export type PickDrawing = (kind: DrawingKind, color: string, apply: (drawing: MapDrawing) => void) => void
