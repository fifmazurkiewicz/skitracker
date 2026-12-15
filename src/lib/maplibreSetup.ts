// MapLibre 6 szuka workera obok swojego pliku (import.meta.url). Po bundlowaniu Vite
// tego pliku nie ma, więc wkładamy kod workera do bundla i podajemy go jako blob URL.
// Działa tak samo na GitHub Pages, lokalnie i w jednoplikowym podglądzie (file://).
import { setWorkerUrl } from 'maplibre-gl'
import workerSrc from 'maplibre-gl/dist/maplibre-gl-worker.mjs?raw'

setWorkerUrl(URL.createObjectURL(new Blob([workerSrc], { type: 'text/javascript' })))
