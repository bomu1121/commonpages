import { render } from 'preact'

import { App } from './App'
import { postHostPainted, postHostReady } from './transport'
import './styles.css'

const THEMES = ['neutral', 'warm', 'graphite', 'noblue']
const TOKEN_NAME = /^--[a-z0-9-]+$/

function applyTheme(theme: unknown, mode: unknown): void {
  if (typeof theme !== 'string' || !THEMES.includes(theme)) return
  if (mode !== 'light' && mode !== 'dark') return
  const root = document.documentElement
  root.dataset.theme = theme
  root.dataset.mode = mode
  root.style.colorScheme = mode
  root.style.background = mode === 'dark' ? '#0d0d0d' : '#f3f3f3'
}

function applyTokens(tokens: unknown): void {
  if (!tokens || typeof tokens !== 'object' || Array.isArray(tokens)) return
  const root = document.documentElement
  let applied = 0
  for (const [name, value] of Object.entries(tokens as Record<string, unknown>)) {
    if (applied >= 80) break
    if (!TOKEN_NAME.test(name) || typeof value !== 'string' || !value) continue
    if (value.length > 240) continue
    root.style.setProperty(name, value)
    applied += 1
  }
}

function stylesReady(): Promise<void> {
  const links = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))
  return Promise.all(
    links.map(
      (link) =>
        new Promise<void>((resolve) => {
          if (link.sheet) {
            resolve()
            return
          }
          link.addEventListener('load', () => resolve(), { once: true })
          link.addEventListener('error', () => resolve(), { once: true })
        }),
    ),
  ).then(() => undefined)
}

const root = document.getElementById('app')
if (!root) throw new Error('CommonPages root element is missing')

const embedded = window.parent !== window
let booted = false
let booting = false

async function boot(): Promise<void> {
  if (booted || booting) return
  booting = true
  await stylesReady()
  render(<App />, root as HTMLElement)
  booted = true
  if (embedded) {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => postHostPainted())
    })
  }
}

window.addEventListener('message', (event) => {
  if (event.source !== window.parent) return
  const data = event.data as
    | { type?: string; theme?: unknown; mode?: unknown; tokens?: unknown }
    | undefined
  if (!data || data.type !== 'pane:theme') return
  applyTheme(data.theme, data.mode)
  applyTokens(data.tokens)
})

if (embedded) {
  applyTheme('neutral', window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  postHostReady()
  window.setTimeout(() => void boot(), 120)
} else {
  applyTheme('neutral', window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  void boot()
}
