import type { FeatureCollection } from 'geojson'
import type { ResortMeta } from '../types'
import { api } from './api'
import { distM } from './geo'

// Szukanie ośrodka po nazwie (Nominatim) i wyznaczanie jego obszaru z tras i wyciągów (Overpass).
// Telefon pyta wprost, dopiero po dotknięciu przycisku — zgodnie z zasadami tych darmowych serwerów.

export type Place = { id: string; label: string; detail: string; region: string; country: string; lat: number; lon: number }

export async function findPlaces(query: string): Promise<Place[]> {
  const q = new URLSearchParams({ q: query, format: 'jsonv2', addressdetails: '1', limit: '6', 'accept-language': 'pl' })
  // odmowa przeciążonego serwera wygląda w przeglądarce jak brak sieci, stąd ponawianie także po wyjątku
  let r: Response | null = null
  for (let i = 0; i < 3 && !r?.ok; i++) {
    if (i) await new Promise((ok) => setTimeout(ok, 1500 * i)) // limit serwera: 1 zapytanie na sekundę
    r = await fetch(`https://nominatim.openstreetmap.org/search?${q}`, { signal: AbortSignal.timeout(15000) }).catch(() => null)
  }
  if (!r?.ok) throw new Error(navigator.onLine ? 'search_failed' : 'network')
  type Hit = { place_id: number; lat: string; lon: string; name: string; display_name: string; address?: Record<string, string> }
  const seen = new Set<string>()
  return ((await r.json()) as Hit[]).map((h) => ({
    id: String(h.place_id), label: h.name || h.display_name.split(',')[0], detail: h.display_name.split(', ').slice(1).join(', '),
    region: h.address?.state ?? h.address?.county ?? h.address?.country ?? '',
    country: (h.address?.country_code ?? '').toUpperCase(), lat: Number(h.lat), lon: Number(h.lon),
  })).filter((p) => {
    // ta sama miejscowość bywa w wynikach kilka razy (gmina, wieś, stacja)
    const key = `${p.label}|${p.lat.toFixed(1)}|${p.lon.toFixed(1)}`
    return p.country.length === 2 && !seen.has(key) && !!seen.add(key)
  })
}

const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter']
const RADIUS = 12000

export type Way = { run: boolean; difficulty: string; line: number[][]; box: number[] }

export async function waysAround(p: Place): Promise<Way[]> {
  const near = `(around:${RADIUS},${p.lat},${p.lon})`
  const data = `[out:json][timeout:40];(way["piste:type"="downhill"]${near};way["aerialway"]["aerialway"!~"^(station|pylon|goods|zip_line|canopy)$"]${near};);out tags geom qt;`
  for (let i = 0; i < 10; i++) {
    try {
      const r = await fetch(OVERPASS[i % 2], { method: 'POST', body: new URLSearchParams({ data }), signal: AbortSignal.timeout(45000) })
      if (r.ok) {
        type El = { tags?: Record<string, string>; geometry?: { lon: number; lat: number }[] }
        return ((await r.json()) as { elements: El[] }).elements.filter((e) => e.geometry && e.geometry.length > 1).map((e) => {
          const line = e.geometry!.map((g) => [g.lon, g.lat])
          const xs = line.map((c) => c[0]), ys = line.map((c) => c[1])
          return { run: !e.tags?.aerialway, difficulty: e.tags?.['piste:difficulty'] ?? 'unknown', line,
            box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] }
        })
      }
    } catch { /* następny serwer */ }
    // przeciążony serwer odrzuca od razu, a chwilę później odpowiada
    await new Promise((ok) => setTimeout(ok, 700 + i * 300))
  }
  throw new Error('overpass_busy')
}

export type Area = { bbox: [number, number, number, number]; runs: number; lifts: number; ways: Way[]; tooBig: boolean; cut: boolean }

/**
 * Kolejne wielkości obszaru. reach: jak daleko od siebie mogą leżeć trasy tego samego ośrodka,
 * within: promień wokół miejsca (najmniejszy rozmiar rozdziela ośrodki połączone wyciągami).
 */
export const SIZES = [
  { reach: 150, within: 5000 }, { reach: 150, within: RADIUS }, { reach: 1000, within: RADIUS }, { reach: 2500, within: RADIUS },
]

