import L from 'leaflet'
import type { HistoricalEvent, MapDrawing, MapPoint } from '../../models/types'
import { categoryColor } from '../../models/types'
import { clusterLevels } from '../../services/pointClusters'
import { addDrawing, type MapFeature } from './drawingLayers'

export interface EventSite {
  event: HistoricalEvent
  point: MapPoint
  drawing?: MapDrawing
  primary: boolean
}

interface DisplayedPoint {
  position: L.LatLng
  marker: L.Marker
}

export function showEventPoints(map: L.Map, sites: EventSite[], features: Map<string, MapFeature>,
  bind: (feature: MapFeature, events: HistoricalEvent[], title: string) => void) {
  const levels = clusterLevels(sites.map((site) => {
    const p = map.project([site.point.latitude, site.point.longitude], 0).divideBy(256)
    return { x: (p.x % 1 + 1) % 1, y: p.y, member: site }
  }), map.getMaxZoom())
  const markers = L.layerGroup().addTo(map)
  const ghosts = L.layerGroup().addTo(map)
  let previous = new Map<EventSite, DisplayedPoint>()
  let lastZoom = map.getZoom()

  function render() {
    const zoom = map.getZoom()
    const animate = zoom !== lastZoom && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const zoomingOut = zoom < lastZoom
    const next = new Map<EventSite, DisplayedPoint>()
    ghosts.clearLayers()

    for (const group of levels[Math.round(zoom)]) {
      const sites = group.members
      const first = sites[0]
      const records = [...new Map(sites.map((site) => [site.event.id, site.event])).values()]
      const clustered = sites.length > 1
      const label = clustered ? '附近的 ' + records.length + ' 个事件' : first.event.title
      const position = clustered ? map.unproject(L.point(group.x, group.y).multiplyBy(256), 0)
        : L.latLng(first.point.latitude, first.point.longitude)
      position.lng += 360 * Math.round((map.getCenter().lng - position.lng) / 360)
      let marker: L.Marker
      if (!clustered && first.drawing) {
        const point = { latitude: position.lat, longitude: position.lng }
        marker = addDrawing(map, markers, { ...first.drawing, points: [point] }, true, label) as L.Marker
      } else {
        const size = clustered ? Math.min(52, 28 + String(records.length).length * 4) : 16
        const dot = document.createElement('span')
        dot.className = clustered ? 'hm-marker hm-marker-group' : 'hm-marker'
        if (clustered) dot.textContent = String(records.length)
        else dot.style.backgroundColor = categoryColor(first.event.category)
        const icon = L.divIcon({ className: 'hm-marker-wrap', html: dot, iconSize: [size, size],
          iconAnchor: [size / 2, size / 2], popupAnchor: [0, -size / 2] })
        marker = L.marker(position, { icon, title: label, alt: label }).addTo(markers)
      }
      bind(marker, records, label)
      const point = { position, marker }
      for (const site of sites) {
        next.set(site, point)
        if (site.primary) features.set('event:' + site.event.id, marker)
      }
      const old = previous.get(first)
      const face = marker.getElement()?.firstElementChild
      if (animate && old && face && map.getBounds().pad(.2).contains(position)) {
        const delta = map.project(old.position).subtract(map.project(position))
        if (!zoomingOut && delta.distanceTo(L.point(0, 0)) > 1) {
          face.animate([{ transform: 'translate(' + delta.x + 'px,' + delta.y + 'px) scale(.65)' },
            { transform: 'scale(1.13,.90)', offset: .78 }, { transform: 'none' }], motion)
        } else if (zoomingOut && clustered && new Set(sites.map((s) => previous.get(s))).size > 1) {
          face.animate([{ transform: 'scale(.65)', opacity: .3 }, { transform: 'scale(1.16,.90)', offset: .72 },
            { transform: 'none', opacity: 1 }], motion)
        }
      }
    }
    const retired = new Set<DisplayedPoint>()
    for (const [site, old] of previous) {
      if (retired.has(old)) continue
      retired.add(old)
      const dest = next.get(site)
      const face = old.marker.getElement()?.firstElementChild
      if (animate && zoomingOut && dest && face && map.getBounds().pad(.2).contains(old.position)) {
        const delta = map.project(dest.position).subtract(map.project(old.position))
        if (delta.distanceTo(L.point(0, 0)) > 1) {
          const original = old.marker.options.icon!.options
          const icon = L.divIcon({ iconSize: original.iconSize, iconAnchor: original.iconAnchor,
            className: 'hm-cluster-ghost', html: face.cloneNode(true) as HTMLElement })
          const ghost = L.marker(old.position, { icon, keyboard: false, interactive: false }).addTo(ghosts)
          const drop = ghost.getElement()!.firstElementChild!
          const angle = Math.atan2(delta.y, delta.x)
          const stretch = 'rotate(' + angle + 'rad) scale(1.35,.72) rotate(' + -angle + 'rad)'
          const animation = drop.animate([{ transform: 'none', opacity: 1 },
            { transform: 'translate(' + delta.x * .55 + 'px,' + delta.y * .55 + 'px) ' + stretch, offset: .55 },
            { transform: 'translate(' + delta.x + 'px,' + delta.y + 'px) scale(.55)', opacity: 0 }], motion)
          animation.onfinish = () => ghosts.removeLayer(ghost)
        }
      }
      markers.removeLayer(old.marker)
    }
    previous = next
    lastZoom = zoom
  }

  render()
  map.on('zoomend', render)
  return () => {
    map.off('zoomend', render)
    ghosts.remove()
    markers.remove()
  }
}

const motion: KeyframeAnimationOptions = { duration: 320, easing: 'cubic-bezier(.22,.76,.28,1)' }
