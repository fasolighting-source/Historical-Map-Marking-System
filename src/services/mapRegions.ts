import type { HistoricalLocation } from '../models/types'

export type MapBounds = [[south: number, west: number], [north: number, east: number]]

export interface MapRegion {
  id: string
  label: string
  bounds: MapBounds
}

export const MAP_REGIONS: MapRegion[] = [
  { id: 'europe', label: '欧洲', bounds: [[35, -27], [72, 45]] },
  { id: 'asia', label: '亚洲', bounds: [[-12, 26], [81, 191]] },
  { id: 'africa', label: '非洲', bounds: [[-36, -26], [38, 57]] },
  { id: 'north-america', label: '北美洲', bounds: [[7, -169], [84, -49]] },
  { id: 'south-america', label: '南美洲', bounds: [[-57, -83], [14, -34]] },
  { id: 'oceania', label: '大洋洲', bounds: [[-49, 110], [3, 195]] },
]

/** 预设区域使用可离线计算的经纬度范围，允许跨越日期变更线。 */
export function withinRegion(location: HistoricalLocation, region: MapRegion): boolean {
  const [[south, west], [north, east]] = region.bounds
  const normalized = ((location.longitude + 180) % 360 + 360) % 360 - 180
  const longitude = east > 180 && normalized < west ? normalized + 360 : normalized
  return location.latitude >= south && location.latitude <= north
    && longitude >= west && longitude <= east
}
