import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import * as maplibregl from 'maplibre-gl'
import type { GeoJSONSource, Map as MLMap } from 'maplibre-gl'
import { alreadyCovered, areaFor, areaGeoJson, findPlaces, SIZES, startJob, waysAround, type Area, type Place, type Way } from '../lib/addResort'
import { errorText } from '../lib/api'
import { styleFor } from '../lib/mapStyles'
import { DIFF_HEX } from '../lib/snap'
import { storage } from '../lib/storage'
import type { ResortMeta } from '../types'
import Sheet from './Sheet'

const LS_PASSWORD = 'skitracker.addPassword'

/** Dodawanie ośrodka: nazwa → miejsce z listy → obszar na mapie → zgłoszenie na serwer. */
export default function AddResort({ resorts, onStarted, onClose }: {
  resorts: ResortMeta[]; onStarted: () => void; onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [places, setPlaces] = useState<Place[] | null>(null)
  const [place, setPlace] = useState<Place | null>(null)
  const [ways, setWays] = useState<Way[] | null>(null)
  const [size, setSize] = useState(1)
  const [area, setArea] = useState('')
  const [region, setRegion] = useState('')
  const [password, setPassword] = useState(() => storage.get(LS_PASSWORD) ?? '')
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const found = useMemo(() => (ways && place ? areaFor(ways, place, SIZES[size]) : null), [ways, place, size])
  const covered = found ? alreadyCovered(found.bbox, resorts) : undefined
  const regions = [...new Set(resorts.map((r) => r.region).filter(Boolean))]

  async function work(label: string, fn: () => Promise<void>) {
    setBusy(label); setErr(null)
    try { await fn() } catch (e) { setErr(errorText((e as Error).name === 'TimeoutError' || e instanceof TypeError ? new Error('network') : e)) } finally { setBusy(null) }
  }

  const search = (e: FormEvent) => {
    e.preventDefault()
    if (query.trim().length < 2) return
    void work('Szukam…', async () => { setPlaces(await findPlaces(query.trim())) })
  }
  const choose = (p: Place) => work('Sprawdzam trasy w okolicy…', async () => {
    const w = await waysAround(p)
    setPlace(p); setWays(w); setSize(1); setArea(p.label); setRegion(p.region)
  })
  const back = () => { setPlace(null); setWays(null); setErr(null) }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!found || !place) return
    void work('Wysyłam…', async () => {
      try {
        await startJob({ area: area.trim(), region: region.trim(), country: place.country, bbox: found.bbox, password })
      } catch (x) {
        if ((x as Error).message === 'wrong_password') storage.remove(LS_PASSWORD)
        throw x
      }
      storage.set(LS_PASSWORD, password)
      onStarted()
    })
  }

  return (
    <Sheet title="Dodaj ośrodek" onClose={onClose}>
      {!place ? (
        <>
          <form className="add-search" onSubmit={search}>
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Np. Zell am See"
              aria-label="Nazwa ośrodka lub miejscowości" autoComplete="off" />
            <button className="primary" disabled={!!busy || query.trim().length < 2}>Szukaj</button>
          </form>
          {places?.length === 0 && <p className="muted">Nie ma takiego miejsca. Spróbuj nazwy miejscowości.</p>}
          <ul className="route-list">
            {places?.map((p) => (
              <li key={p.id}>
                <button onClick={() => choose(p)} disabled={!!busy}>
                  <span className="route-title"><strong>{p.label}</strong><small>{p.detail}</small></span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : !found ? (
        <>
          <p>W promieniu 12 km od miejsca „{place.label}” OpenStreetMap nie ma tras zjazdowych.</p>
          <button onClick={back}>Szukaj dalej</button>
        </>
      ) : (
        <form className="add-form" onSubmit={submit}>
          <AreaMap area={found} />
          <div className="add-size">
            <p><strong>{found.runs} odcinków tras, {found.lifts} wyciągów</strong><br />
              <small className="muted">Czegoś brakuje albo jest za dużo? Zmień obszar.</small></p>
            <button type="button" onClick={() => setSize(size - 1)} disabled={size === 0} aria-label="Mniejszy obszar">−</button>
            <button type="button" onClick={() => setSize(size + 1)} disabled={size === SIZES.length - 1} aria-label="Większy obszar">+</button>
          </div>
          {covered && <p className="banner">Ten obszar jest już w aplikacji: {covered.area ?? covered.name}.</p>}
          {found.cut && !found.tooBig && <p className="muted small">Ośrodek sięga dalej niż 12 km od wybranego miejsca. Resztę dodaj osobno, szukając kolejnej miejscowości.</p>}
          {found.tooBig && <p className="banner warn">Obszar jest za duży. Zmniejsz go przyciskiem −.</p>}
          <label className="field"><span>Nazwa</span>
            <input value={area} onChange={(e) => setArea(e.target.value)} minLength={2} maxLength={60} required /></label>
          <label className="field"><span>Region w wyszukiwarce</span>
            <input value={region} onChange={(e) => setRegion(e.target.value)} minLength={2} maxLength={60} required list="regions" /></label>
          <datalist id="regions">{regions.map((r) => <option key={r} value={r} />)}</datalist>
          <label className="field"><span>Hasło do dodawania</span>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" /></label>
          <div className="add-actions">
            <button type="button" onClick={back} disabled={!!busy}>Wstecz</button>
            <button className="primary" disabled={!!busy || found.tooBig || !!covered}>Dodaj ośrodek</button>
          </div>
        </form>
      )}
      {busy && <p className="muted" role="status">{busy}</p>}
      {err && <p className="error" role="alert">{err}</p>}
    </Sheet>
  )
}

function AreaMap({ area }: { area: Area }) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<MLMap | null>(null)
  const latest = useRef(area)
  latest.current = area

  const draw = () => {
    const src = map.current?.getSource('area') as GeoJSONSource | undefined
    if (!src) return
    src.setData(areaGeoJson(latest.current))
    const [w, s, e, n] = latest.current.bbox
    map.current!.fitBounds([[w, s], [e, n]], { padding: 14, duration: 0 })
  }
  useEffect(() => {
    const m = new maplibregl.Map({ container: el.current!, style: styleFor('winter'), attributionControl: { compact: true },
      center: [(area.bbox[0] + area.bbox[2]) / 2, (area.bbox[1] + area.bbox[3]) / 2], zoom: 10 })
    map.current = m
    m.on('load', () => {
      el.current?.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show') // źródła pod ⓘ
      m.addSource('area', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
      m.addLayer({ id: 'box', type: 'fill', source: 'area', filter: ['==', ['get', 'kind'], 'area'], paint: { 'fill-color': '#0b3d91', 'fill-opacity': 0.08 } })
      m.addLayer({ id: 'box-edge', type: 'line', source: 'area', filter: ['==', ['get', 'kind'], 'area'], paint: { 'line-color': '#0b3d91', 'line-width': 2, 'line-dasharray': [2, 2] } })
      m.addLayer({ id: 'lift', type: 'line', source: 'area', filter: ['==', ['get', 'kind'], 'lift'], paint: { 'line-color': '#3a3f46', 'line-width': 1 } })
      m.addLayer({ id: 'run', type: 'line', source: 'area', filter: ['==', ['get', 'kind'], 'run'], paint: { 'line-width': 2,
        'line-color': ['match', ['get', 'difficulty'], 'novice', DIFF_HEX.novice, 'easy', DIFF_HEX.easy, 'intermediate', DIFF_HEX.intermediate,
          'advanced', DIFF_HEX.advanced, 'expert', DIFF_HEX.expert, 'freeride', DIFF_HEX.freeride, DIFF_HEX.unknown] } })
      draw()
    })
    return () => { m.remove(); map.current = null }
    // mapa powstaje raz; zmianę obszaru rysuje efekt niżej
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(draw, [area])
  return <div ref={el} className="area-map" role="img" aria-label="Obszar, który zostanie dodany" />
}
