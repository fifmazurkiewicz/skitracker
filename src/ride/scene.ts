import * as THREE from 'three'
import type { FeatureCollection } from 'geojson'
import type { RiderProfile } from '../lib/rider'
import { buildRoutes, km, routeTitle, type Route } from '../lib/routes'
import { DIFF, DIFF_HEX } from '../lib/snap'
import { createCarriers, type Cable } from './lifts'
import { createRider } from './rider'
import { boardTexture, findExits, markerTexture } from './signs'
import { Terrain } from './terrain'

const PISTE = 15 // połowa szerokości wyrównanego stoku
const EDGE = 38 // tu wyrównanie przechodzi w naturalny teren
const MARGIN = 620 // dokładny teren wokół trasy
const FAR_M = 14000
const CELL = 9 // siatka dokładnego terenu
const TREE_M = 420
const MAX_TREES = 15000
const TRAIL = 70

type P2 = [number, number]

/** Powtarzalny szum 0–1 dla danego miejsca: las wygląda tak samo za każdym razem. */
const hash = (a: number, b: number, k = 0) => {
  const s = Math.sin(a * 127.1 + b * 311.7 + k * 74.7) * 43758.5453
  return s - Math.floor(s)
}
const smooth = (a: number, b: number, v: number) => {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** Oś zjazdu w metrach, próbkowana co ~5 m, wygładzona jak tor jazdy. */
class Line {
  readonly pts: { x: number; z: number; h: number }[]
  readonly step: number
  readonly length: number
  private grid = new Map<string, number[]>()

  constructor(raw: P2[], ground: (x: number, z: number) => number) {
    const cum = [0]
    for (let i = 1; i < raw.length; i++) cum.push(cum[i - 1] + Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]))
    const total = cum[cum.length - 1]
    const n = Math.max(4, Math.round(total / 5))
    let j = 0
    const even = Array.from({ length: n + 1 }, (_, k) => {
      const d = (total * k) / n
      while (j < raw.length - 2 && cum[j + 1] < d) j++
      const t = (d - cum[j]) / (cum[j + 1] - cum[j] || 1)
      return [raw[j][0] + (raw[j + 1][0] - raw[j][0]) * t, raw[j][1] + (raw[j + 1][1] - raw[j][1]) * t]
    })
    const blur = (v: number[], w: number) => v.map((_, i) => {
      const r = Math.min(w, i, v.length - 1 - i)
      let s = 0
      for (let q = i - r; q <= i + r; q++) s += v[q]
      return s / (2 * r + 1)
    })
    const xs = blur(blur(even.map((p) => p[0]), 4), 3)
    const zs = blur(blur(even.map((p) => p[1]), 4), 3)
    const hs = blur(blur(xs.map((x, i) => ground(x, zs[i])), 5), 4)
    this.pts = xs.map((x, i) => ({ x, z: zs[i], h: hs[i] }))
    this.length = total
    this.step = total / n
    this.pts.forEach((p, i) => {
      const key = `${Math.floor(p.x / EDGE)},${Math.floor(p.z / EDGE)}`
      const cell = this.grid.get(key)
      if (cell) cell.push(i)
      else this.grid.set(key, [i])
    })
  }

  /** Punkt w metrze m (Catmull-Rom). */
  at(m: number) {
    const f = Math.max(0, Math.min(this.pts.length - 1.0001, m / this.step))
    const i = Math.floor(f)
    const t = f - i
    const p = (k: number) => this.pts[Math.max(0, Math.min(this.pts.length - 1, k))]
    const [a, b, c, d] = [p(i - 1), p(i), p(i + 1), p(i + 2)]
    const cr = (q: 'x' | 'z' | 'h') => 0.5 * (2 * b[q] + (c[q] - a[q]) * t + (2 * a[q] - 5 * b[q] + 4 * c[q] - d[q]) * t * t
      + (3 * b[q] - a[q] - 3 * c[q] + d[q]) * t * t * t)
    return { x: cr('x'), z: cr('z'), h: cr('h') }
  }

  /** Kierunek jazdy (jednostkowy). */
  dir(m: number, w = 6): P2 {
    const a = this.at(Math.max(0, m - w))
    const b = this.at(Math.min(this.length, m + w))
    const l = Math.hypot(b.x - a.x, b.z - a.z) || 1
    return [(b.x - a.x) / l, (b.z - a.z) / l]
  }

  /** Najbliższy punkt osi w promieniu EDGE: odległość i wysokość osi. */
  nearest(x: number, z: number): { d: number; h: number } | null {
    const cx = Math.floor(x / EDGE)
    const cz = Math.floor(z / EDGE)
    let best = Infinity
    let bi = -1
    for (let i = cx - 1; i <= cx + 1; i++) for (let j = cz - 1; j <= cz + 1; j++) {
      for (const k of this.grid.get(`${i},${j}`) ?? []) {
        const d = (this.pts[k].x - x) ** 2 + (this.pts[k].z - z) ** 2
        if (d < best) { best = d; bi = k }
      }
    }
    if (bi < 0) return null
    // rzut na sąsiedni odcinek, żeby wysokość nie skakała co 5 m
    let res = { d: Math.sqrt(best), h: this.pts[bi].h }
    for (const k of [bi - 1, bi]) {
      const a = this.pts[k], b = this.pts[k + 1]
      if (!a || !b) continue
      const dx = b.x - a.x, dz = b.z - a.z
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)))
      const d = Math.hypot(a.x + dx * t - x, a.z + dz * t - z)
      if (d <= res.d) res = { d, h: a.h + (b.h - a.h) * t }
    }
    return res
  }
}

