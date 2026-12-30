import { useCallback, useEffect, useRef, useState } from 'react'
import type { FeatureCollection } from 'geojson'
import type { RiderProfile } from '../lib/rider'
import { RoutePath, type Route } from '../lib/routes'
import type { RideScene } from '../ride/scene'

const SPEED = 13 // m/s przy 1× (ok. 47 km/h)

type Args = { route: Route; resort: FeatureCollection; rider: RiderProfile; jacket: string }

/** Zjazd trasą oczami kamery za plecami narciarza. Scena rysuje się w elemencie `host`. */
export function useRide({ route, resort, rider, jacket }: Args) {
  const host = useRef<HTMLDivElement>(null)
  const scene = useRef<RideScene | null>(null)
  const [path] = useState(() => new RoutePath(route.coords))
  const [status, setStatus] = useState<'loading' | 'ready' | 'no-terrain' | 'error'>('loading')
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [at, setAt] = useState(0)
  const pos = useRef(0)

  const show = useCallback((m: number, v: number, dt: number | null) => {
    const s = scene.current
    if (!s) return
    pos.current = Math.max(0, Math.min(path.length, m))
    // tor w scenie jest wygładzony, więc minimalnie inny niż w danych
    s.update((pos.current / path.length) * s.length, v, dt)
    setAt(pos.current)
  }, [path])

  useEffect(() => {
    let gone = false
    setStatus('loading')
    ;(async () => {
      try {
        const lib = await import('../ride/scene') // three.js dopiero, gdy ktoś chce jechać
        try {
          const s = await lib.createRideScene(host.current!, route, resort, rider, jacket)
          if (gone) { s.dispose(); return }
          scene.current = s
          show(pos.current, SPEED, null)
          setStatus('ready')
          setPlaying(true)
        } catch (e) {
          if (!gone) setStatus(e instanceof lib.NoTerrain ? 'no-terrain' : 'error')
          if (!(e instanceof lib.NoTerrain)) console.error(e)
        }
      } catch { if (!gone) setStatus('error') }
    })()
    return () => { gone = true; setPlaying(false); scene.current?.dispose(); scene.current = null }
  }, [route, resort, rider, jacket, show])

  useEffect(() => {
    if (!playing) return
    let last: number | null = null
    let id = requestAnimationFrame(function tick(t) {
      // powrót z tła: nie przeskakuj o cały czas nieobecności
      const dt = last === null ? 0 : Math.min(0.1, (t - last) / 1000)
      last = t
      show(pos.current + SPEED * speed * dt, SPEED * speed, dt)
      if (pos.current >= path.length) { setPlaying(false); return }
      id = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(id)
  }, [playing, path, speed, show])

  return {
    host, path, status, playing, speed, at, setSpeed, kmh: Math.round(SPEED * speed * 3.6),
    toggle: () => {
      if (!playing && pos.current >= path.length) show(0, SPEED, null)
      setPlaying(!playing)
    },
    seek: (m: number) => show(m, SPEED * speed, null),
  }
}
