import type { FeatureCollection } from 'geojson'

export type SnapInfo = { text: string; kind: 'run' | 'lift'; distance: number }

type Seg = { ax: number; ay: number; bx: number; by: number; f: number }

export const DIFF: Record<string, string> = {
  novice: 'zielona', easy: 'niebieska', intermediate: 'czerwona',
  advanced: 'czarna', expert: 'czarna (ekspert)', freeride: 'freeride',
}
/** Kolory tras: mapa, wyszukiwarka i karta trasy. */
export const DIFF_HEX: Record<string, string> = {
  novice: '#2e9e44', easy: '#2266e0', intermediate: '#d42a2a',
  advanced: '#111111', expert: '#111111', freeride: '#f08c00', unknown: '#7a7a7a',
}
const LIFT: Record<string, string> = {
  gondola: 'Gondola', cable_car: 'Kolej linowa', chair_lift: 'Krzesełko',
  mixed_lift: 'Kolej', drag_lift: 'Orczyk', 't-bar': 'Orczyk', 'j-bar': 'Orczyk',
  platter: 'Talerzyk', rope_tow: 'Wyciąg linowy', magic_carpet: 'Taśma',
}

/** Dopasowuje pozycję do najbliższej trasy / wyciągu (płaska projekcja wokół środka ośrodka). */
export class Snapper {
  private segs: Seg[] = []
  private props: Record<string, unknown>[] = []
  private kx: number
  private lon0: number
  private lat0: number

  constructor(fc: FeatureCollection, center: [number, number]) {
    this.lon0 = center[0]
    this.lat0 = center[1]
    this.kx = 111320 * Math.cos((this.lat0 * Math.PI) / 180)
    fc.features.forEach((f, i) => {
      this.props[i] = (f.properties ?? {}) as Record<string, unknown>
      const g = f.geometry
      const lines = g.type === 'LineString' ? [g.coordinates]
        : g.type === 'MultiLineString' || g.type === 'Polygon' ? g.coordinates : []
      for (const line of lines) {
        for (let j = 0; j < line.length - 1; j++) {
          const [ax, ay] = this.p(line[j][0], line[j][1])
          const [bx, by] = this.p(line[j + 1][0], line[j + 1][1])
          this.segs.push({ ax, ay, bx, by, f: i })
        }
      }
    })
  }

  private p(lon: number, lat: number): [number, number] {
    return [(lon - this.lon0) * this.kx, (lat - this.lat0) * 110540]
  }

  nearest(lon: number, lat: number, maxM = 50): SnapInfo | null {
    const [px, py] = this.p(lon, lat)
    let best = Infinity
    let bf = -1
    for (const s of this.segs) {
      const dx = s.bx - s.ax
      const dy = s.by - s.ay
      const l2 = dx * dx + dy * dy
      let t = l2 ? ((px - s.ax) * dx + (py - s.ay) * dy) / l2 : 0
      t = Math.max(0, Math.min(1, t))
      const ex = s.ax + t * dx - px
      const ey = s.ay + t * dy - py
      const d = ex * ex + ey * ey
      if (d < best) { best = d; bf = s.f }
    }
    const dist = Math.sqrt(best)
    if (bf < 0 || dist > maxM) return null
    const pr = this.props[bf]
    const label = String(pr.label ?? '')
    if (pr.kind === 'lift') {
      const t = LIFT[String(pr.lift_type)] ?? 'Wyciąg'
      return { kind: 'lift', distance: dist, text: label ? `${t} ${label}` : t }
    }
    const diff = DIFF[String(pr.difficulty)]
    const name = label ? `Trasa ${label}` : 'Trasa'
    return { kind: 'run', distance: dist, text: diff ? `${name} (${diff})` : name }
  }
}
