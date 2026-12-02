// 历史日期精度
export type DatePrecision =
  | 'year'
  | 'month'
  | 'day'
  | 'decade'
  | 'century'
  | 'approximate'

// 历史日期对象：year 为负表示公元前（-44 = 公元前44年）
export interface HistoricalDate {
  year: number
  month?: number
  day?: number
  precision: DatePrecision
}

// 地点：第一版一个事件一个主要地点，但结构上允许数组（为多地点预留）
export interface HistoricalLocation {
  name: string
  latitude: number
  longitude: number
}

export type MapPoint = Pick<HistoricalLocation, 'latitude' | 'longitude'>
export type DrawingKind = 'pin' | 'flag' | 'arrow' | 'line' | 'curve' | 'area'
export type DrawingOwner = 'event' | 'annotation'

export interface MapDrawing {
  kind: DrawingKind
  color: string
  points: MapPoint[]
}

export interface Notebook { id: string; name: string; parentId?: string; sortOrder?: number }

export interface MapAnnotation {
  notebookId?: string
  id: string
  title: string
  startDate: HistoricalDate
  endDate: HistoricalDate
  drawing: MapDrawing
  notes: string
  createdAt: number
  updatedAt: number
}

export interface DrawingRequest {
  owner: DrawingOwner
  kind: DrawingKind
  color: string
  apply: (drawing: MapDrawing) => void
}

// 来源
export interface Source {
  title: string
  author?: string
  chapter?: string
  page?: string
  url?: string
  note?: string
}

// 历史事件
export interface HistoricalEvent {
  notebookId?: string
  id: string
  title: string
  aliases?: string[]
  startDate: HistoricalDate
  endDate: HistoricalDate
  locations: HistoricalLocation[]
  /** 旧库中超出地理范围的原始地点，仅供查阅与补录。 */
  pendingLocations?: HistoricalLocation[]
  drawings?: MapDrawing[]
  category?: string
  tags: string[]
  summary?: string
  description?: string
  sources?: Source[]
  notes?: string
  createdAt: number
  updatedAt: number
}

// 日期查询允许只给年或月。地图时间轴始终使用完整的 CalendarDay。
export interface CurrentTime {
  year: number
  month?: number
  day?: number
}

export interface CalendarDay {
  year: number
  month: number
  day: number
}

export interface CalendarRange {
  start: CalendarDay
  end: CalendarDay
}

export interface TimeSelection {
  mode: 'point' | 'period'
  years: number
}

// 分类定义
export const CATEGORIES = [
  'politics',
  'military',
  'economy',
  'technology',
  'culture',
  'religion',
  'society',
  'disaster',
  'person',
  'state',
  'other',
] as const

export const CATEGORY_LABELS: Record<string, string> = {
  politics: '政治',
  military: '军事',
  economy: '经济',
  technology: '科技',
  culture: '文化',
  religion: '宗教',
  society: '社会',
  disaster: '自然灾害',
  person: '人物',
  state: '国家/政权',
  other: '其他',
}

// 分类颜色由 UI 决定，数据库只存 category 字符串
export const CATEGORY_COLORS: Record<string, string> = {
  politics: '#dc2626',
  military: '#ea580c',
  economy: '#16a34a',
  technology: '#2563eb',
  culture: '#9333ea',
  religion: '#d97706',
  society: '#db2777',
  disaster: '#64748b',
  person: '#0891b2',
  state: '#7c3aed',
  other: '#6b7280',
}

export function categoryLabel(cat?: string): string {
  if (!cat) return '未分类'
  const label = CATEGORY_LABELS[cat]
  return typeof label === 'string' ? label : cat
}

export function categoryColor(cat?: string): string {
  if (!cat) return '#9ca3af'
  const color = CATEGORY_COLORS[cat]
  return typeof color === 'string' ? color : '#9ca3af'
}
