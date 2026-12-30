import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as maplibregl from 'maplibre-gl'
import type { GeoJSONSource, Map as MLMap } from 'maplibre-gl'
import type { Feature, FeatureCollection, Point } from 'geojson'
import { api, errorText } from '../lib/api'
import { loadResort, loadResortIndex } from '../lib/resorts'
import { DIFF_HEX, Snapper } from '../lib/snap'
import { ago, STALE_MS } from '../lib/geo'
import { storage } from '../lib/storage'
import { isNative } from '../lib/platform'
import { isSim, setSimRoute } from '../lib/location'
import { useGroupLive } from '../hooks/useGroupLive'
import { useGeolocation } from '../hooks/useGeolocation'
import { usePositionSender } from '../hooks/usePositionSender'
import { useWakeLock } from '../hooks/useWakeLock'
import { useNow } from '../hooks/useNow'
import { buildRoutes, type Route } from '../lib/routes'
import { addBadgeImages, badgePoints } from '../lib/badges'
import type { ResortMeta } from '../types'
import Sheet from '../components/Sheet'
import InviteCard from '../components/InviteCard'
import ValidityPicker from '../components/ValidityPicker'
import { longDate, untilOf, type Validity } from '../lib/validity'
import RouteSearch from '../components/RouteSearch'
import { RideView, RouteCard } from '../components/RouteCard'
import { BASE_STYLES, DEM_SOURCE, FONT, FONT_BOLD, hillshadeBefore, styleFor, type BaseStyle } from '../lib/mapStyles'
const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] }

type Props = { groupId: string; userId: string; onExit: () => void }

