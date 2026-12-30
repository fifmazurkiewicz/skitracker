import * as THREE from 'three'

type P2 = [number, number]

export type Trail = { label: string; ref: string; color: string; pts: P2[] }
/** Odbicie na inną trasę: metr naszego zjazdu i strona (1 = w prawo, -1 = w lewo). */
export type Exit = { m: number; side: 1 | -1; trail: Trail }

const TOUCH_M = 25 // bliżej niż tyle = trasy się stykają
const GONE_M = 60 // tak daleko musi odejść, żeby to był rozjazd, a nie równoległy pas
const SAME_M = 150 // ta sama trasa nie dostaje drugiej tablicy tuż obok

function resample(pts: P2[], step: number): P2[] {
  const out: P2[] = pts.slice(0, 1)
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1], [bx, bz] = pts[i]
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step))
    for (let q = 1; q <= n; q++) out.push([ax + ((bx - ax) * q) / n, az + ((bz - az) * q) / n])
  }
  return out
}

/** Miejsca, w których z naszej trasy można zjechać na inną. `line` to równo próbkowana oś co `step` metrów. */
export function findExits(line: { x: number; z: number }[], step: number, trails: Trail[]): Exit[] {
  const xs = line.map((p) => p.x), zs = line.map((p) => p.z)
  const box = [Math.min(...xs) - TOUCH_M, Math.max(...xs) + TOUCH_M, Math.min(...zs) - TOUCH_M, Math.max(...zs) + TOUCH_M]
  const closest = ([x, z]: P2) => {
    let i = -1, d = Infinity
    if (x >= box[0] && x <= box[1] && z >= box[2] && z <= box[3]) line.forEach((p, k) => {
      const q = Math.hypot(p.x - x, p.z - z)
      if (q < d) { d = q; i = k }
    })
    return { i, d }
  }
  const found: Exit[] = []
  for (const trail of trails) {
    const pts = resample(trail.pts, 10) // trasy są ułożone z góry na dół
    const near = pts.map(closest)
    for (let k = 0; k < pts.length - 1; k++) {
      if (near[k].d >= TOUCH_M || near[k + 1].d < TOUCH_M) continue
      // odchodzi naprawdę, czy tylko na chwilę się odsuwa?
      let far = -1
      for (let q = k + 1; q < pts.length && near[q].d >= TOUCH_M; q++) if (near[q].d > GONE_M) { far = q; break }
      if (far < 0) continue
      const i = near[k].i
      const a = line[Math.max(0, i - 2)], b = line[Math.min(line.length - 1, i + 2)]
      const l = Math.hypot(b.x - a.x, b.z - a.z) || 1
      const cross = (pts[far][0] - line[i].x) * (-(b.z - a.z) / l) + (pts[far][1] - line[i].z) * ((b.x - a.x) / l)
      const m = i * step
      if (m < 30 || m > (line.length - 1) * step - 30) continue // start i meta to nie rozjazd
      if (!found.some((e) => e.trail.label === trail.label && Math.abs(e.m - m) < SAME_M)) {
        found.push({ m, side: cross >= 0 ? 1 : -1, trail })
      }
    }
  }
  return found.sort((a, b) => a.m - b.m)
}

function texture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) {
  const c = document.createElement('canvas')
  c.width = w; c.height = h
  draw(c.getContext('2d')!)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  return t
}

function disc(g: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, text: string) {
  g.fillStyle = '#fff'; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill()
  g.fillStyle = color; g.beginPath(); g.arc(x, y, r * 0.87, 0, 7); g.fill()
  g.fillStyle = '#fff'; g.font = `bold ${r * (text.length > 2 ? 0.72 : 1.05)}px sans-serif`
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, x, y + r * 0.07)
}

/** Okrągły znacznik trasy z numerem (bez numeru: sam kolor trudności). */
export const markerTexture = (ref: string, color: string) =>
  texture(128, 128, (g) => disc(g, 64, 64, 63, color, ref.slice(0, 4)))

/** Tablica: numer w kolorze trasy, nazwa i opcjonalna strzałka. */
export const boardTexture = (ref: string, color: string, label: string, note: string) =>
  texture(512, 160, (g) => {
    g.fillStyle = '#14202e'; g.fillRect(0, 0, 512, 160)
    g.strokeStyle = '#fff'; g.lineWidth = 6; g.strokeRect(3, 3, 506, 154)
    disc(g, 80, 80, 58, color, ref.slice(0, 4))
    g.fillStyle = '#fff'; g.textAlign = 'left'; g.textBaseline = 'middle'
    g.font = 'bold 52px sans-serif'
    g.fillText(label, 156, note ? 58 : 82, 338)
    if (note) {
      g.font = '40px sans-serif'; g.fillStyle = '#b9cde6'
      g.fillText(note, 156, 114, 338)
    }
  })
