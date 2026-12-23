import { defineConfig } from 'vitest/config'
import { svelte } from '@sveltejs/vite-plugin-svelte'

export default defineConfig({
  plugins: [svelte()],
  clearScreen: false,
  // Only this computer; set HIVE_DEV_HOST to open the dev server to a phone or another machine.
  server: { port: 1420, strictPort: true, host: process.env.HIVE_DEV_HOST ?? 'localhost' },
  build: { target: 'es2022', sourcemap: false },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
})
