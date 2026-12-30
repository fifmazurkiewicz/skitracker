import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// GitHub Pages: BASE_PATH=/<nazwa-repo>/  (ustawiane w workflow)
const base = process.env.BASE_PATH ?? '/'

export default defineConfig({
  base,
  // test na telefonie przez tunel HTTPS (scripts/telefon.sh)
  server: {
    host: true, allowedHosts: ['.trycloudflare.com'],
    // npm run dev:api (Worker lokalnie) + npm run dev (Vite) — /api trafia do Workera
    proxy: { '/api': { target: 'http://127.0.0.1:8787', ws: true } },
  },
  preview: { host: true, allowedHosts: ['.trycloudflare.com'] },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Ski Tracker',
        short_name: 'Ski Tracker',
        description: 'Prywatna mapa stoku z pozycjami znajomych',
        lang: 'pl',
        display: 'standalone',
        orientation: 'portrait',
        theme_color: '#0b3d91',
        background_color: '#ffffff',
        start_url: '.',
        scope: '.',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // bundel zawiera MapLibre + jego worker (~2,2 MB) — musi trafić do cache offline
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        navigateFallbackDenylist: [/^\/resorts\//, /^\/terrain\//, /^\/api\//],
        runtimeCaching: [
          {
            // lista ośrodków: zawsze świeża, bez zasięgu ostatnia znana
            urlPattern: ({ url }) => url.pathname.endsWith('/resorts/index.json'),
            handler: 'NetworkFirst',
            options: { cacheName: 'resorts', networkTimeoutSeconds: 5 },
          },
          {
            // paczki tras: najpierw cache, w tle sprawdza nową wersję
            urlPattern: ({ url }) => url.pathname.includes('/resorts/'),
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'resorts' },
          },
          {
            // teren do przejazdu: raz obejrzana trasa działa potem bez zasięgu
            urlPattern: ({ url }) => url.pathname.includes('/terrain/'),
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'terrain', cacheableResponse: { statuses: [200] } },
          },
          {
            urlPattern: ({ url }) =>
              ['tiles.openfreemap.org', 'elevation-tiles-prod.s3.amazonaws.com', 'server.arcgisonline.com'].includes(url.hostname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'map-tiles',
              expiration: { maxEntries: 3000, maxAgeSeconds: 60 * 60 * 24 * 30 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
})
