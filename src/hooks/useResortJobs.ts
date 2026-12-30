import { useCallback, useEffect, useState } from 'react'
import { listJobs, type ResortJob } from '../lib/addResort'
import type { ResortMeta } from '../types'

/** Trwające i ostatnie dodawania ośrodków. Gdy nowy ośrodek jest już wdrożony, odświeża listę. */
export function useResortJobs(resorts: ResortMeta[], reload: () => void) {
  const [jobs, setJobs] = useState<ResortJob[]>([])
  const refresh = useCallback(() => { listJobs().then(setJobs, () => { /* bez zasięgu: zostaje poprzedni stan */ }) }, [])
  useEffect(refresh, [refresh])

  // „built” = zapisane w repo; do aplikacji trafia chwilę później, po wdrożeniu
  const open = jobs.filter((j) => j.status !== 'failed' && !resorts.some((r) => r.id === j.resort_id))
  const waiting = open.length > 0
  useEffect(() => {
    if (!waiting) return
    const id = setInterval(() => { refresh(); reload() }, 12000)
    return () => clearInterval(id)
  }, [waiting, refresh, reload])

  // błąd pokazujemy, dopóki ktoś nie spróbuje ponownie
  const failed = jobs.filter((j, i) => j.status === 'failed' && !resorts.some((r) => r.id === j.resort_id)
    && !jobs.slice(0, i).some((k) => k.resort_id === j.resort_id))
  return { open, failed, refresh }
}
