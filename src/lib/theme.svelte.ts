import { phone } from './phone'

/** Owner request (2026-10-30): dark is hard to read outdoors. Dark stays the default. */
export type Appearance = 'dark' | 'light' | 'system'
export const APPEARANCES: { value: Appearance; title: string }[] = [
  { value: 'dark', title: 'Dark' },
  { value: 'light', title: 'Light' },
  { value: 'system', title: 'Match system' },
]
const KEY = 'hive.appearance'

function stored(): Appearance {
  try {
    const value = globalThis.localStorage?.getItem(KEY)
    return value === 'light' || value === 'system' ? value : 'dark'
  } catch {
    return 'dark'
  }
}

const media = typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia('(prefers-color-scheme: light)') : null
let appearance = $state<Appearance>(stored())
let systemLight = $state(media?.matches ?? false)

export const theme = {
  get appearance() { return appearance },
  set appearance(value: Appearance) {
    appearance = value
    try { globalThis.localStorage?.setItem(KEY, value) } catch { /* private mode: keep it for this session */ }
    apply()
  },
  get light() { return appearance === 'light' || (appearance === 'system' && systemLight) },
}

function apply() {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = theme.light ? 'light' : 'dark'
  phone()?.setDark(!theme.light)
}

media?.addEventListener('change', (e) => { systemLight = e.matches; apply() })
apply()
