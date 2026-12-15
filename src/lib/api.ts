// Klient backendu (Cloudflare Worker): anonimowe „konto” urządzenia, REST i WebSocket.
import { CapacitorHttp } from '@capacitor/core'
import { isNative } from './platform'

/** Adres API. PWA: ta sama domena. Android (Capacitor ładuje pliki lokalnie): VITE_API_URL. */
export const API_URL = ((import.meta.env.VITE_API_URL as string | undefined) ?? '').replace(/\/$/, '')

// ── tożsamość urządzenia: losowe id + sekret, zapamiętane w przeglądarce ──
type Device = { id: string; secret: string }
const LS_DEVICE = 'skitracker.device'
let cached: Device | null = null

function b64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function device(): Device {
  if (cached) return cached
  try {
    const raw = localStorage.getItem(LS_DEVICE)
    if (raw) { cached = JSON.parse(raw) as Device; return cached }
  } catch { /* brak pamięci — urządzenie tylko na tę sesję */ }
  cached = { id: crypto.randomUUID(), secret: b64url(crypto.getRandomValues(new Uint8Array(32))) }
  try { localStorage.setItem(LS_DEVICE, JSON.stringify(cached)) } catch { /* ignore */ }
  return cached
}
export const token = () => `${device().id}.${device().secret}`

// ── REST ──
export class ApiError extends Error {}

export async function api<T = unknown>(path: string, body?: unknown, opts: { native?: boolean } = {}): Promise<T> {
  const url = `${API_URL}${path}`
  const headers: Record<string, string> = { authorization: `Bearer ${token()}` }
  if (body !== undefined) headers['content-type'] = 'application/json'
  let status: number
  let data: unknown
  try {
    if (isNative && opts.native) {
      // natywne HTTP: działa też w tle (WebView po ~5 min w tle jest dławiony)
      const r = await CapacitorHttp.request({ url, method: body !== undefined ? 'POST' : 'GET', headers, data: body })
      status = r.status; data = r.data
    } else {
      const r = await fetch(url, { method: body !== undefined ? 'POST' : 'GET', headers, body: body !== undefined ? JSON.stringify(body) : undefined })
      status = r.status; data = await r.json().catch(() => ({}))
    }
  } catch {
    throw new ApiError('network')
  }
  if (status < 200 || status >= 300) throw new ApiError((data as { error?: string })?.error ?? `http_${status}`)
  return data as T
}

export function wsUrl(groupId: string) {
  const base = API_URL || location.origin
  return `${base.replace(/^http/, 'ws')}/api/groups/${groupId}/ws?token=${encodeURIComponent(token())}`
}

const ERRORS: Record<string, string> = {
  network: 'Brak połączenia z internetem — spróbuj ponownie',
  invalid_code: 'Nieprawidłowy lub wygasły kod grupy',
  group_full: 'Grupa jest pełna (max 50 osób)',
  too_many_groups: 'Masz już 20 grup na tym telefonie',
  not_owner: 'Tylko założyciel może to zrobić',
  not_member: 'Nie jesteś już w tej grupie',
  unauthorized: 'Błąd tożsamości urządzenia — wyczyść dane strony i dołącz ponownie',
  owner_cannot_leave: 'Założyciel nie może wyjść — może zakończyć grupę',
  bad_display_name: 'Imię: 1–30 znaków',
  bad_name: 'Nazwa: 1–60 znaków',
  bad_code: 'Kod ma 6 znaków',
  server_error: 'Błąd serwera — spróbuj za chwilę',
}

export function errorText(e: unknown): string {
  const code = (e as Error)?.message ?? String(e)
  return ERRORS[code] ?? code
}