function groomedTexture() {
  const c = document.createElement('canvas')
  c.width = c.height = 128
  const g = c.getContext('2d')!
  g.fillStyle = '#f7faff'
  g.fillRect(0, 0, 128, 128)
  for (let x = 0; x < 128; x += 8) { // sztruks po ratraku
    g.fillStyle = 'rgba(120,150,200,.17)'; g.fillRect(x, 0, 3, 128)
    g.fillStyle = 'rgba(255,255,255,.9)'; g.fillRect(x + 4, 0, 2, 128)
  }
  for (let i = 0; i < 260; i++) {
    g.fillStyle = `rgba(${i % 2 ? '255,255,255' : '150,175,210'},.35)`
    g.fillRect(hash(i, 1) * 128, hash(i, 2) * 128, 2, 3)
  }
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  return t
}

function treeGeometry() {
  // pień i trzy piętra gałęzi; kolor w wierzchołkach: śnieg na górze każdego piętra
  const pos: number[] = []
  const col: number[] = []
  const green = new THREE.Color('#1c3a29')
  const snow = new THREE.Color('#dfe9f2')
  const bark = new THREE.Color('#4a3a2e')
  const cone = (y0: number, y1: number, r0: number, r1: number, sides: number, a: THREE.Color, b: THREE.Color) => {
    for (let i = 0; i < sides; i++) {
      const p = (k: number, r: number, y: number) => [Math.cos((k / sides) * 6.2832) * r, y, Math.sin((k / sides) * 6.2832) * r]
      pos.push(...p(i, r0, y0), ...p(i, r1, y1), ...p(i + 1, r0, y0))
      col.push(...a.toArray(), ...b.toArray(), ...a.toArray())
      if (r1 > 0) {
        pos.push(...p(i + 1, r0, y0), ...p(i, r1, y1), ...p(i + 1, r1, y1))
        col.push(...a.toArray(), ...b.toArray(), ...b.toArray())
      }
    }
  }
  cone(-0.1, 0.16, 0.022, 0.018, 4, bark, bark)
  cone(0.1, 0.5, 0.2, 0.045, 6, green, green.clone().lerp(snow, 0.25))
  cone(0.36, 0.76, 0.15, 0.03, 6, green, green.clone().lerp(snow, 0.35))
  cone(0.62, 1, 0.1, 0, 6, green, green.clone().lerp(snow, 0.75))
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  g.computeVertexNormals()
  return g
}

export class NoTerrain extends Error {}

export type RideScene = {
  length: number
  /** Ustawia przejazd w metrze m; dt = sekundy od poprzedniej klatki, null = przeskok. */
  update: (m: number, speed: number, dt: number | null) => void
  dispose: () => void
}

