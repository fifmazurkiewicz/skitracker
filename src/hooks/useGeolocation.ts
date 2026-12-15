import { useEffect, useState } from 'react'
import { watchLocation, type Fix } from '../lib/location'
import { isNative } from '../lib/platform'

const MESSAGES = {
  denied: isNative
    ? 'Brak zgody na lokalizację — ustaw „Zezwalaj zawsze” w ustawieniach aplikacji'
    : 'Brak zgody na lokalizację — włącz ją w ustawieniach przeglądarki',
  unavailable: 'Brak sygnału GPS',
  unsupported: 'To urządzenie nie obsługuje GPS',
}

export function useGeolocation(enabled: boolean) {
  const [pos, setPos] = useState<Fix | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!enabled) return
    return watchLocation(
      (f) => { setPos(f); setError(null) },
      (e) => setError(MESSAGES[e]),
    )
  }, [enabled])

  return { pos, error }
}
