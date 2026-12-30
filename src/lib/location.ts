// Jedno źródło lokalizacji dla PWA i aplikacji na Androida.
// PWA: navigator.geolocation (działa przy otwartej aplikacji).
// Android: usługa w tle z powiadomieniem — działa przy zablokowanym ekranie.
import { registerPlugin } from '@capacitor/core'
import type { BackgroundGeolocationPlugin } from '@capacitor-community/background-geolocation'
import { LocalNotifications } from '@capacitor/local-notifications'
import { isNative } from './platform'

export type Fix = {
  lat: number
  lon: number
  accuracy: number
  speed: number | null
  heading: number | null
  timestamp: number
}

export type LocationError = 'denied' | 'unavailable' | 'unsupported'

// ── Tryb symulacji (?sim w adresie): udaje zjazd wybraną trasą — do testów w domu ──
const simParam = new URLSearchParams(location.search).get('sim')
if (simParam !== null) {
  try { simParam === '0' ? localStorage.removeItem('skitracker.sim') : localStorage.setItem('skitracker.sim', '1') } catch { /* ignore */ }
}
export const isSim = (() => { try { return localStorage.getItem('skitracker.sim') === '1' } catch { return false } })()
let simRoute: number[][] | null = null
/** Trasa, po której jedzie symulacja (ustawia mapa po wczytaniu ośrodka). */
export function setSimRoute(coords: number[][] | null) { simRoute = coords }

function simulate(onFix: (f: Fix) => void): () => void {
  const SPEED = 9 // m/s ≈ 32 km/h
  let along = 0
  const id = setInterval(() => {
    const r = simRoute
    if (!r || r.length < 2) return
    const seg = (a: number[], b: number[]) => {
      const kx = 111320 * Math.cos((a[1] * Math.PI) / 180)
      return Math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * 110540)
    }
    let total = 0
    for (let i = 0; i < r.length - 1; i++) total += seg(r[i], r[i + 1])
    along = (along + SPEED * 2) % Math.max(total, 1)
    let left = along
    for (let i = 0; i < r.length - 1; i++) {
      const d = seg(r[i], r[i + 1])
      if (left <= d) {
        const t = d ? left / d : 0
        onFix({ lon: r[i][0] + (r[i + 1][0] - r[i][0]) * t, lat: r[i][1] + (r[i + 1][1] - r[i][1]) * t,
          accuracy: 5, speed: SPEED, heading: null, timestamp: Date.now() })
        return
      }
      left -= d
    }
  }, 2000)
  return () => clearInterval(id)
}

const BG = isNative ? registerPlugin<BackgroundGeolocationPlugin>('BackgroundGeolocation') : null

/** Zaczyna śledzenie; zwraca funkcję zatrzymującą. */
export function watchLocation(onFix: (f: Fix) => void, onError: (e: LocationError) => void): () => void {
  if (BG) {
    let id: string | null = null
    let stopped = false
    ;(async () => {
      // Android 13+: bez zgody na powiadomienia usługa w tle nie wystartuje
      try {
        const p = await LocalNotifications.checkPermissions()
        if (p.display !== 'granted') await LocalNotifications.requestPermissions()
      } catch { /* starsze Androidy */ }
      id = await BG.addWatcher(
        {
          backgroundTitle: 'Ski Tracker udostępnia Twoją pozycję',
          backgroundMessage: 'Grupa widzi Cię na mapie. Wyłączysz to w apce przyciskiem „Widać Cię”.',
          requestPermissions: true,
          stale: false,
          distanceFilter: 10,
        },
        (loc, err) => {
          if (err) { onError(err.code === 'NOT_AUTHORIZED' ? 'denied' : 'unavailable'); return }
          if (!loc) return
          onFix({
            lat: loc.latitude, lon: loc.longitude, accuracy: loc.accuracy,
            speed: loc.speed ?? null, heading: loc.bearing ?? null, timestamp: loc.time ?? Date.now(),
          })
        },
      )
      if (stopped && id) BG.removeWatcher({ id })
    })()
    return () => { stopped = true; if (id) BG.removeWatcher({ id }) }
  }

  if (isSim) return simulate(onFix)
  if (!('geolocation' in navigator)) { onError('unsupported'); return () => {} }
  const wid = navigator.geolocation.watchPosition(
    (p) => onFix({
      lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy,
      speed: p.coords.speed, heading: p.coords.heading, timestamp: p.timestamp,
    }),
    (e) => onError(e.code === e.PERMISSION_DENIED ? 'denied' : 'unavailable'),
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 },
  )
  return () => navigator.geolocation.clearWatch(wid)
}

export function openLocationSettings() {
  BG?.openSettings()
}
