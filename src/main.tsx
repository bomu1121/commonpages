import { render } from 'preact'

import { App, loadBookmarks, loadFaviconCache, warmFavicons } from './App'
import { postHostPainted, postHostReady } from './transport'
import type { Bookmark } from './types'
import './styles/workbench-base.css'
import './styles.css'

const THEMES = ['neutral', 'warm', 'graphite', 'noblue']
const TOKEN_NAME = /^--[a-z0-9-]+$/
const params = new URLSearchParams(window.location.search)
const embedded = window.parent !== window

function colorValue(value: unknown): string {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (text.length > 120) return ''
  return /^(#[0-9a-f]{3,8}|rgba?\(|hsla?\(|oklch\(|oklab\(|lab\(|lch\(|color\()/i.test(text)
    ? text
    : ''
}

function initialMode(): 'light' | 'dark' {
  const mode = params.get('mode')
  if (mode === 'light' || mode === 'dark') return mode
  if (embedded) return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function initialTheme(): string {
  const theme = params.get('theme')
  return typeof theme === 'string' && THEMES.includes(theme) ? theme : 'neutral'
}

function applyTheme(theme: unknown, mode: unknown, background?: unknown): void {
  if (typeof theme !== 'string' || !THEMES.includes(theme)) return
  if (mode !== 'light' && mode !== 'dark') return
  const root = document.documentElement
  root.dataset.theme = theme
  root.dataset.mode = mode
  root.style.colorScheme = mode
  root.style.background =
    colorValue(background) ||
    colorValue(params.get('bg')) ||
    (mode === 'dark' ? '#0d0d0d' : '#f3f3f3')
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

let booted = false
let booting = false

async function boot(): Promise<void> {
  if (booted || booting) return
  booting = true
  await stylesReady()
  let initialBookmarks: Bookmark[] = []
  let initialError = ''
  const [bookmarkResult] = await Promise.allSettled([loadBookmarks(), loadFaviconCache()])
  if (bookmarkResult.status === 'fulfilled') {
    initialBookmarks = bookmarkResult.value
  } else {
    const cause = bookmarkResult.reason
    initialError = cause instanceof Error ? cause.message : String(cause)
  }
  await warmFavicons(initialBookmarks)
  render(<App initialBookmarks={initialBookmarks} initialError={initialError} />, root as HTMLElement)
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
  const tokens = data.tokens && typeof data.tokens === 'object' && !Array.isArray(data.tokens)
    ? (data.tokens as Record<string, unknown>)
    : {}
  applyTheme(data.theme, data.mode, tokens['--shell-surface'])
  applyTokens(tokens)
})

if (embedded) {
  applyTheme(initialTheme(), initialMode())
  postHostReady()
  void boot()
} else {
  applyTheme(initialTheme(), initialMode())
  void boot()
}
