import type { FeatureCollection } from 'geojson'
import type { ResortMeta } from '../types'

const base = `${import.meta.env.BASE_URL}resorts/`

export async function loadResortIndex(): Promise<ResortMeta[]> {
  const r = await fetch(`${base}index.json`, { cache: 'no-cache' })
  if (!r.ok) throw new Error('Brak index.json')
  return r.json()
}

export async function loadResort(meta: ResortMeta): Promise<FeatureCollection | null> {
  if (!meta.version) return null
  // ?v= wymusza pobranie nowej paczki po aktualizacji tras
  const r = await fetch(`${base}${meta.file}?v=${meta.version}`)
  if (!r.ok) return null
  return r.json()
}
