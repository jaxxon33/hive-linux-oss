// The browser build: the same screens, with the two Tauri modules replaced by
// src/lib/web. hive-api serves the result at /hive/ (HIVE_WEB_DIR).
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { defineConfig, type Plugin } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const { version } = JSON.parse(readFileSync(here('package.json'), 'utf8')) as { version: string }

function commit(): string {
  if (process.env.HIVE_BUILD_COMMIT) return process.env.HIVE_BUILD_COMMIT.slice(0, 7)
  try {
    return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: here('.'), encoding: 'utf8' }).trim()
  } catch {
    return 'unknown'
  }
}

/** Icons and a manifest, so the page can be added to a phone's home screen. */
const installable: Plugin = {
  name: 'hive-installable',
  transformIndexHtml: () => [
    { tag: 'link', attrs: { rel: 'manifest', href: './hive.webmanifest' }, injectTo: 'head' },
    { tag: 'link', attrs: { rel: 'icon', type: 'image/png', href: './icon-128.png' }, injectTo: 'head' },
    { tag: 'link', attrs: { rel: 'apple-touch-icon', href: './icon-512.png' }, injectTo: 'head' },
    { tag: 'meta', attrs: { name: 'referrer', content: 'no-referrer' }, injectTo: 'head' },
  ],
  generateBundle() {
    const icon = (fileName: string, from: string) =>
      this.emitFile({ type: 'asset', fileName, source: readFileSync(here(`src-tauri/icons/${from}`)) })
    icon('icon-128.png', '128x128.png')
    icon('icon-512.png', 'icon.png')
    this.emitFile({
      type: 'asset', fileName: 'hive.webmanifest', source: JSON.stringify({
        name: 'Hive', short_name: 'Hive', start_url: './', scope: './', display: 'standalone',
        background_color: '#1e1e2e', theme_color: '#1e1e2e',
        icons: [{ src: './icon-128.png', sizes: '128x128', type: 'image/png' }, { src: './icon-512.png', sizes: '512x512', type: 'image/png' }],
      }),
    })
  },
}

/** hive-api sends `<file>.gz` when the browser accepts it. */
const gzipped: Plugin = {
  name: 'hive-gzip',
  writeBundle({ dir }) {
    const walk = (folder: string) => {
      for (const name of readdirSync(folder)) {
        const path = join(folder, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (/\.(html|js|css|svg|webmanifest)$/.test(name)) writeFileSync(`${path}.gz`, gzipSync(readFileSync(path), { level: 9 }))
      }
    }
    walk(dir!)
  },
}

export default defineConfig({
  mode: 'web',
  base: './',
  plugins: [svelte(), installable, gzipped],
  define: { __HIVE_VERSION__: JSON.stringify(version), __HIVE_COMMIT__: JSON.stringify(commit()) },
  resolve: {
    alias: {
      '@tauri-apps/api/core': here('src/lib/web/invoke.ts'),
      '@tauri-apps/plugin-opener': here('src/lib/web/opener.ts'),
    },
  },
  build: { target: 'es2022', sourcemap: false, outDir: 'dist-web', emptyOutDir: true },
})
