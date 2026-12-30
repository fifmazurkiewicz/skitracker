import * as THREE from 'three'
import type { RiderProfile } from '../lib/rider'

// Postać z prostych brył. Przód = -z, góra = +y, stopy na y = 0. Wymiary w metrach.

export type Pose = {
  /** przechył w skręcie w radianach, + = w prawo */
  lean: number
  /** faza skrętu, z niej bierze się praca kolan i kijków */
  phase: number
  /** 0–1: im szybciej, tym niższa pozycja */
  speed: number
}

export type RiderModel = { root: THREE.Group; pose: (p: Pose) => void }

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
const UP = V(0, 1, 0)

/** Kończyna rozpięta między dwoma punktami; ustawiana co klatkę. */
class Limb {
  readonly mesh: THREE.Mesh
  private len: number
  constructor(parent: THREE.Object3D, r0: number, r1: number, len: number, mat: THREE.Material) {
    const g = new THREE.CylinderGeometry(r1, r0, len, 12)
    this.mesh = new THREE.Mesh(g, mat)
    this.len = len
    for (const [r, y] of [[r0, -len / 2], [r1, len / 2]]) {
      const ball = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 8), mat)
      ball.position.y = y
      this.mesh.add(ball)
    }
    parent.add(this.mesh)
  }
  set(a: THREE.Vector3, b: THREE.Vector3) {
    this.mesh.position.addVectors(a, b).multiplyScalar(0.5)
    const d = b.clone().sub(a)
    this.mesh.scale.y = d.length() / this.len
    this.mesh.quaternion.setFromUnitVectors(UP, d.normalize())
  }
}

/** Kolano / łokieć: punkt zgięcia dla dwóch kości długości a i b. */
function joint(from: THREE.Vector3, to: THREE.Vector3, a: number, b: number, hint: THREE.Vector3) {
  const d = to.clone().sub(from)
  const L = Math.min(d.length(), a + b - 0.001)
  d.normalize()
  const along = (a * a - b * b + L * L) / (2 * L)
  const h = Math.sqrt(Math.max(0, a * a - along * along))
  const side = hint.clone().addScaledVector(d, -hint.dot(d)).normalize()
  return from.clone().addScaledVector(d, along).addScaledVector(side, h)
}

