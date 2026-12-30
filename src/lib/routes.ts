import type { FeatureCollection } from 'geojson'
import { distM } from './geo'

/** Punkt trasy: [lon, lat, m n.p.m.] — wysokości brak w starszych paczkach. */
type Pt = number[]

export type Route = {
  id: string
  resortId: string
  name: string
  ref: string
  difficulty: string
  coords: Pt[]
  osmIds: number[]
  length: number
  /** null, gdy paczka nie ma wysokości */
  top: number | null
  bottom: number | null
}

type Piece = { coords: Pt[]; osmId: number; difficulty: string; length: number }

const JOIN_M = 40 // tyle może dzielić koniec odcinka od początku następnego
const FLAT_M = 5 // przy mniejszej różnicy wysokości nie wiemy, w którą stronę się jedzie
const MAX_STEPS = 20000 // bezpiecznik dla mocno rozgałęzionych tras

const gap = (a: Pt, b: Pt) => distM(a[1], a[0], b[1], b[0])
const lengthOf = (c: Pt[]) => c.reduce((s, p, i) => (i ? s + gap(c[i - 1], p) : 0), 0)
const drop = (c: Pt[]) => (c[0][2] ?? 0) - (c[c.length - 1][2] ?? 0)

/** Najdłuższy ciąg odcinków jadących jeden za drugim (OSM dzieli trasę na kawałki). */
function longestChain(pieces: Piece[]): Piece[] {
  // płaskie odcinki mogą być narysowane pod prąd — próbujemy obu kierunków
  const nodes = pieces.flatMap((p, i) => {
    const down = drop(p.coords) < -FLAT_M ? { ...p, coords: [...p.coords].reverse() } : p
    return Math.abs(drop(p.coords)) <= FLAT_M
      ? [{ i, p: down }, { i, p: { ...p, coords: [...p.coords].reverse() } }]
      : [{ i, p: down }]
  })
  const next = nodes.map((a) => nodes.filter((b) => b.i !== a.i && gap(a.p.coords[a.p.coords.length - 1], b.p.coords[0]) < JOIN_M))
  const indexOf = new Map(nodes.map((n, k) => [n, k]))
  let best: Piece[] = []
  let bestLen = 0
  let steps = 0
  const used = new Set<number>()
  const path: Piece[] = []
  const walk = (k: number, len: number) => {
    const n = nodes[k]
    used.add(n.i); path.push(n.p)
    const total = len + n.p.length
    if (total > bestLen) { bestLen = total; best = [...path] }
    for (const b of next[k]) {
      if (++steps > MAX_STEPS) break
      if (!used.has(b.i)) walk(indexOf.get(b)!, total)
    }
    used.delete(n.i); path.pop()
  }
  nodes.forEach((_, k) => walk(k, 0))
  return best
}

export function buildRoutes(fc: FeatureCollection, resortId: string): Route[] {
  const groups = new Map<string, { name: string; ref: string; pieces: Piece[] }>()
  for (const f of fc.features) {
    if (f.properties?.kind !== 'run' || f.geometry.type !== 'LineString') continue
    const coords = f.geometry.coordinates
    const ends = [coords[0], coords[coords.length - 1]]
    if (ends[0][0] === ends[1][0] && ends[0][1] === ends[1][1]) continue // obrys stoku, nie zjazd
    const osmId = Number(f.properties.osm_id)
    const rawName = String(f.properties.name ?? '')
    // w OSM numer bywa wpisany jako nazwa
    const ref = String(f.properties.ref ?? (/^\d+\w?$/.test(rawName) ? rawName : ''))
    const name = rawName === ref ? '' : rawName
    const key = name || ref ? `${ref}|${name}` : `#${osmId}`
    const g = groups.get(key) ?? { name, ref, pieces: [] }
    g.pieces.push({ coords, osmId, difficulty: String(f.properties.difficulty ?? 'unknown'), length: lengthOf(coords) })
    groups.set(key, g)
  }

  const routes: Route[] = []
  for (const { name, ref, pieces } of groups.values()) {
    let left = pieces
    while (left.length) {
      const chain = longestChain(left)
      if (!chain.length) break // same odcinki o zerowej długości
      const ids = chain.map((p) => p.osmId)
      left = left.filter((p) => !ids.includes(p.osmId))
      const coords = chain.flatMap((p) => p.coords)
      // trudność z najdłuższego kawałka
      const byDiff = new Map<string, number>()
      chain.forEach((p) => byDiff.set(p.difficulty, (byDiff.get(p.difficulty) ?? 0) + p.length))
      const ele = coords.map((c) => c[2]).filter((z) => z !== undefined)
      routes.push({
        id: `${resortId}:${ids[0]}`, resortId, name, ref, coords, osmIds: ids,
        difficulty: [...byDiff].sort((a, b) => b[1] - a[1])[0][0],
        length: lengthOf(coords),
        top: ele.length ? Math.max(...ele) : null, bottom: ele.length ? Math.min(...ele) : null,
      })
    }
  }
  return routes.sort((a, b) =>
    Number(!a.ref) - Number(!b.ref) || a.ref.localeCompare(b.ref, 'pl', { numeric: true })
    || a.name.localeCompare(b.name, 'pl') || b.length - a.length)
}

