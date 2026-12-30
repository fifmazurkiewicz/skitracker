import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/api'
import type { ResortMeta } from '../types'

export type MyGroup = {
  id: string; name: string; code: string; resort_id: string; expires_at: string
  role: 'owner' | 'member'; member_count: number; active_count: number
}

export function useMyGroups() {
  const [groups, setGroups] = useState<MyGroup[] | null>(null)
  // bez zasięgu zostaje ostatnia znana lista
  const reload = useCallback(() => {
    api<MyGroup[]>('/api/my-groups').then(setGroups).catch(() => setGroups((old) => old ?? []))
  }, [])
  useEffect(() => {
    reload()
    // powrót z innej aplikacji (np. po wysłaniu zaproszenia)
    const back = () => { if (!document.hidden) reload() }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [reload])
  return { groups, reload }
}

const plural = (n: number) => (n === 1 ? 'osoba' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'osoby' : 'osób')

/** Lista aktywnych grup tego telefonu — jedno dotknięcie otwiera mapę. */
export default function MyGroups({ groups, resorts, onOpen }: {
  groups: MyGroup[]; resorts: ResortMeta[]; onOpen: (id: string) => void
}) {
  return (
    <section className="card my-groups">
      <h2>Moje grupy</h2>
      <ul>
        {groups.map((g) => {
          const resort = resorts.find((r) => r.id === g.resort_id)?.name ?? g.resort_id
          const until = new Date(g.expires_at).toLocaleDateString('pl-PL', { day: 'numeric', month: 'short' })
          return (
            <li key={g.id}>
              <button onClick={() => onOpen(g.id)}>
                <span className="mg-main">
                  <strong>{g.name}</strong>
                  <small>{resort}</small>
                  <small>
                    {g.member_count} {plural(g.member_count)}
                    {g.active_count > 0 && <b> · {g.active_count} na stoku</b>}
                    {' · do '}{until}
                    {g.role === 'owner' && ' · założyciel'}
                  </small>
                </span>
                <span className="mg-go" aria-hidden="true">›</span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
