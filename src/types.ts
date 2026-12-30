export type Group = {
  id: string
  code: string
  name: string
  resort_id: string
  owner_id: string
  expires_at: string
}

export type Member = {
  group_id: string
  user_id: string
  display_name: string
  color: string
  role: 'owner' | 'member'
  sharing: boolean
}

export type Position = {
  group_id: string
  user_id: string
  lat: number
  lon: number
  accuracy: number | null
  speed: number | null
  heading: number | null
  recorded_at: string
}

export type ResortMeta = {
  id: string
  name: string
  country: string
  region?: string
  area?: string
  bbox: [number, number, number, number]
  center: [number, number]
  file: string
  version: string | null
  runs?: number
  lifts?: number
}
