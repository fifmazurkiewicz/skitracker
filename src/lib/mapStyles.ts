import type { StyleSpecification } from 'maplibre-gl'

export type BaseStyle = 'winter' | 'standard' | 'satellite'

export const BASE_STYLES: { id: BaseStyle; label: string }[] = [
  { id: 'winter', label: 'Zima' },
  { id: 'standard', label: 'Standard' },
  { id: 'satellite', label: 'Satelita' },
]

const GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf'
export const FONT = ['Noto Sans Regular']
export const FONT_BOLD = ['Noto Sans Bold']

// Mapterhorn: otwarte dane wysokości (Copernicus + krajowe DEM), terrarium, 512 px — rzeźba i 3D
export const DEM_SOURCE = {
  type: 'raster-dem' as const,
  url: 'https://tiles.mapterhorn.com/tilejson.json',
}

/**
 * Zimowa mapa w stylu tracker.ski: biały śnieg, mocne cieniowanie gór,
 * szczyty z wysokościami, wsie, woda — bez dróg i budynków, które zagłuszają trasy.
 */
const WINTER: StyleSpecification = {
  version: 8,
  glyphs: GLYPHS,
  sources: {
    omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
  },
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': '#f6f7f9' } },
    { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': '#d4e3ef' } },
    { id: 'glacier', type: 'fill', source: 'omt', 'source-layer': 'landcover',
      filter: ['==', ['get', 'subclass'], 'glacier'], paint: { 'fill-color': '#ffffff', 'fill-opacity': 0.7 } },
    { id: 'rock', type: 'fill', source: 'omt', 'source-layer': 'landcover',
      filter: ['in', ['get', 'class'], ['literal', ['rock', 'bare_rock']]], paint: { 'fill-color': '#e9ebee', 'fill-opacity': 0.6 } },
    { id: 'roads', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 11,
      filter: ['in', ['get', 'class'], ['literal', ['primary', 'secondary', 'tertiary', 'trunk']]],
      paint: { 'line-color': '#d6d9de', 'line-width': 1.2 } },
    { id: 'peaks', type: 'symbol', source: 'omt', 'source-layer': 'mountain_peak', minzoom: 10,
      filter: ['has', 'name'],
      layout: {
        'text-field': ['concat', '▲ ', ['get', 'name'], '\n', ['to-string', ['get', 'ele']], ' m'],
        'text-font': FONT, 'text-size': 11, 'text-anchor': 'top', 'text-max-width': 8,
      },
      paint: { 'text-color': '#4a4f57', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 } },
    { id: 'places', type: 'symbol', source: 'omt', 'source-layer': 'place',
      filter: ['in', ['get', 'class'], ['literal', ['town', 'village', 'hamlet', 'city']]],
      layout: {
        'text-field': ['get', 'name'], 'text-font': FONT,
        'text-size': ['match', ['get', 'class'], ['town', 'city'], 15, 13],
      },
      paint: { 'text-color': '#2b2f36', 'text-halo-color': '#ffffff', 'text-halo-width': 2 } },
  ],
}

const SATELLITE: StyleSpecification = {
  version: 8,
  glyphs: GLYPHS,
  sources: {
    sat: {
      type: 'raster',
      // Esri World Imagery — do prywatnego użytku; warunki: esri.com
      tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
      tileSize: 256, maxzoom: 19,
      attribution: 'Zdjęcia: Esri, Maxar, Earthstar Geographics',
    },
  },
  layers: [{ id: 'sat', type: 'raster', source: 'sat' }],
}

export function styleFor(base: BaseStyle): string | StyleSpecification {
  if (base === 'winter') return WINTER
  if (base === 'satellite') return SATELLITE
  return (import.meta.env.VITE_MAP_STYLE as string | undefined) ?? 'https://tiles.openfreemap.org/styles/liberty'
}

/** Pod którą warstwą podkładu wstawić cieniowanie (żeby napisy zostały na wierzchu). */
export function hillshadeBefore(base: BaseStyle): string | undefined {
  return base === 'winter' ? 'roads' : undefined
}