export const routeTitle = (r: Route) => r.name || (r.ref ? `Trasa ${r.ref}` : 'Trasa bez nazwy')

export const km = (m: number) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1).replace('.', ',')} km`)

/** Do wyszukiwania: bez wielkości liter i znaków diakrytycznych („grossarl” znajdzie „Großarl”). */
export const plain = (s: string) =>
  s.toLowerCase().replace(/ł/g, 'l').replace(/ß/g, 'ss').normalize('NFD').replace(/[\u0300-\u036f]/g, '')

// ── przejazd ──

const STEP = 10 // m między próbkami

/** Trasa równo próbkowana i lekko wygładzona: pozycja, kierunek i wysokość w dowolnym metrze. */
export class RoutePath {
  readonly length: number
  private pts: Pt[] = []

  constructor(coords: Pt[]) {
    const raw: Pt[] = []
    const total = lengthOf(coords)
    const n = Math.max(1, Math.round(total / STEP))
    let i = 0
    let before = 0
    for (let k = 0; k <= n; k++) {
      const want = (total * k) / n
      let seg = gap(coords[i], coords[i + 1])
      while (i < coords.length - 2 && before + seg < want) { before += seg; i++; seg = gap(coords[i], coords[i + 1]) }
      const t = seg ? Math.min(1, (want - before) / seg) : 0
      raw.push(coords[i].map((v, d) => v + ((coords[i + 1][d] ?? v) - v) * t))
    }
    // okno zwęża się przy końcach, więc start i meta zostają na miejscu
    this.pts = raw.map((_, k) => {
      const w = Math.min(2, k, raw.length - 1 - k)
      const win = raw.slice(k - w, k + w + 1)
      return raw[k].map((_, d) => win.reduce((s, p) => s + p[d], 0) / win.length)
    })
    this.length = total
  }

  at(m: number): Pt {
    const f = (Math.max(0, Math.min(this.length, m)) / (this.length || 1)) * (this.pts.length - 1)
    const i = Math.min(Math.floor(f), this.pts.length - 2)
    return this.pts[i].map((v, d) => v + (this.pts[i + 1][d] - v) * (f - i))
  }

  /** Azymut jazdy: patrzy trochę wstecz i dalej w przód, żeby kamera nie szarpała. */
  bearing(m: number): number {
    const a = this.at(m - 40)
    const b = this.at(m + 90)
    return (Math.atan2((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1]) * 180) / Math.PI
  }

  /** Nachylenie w % (dodatnie = w dół) albo null bez danych o wysokości. */
  slope(m: number, window = 30): number | null {
    const from = Math.max(0, m - window)
    const to = Math.min(this.length, m + window)
    const a = this.at(from)[2]
    const b = this.at(to)[2]
    return a === undefined || b === undefined || to <= from ? null : ((a - b) / (to - from)) * 100
  }

  profile(): number[] | null {
    return this.pts[0][2] === undefined ? null : this.pts.map((p) => p[2])
  }
}