export function createRider({ sport, sex }: RiderProfile, jacket: string): RiderModel {
  const root = new THREE.Group()
  const body = new THREE.Group() // pochyla się w skręcie wokół śniegu
  root.add(body)
  const f = sex === 'f'
  const size = f ? 0.95 : 1
  body.scale.setScalar(size)

  const mat = (color: THREE.ColorRepresentation, roughness = 0.75) => new THREE.MeshStandardMaterial({ color, roughness })
  const coat = mat(jacket)
  const coatDark = mat(new THREE.Color(jacket).multiplyScalar(0.55))
  const pants = mat(f ? '#e9e4da' : '#2a2f38')
  const dark = mat('#17191d', 0.5)
  const glove = mat('#23262c')
  const skin = mat('#e0ac8a')
  const helmet = mat(f ? '#f4f5f7' : '#1f2937', 0.3)
  const gear = mat(sport === 'ski' ? '#e8402c' : '#13a89e', 0.35)
  const hair = mat('#6b3f22')

  const add = (g: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D = body) => {
    const mesh = new THREE.Mesh(g, m)
    parent.add(mesh)
    return mesh
  }

  // tułów: grupa w biodrach, obraca się i pochyla
  const torso = new THREE.Group()
  body.add(torso)
  const shoulder = f ? 0.17 : 0.205
  const hip = f ? 0.115 : 0.11
  const profile = [
    [0, -0.1], [f ? 0.165 : 0.16, -0.09], [f ? 0.175 : 0.165, 0], [f ? 0.14 : 0.16, 0.18],
    [f ? 0.165 : 0.19, 0.36], [f ? 0.15 : 0.175, 0.46], [0.07, 0.53], [0, 0.54],
  ].map(([x, y]) => new THREE.Vector2(x, y))
  const chest = add(new THREE.LatheGeometry(profile, 20), coat, torso)
  chest.scale.set(1.15, 1, 0.78)
  const band = add(new THREE.CylinderGeometry(0.172, 0.172, 0.05, 20), coatDark, torso)
  band.position.y = -0.06
  band.scale.set(1.17, 1, 0.82)
  // plecak — orientacyjny punkt, gdy patrzymy zza pleców
  const pack = add(new THREE.CapsuleGeometry(0.1, 0.17, 4, 12), dark, torso)
  pack.position.set(0, 0.25, 0.16)
  pack.scale.set(1.15, 1, 0.65)

  const head = new THREE.Group()
  torso.add(head)
  head.position.set(0, 0.68, -0.02)
  add(new THREE.SphereGeometry(0.1, 18, 14), skin, head).position.set(0, -0.02, -0.02)
  const shell = add(new THREE.SphereGeometry(0.132, 22, 14, 0, Math.PI * 2, 0, Math.PI * 0.62), helmet, head)
  shell.rotation.x = 0.18
  shell.scale.set(0.95, 1, 1.1)
  const goggles = add(new THREE.SphereGeometry(0.108, 16, 10, Math.PI * 1.1, Math.PI * 0.8, Math.PI * 0.38, Math.PI * 0.22), mat('#ff9d2e', 0.15), head)
  goggles.scale.set(1.08, 1, 1.2)
  add(new THREE.TorusGeometry(0.075, 0.035, 8, 18), coatDark, head).position.set(0, -0.12, 0)
  head.children[head.children.length - 1].rotation.x = Math.PI / 2
  let braid: THREE.Mesh | null = null
  if (f) {
    braid = add(new THREE.CapsuleGeometry(0.036, 0.26, 4, 10), hair, head)
    braid.geometry.translate(0, -0.15, 0)
    braid.position.set(0, -0.07, 0.12)
  }

  const thigh = [0, 1].map(() => new Limb(body, 0.075, f ? 0.1 : 0.098, 0.42, pants))
  const shin = [0, 1].map(() => new Limb(body, 0.07, 0.075, 0.4, pants))
  const upper = [0, 1].map(() => new Limb(body, 0.055, 0.066, 0.28, coat))
  const fore = [0, 1].map(() => new Limb(body, 0.045, 0.054, 0.26, coat))
  const hand = [0, 1].map(() => add(new THREE.SphereGeometry(0.058, 12, 8), glove))
  const boot = [0, 1].map(() => {
    const g = new THREE.Group()
    add(new THREE.BoxGeometry(0.11, 0.1, 0.3), dark, g).position.y = 0.07
    add(new THREE.CylinderGeometry(0.075, 0.08, 0.2, 12), dark, g).position.set(0, 0.19, 0.05)
    body.add(g)
    return g
  })

  /** Deska / narta z podgiętymi końcami. */
  const plank = (len: number, w: number, tail: boolean) => {
    const g = new THREE.BoxGeometry(w, 0.022, len, 2, 1, 40)
    const p = g.attributes.position
    for (let i = 0; i < p.count; i++) {
      const t = p.getZ(i) / (len / 2)
      const tip = Math.max(0, (tail ? Math.abs(t) : -t) - 0.8) / 0.2
      p.setY(i, p.getY(i) + 0.012 + tip * tip * 0.11)
      p.setX(i, p.getX(i) * (1 - 0.14 * (1 - t * t)) * (1 - 0.75 * tip * tip * tip))
    }
    g.computeVertexNormals()
    return add(g, gear)
  }
  const planks = sport === 'ski' ? [plank(1.68, 0.095, false), plank(1.68, 0.095, false)] : [plank(1.54, 0.27, true)]
  const poles = sport === 'ski' ? [0, 1].map(() => {
    const g = new THREE.Group()
    const s = add(new THREE.CylinderGeometry(0.009, 0.007, 1.1, 6), dark, g)
    s.position.y = -0.5
    add(new THREE.CylinderGeometry(0.045, 0.045, 0.012, 10), dark, g).position.y = -0.98
    body.add(g)
    return g
  }) : []

  root.traverse((o) => { o.castShadow = true })

  const pose = ({ lean, phase, speed }: Pose) => {
    const s = Math.sin(phase)
    // najniżej w środku skrętu, odciążenie przy zmianie krawędzi
    const flex = 0.1 * Math.abs(s) + 0.07 * speed
    body.rotation.z = -lean
    const back = -lean * 0.45 // tułów prostuje się względem nóg

    if (sport === 'ski') {
      const hips = V(-lean * 0.1, 0.86 - flex, 0.12)
      torso.position.copy(hips)
      torso.rotation.set(-(0.5 + 0.18 * speed), -s * 0.12, -back)
      for (const i of [0, 1]) {
        const side = i ? 1 : -1
        // narta wewnętrzna lekko z przodu i zgięta mocniej
        const inner = side * lean
        const foot = V(side * 0.15, Math.max(0, inner) * 0.16, -inner * 0.14)
        planks[i].position.copy(foot).add(V(0, 0, -0.1))
        boot[i].position.copy(foot)
        boot[i].rotation.x = -0.18
        const ankle = foot.clone().add(V(0, 0.24, 0.02))
        const h = hips.clone().add(V(side * hip, 0, 0))
        const knee = joint(h, ankle, 0.42, 0.4, V(side * 0.1, 0, -1))
        thigh[i].set(knee, h)
        shin[i].set(ankle, knee)
      }
      torso.updateMatrix()
      for (const i of [0, 1]) {
        const side = i ? 1 : -1
        const sh = V(side * shoulder, 0.43, 0).applyMatrix4(torso.matrix)
        // wbicie kijka po stronie nowego skrętu
        const plant = Math.max(0, Math.cos(phase) * side) ** 6
        const hnd = hips.clone().add(V(side * (0.4 + 0.03 * s * side), 0.17 - 0.05 * plant, -0.46 - 0.14 * plant))
        const elbow = joint(sh, hnd, 0.28, 0.26, V(side * 0.7, -0.6, 0.5))
        upper[i].set(elbow, sh)
        fore[i].set(hnd, elbow)
        hand[i].position.copy(hnd)
        poles[i].position.copy(hnd)
        poles[i].rotation.set(0.95 - 1.0 * plant, 0, side * 0.12)
      }
    } else {
      // bokiem do jazdy, lewa noga z przodu; głowa patrzy w dół stoku
      const toe = lean > 0 ? 1 : -1
      const hips = V(-lean * 0.12, 0.8 - flex, 0.03)
      torso.position.copy(hips)
      torso.rotation.set(0, 0, 0)
      torso.rotateY(-Math.PI / 2 + 0.45 + s * 0.15)
      torso.rotateX(-(0.26 + 0.12 * speed))
      torso.rotateZ(-back * 0.3)
      head.rotation.y = 0.95 - s * 0.1
      planks[0].position.set(0, 0, 0)
      for (const i of [0, 1]) {
        const z = i ? 0.27 : -0.27
        boot[i].position.set(0, 0.01, z)
        boot[i].rotation.set(0, -Math.PI / 2 + (i ? -0.1 : 0.26), 0)
        const ankle = V(-0.02, 0.24, z)
        const h = hips.clone().add(V(0, 0, i ? hip : -hip))
        const knee = joint(h, ankle, 0.42, 0.4, V(1, 0, i ? 0.35 : -0.35))
        thigh[i].set(knee, h)
        shin[i].set(ankle, knee)
      }
      torso.updateMatrix()
      for (const i of [0, 1]) {
        const front = i === 0
        // przy tym obrocie tułowia +x to strona nosa deski
        const sh = V(front ? shoulder : -shoulder, 0.43, 0).applyMatrix4(torso.matrix)
        const hnd = hips.clone().add(V(0.12 + 0.1 * toe * Math.abs(s), 0.24 + (front ? 0.02 : 0.1), front ? -0.56 : 0.5))
        const elbow = joint(sh, hnd, 0.28, 0.26, V(0.1, -1, 0))
        upper[i].set(elbow, sh)
        fore[i].set(hnd, elbow)
        hand[i].position.copy(hnd)
      }
    }
    if (braid) braid.rotation.x = -0.5 - 0.6 * speed + 0.12 * Math.sin(phase * 5)
    if (braid) braid.rotation.z = lean * 0.6
  }
  pose({ lean: 0, phase: 0, speed: 0.3 })
  return { root, pose }
}
