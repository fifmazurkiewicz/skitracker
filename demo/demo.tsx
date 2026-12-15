// Podgląd mapy bez Supabase: trasy pobierane na żywo z Overpass, przykładowi członkowie grupy.
import { StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import * as maplibregl from 'maplibre-gl'
import type { GeoJSONSource, Map as MLMap } from 'maplibre-gl'
import type { Feature, FeatureCollection, LineString } from 'geojson'
import '../src/lib/maplibreSetup'
import 'maplibre-gl/dist/maplibre-gl.css'
import '../src/styles.css'
import { addOverlay } from '../src/screens/MapScreen'
import { BASE_STYLES, styleFor, type BaseStyle } from '../src/lib/mapStyles'
import { Snapper } from '../src/lib/snap'

const AREAS = [
  { id: 'flachau', name: 'Snow Space Salzburg (Flachau, Wagrain)', bbox: [13.30, 47.30, 13.45, 47.38] },
  { id: 'schladming', name: 'Schladming-Dachstein (Planai, Hochwurzen)', bbox: [13.62, 47.34, 13.76, 47.41] },
  { id: 'szczyrk', name: 'Szczyrk (SMR + Skrzyczne)', bbox: [18.98, 49.66, 19.09, 49.73] },
] as const

const SAMPLE = [
  { name: 'Ola', color: '#3cb44b', ago: 'teraz', stale: false },
  { name: 'Kuba', color: '#4363d8', ago: '8 min temu', stale: true },
  { name: 'Marta', color: '#f58231', ago: 'teraz', stale: false },
]

type El = { type: string; id: number; tags?: Record<string, string>; geometry?: { lat: number; lon: number }[];
  members?: { type: string; ref: number; geometry?: { lat: number; lon: number }[] }[] }

async function overpass(bbox: readonly number[]): Promise<FeatureCollection<LineString>> {
  const [w, s, e, n] = bbox
  const b = `${s},${w},${n},${e}`
  const q = `[out:json][timeout:90];(way["piste:type"="downhill"](${b});way["aerialway"]["aerialway"!~"^(station|pylon|goods|zip_line|canopy)$"](${b});relation["route"="piste"]["piste:type"="downhill"](${b}););out tags geom;`
  const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: q }) })
  if (!r.ok) throw new Error(`Overpass ${r.status}`)
  const els = ((await r.json()).elements ?? []) as El[]
  const ways = new Map<number, El>()
  for (const el of els) if (el.type === 'way' && el.geometry) ways.set(el.id, el)
  for (const rel of els.filter((x) => x.type === 'relation')) {
    for (const m of rel.members ?? []) {
      const w2 = ways.get(m.ref)
      if (!w2) continue
      const t = (w2.tags ??= {})
      for (const k of ['name', 'ref', 'piste:difficulty']) if (rel.tags?.[k] && !t[k]) t[k] = rel.tags[k]
    }
  }
  const features: Feature<LineString>[] = []
  for (const w2 of ways.values()) {
    const t = w2.tags ?? {}
    const coords = w2.geometry!.map((p) => [p.lon, p.lat])
    if (coords.length < 2) continue
    const label = t['piste:name'] || t.name || t['piste:ref'] || t.ref || ''
    const props = t.aerialway
      ? { kind: 'lift', lift_type: t.aerialway, label }
      : { kind: 'run', difficulty: t['piste:difficulty'] ?? 'unknown', label }
    features.push({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: coords } })
  }
  return { type: 'FeatureCollection', features }
}

