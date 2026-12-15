// Jednoplikowy podgląd mapy (bez Supabase): npm run demo → dist-demo/index.html
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { viteSingleFile } from 'vite-plugin-singlefile'

export default defineConfig({
  root: 'demo',
  base: './',
  plugins: [react(), viteSingleFile()],
  build: { outDir: '../dist-demo', emptyOutDir: true },
})
