import { DIFF, DIFF_HEX } from '../lib/snap'
import { km, routeTitle, type Route } from '../lib/routes'
import { useRide } from '../hooks/useRide'
import { riderName, useRiderProfile } from '../lib/rider'
import type { FeatureCollection } from 'geojson'
import RiderPicker from './RiderPicker'

export function RouteBadge({ route }: { route: Route }) {
  return (
    <span className="route-badge" style={{ background: DIFF_HEX[route.difficulty] ?? DIFF_HEX.unknown }}>
      {route.ref.length <= 4 ? route.ref : ''}
    </span>
  )
}

export function routeFacts(r: Route): string {
  const drop = r.top !== null && r.bottom !== null ? `↓ ${r.top - r.bottom} m` : null
  return [DIFF[r.difficulty], km(r.length), drop].filter(Boolean).join(' · ')
}

/** Wybrana trasa: opis i start przejazdu. */
export function RouteCard({ route, area, onRide, onClose }: {
  route: Route; area: string; onRide: () => void; onClose: () => void
}) {
  return (
    <section className="dock route-card" aria-label="Wybrana trasa">
      <div className="route-head">
        <RouteBadge route={route} />
        <div className="route-title">
          <strong>{routeTitle(route)}</strong>
          <small>{routeFacts(route)}</small>
          <small>{area}{route.top !== null && ` · ${route.top} → ${route.bottom} m n.p.m.`}</small>
        </div>
        <button className="icon" onClick={onClose} aria-label="Zamknij trasę">✕</button>
      </div>
      <RiderPicker />
      <button className="primary big" onClick={onRide}>▶ Zobacz na żywo</button>
    </section>
  )
}

/** Zjazd na pełnym ekranie: widok zza pleców i sterowanie. */
export function RideView({ route, resort, jacket, onClose }: {
  route: Route; resort: FeatureCollection; jacket: string; onClose: () => void
}) {
  const [rider] = useRiderProfile()
  const ride = useRide({ route, resort, rider, jacket })
  const { path, at, playing, speed, status } = ride
  const ele = path.at(at)[2]
  const slope = path.slope(at)
  return (
    <div className="ride">
      <div ref={ride.host} className="ride-stage" onClick={ride.toggle} />
      {status !== 'ready' && (
        <p className="ride-msg" role="status">
          {status === 'loading' ? 'Przygotowuję stok…'
            : status === 'no-terrain' ? 'Nie udało się wczytać terenu tej trasy. Sprawdź zasięg i spróbuj ponownie.'
              : 'Ten telefon nie mógł uruchomić widoku 3D.'}
        </p>
      )}
      <section className="dock route-card" aria-label="Przejazd trasą">
        <div className="route-head">
          <RouteBadge route={route} />
          <div className="route-title">
            <strong>{routeTitle(route)}</strong>
            <small>
              {ele !== undefined && `${Math.round(ele)} m n.p.m. · `}
              {slope !== null && `nachylenie ${Math.max(0, Math.round(slope))}% · `}
              zostało {km(path.length - at)}
            </small>
            <small>{riderName(rider)} · {ride.kmh} km/h</small>
          </div>
          <button className="icon" onClick={onClose} aria-label="Zakończ przejazd">✕</button>
        </div>
        <div className="ride-track">
          <Profile values={path.profile()} progress={path.length ? at / path.length : 0} />
          <input type="range" min={0} max={Math.round(path.length)} value={Math.round(at)} aria-label="Miejsce na trasie"
            aria-valuetext={`${km(at)} z ${km(path.length)}`} disabled={status !== 'ready'}
            onChange={(e) => ride.seek(Number(e.target.value))} />
        </div>
        <div className="ride-controls">
          <button className="primary" onClick={ride.toggle} disabled={status !== 'ready'}>
            {playing ? '❚❚ Pauza' : at >= path.length ? '↻ Od nowa' : '▶ Jedź'}
          </button>
          <div className="seg" role="group" aria-label="Prędkość">
            {[1, 2, 3].map((s) => (
              <button key={s} className={speed === s ? 'on' : ''} aria-pressed={speed === s} onClick={() => ride.setSpeed(s)}>{s}×</button>
            ))}
          </div>
        </div>
      </section>
    </div>
  )
}

function Profile({ values, progress }: { values: number[] | null; progress: number }) {
  if (!values) return null
  const min = Math.min(...values)
  const span = Math.max(...values) - min || 1
  const line = values.map((v, i) => `${(i / (values.length - 1)) * 100},${34 - ((v - min) / span) * 30}`).join(' ')
  return (
    <svg className="profile" viewBox="0 0 100 36" preserveAspectRatio="none" aria-hidden="true">
      <polygon points={`0,36 ${line} 100,36`} />
      <line x1={progress * 100} x2={progress * 100} y1="0" y2="36" />
    </svg>
  )
}