export default function MapScreen({ groupId, userId, onExit }: Props) {
  const { group, members, positions, loaded, notFound, connected, send } = useGroupLive(groupId)
  const me = members.find((m) => m.user_id === userId)
  const sharing = me?.sharing ?? false
  const isOwner = group?.owner_id === userId

  const [keepAwake, setKeepAwake] = useState(() => storage.get('skitracker.awake') === '1')
  // Android: GPS (z usługą w tle) tylko gdy udostępniamy; PWA: zawsze, żeby widzieć siebie
  const { pos, error: gpsError } = useGeolocation(isNative ? sharing : true)
  const { lastSent, offline } = usePositionSender({ groupId, userId, pos, enabled: sharing, send })
  const wake = useWakeLock(!isNative && sharing && keepAwake)
  const now = useNow(15000)

  const [resorts, setResorts] = useState<ResortMeta[]>([])
  const [resortId, setResortId] = useState<string | null>(() => storage.get(`skitracker.resort.${groupId}`))
  const [resortData, setResortData] = useState<FeatureCollection | null>(null)
  const [sheet, setSheet] = useState(false)
  const [validity, setValidity] = useState<Validity | null>(null) // null = bez zmian
  const [toast, setToast] = useState<string | null>(null)

  const mapEl = useRef<HTMLDivElement>(null)
  const map = useRef<MLMap | null>(null)
  const [mapReady, setMapReady] = useState(false)
  const [styleGen, setStyleGen] = useState(0) // rośnie po każdej zmianie stylu → ponowne setData
  const fittedFor = useRef<string | null>(null)
  const [base, setBase] = useState<BaseStyle>(() => (storage.get('skitracker.base') as BaseStyle) || 'winter')
  const [is3d, setIs3d] = useState(() => storage.get('skitracker.3d') !== '0')
  const baseRef = useRef(base)
  const is3dRef = useRef(is3d)

  // przeglądanie tras: trasa z innego ośrodka zmienia mapę tylko do zamknięcia karty
  const [searching, setSearching] = useState(false)
  const [picked, setPicked] = useState<Route | null>(null)
  const [riding, setRiding] = useState(false)

  const homeResortId = resortId ?? group?.resort_id ?? null
  const activeResortId = picked?.resortId ?? homeResortId
  const meta = resorts.find((r) => r.id === activeResortId) ?? null
  const snapper = useMemo(() => (resortData && meta ? new Snapper(resortData, meta.center) : null), [resortData, meta])

  const routes = useMemo(() => (resortData && meta ? buildRoutes(resortData, meta.id) : []), [resortData, meta])
  const routesRef = useRef(routes)
  routesRef.current = routes

  // ── dane ośrodka ──
  const reloadResorts = useCallback(() => {
    // ta sama lista = ta sama tablica, żeby nie wczytywać mapy od nowa
    loadResortIndex().then((next) => setResorts((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next)), () => { /* zostaje poprzednia */ })
  }, [])
  useEffect(reloadResorts, [reloadResorts])
  useEffect(() => {
    if (!meta) return
    let cancelled = false
    setResortData(null) // nie mieszaj tras poprzedniego ośrodka z nowym
    loadResort(meta).then((d) => { if (!cancelled) setResortData(d) })
    return () => { cancelled = true }
  }, [meta])

  // symulacja: każdy telefon „jedzie” inną długą trasą ośrodka
  useEffect(() => {
    if (!isSim || !resortData) return
    const runs = resortData.features
      .filter((f) => f.properties?.kind === 'run' && f.geometry.type === 'LineString')
      .map((f) => (f.geometry as { coordinates: number[][] }).coordinates)
      .filter((c) => c.length > 8)
      .sort((a, b) => b.length - a.length)
      .slice(0, 12)
    if (!runs.length) return
    const h = [...userId].reduce((a, ch) => a + ch.charCodeAt(0), 0)
    const r = runs[h % runs.length]
    setSimRoute(r)
    return () => setSimRoute(null)
  }, [resortData, userId])

  // ── mapa ──
  useEffect(() => {
    if (!mapEl.current) return
    const m = new maplibregl.Map({
      container: mapEl.current, style: styleFor(baseRef.current), center: [19.03, 49.69], zoom: 12,
      attributionControl: { compact: true }, maxPitch: 75,
    })
    m.addControl(new maplibregl.NavigationControl({ showZoom: false, visualizePitch: true }), 'top-right')
    m.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left')
    // Źródła map (wymóg licencji OSM/OpenFreeMap) zwinięte do małego przycisku ⓘ
    const collapseAttrib = () => m.getContainer().querySelector('.maplibregl-ctrl-attrib')
      ?.classList.remove('maplibregl-compact-show')
    m.once('load', collapseAttrib)
    m.once('idle', collapseAttrib)
    // style.load: po starcie i po każdym setStyle — dokładamy nasze warstwy od nowa
    m.on('style.load', () => {
      addOverlay(m, baseRef.current, is3dRef.current)
      setMapReady(true)
      setStyleGen((g) => g + 1)
    })
    // dotknięcie trasy (z zapasem na palec) otwiera jej kartę
    m.on('click', (e) => {
      if (!m.getLayer('runs')) return
      const { x, y } = e.point
      // najpierw kwadracik z numerem — jest celem dotknięcia, linie pod nim nie
      const badge = m.queryRenderedFeatures([[x - 10, y - 10], [x + 10, y + 10]], { layers: ['route-badges'] })[0]
      const tapped = badge && routesRef.current.find((r) => r.id === badge.properties.route)
      if (tapped) { setPicked(tapped); return }
      const ids = m.queryRenderedFeatures([[x - 10, y - 10], [x + 10, y + 10]], { layers: ['runs', 'freeride'] })
        .map((f) => Number(f.properties.osm_id))
      const hit = ids.map((id) => routesRef.current.find((r) => r.osmIds.includes(id))).find(Boolean)
      if (hit) setPicked(hit)
    })
    map.current = m
    return () => { m.remove(); map.current = null; setMapReady(false) }
  }, [])

  // zmiana podkładu
  useEffect(() => {
    if (baseRef.current === base) return
    baseRef.current = base
    storage.set('skitracker.base', base)
    map.current?.setStyle(styleFor(base), { diff: false })
  }, [base])

  // 2D / 3D
  useEffect(() => {
    is3dRef.current = is3d
    storage.set('skitracker.3d', is3d ? '1' : '0')
    const m = map.current
    if (!m || !mapReady || !m.getSource('terrain')) return
    if (is3d) {
      m.setTerrain({ source: 'terrain', exaggeration: 1.2 })
      m.easeTo({ pitch: 58, duration: 600 })
    } else {
      m.setTerrain(null)
      m.easeTo({ pitch: 0, bearing: 0, duration: 600 })
    }
  }, [is3d, mapReady])

  // wybrana trasa: podświetlenie i kadr
  useEffect(() => {
    if (!mapReady) return
    ;(map.current?.getSource('picked') as GeoJSONSource | undefined)?.setData(picked
      ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: picked.coords } }
      : EMPTY)
  }, [mapReady, styleGen, picked])
  useEffect(() => {
    const m = map.current
    if (!m || !picked) return
    const b = new maplibregl.LngLatBounds()
    picked.coords.forEach((c) => b.extend([c[0], c[1]]))
    m.fitBounds(b, { padding: { top: 140, bottom: 300, left: 50, right: 50 }, maxZoom: 15.5,
      pitch: is3dRef.current ? 58 : 0, bearing: is3dRef.current ? m.getBearing() : 0, duration: 800 })
  }, [picked])

  useEffect(() => {
    const m = map.current
    if (!mapReady || !m) return
    ;(m.getSource('resort') as GeoJSONSource | undefined)?.setData(resortData ?? EMPTY)
    if (meta && fittedFor.current !== meta.id) {
      fittedFor.current = meta.id
      if (picked) return // kadr ustawia wybrana trasa
      const [w, s, e, n] = meta.bbox
      m.fitBounds([[w, s], [e, n]], { padding: 30, duration: 0 })
    }
  }, [mapReady, styleGen, resortData, meta, picked])

  useEffect(() => {
    if (!mapReady) return
    ;(map.current?.getSource('badges') as GeoJSONSource | undefined)?.setData(badgePoints(routes))
  }, [mapReady, styleGen, routes])

  // ── członkowie na mapie ──
  const rows = useMemo(() => members.map((m) => {
    const p = positions[m.user_id]
    const stale = p ? now - new Date(p.recorded_at).getTime() > STALE_MS : true
    const where = p && snapper ? snapper.nearest(p.lon, p.lat)?.text ?? null : null
    return { m, p, stale, where }
  }), [members, positions, now, snapper])

  useEffect(() => {
    const m = map.current
    if (!mapReady || !m) return
    const feats: Feature<Point>[] = rows
      .filter((r) => r.p && r.m.sharing && r.m.user_id !== userId)
      .map((r) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [r.p!.lon, r.p!.lat] },
        properties: {
          color: r.m.color, stale: r.stale,
          label: r.stale ? `${r.m.display_name} · ${ago(r.p!.recorded_at, now)}` : r.m.display_name,
        },
      }))
    ;(m.getSource('members') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: feats })
  }, [mapReady, styleGen, rows, userId, now])

  useEffect(() => {
    const m = map.current
    if (!mapReady || !m || !pos) return
    ;(m.getSource('me') as GeoJSONSource | undefined)?.setData({
      type: 'Feature', properties: {},
      geometry: { type: 'Point', coordinates: [pos.lon, pos.lat] },
    })
  }, [mapReady, styleGen, pos])

  // po otwarciu mapy: raz przybliż do ekipy (jeśli ktoś ma pozycję), zamiast całego ośrodka
  const autoFitted = useRef(false)
  useEffect(() => {
    if (autoFitted.current || !mapReady || !map.current || picked) return
    const pts = members
      .filter((m) => m.sharing && positions[m.user_id] && Date.now() - new Date(positions[m.user_id].recorded_at).getTime() < 3 * 3600_000)
      .map((m) => [positions[m.user_id].lon, positions[m.user_id].lat] as [number, number])
    if (!pts.length) return
    autoFitted.current = true
    const b = new maplibregl.LngLatBounds(pts[0], pts[0])
    pts.forEach((p) => b.extend(p))
    map.current.fitBounds(b, { padding: { top: 140, bottom: 190, left: 50, right: 50 }, maxZoom: 15, duration: 0 })
  }, [mapReady, styleGen, members, positions, picked])

  // ── akcje ──
  const flash = (t: string) => { setToast(t); setTimeout(() => setToast(null), 2500) }
  const flyTo = (lon: number, lat: number) => map.current?.flyTo({ center: [lon, lat], zoom: 15.5 })

  const act = async (body: Record<string, unknown>) => {
    try { return await api<Record<string, unknown>>(`/api/groups/${groupId}/action`, body) } catch (e) { flash(errorText(e)); return null }
  }

  async function toggleSharing() {
    await act({ type: 'sharing', value: !sharing })
  }

  async function rotateCode() {
    if (!confirm('Zrobić nowy kod? Stary przestanie działać, ale ekipa zostaje w grupie.')) return
    if (await act({ type: 'rotate' })) flash('Nowy kod gotowy')
  }

  async function saveValidity() {
    const until = validity && untilOf(validity)
    if (!until || !group) return
    // skrócenie = wcześniejsze usunięcie grupy, więc pytamy
    if (Date.parse(until) < Date.parse(group.expires_at) && !confirm(`Na pewno skrócić? Po ${longDate(until)} grupa zniknie razem z pozycjami.`)) return
    if (await act({ type: 'validity', until })) { setValidity(null); flash('Zapisane, nowa data ustawiona') }
  }

  async function leave() {
    if (isOwner) {
      if (!confirm('Usunąć grupę u wszystkich? Pozycje też znikną.')) return
      if (!(await act({ type: 'end' }))) return
    } else {
      if (!confirm('Na pewno wychodzisz z grupy?')) return
      if (!(await act({ type: 'leave' }))) return
    }
    onExit()
  }

  async function kick(uid: string, name: string) {
    if (!confirm(`Usunąć ${name} z grupy?`)) return
    await act({ type: 'kick', userId: uid })
  }

  function showAll() {
    const pts = rows.filter((r) => r.p && r.m.sharing).map((r) => [r.p!.lon, r.p!.lat] as [number, number])
    if (pos) pts.push([pos.lon, pos.lat])
    if (!pts.length || !map.current) return
    const b = new maplibregl.LngLatBounds(pts[0], pts[0])
    pts.forEach((p) => b.extend(p))
    map.current.fitBounds(b, { padding: { top: 140, bottom: 190, left: 50, right: 50 }, maxZoom: 15.5 })
  }

  const pickRoute = (r: Route) => { setSearching(false); setPicked(r) }

  const changeResort = (id: string) => {
    storage.set(`skitracker.resort.${groupId}`, id)
    setResortId(id)
  }

  const toggleAwake = () => {
    storage.set('skitracker.awake', keepAwake ? '0' : '1')
    setKeepAwake(!keepAwake)
  }

  // ── stany brzegowe ──
  if (notFound || (loaded && group && !me)) {
    return (
      <div className="center">
        <p>Tej grupy już nie ma albo Cię w niej nie ma.</p>
        <button onClick={onExit}>Wróć</button>
      </div>
    )
  }

  const myWhere = pos && snapper ? snapper.nearest(pos.lon, pos.lat)?.text : null
  const others = rows.filter((r) => r.m.user_id !== userId)
  const shortWhere = (w: string | null) => (w ? w.replace(/ \(.*\)$/, '') : 'poza trasą')
  const expires = group ? longDate(group.expires_at) : ''

  return (
    <div className="map-screen">
      <div ref={mapEl} className="map" />

      <header className="topbar">
        <div className="title-row">
          <button className="back" onClick={onExit} aria-label="Moje grupy">‹</button>
          <button className="title" onClick={() => setSheet(true)} aria-label="Grupa i zaproszenie">
          <strong>{group?.name ?? '…'}</strong>
          <small>{meta?.name ?? ' '}</small>
          </button>
          <button className="back" onClick={() => setSearching(true)} disabled={!resorts.length} aria-label="Szukaj trasy">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
              <circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.5 15.5 21 21" />
            </svg>
          </button>
        </div>
        <div className="seg" role="group" aria-label="Wygląd mapy">
          {BASE_STYLES.map((b) => (
            <button key={b.id} className={base === b.id ? 'on' : ''} onClick={() => setBase(b.id)}>{b.label}</button>
          ))}
          <button className={is3d ? 'on' : ''} onClick={() => setIs3d(!is3d)} aria-pressed={is3d}>3D</button>
        </div>
      </header>

      <div className="banners">
        {isSim && <div className="banner">Tryb symulacji — pozycja jedzie po trasie (wyłącz: dodaj ?sim=0 do adresu)</div>}
        {meta && !meta.version && <div className="banner">Tras tego ośrodka jeszcze nie mamy.</div>}
        {gpsError && <div className="banner warn">{gpsError}</div>}
        {loaded && !connected && <div className="banner warn">Łączę się… słaby zasięg?</div>}
        {sharing && offline && connected && <div className="banner warn">Nie ma zasięgu. Wyślę Twoją pozycję, jak wróci.</div>}
      </div>
      {toast && <div className="toast" role="status">{toast}</div>}

      {pos && !picked && (
        <button className="fab" onClick={() => flyTo(pos.lon, pos.lat)} aria-label="Pokaż moją pozycję">◎</button>
      )}

      {picked && (riding && resortData && meta?.id === picked.resortId
        ? <RideView route={picked} resort={resortData} jacket={me?.color ?? '#0b3d91'} onClose={() => setRiding(false)} />
        : <RouteCard route={picked} area={meta?.area ?? meta?.name ?? ''} onRide={() => setRiding(true)} onClose={() => setPicked(null)} />)}

      {!picked && <section className="dock">
        <div className="dock-me">
          <button className={`share ${sharing ? 'on' : ''}`} onClick={toggleSharing} aria-pressed={sharing}>
            <span className="led" />{sharing ? 'Widać Cię' : 'Ukrywasz się'}
          </button>
          <p className="me-status">
            {myWhere ? shortWhere(myWhere) : pos ? 'Poza trasą' : 'Szukam GPS…'}
            {pos && <span> · ±{Math.round(pos.accuracy)} m</span>}
            {sharing && lastSent && <span> · wysłano {ago(new Date(lastSent).toISOString(), now)}</span>}
          </p>
          {!isNative && wake.supported && sharing && (
            <button className={`icon-btn ${keepAwake ? 'on' : ''}`} onClick={toggleAwake}
              aria-pressed={keepAwake} title="Nie wygaszaj ekranu (pozycja wysyła się bez przerwy)">
              {keepAwake ? (wake.active ? '☀︎' : '…') : '☾'}
            </button>
          )}
        </div>

        <div className="chips-row">
          {others.map(({ m, p, stale, where }) => (
            <button key={m.user_id} className="chip" onClick={() => p && flyTo(p.lon, p.lat)} disabled={!p || !m.sharing}>
              <span className="ring"><i style={stale || !m.sharing
                ? { background: 'var(--ring-bg)', boxShadow: `inset 0 0 0 3px ${m.color}` }
                : { background: m.color }} /></span>
              <span className="chip-text">
                <strong>{m.display_name}</strong>
                <small>
                  {!m.sharing ? 'ukrywa się' : !p ? 'nie wiemy gdzie'
                    : `${shortWhere(where)} · ${ago(p.recorded_at, now)}${p.speed && p.speed > 1.5 ? ` · ${Math.round(p.speed * 3.6)} km/h` : ''}`}
                </small>
              </span>
            </button>
          ))}
          {others.length === 0 && (
            <button className="chip invite-chip" onClick={() => setSheet(true)}>
              <span className="chip-text"><strong>Zaproś ekipę</strong><small>kod {group?.code}</small></span>
            </button>
          )}
          {others.length > 0 && <button className="show-all" onClick={showAll}>⌖ Pokaż wszystkich</button>}
        </div>
      </section>}

      {searching && <RouteSearch resorts={resorts} resortId={activeResortId} onPick={pickRoute} onReload={reloadResorts} onClose={() => setSearching(false)} />}

      {sheet && group && (
        <Sheet title={group.name} onClose={() => setSheet(false)}>
          <InviteCard code={group.code} groupName={group.name} onMessage={flash} />
          <div className="field">
            <span>Grupa działa do {expires}</span>
            {isOwner && !validity && <button onClick={() => setValidity({ days: 30 })}>Przedłuż lub skróć</button>}
            {isOwner && validity && (
              <>
                <ValidityPicker value={validity} onChange={setValidity} />
                <button className="primary" disabled={!untilOf(validity)} onClick={saveValidity}>Zapisz</button>
                <button className="link" onClick={() => setValidity(null)}>Anuluj</button>
              </>
            )}
          </div>

          <label className="field">
            <span>Ośrodek na mapie</span>
            <select value={homeResortId ?? ''} onChange={(e) => changeResort(e.target.value)}>
              {resorts.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>

          <h3>Ekipa ({members.length})</h3>
          <ul className="member-list">
            {members.map((m) => (
              <li key={m.user_id}>
                <span className="dot" style={{ background: m.color }} />
                <span className="grow">{m.display_name}{m.user_id === userId ? ' (Ty)' : ''}{m.role === 'owner' ? ' · założyciel' : ''}</span>
                {isOwner && m.user_id !== userId && (
                  <button className="link danger" onClick={() => kick(m.user_id, m.display_name)}>Usuń</button>
                )}
              </li>
            ))}
          </ul>

          <div className="sheet-actions">
            {isOwner && <button onClick={rotateCode}>Nowy kod</button>}
            <button className="danger" onClick={leave}>{isOwner ? 'Usuń grupę' : 'Wyjdź z grupy'}</button>
          </div>
        </Sheet>
      )}
    </div>
  )
}

