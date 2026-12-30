import { useSyncExternalStore } from 'react'
import { storage } from './storage'

export type RiderProfile = { sport: 'ski' | 'board'; sex: 'f' | 'm' }

const KEY = 'skitracker.rider'
const listeners = new Set<() => void>()

function read(): RiderProfile {
  const [sport, sex] = (storage.get(KEY) ?? '').split('-')
  return { sport: sport === 'board' ? 'board' : 'ski', sex: sex === 'f' ? 'f' : 'm' }
}
let current = read()

function save(p: RiderProfile) {
  current = p
  storage.set(KEY, `${p.sport}-${p.sex}`)
  listeners.forEach((l) => l())
}

/** Postać w przejeździe trasą — zapamiętana na tym telefonie. */
export function useRiderProfile() {
  const rider = useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l) } }, () => current)
  return [rider, save] as const
}

export const riderName = ({ sport, sex }: RiderProfile) =>
  sport === 'ski' ? (sex === 'f' ? 'Narciarka' : 'Narciarz') : sex === 'f' ? 'Snowboardzistka' : 'Snowboardzista'
