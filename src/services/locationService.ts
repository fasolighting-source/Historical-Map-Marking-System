import type { HistoricalLocation } from '../models/types'

const DECIMAL_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i

export const INVALID_COORDINATES_MESSAGE = '请输入有效的数字坐标，纬度须在 -90 至 90 之间，经度须在 -180 至 180 之间'

export function inCoordinateRange(latitude: number, longitude: number): boolean {
  return Number.isFinite(latitude) && Math.abs(latitude) <= 90
    && Number.isFinite(longitude) && Math.abs(longitude) <= 180
}

export function parseCoordinates(
  latitudeText: string,
  longitudeText: string,
): Omit<HistoricalLocation, 'name'> | undefined {
  const lat = latitudeText.trim()
  const lng = longitudeText.trim()
  if (!DECIMAL_NUMBER.test(lat) || !DECIMAL_NUMBER.test(lng)) return

  const latitude = Number(lat)
  const longitude = Number(lng)
  if (!inCoordinateRange(latitude, longitude)) return
  return { latitude, longitude }
}

export function updatePrimaryLocation(
  locations: HistoricalLocation[],
  primary: HistoricalLocation,
): HistoricalLocation[] {
  return [{ ...locations[0], ...primary }, ...locations.slice(1)]
}