/** Nasze źródła i warstwy (rzeźba, trasy, wyciągi, członkowie) — na każdym podkładzie. */
export function addOverlay(m: MLMap, base: BaseStyle, is3d: boolean) {
  const light = base !== 'satellite'
  const halo = light ? '#ffffff' : 'rgba(0,0,0,.75)'
  const ink = light ? '#1d2127' : '#ffffff'
  const DIFF_COLOR: maplibregl.ExpressionSpecification = ['match', ['get', 'difficulty'],
    'novice', DIFF_HEX.novice, 'easy', DIFF_HEX.easy, 'intermediate', DIFF_HEX.intermediate,
    'advanced', DIFF_HEX.advanced, 'expert', DIFF_HEX.expert, 'freeride', DIFF_HEX.freeride, DIFF_HEX.unknown]
  const isRun: maplibregl.ExpressionSpecification = ['==', ['get', 'kind'], 'run']
  const isLine: maplibregl.ExpressionSpecification = ['==', ['geometry-type'], 'LineString']
  const isArea: maplibregl.ExpressionSpecification = ['==', ['geometry-type'], 'Polygon']

  m.addSource('dem', DEM_SOURCE)
  m.addSource('terrain', DEM_SOURCE) // osobne źródło dla 3D — lepsza jakość cieniowania
  m.addLayer({
    id: 'hillshade', type: 'hillshade', source: 'dem',
    paint: {
      'hillshade-exaggeration': base === 'winter' ? 0.6 : base === 'satellite' ? 0.1 : 0.35,
      'hillshade-shadow-color': '#97a1ad',
      'hillshade-accent-color': '#c4cbd4',
      'hillshade-highlight-color': '#ffffff',
      'hillshade-illumination-anchor': 'map',
    },
  }, hillshadeBefore(base))
  if (is3d) { m.setTerrain({ source: 'terrain', exaggeration: 1.2 }); m.setPitch(58) }

  m.addSource('resort', { type: 'geojson', data: EMPTY })
  // obszary tras (szerokie stoki) — półprzezroczysta wstęga jak na tracker.ski
  m.addLayer({ id: 'run-areas', type: 'fill', source: 'resort', filter: ['all', isRun, isArea],
    paint: { 'fill-color': DIFF_COLOR, 'fill-opacity': 0.16 } })
  m.addLayer({ id: 'run-areas-edge', type: 'line', source: 'resort', filter: ['all', isRun, isArea],
    paint: { 'line-color': DIFF_COLOR, 'line-width': 1, 'line-opacity': 0.5 } })
  m.addLayer({ id: 'runs-glow', type: 'line', source: 'resort', filter: ['all', isRun, isLine],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': DIFF_COLOR, 'line-opacity': 0.22,
      'line-width': ['interpolate', ['linear'], ['zoom'], 11, 4, 15, 12], 'line-blur': 2 } })
  m.addSource('picked', { type: 'geojson', data: EMPTY })
  m.addLayer({ id: 'picked', type: 'line', source: 'picked',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#ffc400', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 7, 15, 13, 17, 20] } })
  m.addLayer({ id: 'runs-casing', type: 'line', source: 'resort', filter: ['all', isRun, isLine],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': halo, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 2.5, 15, 5.5] } })
  m.addLayer({ id: 'runs', type: 'line', source: 'resort',
    filter: ['all', isRun, isLine, ['!=', ['get', 'difficulty'], 'freeride']],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': DIFF_COLOR, 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1.3, 15, 3.2] } })
  m.addLayer({ id: 'freeride', type: 'line', source: 'resort',
    filter: ['all', isRun, isLine, ['==', ['get', 'difficulty'], 'freeride']],
    paint: { 'line-width': 2, 'line-color': '#f08c00', 'line-dasharray': [2, 2] } })
  m.addLayer({ id: 'lifts', type: 'line', source: 'resort', filter: ['==', ['get', 'kind'], 'lift'],
    paint: { 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 1, 15, 2],
      'line-color': light ? '#3a3f46' : '#ffffff' } })
  m.addLayer({ id: 'resort-labels', type: 'symbol', source: 'resort', minzoom: 13.5,
    filter: ['all', isLine, ['!=', ['get', 'label'], '']],
    layout: { 'symbol-placement': 'line', 'text-field': ['get', 'label'], 'text-font': FONT,
      'text-size': 11, 'symbol-spacing': 320 },
    paint: { 'text-color': ink, 'text-halo-color': halo, 'text-halo-width': 1.5 } })

  addBadgeImages(m)
  m.addSource('badges', { type: 'geojson', data: EMPTY })
  m.addLayer({ id: 'route-badges', type: 'symbol', source: 'badges', minzoom: 11.5,
    filter: ['step', ['zoom'], ['!', ['get', 'extra']], 14, true],
    layout: { 'icon-image': ['get', 'icon'], 'text-field': ['get', 'ref'], 'text-font': FONT_BOLD,
      'text-size': ['case', ['>', ['length', ['get', 'ref']], 2], 8.5, 11], 'symbol-sort-key': ['get', 'sort'] },
    paint: { 'text-color': '#ffffff' } })

  // członkowie: biała obwódka, kolorowe wnętrze, pogrubione imię nad kropką
  m.addSource('members', { type: 'geojson', data: EMPTY })
  m.addLayer({ id: 'members-ring', type: 'circle', source: 'members',
    paint: { 'circle-radius': 12, 'circle-color': '#ffffff', 'circle-stroke-color': '#2b2f36',
      'circle-stroke-width': 1.5, 'circle-pitch-alignment': 'viewport',
      'circle-opacity': ['case', ['get', 'stale'], 0.7, 1] } })
  m.addLayer({ id: 'members-dot', type: 'circle', source: 'members',
    paint: { 'circle-radius': 8, 'circle-color': ['case', ['get', 'stale'], '#ffffff', ['get', 'color']],
      'circle-stroke-color': ['get', 'color'], 'circle-stroke-width': ['case', ['get', 'stale'], 4, 0],
      'circle-pitch-alignment': 'viewport' } })
  m.addLayer({ id: 'members-label', type: 'symbol', source: 'members',
    layout: { 'text-field': ['get', 'label'], 'text-font': FONT_BOLD, 'text-size': 14,
      'text-anchor': 'bottom', 'text-offset': [0, -1.1], 'text-allow-overlap': true, 'text-max-width': 9 },
    paint: { 'text-color': ink, 'text-halo-color': halo, 'text-halo-width': 2 } })

  m.addSource('me', { type: 'geojson', data: EMPTY })
  m.addLayer({ id: 'me-halo', type: 'circle', source: 'me',
    paint: { 'circle-radius': 18, 'circle-color': '#0a84ff', 'circle-opacity': 0.18, 'circle-pitch-alignment': 'viewport' } })
  m.addLayer({ id: 'me-dot', type: 'circle', source: 'me',
    paint: { 'circle-radius': 8, 'circle-color': '#0a84ff', 'circle-stroke-color': '#fff',
      'circle-stroke-width': 3, 'circle-pitch-alignment': 'viewport' } })
}
