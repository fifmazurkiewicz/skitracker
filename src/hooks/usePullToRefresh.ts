import { useEffect, useState } from 'react'

const TRIGGER = 90 // px (po wytłumieniu), od których puszczenie odświeża

/** Pociągnięcie w dół od samej góry odświeża aplikację. Mapa tego nie używa — tam gest przesuwa stok. */
export function usePullToRefresh() {
  const [pull, setPull] = useState(0)
  useEffect(() => {
    let start: { x: number; y: number } | null = null
    let now = 0
    const reset = () => { start = null; now = 0; setPull(0) }
    const down = (e: TouchEvent) => {
      const top = (document.scrollingElement?.scrollTop ?? 0) <= 0
      start = top && e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null
    }
    const move = (e: TouchEvent) => {
      if (!start) return
      const dx = e.touches[0].clientX - start.x, dy = e.touches[0].clientY - start.y
      // w bok albo w górę: to zwykłe przewijanie
      if (e.touches.length > 1 || (!now && (dy < 0 || Math.abs(dx) > dy))) { reset(); return }
      now = Math.min(130, Math.max(0, dy) / 2)
      setPull(now)
    }
    const up = () => {
      if (now >= TRIGGER) { location.reload(); return }
      reset()
    }
    addEventListener('touchstart', down, { passive: true })
    addEventListener('touchmove', move, { passive: true })
    addEventListener('touchend', up)
    addEventListener('touchcancel', reset)
    return () => {
      removeEventListener('touchstart', down)
      removeEventListener('touchmove', move)
      removeEventListener('touchend', up)
      removeEventListener('touchcancel', reset)
    }
  }, [])
  return { pull, ready: pull >= TRIGGER }
}
