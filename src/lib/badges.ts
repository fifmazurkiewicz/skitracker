// Kwadraciki z numerem na trasach: łatwiej w nie trafić palcem niż w cienką linię.
import type { FeatureCollection, Point } from 'geojson'
import type { Map as MLMap } from 'maplibre-gl'
import { RoutePath, type Route } from './routes'
import { DIFF_HEX } from './snap'

const LONG_M = 1200 // dłuższe trasy dostają kwadracik w dwóch dodatkowych miejscach

/** Obrazki tła w kolorach trudności; po każdej zmianie stylu mapy trzeba je dodać od nowa. */
export function addBadgeImages(m: MLMap) {
  const size = 40 // przy pixelRatio 2 daje 20 px na ekranie
  for (const [difficulty, color] of Object.entries(DIFF_HEX)) {
    const id = `badge-${difficulty}`
    if (m.hasImage(id)) continue
    const c = document.createElement('canvas')
    c.width = c.height = size
    const g = c.getContext('2d')!
    g.fillStyle = color
    g.strokeStyle = '#fff'
    g.lineWidth = 3
    g.beginPath(); g.roundRect(2, 2, size - 4, size - 4, 8); g.fill(); g.stroke()
    m.addImage(id, g.getImageData(0, 0, size, size), { pixelRatio: 2 })
  }
}

/** Punkty kwadracików. `extra` = powtórka numeru, widoczna dopiero po przybliżeniu. */
export function badgePoints(routes: Route[]): FeatureCollection<Point> {
  const seen = new Set<string>()
  return {
    type: 'FeatureCollection',
    // od najdłuższych: główny kwadracik numeru ląduje na największym kawałku
    features: routes.filter((r) => r.ref && r.ref.length <= 4).sort((a, b) => b.length - a.length).flatMap((r) => {
      const repeated = seen.has(r.ref)
      seen.add(r.ref)
      const path = new RoutePath(r.coords)
      return (r.length > LONG_M ? [0.5, 0.2, 0.8] : [0.5]).map((part, order) => {
        const [lon, lat] = path.at(path.length * part)
        return {
          type: 'Feature' as const,
          geometry: { type: 'Point' as const, coordinates: [lon, lat] },
          properties: {
            route: r.id, ref: r.ref, extra: repeated || order > 0, icon: `badge-${r.difficulty in DIFF_HEX ? r.difficulty : 'unknown'}`,
            // mniejsza liczba = ważniejszy: najpierw środki, od najdłuższych tras
            sort: order * 1e6 - r.length,
          },
        }
      })
    }),
  }
}
