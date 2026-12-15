import { useEffect, useState } from 'react'

/** Trzyma ekran włączony — w PWA tylko wtedy pozycja wysyła się bez przerwy. */
export function useWakeLock(enabled: boolean) {
  const supported = typeof navigator !== 'undefined' && 'wakeLock' in navigator
  const [active, setActive] = useState(false)

  useEffect(() => {
    if (!enabled || !supported) return
    let lock: WakeLockSentinel | null = null
    let cancelled = false
    const request = async () => {
      try {
        lock = await navigator.wakeLock.request('screen')
        setActive(true)
        lock.addEventListener('release', () => setActive(false))
      } catch {
        setActive(false)
      }
    }
    request()
    // blokada znika po zminimalizowaniu — odnawiamy po powrocie
    const onVis = () => { if (!cancelled && document.visibilityState === 'visible') request() }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVis)
      lock?.release().catch(() => {})
      setActive(false)
    }
  }, [enabled, supported])

  return { supported, active }
}
