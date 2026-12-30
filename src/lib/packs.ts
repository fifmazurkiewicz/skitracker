import { API_URL } from './api'
import { isNative } from './platform'

const CACHE = 'packs'

/**
 * Pliki tras i terenu (`resorts/…`, `terrain/…`).
 * PWA: ta sama domena, offline zapewnia service worker.
 * Android: najpierw serwer (tam są nowo dodane ośrodki), bez zasięgu zapisana kopia, na końcu pliki z APK.
 */
export async function fetchPack(path: string, init?: RequestInit): Promise<Response> {
  const bundled = () => fetch(`${import.meta.env.BASE_URL}${path}`, init)
  if (!isNative || !API_URL) return bundled()
  const url = `${API_URL}/${path}`
  const cache = await caches.open(CACHE).catch(() => null)
  // teren się nie zmienia, a trasy mają wersję w adresie — kopia wystarczy
  const saved = path.includes('index.json') ? undefined : await cache?.match(url)
  if (saved) return saved
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(10000) })
    // na nieznany adres serwer odpowiada stroną aplikacji
    if (r.ok && !r.headers.get('content-type')?.includes('text/html')) {
      await cache?.put(url, r.clone()).catch(() => { /* brak miejsca */ })
      return r
    }
  } catch { /* brak zasięgu */ }
  return (await cache?.match(url)) ?? bundled()
}
