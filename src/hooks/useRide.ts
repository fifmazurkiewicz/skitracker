import { useCallback, useEffect, useRef, useState } from 'react'
import * as maplibregl from 'maplibre-gl'
import type { Map as MLMap } from 'maplibre-gl'
import { RoutePath, type Route } from '../lib/routes'

const SPEED = 15 // m/s przy 1× (54 km/h)
const ZOOM = 16.2
const PITCH = 66 // na płaskim; na stromym mniej, żeby stok nie zasłaniał dalszej trasy
const MIN_PITCH = 42
const TURN_S = 0.5 // bezwładność obrotu kamery

export type Ride = ReturnType<typeof useRide>

/** Przejazd kamerą wzdłuż trasy. Trasa null = brak przejazdu. */
export function useRide(map: MLMap | null, route: Route | null) {
  const [path, setPath] = useState<RoutePath | null>(null)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(2)
  const [at, setAt] = useState(0)
  const pos = useRef(0)
  const bearing = useRef(0)
  const pitch = useRef(PITCH)
  const marker = useRef<maplibregl.Marker | null>(null)

  const show = useCallback((p: RoutePath, m: number, dt: number | null) => {
    if (!map) return
    pos.current = Math.max(0, Math.min(p.length, m))
    const [lon, lat] = p.at(pos.current)
    const want = p.bearing(pos.current)
    const diff = ((want - bearing.current + 540) % 360) - 180
    const ease = dt === null ? 1 : 1 - Math.exp(-dt / TURN_S)
    bearing.current += diff * ease
    const steep = (Math.atan((p.slope(pos.current, 80) ?? 0) / 100) * 180) / Math.PI
    pitch.current += (Math.max(MIN_PITCH, Math.min(PITCH, PITCH - steep)) - pitch.current) * ease
    marker.current?.setLngLat([lon, lat])
    map.jumpTo({ center: [lon, lat], bearing: bearing.current, pitch: pitch.current, zoom: ZOOM })
    setAt(pos.current)
  }, [map])

  useEffect(() => {
    if (!map || !route) return
    const p = new RoutePath(route.coords)
    const el = document.createElement('div')
    el.className = 'rider'
    marker.current = new maplibregl.Marker({ element: el }).setLngLat(p.at(0) as [number, number]).addTo(map)
    setPath(p)
    show(p, 0, null)
    setPlaying(true)
    // dotknięcie mapy zatrzymuje, żeby można się było rozejrzeć
    const pause = () => setPlaying(false)
    map.on('mousedown', pause)
    map.on('touchstart', pause)
    map.on('wheel', pause)
    return () => {
      map.off('mousedown', pause)
      map.off('touchstart', pause)
      map.off('wheel', pause)
      marker.current?.remove()
      marker.current = null
      setPlaying(false)
      setPath(null)
    }
  }, [map, route, show])

  useEffect(() => {
    if (!playing || !path) return
    let last: number | null = null
    let id = requestAnimationFrame(function tick(t) {
      // powrót z tła: nie przeskakuj o cały czas nieobecności
      const dt = last === null ? 0 : Math.min(0.1, (t - last) / 1000)
      last = t
      show(path, pos.current + SPEED * speed * dt, dt)
      if (pos.current >= path.length) { setPlaying(false); return }
      id = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(id)
  }, [playing, path, speed, show])

  return {
    path, playing, speed, at, setSpeed,
    toggle: () => {
      if (!path) return
      if (!playing && pos.current >= path.length) show(path, 0, null)
      setPlaying(!playing)
    },
    seek: (m: number) => { if (path) show(path, m, null) },
  }
}
