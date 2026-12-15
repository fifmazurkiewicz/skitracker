import { useCallback, useEffect, useRef, useState } from 'react'
import { wsUrl } from '../lib/api'
import type { Group, Member, Position } from '../types'

type ServerMsg =
  | { type: 'state'; group: Group; members: Member[]; positions: Position[] }
  | { type: 'members'; members: Member[] }
  | { type: 'group'; group: Group }
  | { type: 'pos'; position: Position }
  | { type: 'unpos'; user_id: string }
  | { type: 'deleted' | 'kicked' | 'left' | 'pong' }

const BACKOFF = [1000, 2000, 4000, 8000, 15000]

/** Grupa na żywo przez WebSocket (Durable Object); sam się wznawia po utracie zasięgu. */
export function useGroupLive(groupId: string) {
  const [group, setGroup] = useState<Group | null>(null)
  const [members, setMembers] = useState<Member[]>([])
  const [positions, setPositions] = useState<Record<string, Position>>({})
  const [loaded, setLoaded] = useState(false)
  const [notFound, setNotFound] = useState(false)
  const [connected, setConnected] = useState(false)
  const wsRef = useRef<WebSocket | null>(null)

  useEffect(() => {
    let stopped = false
    let attempt = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let ping: ReturnType<typeof setInterval> | undefined

    const connect = () => {
      if (stopped) return
      const ws = new WebSocket(wsUrl(groupId))
      wsRef.current = ws
      ws.onopen = () => { attempt = 0; setConnected(true) }
      ws.onmessage = (ev) => {
        let m: ServerMsg
        try { m = JSON.parse(ev.data as string) } catch { return }
        switch (m.type) {
          case 'state':
            setGroup(m.group); setMembers(m.members)
            setPositions(Object.fromEntries(m.positions.map((p) => [p.user_id, p])))
            setLoaded(true)
            break
          case 'members': setMembers(m.members); break
          case 'group': setGroup(m.group); break
          case 'pos': setPositions((s) => ({ ...s, [m.position.user_id]: m.position })); break
          case 'unpos': setPositions((s) => { const n = { ...s }; delete n[m.user_id]; return n }); break
          case 'deleted': case 'kicked': case 'left':
            stopped = true; setNotFound(true); setLoaded(true); break
        }
      }
      ws.onclose = (ev) => {
        setConnected(false)
        if (wsRef.current === ws) wsRef.current = null
        if (ev.code === 4404 || ev.code === 4403) { stopped = true; setNotFound(true); setLoaded(true); return }
        if (stopped) return
        timer = setTimeout(connect, BACKOFF[Math.min(attempt++, BACKOFF.length - 1)])
      }
    }
    connect()

    // podtrzymanie połączenia (sieci komórkowe zrywają ciche połączenia)
    ping = setInterval(() => { if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send('{"type":"ping"}') }, 25000)
    // po powrocie do aplikacji: jeśli połączenie padło, łącz od razu
    const onVis = () => {
      if (document.visibilityState === 'visible' && !wsRef.current && !stopped) { clearTimeout(timer); attempt = 0; connect() }
    }
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('online', onVis)
    return () => {
      stopped = true
      clearTimeout(timer); clearInterval(ping)
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('online', onVis)
      wsRef.current?.close(1000)
      wsRef.current = null
    }
  }, [groupId])

  /** Wysyła przez otwarty WebSocket; false gdy połączenia nie ma. */
  const send = useCallback((msg: unknown) => {
    const ws = wsRef.current
    if (ws?.readyState !== WebSocket.OPEN) return false
    ws.send(JSON.stringify(msg))
    return true
  }, [])

  return { group, members, positions, loaded, notFound, connected, send }
}
