/** Web Mercator x/y are fractions of the world. Each zoom level merges whole children. */
export interface PointGroup<T> {
  x: number
  y: number
  members: T[]
}

function wrappedDelta(value: number) {
  return value - Math.round(value)
}

export function clusterLevels<T>(points: { x: number; y: number; member: T }[], maxZoom: number, radius = 42) {
  const levels: PointGroup<T>[][] = []
  const originals = new Map(points.map((point) => [point.member, point]))
  let children = points.map(({ x, y, member }) => ({ x, y, members: [member] }))
  for (let zoom = maxZoom; zoom >= 0; zoom--) {
    const distance = radius / (256 * 2 ** zoom)
    const columns = Math.max(1, Math.floor(1 / distance))
    const buckets = new Map<string, PointGroup<T>[]>()
    const parents: PointGroup<T>[] = []
    for (const child of children) {
      const cx = Math.floor(child.x * columns), cy = Math.floor(child.y * columns)
      let nearest: PointGroup<T> | undefined
      let best = distance ** 2
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const key = ((cx + dx + columns) % columns) + ',' + (cy + dy)
          for (const anchor of buckets.get(key) ?? []) {
            const squared = wrappedDelta(child.x - anchor.x) ** 2 + (child.y - anchor.y) ** 2
            if (squared <= best) { nearest = anchor; best = squared }
          }
        }
      }
      if (nearest) {
        for (const member of child.members) nearest.members.push(member)
      } else {
        const parent = { x: child.x, y: child.y, members: [...child.members] }
        const key = cx + ',' + cy
        const bucket = buckets.get(key)
        if (bucket) bucket.push(parent)
        else buckets.set(key, [parent])
        parents.push(parent)
      }
    }
    // Recenter using the original projected points, including across the date line.
    for (const group of parents) {
      let offset = 0, totalY = 0
      for (const member of group.members) {
        const point = originals.get(member)!
        offset += wrappedDelta(point.x - group.x)
        totalY += point.y
      }
      group.x = (group.x + offset / group.members.length + 1) % 1
      group.y = totalY / group.members.length
    }
    levels[zoom] = parents
    children = parents
  }
  return levels
}