function Demo() {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<MLMap | null>(null)
  const [base, setBase] = useState<BaseStyle>('winter')
  const [is3d, setIs3d] = useState(false)
  const [area, setArea] = useState<(typeof AREAS)[number]>(AREAS[0])
  const [data, setData] = useState<FeatureCollection<LineString> | null>(null)
  const [status, setStatus] = useState('Pobieram trasy z OpenStreetMap…')
  const [gen, setGen] = useState(0)
  const st = useRef({ base, is3d })
  st.current = { base, is3d }

  useEffect(() => {
    const m = new maplibregl.Map({ container: el.current!, style: styleFor('winter'), center: [13.39, 47.34], zoom: 12, maxPitch: 75 })
    m.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right')
    m.on('style.load', () => { addOverlay(m, st.current.base, st.current.is3d); setGen((g) => g + 1) })
    map.current = m
    return () => m.remove()
  }, [])

  useEffect(() => { if (gen) map.current?.setStyle(styleFor(base), { diff: false }) }, [base]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const m = map.current
    if (!m || !gen || !m.getSource('terrain')) return
    if (is3d) { m.setTerrain({ source: 'terrain', exaggeration: 1.3 }); m.easeTo({ pitch: 60 }) }
    else { m.setTerrain(null); m.easeTo({ pitch: 0, bearing: 0 }) }
  }, [is3d, gen])

  useEffect(() => {
    setData(null); setStatus('Pobieram trasy z OpenStreetMap…')
    const [w, s, e, n] = area.bbox
    map.current?.fitBounds([[w, s], [e, n]], { padding: 20, duration: 0 })
    overpass(area.bbox).then((fc) => {
      setData(fc)
      const runs = fc.features.filter((f) => f.properties?.kind === 'run').length
      setStatus(`${runs} odcinków tras, ${fc.features.length - runs} wyciągów`)
    }).catch((err) => setStatus(`Nie udało się pobrać tras: ${err.message}`))
  }, [area])

  useEffect(() => {
    const m = map.current
    if (!m || !gen) return
    ;(m.getSource('resort') as GeoJSONSource | undefined)?.setData(data ?? { type: 'FeatureCollection', features: [] })
    if (!data) return
    // przykładowi członkowie: punkty na losowych trasach
    const runs = data.features.filter((f) => f.properties?.kind === 'run' && f.geometry.coordinates.length > 4)
    const snap = new Snapper(data, [(area.bbox[0] + area.bbox[2]) / 2, (area.bbox[1] + area.bbox[3]) / 2])
    const pts = SAMPLE.map((p, i) => {
      const r = runs[(i * 37 + 11) % Math.max(runs.length, 1)]
      const c = r ? r.geometry.coordinates[Math.floor(r.geometry.coordinates.length / 2)] : [0, 0]
      const where = snap.nearest(c[0], c[1])?.text ?? ''
      return { type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: c },
        properties: { color: p.color, stale: p.stale, label: p.stale ? `${p.name} · ${p.ago}` : p.name, where } }
    })
    ;(m.getSource('members') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: pts })
    setMembers(pts.map((p, i) => ({ ...SAMPLE[i], where: p.properties.where, c: p.geometry.coordinates })))
  }, [data, gen, area])

  const [members, setMembers] = useState<{ name: string; color: string; ago: string; stale: boolean; where: string; c: number[] }[]>([])

  return (
    <div className="map-screen">
      <div ref={el} className="map" />
      <header className="topbar">
        <div className="title">
          <strong>Podgląd mapy</strong>
          <select value={area.id} onChange={(e) => setArea(AREAS.find((a) => a.id === e.target.value)!)}>
            {AREAS.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
        <button className="code-btn">K7MX4P ⤴</button>
      </header>
      <div className="styles">
        {BASE_STYLES.map((b) => <button key={b.id} className={base === b.id ? 'on' : ''} onClick={() => setBase(b.id)}>{b.label}</button>)}
        <button className={is3d ? 'on' : ''} onClick={() => setIs3d(!is3d)}>{is3d ? '3D' : '2D'}</button>
      </div>
      <section className="panel open">
        <p className="me-status" style={{ textAlign: 'center' }}>{status}</p>
        <ul className="members">
          {members.map((m) => (
            <li key={m.name} onClick={() => map.current?.flyTo({ center: m.c as [number, number], zoom: 15 })}>
              <span className="dot" style={{ background: m.color, opacity: m.stale ? 0.45 : 1 }} />
              <div className="who"><strong>{m.name}</strong><small>{m.where || 'poza trasą'} · {m.ago}</small></div>
            </li>
          ))}
        </ul>
        <p className="hint" style={{ padding: '6px 0' }}>Członkowie przykładowi · dane tras © OpenStreetMap</p>
      </section>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode><Demo /></StrictMode>)