/** Grupa połączonych tras i wyciągów najbliższa wybranemu miejscu. */
export function areaFor(all: Way[], p: Place, { reach, within }: (typeof SIZES)[number]): Area | null {
  const ways = within < RADIUS
    ? all.filter((w) => { const c = w.line[Math.floor(w.line.length / 2)]; return distM(p.lat, p.lon, c[1], c[0]) < within })
    : all
  const kx = 111320 * Math.cos((p.lat * Math.PI) / 180)
  const ky = 110540
  // punkty co ok. 100 m na każdej linii, w kratkach wielkości `reach`: sąsiadów szukamy tylko obok
  const cells = new Map<string, { x: number; y: number; w: number }[]>()
  const parent = ways.map((_, k) => k)
  const root = (k: number): number => { while (parent[k] !== k) k = parent[k] = parent[parent[k]]; return k }
  ways.forEach((way, w) => {
    const pts = way.line.flatMap((c, k) => {
      const x = c[0] * kx, y = c[1] * ky
      const prev = way.line[k - 1]
      if (!prev) return [{ x, y, w }]
      const dx = prev[0] * kx - x, dy = prev[1] * ky - y
      const n = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 100))
      return Array.from({ length: n }, (_, q) => ({ x: x + (dx * q) / n, y: y + (dy * q) / n, w }))
    })
    for (const pt of pts) {
      const cx = Math.floor(pt.x / reach), cy = Math.floor(pt.y / reach)
      for (let a = cx - 1; a <= cx + 1; a++) for (let b = cy - 1; b <= cy + 1; b++) {
        for (const o of cells.get(`${a},${b}`) ?? []) {
          if (root(o.w) !== root(w) && Math.hypot(o.x - pt.x, o.y - pt.y) < reach) parent[root(w)] = root(o.w)
        }
      }
      const key = `${cx},${cy}`
      const cell = cells.get(key)
      if (cell) cell.push(pt)
      else cells.set(key, [pt])
    }
  })
  const byRoot = new Map<number, Way[]>()
  ways.forEach((way, k) => byRoot.set(root(k), [...(byRoot.get(root(k)) ?? []), way]))
  const groups = [...byRoot.values()]
  const dist = (g: Way[]) => Math.min(...g.flatMap((w) => w.line.map((c) => distM(p.lat, p.lon, c[1], c[0]))))
  // pojedyncza ośla łączka we wsi nie powinna wygrać z prawdziwym ośrodkiem tuż obok
  const rank = (g: Way[]) => dist(g) - Math.min(5000, g.filter((w) => w.run).length * 250)
  const best = groups.filter((g) => g.some((w) => w.run)).sort((a, b) => rank(a) - rank(b))[0]
  if (!best) return null
  const pad = 0.004
  const bbox: Area['bbox'] = [Math.min(...best.map((w) => w.box[0])) - pad, Math.min(...best.map((w) => w.box[1])) - pad,
    Math.max(...best.map((w) => w.box[2])) + pad, Math.max(...best.map((w) => w.box[3])) + pad]
  return { bbox, ways: best, runs: best.filter((w) => w.run).length, lifts: best.filter((w) => !w.run).length,
    // trasy sięgają granicy wyszukiwania, więc dalej może być ich więcej
    cut: best.some((w) => w.line.some((c) => distM(p.lat, p.lon, c[1], c[0]) > RADIUS)),
    tooBig: bbox[2] - bbox[0] > 0.6 || bbox[3] - bbox[1] > 0.4 }
}

export const areaGeoJson = (a: Area): FeatureCollection => ({
  type: 'FeatureCollection',
  features: [
    ...a.ways.map((w) => ({ type: 'Feature' as const, properties: { kind: w.run ? 'run' : 'lift', difficulty: w.difficulty },
      geometry: { type: 'LineString' as const, coordinates: w.line } })),
    { type: 'Feature', properties: { kind: 'area' }, geometry: { type: 'Polygon', coordinates: [[
      [a.bbox[0], a.bbox[1]], [a.bbox[2], a.bbox[1]], [a.bbox[2], a.bbox[3]], [a.bbox[0], a.bbox[3]], [a.bbox[0], a.bbox[1]]]] } },
  ],
})

/** Ośrodek z naszej listy, który już obejmuje większość tego obszaru. */
export function alreadyCovered([w, s, e, n]: Area['bbox'], resorts: ResortMeta[]): ResortMeta | undefined {
  return resorts.find(({ bbox: b }) => {
    const common = Math.max(0, Math.min(e, b[2]) - Math.max(w, b[0])) * Math.max(0, Math.min(n, b[3]) - Math.max(s, b[1]))
    return common / ((e - w) * (n - s)) > 0.6
  })
}

export type ResortJob = { job: string; resort_id: string; area: string; status: 'running' | 'built' | 'failed'; failed_step: string | null; created: number }
export type NewResort = { area: string; region: string; country: string; bbox: number[]; password: string }

export const listJobs = () => api<ResortJob[]>('/api/resorts/jobs')
export const startJob = (r: NewResort) => api<ResortJob>('/api/resorts/jobs', r)
