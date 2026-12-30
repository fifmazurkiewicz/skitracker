import { useEffect, useMemo, useState } from 'react'
import { loadResort } from '../lib/resorts'
import { buildRoutes, plain, routeTitle, type Route } from '../lib/routes'
import type { ResortMeta } from '../types'
import { RouteBadge, routeFacts } from './RouteCard'
import AddResort from './AddResort'
import Sheet from './Sheet'
import { useResortJobs } from '../hooks/useResortJobs'

const MAX_RESULTS = 60

/** Trasy ze wszystkich ośrodków: przeglądanie region → ośrodek albo szukanie po nazwie i numerze. */
export default function RouteSearch({ resorts, resortId, onPick, onReload, onClose }: {
  resorts: ResortMeta[]; resortId: string | null; onPick: (r: Route) => void; onReload: () => void; onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(resortId ?? resorts[0]?.id)
  const [routes, setRoutes] = useState<Record<string, Route[] | 'error'>>({})

  const [adding, setAdding] = useState(false)
  const { open: pending, failed, refresh } = useResortJobs(resorts, onReload)

  useEffect(() => {
    let cancelled = false
    for (const r of resorts) {
      loadResort(r).then((d) => (d ? buildRoutes(d, r.id) : 'error' as const), () => 'error' as const)
        .then((list) => { if (!cancelled) setRoutes((all) => ({ ...all, [r.id]: list })) })
    }
    return () => { cancelled = true }
  }, [resorts])

  const regions = useMemo(() => {
    const m = new Map<string, ResortMeta[]>()
    resorts.forEach((r) => m.set(r.region ?? r.country, [...(m.get(r.region ?? r.country) ?? []), r]))
    return [...m]
  }, [resorts])
  // obszary ośrodków zachodzą na siebie — trasę pokazuje tylko najmniejszy z nich
  const ownerOf = (r: Route) => {
    const [lon, lat] = r.coords[Math.floor(r.coords.length / 2)]
    const size = ({ bbox: [w, s, e, n] }: ResortMeta) => (e - w) * (n - s)
    const inside = resorts.filter(({ bbox: [w, s, e, n] }) => lon >= w && lon <= e && lat >= s && lat <= n)
    return inside.sort((a, b) => size(a) - size(b))[0] ?? resorts.find((m) => m.id === r.resortId)
  }
  const area = (r: ResortMeta) => r.area ?? r.name

  // bez nazwy i numeru nie ma czego szukać — takie trasy wybiera się na mapie
  const named = (id: string) => {
    const list = routes[id]
    return Array.isArray(list) ? list.filter((r) => (r.name || r.ref) && r.length >= 150 && ownerOf(r)?.id === id) : []
  }
  const words = plain(query).split(/\s+/).filter(Boolean)
  const hits = !words.length ? null : resorts.flatMap((m) => named(m.id).filter((r) => {
    const text = plain(`${r.ref} ${r.name} ${area(m)} ${m.region ?? ''}`)
    // numer musi się zgadzać od początku słowa: „1” nie znajduje „21”
    return words.every((w) => (/^\d/.test(w) ? text.split(/\s+/).some((t) => t.startsWith(w)) : text.includes(w)))
  }))
  const loading = resorts.some((r) => !routes[r.id])
  const areaOf = (id: string) => { const m = resorts.find((r) => r.id === id); return m ? area(m) : '' }

  const list = (items: Route[], withArea: boolean) => (
    <ul className="route-list">
      {items.map((r) => (
        <li key={r.id}>
          <button onClick={() => onPick(r)}>
            <RouteBadge route={r} />
            <span className="route-title">
              <strong>{routeTitle(r)}</strong>
              <small>{withArea && `${areaOf(r.resortId)} · `}{routeFacts(r)}</small>
            </span>
          </button>
        </li>
      ))}
    </ul>
  )

  if (adding) {
    return <AddResort resorts={resorts} onClose={() => setAdding(false)} onStarted={() => { setAdding(false); refresh() }} />
  }

  return (
    <Sheet title="Trasy" onClose={onClose}>
      <input type="search" value={query} onChange={(e) => setQuery(e.target.value)}
        placeholder="Nazwa, numer albo miejscowość" aria-label="Szukaj trasy" autoComplete="off" />
      {hits ? (
        <>
          {hits.length === 0 && <p className="muted">{loading ? 'Wczytuję trasy…' : 'Nie ma takiej trasy.'}</p>}
          {list(hits.slice(0, MAX_RESULTS), true)}
          {hits.length > MAX_RESULTS && <p className="muted small">Pokazuję {MAX_RESULTS} z {hits.length}. Wpisz coś więcej, żeby zawęzić.</p>}
        </>
      ) : (
        <>
          {regions.map(([region, items]) => (
            <div key={region} className="field">
              <h3>{region}</h3>
              <div className="chips">
                {items.map((r) => (
                  <button key={r.id} className={open === r.id ? 'on' : ''} aria-pressed={open === r.id} onClick={() => setOpen(r.id)}>{area(r)}</button>
                ))}
              </div>
            </div>
          ))}
          <button className="add-resort" onClick={() => setAdding(true)}>+ Dodaj ośrodek</button>
          {pending.map((j) => (
            <p key={j.job} className="banner" role="status">
              <strong>{j.area}</strong>: {j.status === 'running' ? 'pobieram trasy i teren. To trwa kilka–kilkanaście minut, możesz zamknąć aplikację.' : 'gotowe, zaraz pojawi się na liście.'}
            </p>
          ))}
          {failed.map((j) => (
            <p key={j.job} className="banner warn"><strong>{j.area}</strong>: nie udało się dodać{j.failed_step && ` (${j.failed_step.toLowerCase()})`}. Możesz spróbować ponownie.</p>
          ))}
          {open && !routes[open] && <p className="muted">Wczytuję trasy…</p>}
          {open && routes[open] === 'error' && <p className="muted">Nie udało się wczytać tras. Sprawdź zasięg.</p>}
          {open && list(named(open), false)}
        </>
      )}
    </Sheet>
  )
}
