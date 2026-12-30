// Paczki terenu z public/terrain (format: scripts/build_terrain.py)

const SIZE = 256
const STEP = 0.2
const NEAR = 13
const FAR = 10

type Tile = { ele: Float32Array; forest: Uint8Array | null }

const base = `${import.meta.env.BASE_URL}terrain/`

async function loadTile(z: number, x: number, y: number): Promise<Tile | null> {
  const r = await fetch(`${base}${z}/${x}/${y}.bin`)
  // Worker na nieznany adres może odpowiedzieć stroną aplikacji
  if (!r.ok || !r.body || r.headers.get('content-type')?.includes('text/html')) return null
  const raw = new Uint8Array(await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
  const n = SIZE * SIZE
  const ele = new Float32Array(n)
  for (let row = 0; row < SIZE; row++) {
    let q = 0
    for (let i = row * SIZE; i < (row + 1) * SIZE; i++) {
      const zig = raw[i] | (raw[n + i] << 8)
      q = (q + ((zig >>> 1) ^ -(zig & 1))) & 0xffff
      ele[i] = q * STEP
    }
  }
  return { ele, forest: raw.length > 2 * n ? raw.subarray(2 * n) : null }
}

/**
 * Lokalny układ w metrach wokół środka trasy: x = wschód, z = południe.
 * Mercator w tej skali różni się od metrów o ułamek promila.
 */
export class Terrain {
  private tiles = new Map<string, Tile>()
  private readonly wx: number
  private readonly wy: number
  /** metry na szerokość całego świata w Mercatorze, na tej szerokości geograficznej */
  private readonly m: number

  constructor(lon: number, lat: number) {
    this.wx = (lon + 180) / 360
    this.wy = Terrain.my(lat)
    this.m = 40075017 * Math.cos((lat * Math.PI) / 180)
  }

  private static my(lat: number) {
    const s = Math.sin((lat * Math.PI) / 180)
    return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)
  }

  local(lon: number, lat: number): [number, number] {
    return [((lon + 180) / 360 - this.wx) * this.m, (Terrain.my(lat) - this.wy) * this.m]
  }

  /** Wczytuje kafle dla prostokąta. Zwraca false, gdy brakuje dokładnego terenu. */
  async load(x0: number, z0: number, x1: number, z1: number, farM: number): Promise<boolean> {
    const jobs: Promise<boolean>[] = []
    const add = (z: number, pad: number) => {
      const n = 2 ** z
      const t = (v: number, w: number) => Math.floor((v / this.m + w) * n)
      for (let x = t(x0 - pad, this.wx); x <= t(x1 + pad, this.wx); x++) {
        for (let y = t(z0 - pad, this.wy); y <= t(z1 + pad, this.wy); y++) {
          jobs.push(loadTile(z, x, y).then((tile) => { if (tile) this.tiles.set(`${z}/${x}/${y}`, tile); return !!tile || z !== NEAR }))
        }
      }
    }
    add(NEAR, 0)
    add(FAR, farM)
    return (await Promise.all(jobs)).some(Boolean) && [...this.tiles.keys()].some((k) => k.startsWith(`${NEAR}/`))
  }

  private px(z: number, px: number, py: number): number | null {
    const t = this.tiles.get(`${z}/${Math.floor(px / SIZE)}/${Math.floor(py / SIZE)}`)
    return t ? t.ele[(py & (SIZE - 1)) * SIZE + (px & (SIZE - 1))] : null
  }

  private sample(level: number, x: number, z: number): number | null {
    const n = 2 ** level * SIZE
    const fx = (x / this.m + this.wx) * n - 0.5
    const fy = (z / this.m + this.wy) * n - 0.5
    const ix = Math.floor(fx)
    const iy = Math.floor(fy)
    const tx = fx - ix
    const ty = fy - iy
    const a = this.px(level, ix, iy), b = this.px(level, ix + 1, iy)
    const c = this.px(level, ix, iy + 1), d = this.px(level, ix + 1, iy + 1)
    if (a === null || b === null || c === null || d === null) return null
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty
  }

  far(x: number, z: number): number | null { return this.sample(FAR, x, z) }
  near(x: number, z: number): number | null { return this.sample(NEAR, x, z) ?? this.far(x, z) }

  forest(x: number, z: number): boolean {
    const n = 2 ** NEAR * SIZE
    const px = Math.floor((x / this.m + this.wx) * n)
    const py = Math.floor((z / this.m + this.wy) * n)
    const f = this.tiles.get(`${NEAR}/${Math.floor(px / SIZE)}/${Math.floor(py / SIZE)}`)?.forest
    if (!f) return false
    const i = (py & (SIZE - 1)) * SIZE + (px & (SIZE - 1))
    return ((f[i >> 3] >> (i & 7)) & 1) === 1
  }
}
