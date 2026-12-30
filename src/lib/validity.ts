// Ważność grupy: liczba dni albo konkretna data; grupa działa do końca tego dnia.
export type Validity = { days: number } | { date: string }

export const MAX_DAYS = 180 // tyle samo pilnuje serwer

const two = (n: number) => String(n).padStart(2, '0')
const iso = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`

/** Dzień za `days` dni, z zegara telefonu (RRRR-MM-DD). */
export function dayFromNow(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return iso(d)
}

/** Chwila wygaśnięcia dla serwera (koniec wybranego dnia) albo null, gdy data jest spoza zakresu. */
export function untilOf(v: Validity): string | null {
  const day = 'days' in v ? dayFromNow(v.days) : v.date
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < dayFromNow(0) || day > dayFromNow(MAX_DAYS)) return null
  return new Date(`${day}T23:59:00`).toISOString()
}

export const longDate = (at: string) => new Date(at).toLocaleDateString('pl-PL', { day: 'numeric', month: 'long', year: 'numeric' })