export async function createRideScene(host: HTMLElement, route: Route, resort: FeatureCollection,
  rider: RiderProfile, jacket: string): Promise<RideScene> {
  const lons = route.coords.map((c) => c[0])
  const lats = route.coords.map((c) => c[1])
  const mid = (v: number[]) => (Math.min(...v) + Math.max(...v)) / 2
  const terrain = new Terrain(mid(lons), mid(lats))
  const raw = route.coords.map((c) => terrain.local(c[0], c[1]))
  const x0 = Math.min(...raw.map((p) => p[0])) - MARGIN, x1 = Math.max(...raw.map((p) => p[0])) + MARGIN
  const z0 = Math.min(...raw.map((p) => p[1])) - MARGIN, z1 = Math.max(...raw.map((p) => p[1])) + MARGIN
  if (!(await terrain.load(x0, z0, x1, z1, FAR_M))) throw new NoTerrain()

  const dem = (x: number, z: number) => terrain.near(x, z) ?? 0
  const line = new Line(raw, dem)
  /** Wysokość śniegu: naturalny teren, a przy osi wyrównany stok. */
  const ground = (x: number, z: number) => {
    const n = line.nearest(x, z)
    const h = dem(x, z)
    return n && n.d < EDGE ? n.h + (h - n.h) * smooth(PISTE, EDGE, n.d) : h
  }

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  renderer.shadowMap.enabled = true
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.3
  host.appendChild(renderer.domElement)

  const scene = new THREE.Scene()
  const haze = new THREE.Color('#cfe0f0')
  scene.fog = new THREE.Fog(haze, 500, 15000)
  const camera = new THREE.PerspectiveCamera(62, 1, 0.3, 40000)
  scene.add(new THREE.HemisphereLight('#cfe2ff', '#e6ecf5', 1.7))
  const sun = new THREE.DirectionalLight('#ffedd0', 3.1)
  sun.castShadow = true
  sun.shadow.mapSize.set(1024, 1024)
  sun.shadow.bias = -0.0006
  sun.shadow.normalBias = 0.05
  Object.assign(sun.shadow.camera, { left: -26, right: 26, top: 26, bottom: -26, near: 1, far: 220 })
  // słońce w południe zimą: od południa, dość nisko
  const sunDir = new THREE.Vector3(0.45, 0.62, 0.65).normalize()
  scene.add(sun, sun.target)

  const sky = new THREE.Mesh(new THREE.SphereGeometry(30000, 24, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { low: { value: haze }, high: { value: new THREE.Color('#3f7fc8') } },
    vertexShader: 'varying float h; void main(){ h = normalize(position).y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
    fragmentShader: 'uniform vec3 low; uniform vec3 high; varying float h; void main(){ gl_FragColor = vec4(mix(low, high, smoothstep(-.02,.55,h)),1.); \n#include <colorspace_fragment>\n }',
  }))
  scene.add(sky)

  // ── odległe góry ──
  const snowC = new THREE.Color('#f3f7fc')
  const woodC = new THREE.Color('#2c4a38')
  const rockC = new THREE.Color('#9aa3ad')
  const mesh = (ax: number, az: number, bx: number, bz: number, cell: number,
    h: (x: number, z: number) => number, color: (x: number, z: number, y: number, slope: number) => THREE.Color) => {
    const nx = Math.ceil((bx - ax) / cell), nz = Math.ceil((bz - az) / cell)
    const pos = new Float32Array((nx + 1) * (nz + 1) * 3)
    const col = new Float32Array(pos.length)
    for (let j = 0, k = 0; j <= nz; j++) for (let i = 0; i <= nx; i++, k += 3) {
      const x = ax + i * cell, z = az + j * cell
      pos[k] = x; pos[k + 1] = h(x, z); pos[k + 2] = z
    }
    const row = (nx + 1) * 3
    for (let j = 0, k = 0; j <= nz; j++) for (let i = 0; i <= nx; i++, k += 3) {
      const gx = i < nx ? pos[k + 4] - pos[k + 1] : pos[k + 1] - pos[k - 2]
      const gz = j < nz ? pos[k + row + 1] - pos[k + 1] : pos[k + 1] - pos[k - row + 1]
      color(pos[k], pos[k + 2], pos[k + 1], Math.hypot(gx, gz) / cell).toArray(col, k)
    }
    const idx = new Uint32Array(nx * nz * 6)
    for (let j = 0, k = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1
      idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    g.setAttribute('color', new THREE.BufferAttribute(col, 3))
    g.setIndex(new THREE.BufferAttribute(idx, 1))
    g.computeVertexNormals()
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }))
    scene.add(m)
    return m
  }
  const c = new THREE.Color()
  // granica lasu ok. 1800 m w Alpach i 1300 m w Beskidach — tylko dla dalekiego tła bez maski lasu
  const treeLine = mid(lats) > 48.5 ? 1300 : 1800
  mesh(x0 - FAR_M, z0 - FAR_M, x1 + FAR_M, z1 + FAR_M, 130, (x, z) => {
    const h = terrain.far(x, z) ?? 0
    // pod dokładnym terenem schowane głębiej
    const inside = Math.min(x - x0, x1 - x, z - z0, z1 - z)
    return h - (inside > 0 ? 25 + Math.min(100, inside * 0.4) : 8 * (1 - smooth(0, 300, -inside)))
  }, (x, z, y, slope) => {
    c.copy(snowC).lerp(rockC, smooth(0.75, 1.2, slope))
    const wood = smooth(treeLine + 80, treeLine - 120, y) * smooth(0.06, 0.2, slope) * (0.62 + 0.3 * hash(x, z))
    return c.lerp(woodC, wood)
  })

  // ── maska „bez drzew”: wszystkie trasy, stoki i wyciągi ośrodka ──
  const MASK = 6
  const mw = Math.ceil((x1 - x0) / MASK), mh = Math.ceil((z1 - z0) / MASK)
  const mc = document.createElement('canvas')
  mc.width = mw; mc.height = mh
  const mg = mc.getContext('2d', { willReadFrequently: true })!
  mg.lineCap = mg.lineJoin = 'round'
  mg.setTransform(1 / MASK, 0, 0, 1 / MASK, -x0 / MASK, -z0 / MASK)
  mg.strokeStyle = mg.fillStyle = '#fff'
  const lifts: { pts: P2[]; type: string }[] = []
  for (const f of resort.features) {
    const g = f.geometry
    if (g.type !== 'LineString' && g.type !== 'Polygon') continue
    const pts = (g.type === 'Polygon' ? g.coordinates[0] : g.coordinates).map((p) => terrain.local(p[0], p[1]))
    if (!pts.some(([x, z]) => x > x0 && x < x1 && z > z0 && z < z1)) continue
    const isLift = f.properties?.kind === 'lift'
    if (isLift) lifts.push({ pts, type: String(f.properties?.lift_type) })
    mg.beginPath()
    pts.forEach(([x, z], i) => (i ? mg.lineTo(x, z) : mg.moveTo(x, z)))
    if (g.type === 'Polygon') mg.fill()
    mg.lineWidth = isLift ? 14 : 34
    mg.stroke()
  }
  const mask = mg.getImageData(0, 0, mw, mh).data
  const cleared = (x: number, z: number) => {
    const i = Math.floor((x - x0) / MASK), j = Math.floor((z - z0) / MASK)
    return i >= 0 && j >= 0 && i < mw && j < mh && mask[(j * mw + i) * 4] > 100
  }
  const wooded = (x: number, z: number) => terrain.forest(x, z) && !cleared(x, z)

  // ── dokładny teren ──
  const near = mesh(x0, z0, x1, z1, CELL, (x, z) => {
    const n = line.nearest(x, z)
    // pod wstęgą stoku trochę niżej, żeby trójkąty jej nie przebijały
    return ground(x, z) - (n ? 0.9 * (1 - smooth(PISTE - 1, PISTE + 11, n.d)) : 0)
  }, (x, z, _y, slope) => {
    c.copy(snowC).lerp(rockC, smooth(0.95, 1.5, slope) * 0.8)
    if (wooded(x, z)) c.lerp(woodC, 0.8)
    return c.multiplyScalar(0.96 + 0.04 * hash(x, z))
  })
  near.receiveShadow = true

  // ── wstęga stoku ──
  {
    const across = [-26, -21, -17, -13, -9, -5, 0, 5, 9, 13, 17, 21, 26]
    const n = Math.max(2, Math.round(line.length / 4))
    const pos: number[] = [], uv: number[] = [], idx: number[] = []
    for (let i = 0; i <= n; i++) {
      const m = (line.length * i) / n
      const p = line.at(m)
      const [dx, dz] = line.dir(m, 10)
      across.forEach((a, k) => {
        const x = p.x - dz * a, z = p.z + dx * a
        const sink = Math.abs(a) > 20 ? (Math.abs(a) - 20) * 0.12 : 0
        pos.push(x, ground(x, z) - sink, z)
        uv.push(a / 2.4, m / 2.4)
        if (i < n && k < across.length - 1) {
          const q = i * across.length + k
          idx.push(q, q + 1, q + across.length, q + 1, q + across.length + 1, q + across.length)
        }
      })
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    g.setIndex(idx)
    g.computeVertexNormals()
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: groomedTexture(), roughness: 0.85, side: THREE.DoubleSide }))
    m.receiveShadow = true
    scene.add(m)
  }

  // ── las: prawdziwe granice z OSM, w paczkach wzdłuż trasy (szybsze rysowanie) ──
  {
    const spots: { x: number; z: number; k: number }[] = []
    const seen = new Set<number>()
    const CELL_T = 6.5
    for (let k = 0; k < line.pts.length; k += 10) {
      const p = line.pts[k]
      const r = Math.ceil(TREE_M / CELL_T)
      const cx = Math.round(p.x / CELL_T), cz = Math.round(p.z / CELL_T)
      for (let i = cx - r; i <= cx + r; i++) for (let j = cz - r; j <= cz + r; j++) {
        const x = (i + hash(i, j) - 0.5) * CELL_T, z = (j + hash(i, j, 1) - 0.5) * CELL_T
        const d = Math.hypot(x - p.x, z - p.z)
        const key = i * 65536 + j
        if (d > TREE_M || seen.has(key)) continue
        seen.add(key)
        // dalej od trasy rzadziej
        if (hash(i, j, 2) < smooth(40, 260, d) * 0.86 || !wooded(x, z)) continue
        const n = line.nearest(x, z)
        if (n && n.d < 19) continue
        spots.push({ x, z, k: Math.floor(k / 50) })
      }
    }
    const keep = Math.min(1, MAX_TREES / (spots.length || 1))
    const chunks = new Map<number, typeof spots>()
    for (const s of spots) {
      if (hash(s.x, s.z, 3) > keep) continue
      const list = chunks.get(s.k)
      if (list) list.push(s)
      else chunks.set(s.k, [s])
    }
    const geo = treeGeometry()
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, side: THREE.DoubleSide })
    const o = new THREE.Object3D()
    for (const list of chunks.values()) {
      const inst = new THREE.InstancedMesh(geo, mat, list.length)
      list.forEach((s, i) => {
        const h = 9 + 11 * hash(s.x, s.z, 4)
        o.position.set(s.x, ground(s.x, s.z) - 0.3, s.z)
        o.scale.set(h * (0.85 + 0.3 * hash(s.x, s.z, 5)), h, h)
        o.rotation.y = hash(s.x, s.z, 6) * 6
        o.updateMatrix()
        inst.setMatrixAt(i, o.matrix)
        inst.setColorAt(i, c.setScalar(0.75 + 0.45 * hash(s.x, s.z, 7)))
      })
      inst.castShadow = true
      inst.computeBoundingSphere()
      scene.add(inst)
    }
  }

  // ── wyciągi: podpory i liny w miejscach z OSM ──
  const cables: Cable[] = []
  {
    const steel = new THREE.MeshStandardMaterial({ color: '#7d8791', roughness: 0.6 })
    const rope = new THREE.LineBasicMaterial({ color: '#30353c' })
    for (const { pts, type } of lifts) {
      const drag = /t-bar|j-bar|platter|drag|rope|magic/.test(type)
      const H = drag ? 6 : 12
      // punkty OSM bywają rzadsze niż podpory — uzupełnij co ok. 110 m
      const towers: P2[] = []
      pts.forEach((p, i) => {
        if (!i) { towers.push(p); return }
        const a = towers[towers.length - 1]
        const d = Math.hypot(p[0] - a[0], p[1] - a[1])
        if (d < 45 && i < pts.length - 1) return
        const n = Math.max(1, Math.round(d / 110))
        for (let q = 1; q <= n; q++) towers.push([a[0] + ((p[0] - a[0]) * q) / n, a[1] + ((p[1] - a[1]) * q) / n])
      })
      if (type === 'magic_carpet') continue
      const left: THREE.Vector3[] = [], right: THREE.Vector3[] = []
      towers.forEach(([x, z], i) => {
        const o = towers[i + 1] ?? towers[i - 1] ?? [x + 1, z]
        const ang = Math.atan2(o[1] - z, o[0] - x)
        const y = terrain.near(x, z)
        if (y === null) return
        const nx = -Math.sin(ang) * 2.6, nz = Math.cos(ang) * 2.6
        const sgn = towers[i + 1] ? 1 : -1
        left.push(new THREE.Vector3(x + nx * sgn, y + H, z + nz * sgn))
        right.push(new THREE.Vector3(x - nx * sgn, y + H, z - nz * sgn))
        if (x < x0 || x > x1 || z < z0 || z > z1) return
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.4, H + 1, 8), steel)
        post.position.set(x, y + H / 2, z)
        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 5.8), steel)
        arm.position.set(x, y + H, z)
        arm.rotation.y = -ang
        scene.add(post, arm)
      })
      for (const l of [left, right]) if (l.length > 1) scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(l), rope))
      // druga lina jedzie z powrotem
      if (left.length > 1) cables.push({ type, points: left }, { type, points: [...right].reverse() })
    }
  }

  const moveCarriers = createCarriers(scene, cables, (p) => p.x > x0 && p.x < x1 && p.z > z0 && p.z < z1)
  let clock = 0

  // ── tyczki w kolorze trasy, znaczniki z numerem, tablica na starcie i drogowskazy na rozjazdach ──
  {
    const color = DIFF_HEX[route.difficulty] ?? DIFF_HEX.unknown
    const n = Math.floor(line.length / 45)
    const pole = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.035, 0.035, 2, 6), new THREE.MeshStandardMaterial({ color }), n * 2)
    const top = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.045, 0.045, 0.35, 6), new THREE.MeshStandardMaterial({ color: '#ff7a1a' }), n * 2)
    const sign = new THREE.MeshBasicMaterial({ map: markerTexture(route.ref, color), transparent: true, side: THREE.DoubleSide })
    const o = new THREE.Object3D()
    for (let i = 0; i < n; i++) for (const s of [0, 1]) {
      const m = 20 + i * 45
      const p = line.at(m)
      const [dx, dz] = line.dir(m, 10)
      const a = s ? 14.5 : -14.5
      const x = p.x - dz * a, z = p.z + dx * a, y = ground(x, z)
      o.position.set(x, y + 0.9, z); o.updateMatrix()
      pole.setMatrixAt(i * 2 + s, o.matrix)
      o.position.y = y + 1.9; o.updateMatrix()
      top.setMatrixAt(i * 2 + s, o.matrix)
      if (s && i % 3 === 1) {
        const b = new THREE.Mesh(new THREE.CircleGeometry(0.8, 24), sign)
        b.position.set(x, y + 2.7, z)
        b.lookAt(x - dx * 10, y + 2.6, z - dz * 10)
        scene.add(b)
      }
    }
    pole.castShadow = true
    scene.add(pole, top)

    // tablica na dwóch słupkach, przodem do nadjeżdżającego
    const post = new THREE.MeshStandardMaterial({ color: '#4a535d' })
    const board = (m: number, side: number, lift: number, map: THREE.Texture) => {
      const p = line.at(m)
      const [dx, dz] = line.dir(m, 10)
      const x = p.x - dz * side * 9, z = p.z + dx * side * 9, y = ground(x, z)
      const g = new THREE.Group()
      g.position.set(x, y, z)
      g.rotation.y = Math.atan2(-dx, -dz)
      const face = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 1.75), new THREE.MeshBasicMaterial({ map, toneMapped: false }))
      face.position.y = lift
      g.add(face)
      for (const k of [-2.3, 2.3]) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, lift + 0.5, 6), post)
        leg.position.set(k, (lift - 0.5) / 2, -0.09)
        g.add(leg)
      }
      scene.add(g)
    }

    board(Math.min(32, line.length / 3), 1, 2.4, boardTexture(route.ref, color, routeTitle(route),
      [DIFF[route.difficulty], km(line.length)].filter(Boolean).join(' · ')))

    const others = buildRoutes(resort, route.resortId)
      .filter((r) => (r.ref || r.name) && !(r.ref === route.ref && r.name === route.name))
      .map((r) => ({
        label: routeTitle(r), ref: r.ref, color: DIFF_HEX[r.difficulty] ?? DIFF_HEX.unknown,
        pts: r.coords.map((q) => terrain.local(q[0], q[1])),
      }))
    // rozjazdy blisko siebie po tej samej stronie: tablice jedna nad drugą
    const placed: { m: number; side: number }[] = []
    for (const e of findExits(line.pts, line.step, others)) {
      const level = placed.filter((q) => q.side === e.side && e.m - q.m < 40).length
      if (level > 2) continue
      placed.push(e)
      board(Math.max(0, e.m - 12), e.side, 2.4 + level * 1.85,
        boardTexture(e.trail.ref, e.trail.color, e.trail.label, e.side > 0 ? 'w prawo →' : '← w lewo'))
    }
  }

  // ── postać, ślad i śnieg spod krawędzi ──
  const model = createRider(rider, jacket)
  scene.add(model.root)
  const tracks = (rider.sport === 'ski' ? [-0.15, 0.15] : [0]).map((off) => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL * 6), 3).setUsage(THREE.DynamicDrawUsage))
    g.setIndex(Array.from({ length: TRAIL - 1 }, (_, i) => [i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2]).flat())
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: '#a9bfdc', transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false }))
    m.frustumCulled = false
    scene.add(m)
    return { off, g, w: rider.sport === 'ski' ? 0.045 : 0.09 }
  })
  let trail: { x: number; z: number; dx: number; dz: number }[] = []

  const FLAKES = 260
  const flakes = Array.from({ length: FLAKES }, () => ({ p: new THREE.Vector3(0, -1e4, 0), v: new THREE.Vector3(), life: 0 }))
  const fg = new THREE.BufferGeometry()
  fg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(FLAKES * 3), 3).setUsage(THREE.DynamicDrawUsage))
  const dot = document.createElement('canvas')
  dot.width = dot.height = 32
  const dg = dot.getContext('2d')!
  const grad = dg.createRadialGradient(16, 16, 0, 16, 16, 16)
  grad.addColorStop(0, 'rgba(255,255,255,.95)'); grad.addColorStop(1, 'rgba(255,255,255,0)')
  dg.fillStyle = grad; dg.fillRect(0, 0, 32, 32)
  const spray = new THREE.Points(fg, new THREE.PointsMaterial({ map: new THREE.CanvasTexture(dot), size: 0.24, transparent: true, depthWrite: false, opacity: 0.9 }))
  spray.frustumCulled = false
  scene.add(spray)
  let next = 0

  let phase = 0.9
  let lean = 0
  const camPos = new THREE.Vector3()
  const camAim = new THREE.Vector3()

  /** Tor: oś trasy plus skręty, wygaszone na starcie i mecie. */
  const sway = (m: number) => 5.2 * smooth(0, 45, m) * smooth(0, 40, line.length - m)
  const track = (m: number, ph: number) => {
    const p = line.at(m)
    const [dx, dz] = line.dir(m, 10)
    const a = -Math.cos(ph) * sway(m)
    return { x: p.x - dz * a, z: p.z + dx * a }
  }

  const update = (m: number, speed: number, dt: number | null) => {
    const wave = Math.max(46, speed * 3.1) // metrów na pełny cykl lewo–prawo
    const w = (2 * Math.PI) / wave
    if (dt === null) { phase = 0.9; trail = [] } else phase += w * speed * dt
    const here = track(m, phase)
    const ahead = track(Math.min(line.length, m + 0.8), phase + w * 0.8)
    const back = track(Math.max(0, m - 0.8), phase - w * 0.8)
    const dl = Math.hypot(ahead.x - back.x, ahead.z - back.z) || 1
    const dx = (ahead.x - back.x) / dl, dz = (ahead.z - back.z) / dl
    const y = ground(here.x, here.z)
    clock += dt ?? 0
    moveCarriers(clock)

    // przechył wynika z krzywizny toru i prędkości, jak w prawdziwym skręcie
    const curve = sway(m) * w * w * Math.cos(phase)
    const wantLean = Math.atan((curve * Math.min(speed, 24) ** 2) / 9.81) * 0.85
    lean += (Math.max(-0.62, Math.min(0.62, wantLean)) - lean) * (dt === null ? 1 : 1 - Math.exp(-dt * 10))

    const slopeY = (ground(here.x + dx * 1.2, here.z + dz * 1.2) - ground(here.x - dx * 1.2, here.z - dz * 1.2)) / 2.4
    model.root.position.set(here.x, y + 0.02, here.z)
    model.root.rotation.set(Math.atan(slopeY), Math.atan2(-dx, -dz), 0, 'YXZ')
    model.pose({ lean, phase: phase + Math.PI / 2, speed: Math.min(1, speed / 30) })

    // ślad
    const last = trail[0]
    if (!last || Math.hypot(last.x - here.x, last.z - here.z) > 0.55) trail = [{ x: here.x, z: here.z, dx, dz }, ...trail].slice(0, TRAIL)
    for (const t of tracks) {
      const a = t.g.attributes.position as THREE.BufferAttribute
      for (let i = 0; i < TRAIL; i++) {
        const q = trail[Math.min(i, trail.length - 1)]
        for (const s of [0, 1]) {
          const o = t.off + (s ? t.w : -t.w)
          const x = q.x - q.dz * o, z = q.z + q.dx * o
          a.setXYZ(i * 2 + s, x, ground(x, z) + 0.035, z)
        }
      }
      a.needsUpdate = true
    }

    // śnieg leci na zewnątrz skrętu
    const power = Math.min(1, Math.abs(lean) * 1.8) * Math.min(1, speed / 15)
    const step = dt ?? 0
    for (let i = 0; i < Math.round(power * 260 * step + hash(phase, m) * power); i++) {
      const p = flakes[next = (next + 1) % FLAKES]
      const out = -Math.sign(lean)
      const r = () => Math.random()
      p.life = 0.45 + r() * 0.4
      p.p.set(here.x - dx * (r() * 1.1 - 0.2), y + 0.06, here.z - dz * (r() * 1.1 - 0.2))
      p.v.set(-dz * out * (1.5 + r() * 3) + dx * speed * 0.35, 0.8 + r() * 2.2, dx * out * (1.5 + r() * 3) + dz * speed * 0.35)
    }
    const fa = fg.attributes.position as THREE.BufferAttribute
    flakes.forEach((p, i) => {
      p.life -= step
      if (p.life <= 0) p.p.y = -1e4
      else { p.v.y -= 6 * step; p.p.addScaledVector(p.v, step) }
      fa.setXYZ(i, p.p.x, p.p.y, p.p.z)
    })
    fa.needsUpdate = true

    // kamera za plecami, na wysokości głowy; trochę spokojniej niż postać
    const cm = line.at(m)
    const [ax, az] = line.dir(m + 4, 16)
    const mixX = cm.x + (here.x - cm.x) * 0.84, mixZ = cm.z + (here.z - cm.z) * 0.84
    const cx = mixX - ax * 6.1, cz = mixZ - az * 6.1
    const wantPos = new THREE.Vector3(cx, Math.max(ground(cx, cz) + 1.5, y + 2.15), cz)
    const lx = mixX + ax * 9, lz = mixZ + az * 9
    const wantAim = new THREE.Vector3(lx, Math.max(ground(lx, lz) + 1.3, y - 3.2), lz)
    // wygładzanie tylko w pionie: w poziomie kamera i tak trzyma się gładkiej osi
    const ease = dt === null ? 1 : 1 - Math.exp(-dt * 7)
    camPos.set(wantPos.x, camPos.y + (wantPos.y - camPos.y) * ease, wantPos.z)
    camAim.set(wantAim.x, camAim.y + (wantAim.y - camAim.y) * ease, wantAim.z)
    if (dt !== null) { // bez tego przy dużej prędkości na stromym kamera zostawałaby w górze
      camPos.y = Math.min(camPos.y, wantPos.y + 0.8)
      camAim.y = Math.min(camAim.y, wantAim.y + 1.5)
    }
    camera.position.copy(camPos)
    camera.lookAt(camAim)
    camera.rotateZ(-lean * 0.07)
    sky.position.copy(camPos)
    sun.target.position.set(here.x, y, here.z)
    sun.position.copy(sun.target.position).addScaledVector(sunDir, 110)
    renderer.render(scene, camera)
  }

  const resize = () => {
    const { clientWidth: W, clientHeight: H } = host
    if (!W || !H) return
    renderer.setSize(W, H)
    camera.aspect = W / H
    camera.fov = W < H ? 66 : 50
    camera.updateProjectionMatrix()
    renderer.render(scene, camera)
  }
  const ro = new ResizeObserver(resize)
  ro.observe(host)
  resize()

  return {
    length: line.length,
    update,
    dispose: () => {
      ro.disconnect()
      scene.traverse((o) => {
        const m = o as THREE.Mesh
        m.geometry?.dispose()
        for (const x of [m.material].flat()) if (x) { (x as THREE.MeshStandardMaterial).map?.dispose(); x.dispose() }
      })
      renderer.dispose()
      renderer.forceContextLoss()
      renderer.domElement.remove()
    },
  }
}
