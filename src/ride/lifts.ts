// To, co wisi na linie: po tym widać, czy to gondola, krzesełko czy orczyk.
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

export type Cable = { type: string; points: THREE.Vector3[] }
type Kind = 'gondola' | 'cable_car' | 'chair' | 't_bar' | 'platter'

const SPACING: Record<Kind, number> = { gondola: 45, cable_car: 600, chair: 24, t_bar: 16, platter: 12 }
const SPEED: Record<Kind, number> = { gondola: 4, cable_car: 6, chair: 2.5, t_bar: 2.5, platter: 2.5 }

/** null = nieznany albo nieczynny wyciąg: zostają same słupy i liny. */
export function kindOf(type: string): Kind | null {
  if (type === 'gondola' || type === 'mixed_lift') return 'gondola'
  if (type === 'cable_car') return 'cable_car'
  if (type === 'chair_lift') return 'chair'
  if (type === 't-bar' || type === 'j-bar') return 't_bar'
  return type === 'platter' || type === 'drag_lift' || type === 'rope_tow' ? 'platter' : null
}

/** Model zawieszony w punkcie (0,0,0) na linie; oś Z = kierunek liny. */
function model(kind: Kind): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  const add = (g: THREE.BufferGeometry, color: string, x: number, y: number, z: number) => {
    const part = g.toNonIndexed()
    g.dispose()
    part.translate(x, y, z)
    const c = new THREE.Color(color).toArray()
    part.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: part.attributes.position.count }, () => c).flat(), 3))
    parts.push(part)
  }
  const box = (w: number, h: number, d: number, color: string, y: number, x = 0, z = 0) =>
    add(new THREE.BoxGeometry(w, h, d), color, x, y, z)
  const metal = '#3a424c'
  if (kind === 'gondola' || kind === 'cable_car') {
    const k = kind === 'cable_car' ? 1.9 : 1
    box(0.14, 1.5, 0.14, metal, -0.75)
    box(1.9 * k, 0.25, 2.2 * k, '#c8102e', -1.6) // dach
    box(1.8 * k, 1.1 * k, 2.1 * k, '#16232f', -1.72 - 0.55 * k) // okna
    box(1.9 * k, 0.9 * k, 2.2 * k, '#c8102e', -1.72 - 1.55 * k)
  } else if (kind === 'chair') {
    box(0.12, 3, 0.12, metal, -1.5)
    box(2.6, 0.12, 0.12, metal, -3)
    for (const x of [-1.3, 1.3]) box(0.1, 1.2, 0.1, metal, -3.6, x)
    box(2.7, 0.18, 0.7, '#1f5fbf', -4.2) // siedzisko
    box(2.7, 0.7, 0.14, '#1f5fbf', -3.75, 0, -0.35) // oparcie
  } else {
    box(0.08, 4.2, 0.08, metal, -2.1)
    if (kind === 't_bar') box(1.5, 0.14, 0.14, '#f2b705', -4.2)
    else add(new THREE.CylinderGeometry(0.28, 0.28, 0.1, 12), '#f2b705', 0, -4.2, 0)
  }
  const merged = mergeGeometries(parts)
  parts.forEach((p) => p.dispose())
  return merged
}

/** Dodaje do sceny wagoniki, krzesełka i orczyki; zwrócona funkcja przesuwa je o czas w sekundach. */
export function createCarriers(scene: THREE.Scene, cables: Cable[], visible: (p: THREE.Vector3) => boolean) {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 })
  const groups = new Map<Kind, { path: THREE.Vector3[]; cum: number[]; offset: number }[]>()
  for (const { type, points } of cables) {
    if (!points.some(visible)) continue
    const cum = [0]
    for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + points[i].distanceTo(points[i - 1]))
    const kind = kindOf(type)
    if (!kind) continue
    const length = cum[cum.length - 1]
    const count = Math.max(1, Math.floor(length / SPACING[kind]))
    const list = groups.get(kind) ?? []
    for (let i = 0; i < count; i++) list.push({ path: points, cum, offset: ((i + 0.5) * length) / count })
    groups.set(kind, list)
  }

  const meshes = [...groups].map(([kind, list]) => {
    const mesh = new THREE.InstancedMesh(model(kind), material, list.length)
    mesh.frustumCulled = false // instancje się przesuwają
    scene.add(mesh)
    return { kind, list, mesh }
  })

  const o = new THREE.Object3D()
  return (time: number) => {
    for (const { kind, list, mesh } of meshes) {
      list.forEach(({ path, cum, offset }, k) => {
        const m = (offset + time * SPEED[kind]) % cum[cum.length - 1]
        let i = 1
        while (i < cum.length - 1 && cum[i] < m) i++
        const a = path[i - 1], b = path[i]
        o.position.lerpVectors(a, b, (m - cum[i - 1]) / (cum[i] - cum[i - 1] || 1))
        o.rotation.y = Math.atan2(b.x - a.x, b.z - a.z)
        o.updateMatrix()
        mesh.setMatrixAt(k, o.matrix)
      })
      mesh.instanceMatrix.needsUpdate = true
    }
  }
}
