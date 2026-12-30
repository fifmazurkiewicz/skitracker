import type { FeatureCollection } from 'geojson'
import type { ResortMeta } from '../types'
import { fetchPack } from './packs'

export async function loadResortIndex(): Promise<ResortMeta[]> {
  const r = await fetchPack('resorts/index.json', { cache: 'no-cache' })
  if (!r.ok) throw new Error('Brak index.json')
  return r.json()
}

export async function loadResort(meta: ResortMeta): Promise<FeatureCollection | null> {
  if (!meta.version) return null
  // ?v= wymusza pobranie nowej paczki po aktualizacji tras
  const r = await fetchPack(`resorts/${meta.file}?v=${meta.version}`)
  if (!r.ok) return null
  return r.json()
}
