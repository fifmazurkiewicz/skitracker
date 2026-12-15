import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { distM } from '../lib/geo'
import type { Fix } from '../lib/location'
import { isNative } from '../lib/platform'

const MIN_INTERVAL = 10_000 // nie częściej niż co 10 s…
const MIN_MOVE_M = 15       // …i tylko po przesunięciu o 15 m
const HEARTBEAT = 30_000    // albo co 30 s, nawet stojąc
const MAX_ACCURACY_M = 100  // gorsze odczyty pomijamy

type Row = {
  group_id: string; user_id: string; lat: number; lon: number
  accuracy: number | null; speed: number | null; heading: number | null; recorded_at: string
}

/** Wysyła własną pozycję; przy braku sieci trzyma ostatnią i ponawia. */
export function usePositionSender(opts: {
  groupId: string; userId: string; pos: Fix | null; enabled: boolean
  /** wysyłka przez WebSocket grupy (zwraca false, gdy połączenia nie ma) */
  send: (msg: unknown) => boolean
}) {
  const { groupId, userId, pos, enabled, send } = opts
  const last = useRef<{ t: number; lat: number; lon: number } | null>(null)
  const pending = useRef<Row | null>(null)
  const sending = useRef(false)
  const [lastSent, setLastSent] = useState<number | null>(null)
  const [offline, setOffline] = useState(false)

  const flush = useCallback(async () => {
    if (sending.current || !pending.current) return
    sending.current = true
    const row = pending.current
    const error = await upload(groupId, row, send)
    sending.current = false
    if (error) { setOffline(true); return }
    setOffline(false)
    setLastSent(Date.now())
    if (pending.current === row) pending.current = null
    else flush() // w międzyczasie przyszła nowsza pozycja
  }, [groupId, send])

  useEffect(() => {
    if (!enabled || !pos) return
    const { lat, lon, accuracy, speed, heading } = pos
    if (accuracy > MAX_ACCURACY_M) return
    const t = pos.timestamp
    const l = last.current
    if (l) {
      const dt = t - l.t
      if (dt < HEARTBEAT && (dt < MIN_INTERVAL || distM(l.lat, l.lon, lat, lon) < MIN_MOVE_M)) return
    }
    last.current = { t, lat, lon }
    pending.current = {
      group_id: groupId, user_id: userId, lat, lon,
      accuracy, speed, heading: heading !== null && Number.isFinite(heading) ? heading : null,
      recorded_at: new Date(t).toISOString(),
    }
    flush()
  }, [pos, enabled, groupId, userId, flush])

  useEffect(() => {
    const retry = () => flush()
    window.addEventListener('online', retry)
    const id = setInterval(retry, 10_000)
    return () => { window.removeEventListener('online', retry); clearInterval(id) }
  }, [flush])

  return { lastSent, offline }
}

/**
 * PWA: przez otwarty WebSocket (najtaniej), awaryjnie HTTP.
 * Android: zawsze natywne HTTP — WebView w tle jest dławiony, a WebSocket bywa zamykany.
 */
async function upload(groupId: string, row: Row, send: (m: unknown) => boolean): Promise<unknown> {
  const { group_id: _g, user_id: _u, ...p } = row
  if (!isNative && send({ type: 'pos', ...p })) return null
  try {
    await api(`/api/groups/${groupId}/pos`, p, { native: true })
    return null
  } catch (e) {
    return e
  }
}
