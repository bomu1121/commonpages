import { useEffect, useMemo, useRef, useState } from 'preact/hooks'

import { faviconGet, onBrowserState, openBrowser, storageGet, storageSet } from './transport'
import type { Bookmark, BookmarkDraft } from './types'
import { QuietLoad } from './lib/quiet-load'

const STORAGE_KEY = 'bookmarks.v1'
const STORAGE_VERSION = 2
const CHUNK_PREFIX = 'bookmarks.v2.'
const CHUNK_BYTES = 180 * 1024
const FAVICON_CACHE_KEY = 'favicons.v1'
const FAVICON_CACHE_VERSION = 1
const FAVICON_CACHE_LIMIT = 64
const FAVICON_CACHE_BYTES = 192 * 1024
const FAVICON_ENTRY_BYTES = 48 * 1024
const FAVICON_TTL_MS = 24 * 60 * 60 * 1000
const FAVICON_MISS_TTL_MS = 10 * 60 * 1000
const FAVICON_WARM_LIMIT = 32
const FAVICON_WARM_TIMEOUT_MS = 1200
const SHOW_SEARCH_AT = 12
const RAIL_ROW_HEIGHT = 34
const RAIL_EDITOR_HEIGHT = RAIL_ROW_HEIGHT * 2
const RAIL_OVERSCAN = 360

type RailRow =
  | {
      kind: 'editor'
      key: string
      top: number
      height: number
    }
  | {
      kind: 'bookmark'
      key: string
      bookmark: Bookmark
      top: number
      height: number
    }

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function normalizeUrl(value: string): string {
  const raw = value.trim()
  if (!raw) throw new Error('网址不能为空')
  if (raw.length > 2048) throw new Error('网址不能超过 2048 个字符')
  const candidate = /^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : `https://${raw}`
  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    throw new Error('网址格式无效')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('只支持 http/https 网址')
  }
  if (parsed.username || parsed.password) {
    throw new Error('网址不能包含用户名或密码')
  }
  if (!parsed.hostname) throw new Error('网址缺少主机名')
  return parsed.toString()
}

function titleFromUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '')
  } catch {
    return url
  }
}

function pageKey(value: string): string {
  try {
    const url = new URL(value)
    const path = url.pathname.replace(/\/+$/, '') || '/'
    return `${url.origin}${path}${url.search}${url.hash}`
  } catch {
    return value
  }
}

function relativeTime(value: number): string {
  if (!value) return '尚未打开'
  const delta = Math.max(0, Date.now() - value)
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  if (delta < minute) return '刚刚'
  if (delta < hour) return `${Math.floor(delta / minute)} 分钟前`
  if (delta < day) return `${Math.floor(delta / hour)} 小时前`
  if (delta < 30 * day) return `${Math.floor(delta / day)} 天前`
  return new Date(value).toLocaleDateString('zh-CN')
}

function newId(): string {
  try {
    return window.crypto.randomUUID()
  } catch {
    return `bookmark-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  }
}

function parseBookmarks(raw: string | null): Bookmark[] {
  if (!raw) return []
  const parsed = JSON.parse(raw) as unknown
  if (!Array.isArray(parsed)) throw new Error('收藏数据不是数组')
  const out: Bookmark[] = []
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const row = entry as Record<string, unknown>
    if (typeof row.id !== 'string' || typeof row.url !== 'string') continue
    let url = ''
    try {
      url = normalizeUrl(row.url)
    } catch {
      continue
    }
    const createdAt = typeof row.createdAt === 'number' ? row.createdAt : Date.now()
    out.push({
      id: row.id,
      url,
      title:
        typeof row.title === 'string' && row.title.trim()
          ? row.title.trim().slice(0, 200)
          : titleFromUrl(url),
      createdAt,
      updatedAt: typeof row.updatedAt === 'number' ? row.updatedAt : createdAt,
      lastOpenedAt: typeof row.lastOpenedAt === 'number' ? row.lastOpenedAt : 0,
    })
  }
  return out
}

interface StorageIndex {
  version: number
  chunks: number
  count: number
}

function chunkKey(index: number): string {
  return `${CHUNK_PREFIX}${String(index).padStart(3, '0')}`
}

const utf8 = new TextEncoder()

function byteLength(value: string): number {
  return utf8.encode(value).length
}

function chunkBookmarks(bookmarks: Bookmark[]): Bookmark[][] {
  const chunks: Bookmark[][] = []
  let current: Bookmark[] = []
  let bytes = 2
  for (const bookmark of bookmarks) {
    const item = JSON.stringify(bookmark)
    const itemBytes = byteLength(item)
    const add = itemBytes + (current.length ? 1 : 0)
    if (current.length && bytes + add > CHUNK_BYTES) {
      chunks.push(current)
      current = [bookmark]
      bytes = 2 + itemBytes
      continue
    }
    current.push(bookmark)
    bytes += add
  }
  if (current.length) chunks.push(current)
  return chunks
}

function parseIndex(raw: string): StorageIndex | null {
  try {
    const value = JSON.parse(raw) as Partial<StorageIndex>
    if (value.version !== STORAGE_VERSION || !Number.isInteger(value.chunks)) return null
    return {
      version: STORAGE_VERSION,
      chunks: Math.max(0, Number(value.chunks)),
      count: Math.max(0, Number(value.count) || 0),
    }
  } catch {
    return null
  }
}

async function storedChunkCount(): Promise<number> {
  const raw = await storageGet(STORAGE_KEY)
  if (!raw || raw.trimStart().startsWith('[')) return 0
  return parseIndex(raw)?.chunks || 0
}

export async function loadBookmarks(): Promise<Bookmark[]> {
  const raw = await storageGet(STORAGE_KEY)
  if (!raw) return []
  if (raw.trimStart().startsWith('[')) return parseBookmarks(raw)
  const index = parseIndex(raw)
  if (!index) throw new Error('收藏索引格式无效')
  const chunks = await Promise.all(
    Array.from({ length: index.chunks }, (_, position) => storageGet(chunkKey(position))),
  )
  return chunks.flatMap((chunk) => parseBookmarks(chunk))
}

async function saveBookmarks(bookmarks: Bookmark[]): Promise<void> {
  const previousChunks = await storedChunkCount()
  const chunks = chunkBookmarks(bookmarks)
  for (let position = 0; position < chunks.length; position += 1) {
    await storageSet(chunkKey(position), JSON.stringify(chunks[position]))
  }
  for (let position = chunks.length; position < previousChunks; position += 1) {
    await storageSet(chunkKey(position), '[]')
  }
  const index: StorageIndex = {
    version: STORAGE_VERSION,
    chunks: chunks.length,
    count: bookmarks.length,
  }
  await storageSet(STORAGE_KEY, JSON.stringify(index))
}

function initial(bookmark: Bookmark): string {
  const text = bookmark.title.trim() || titleFromUrl(bookmark.url)
  return Array.from(text)[0]?.toUpperCase() || '•'
}

const faviconCache = new Map<string, string>()
const faviconAt = new Map<string, number>()
const faviconMissAt = new Map<string, number>()
const faviconPending = new Map<string, Promise<string | null>>()
let faviconLoad: Promise<void> | null = null
let faviconSaveTimer = 0
let faviconSaveRunning = false

function faviconKey(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.protocol}//${parsed.host}`
  } catch {
    return url
  }
}

function usableFavicon(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (value.startsWith('data:image/') || /^https:\/\/icons\.duckduckgo\.com\//i.test(value))
  )
}

/**
 * Load the last icons the host returned before the first rail paint. The host
 * keeps a 24h in-memory cache, but a new iframe starts with an empty module
 * cache and would otherwise paint fallback letters for a frame or two.
 */
export function loadFaviconCache(): Promise<void> {
  if (faviconLoad) return faviconLoad
  faviconLoad = (async () => {
    try {
      const raw = await storageGet(FAVICON_CACHE_KEY)
      if (!raw) return
      const parsed = JSON.parse(raw) as {
        version?: unknown
        entries?: Record<string, { icon?: unknown; at?: unknown }>
      }
      if (parsed?.version !== FAVICON_CACHE_VERSION || !parsed.entries) return
      for (const [key, entry] of Object.entries(parsed.entries)) {
        if (!entry || !usableFavicon(entry.icon)) continue
        if (entry.icon.length > FAVICON_ENTRY_BYTES) continue
        faviconCache.set(key, entry.icon)
        faviconAt.set(key, typeof entry.at === 'number' ? entry.at : 0)
      }
    } catch {
      // Icons are decoration; a bad cache must never block the rail.
    }
  })()
  return faviconLoad
}

function scheduleFaviconSave(): void {
  if (faviconSaveTimer) return
  faviconSaveTimer = window.setTimeout(() => {
    faviconSaveTimer = 0
    void saveFaviconCache()
  }, 400)
}

async function saveFaviconCache(): Promise<void> {
  if (faviconSaveRunning) {
    scheduleFaviconSave()
    return
  }
  faviconSaveRunning = true
  try {
    const entries = [...faviconCache.entries()]
      .map(([key, icon]) => ({ key, icon, at: faviconAt.get(key) ?? 0 }))
      .sort((left, right) => right.at - left.at)
    const kept: Record<string, { icon: string; at: number }> = {}
    let count = 0
    let bytes = 0
    for (const entry of entries) {
      if (count >= FAVICON_CACHE_LIMIT) break
      if (entry.icon.length > FAVICON_ENTRY_BYTES) continue
      const size = entry.icon.length + entry.key.length + 32
      if (bytes + size > FAVICON_CACHE_BYTES) continue
      kept[entry.key] = { icon: entry.icon, at: entry.at }
      count += 1
      bytes += size
    }
    await storageSet(
      FAVICON_CACHE_KEY,
      JSON.stringify({ version: FAVICON_CACHE_VERSION, entries: kept }),
    )
  } catch {
    // A failed cache write only costs one fallback frame next time.
  } finally {
    faviconSaveRunning = false
  }
}

function requestFavicon(key: string, url: string): Promise<string | null> {
  let pending = faviconPending.get(key)
  if (!pending) {
    pending = faviconGet(url)
      .then((value) => {
        const icon = usableFavicon(value) ? value : null
        if (icon) {
          faviconCache.set(key, icon)
          faviconAt.set(key, Date.now())
          faviconMissAt.delete(key)
          scheduleFaviconSave()
        } else {
          faviconMissAt.set(key, Date.now())
        }
        return icon
      })
      .catch(() => {
        faviconMissAt.set(key, Date.now())
        return null
      })
      .finally(() => faviconPending.delete(key))
    faviconPending.set(key, pending)
  }
  return pending
}

/**
 * Warm the icons for the rows that can appear in the first rail viewport.
 * The host paints its quiet boot line while this runs, so a cold cache costs
 * one intentional loading state instead of letters swapping to icons in view.
 */
export async function warmFavicons(bookmarks: Bookmark[]): Promise<void> {
  const missing = new Map<string, string>()
  for (const bookmark of bookmarks.slice(0, FAVICON_WARM_LIMIT)) {
    const key = faviconKey(bookmark.url)
    if (!faviconCache.has(key)) missing.set(key, bookmark.url)
  }
  if (!missing.size) return
  let timer = 0
  const timeout = new Promise<void>((resolve) => {
    timer = window.setTimeout(resolve, FAVICON_WARM_TIMEOUT_MS)
  })
  try {
    await Promise.race([
      Promise.allSettled([...missing].map(([key, url]) => requestFavicon(key, url))),
      timeout,
    ])
  } finally {
    window.clearTimeout(timer)
  }
}

function useFavicon(url: string): string | null {
  const key = faviconKey(url)
  const [icon, setIcon] = useState<string | null>(() => faviconCache.get(key) ?? null)

  useEffect(() => {
    let cancelled = false
    const cached = faviconCache.get(key)
    if (cached) {
      setIcon(cached)
      if (Date.now() - (faviconAt.get(key) ?? 0) < FAVICON_TTL_MS) return
    } else {
      const missedAt = faviconMissAt.get(key)
      if (missedAt && Date.now() - missedAt < FAVICON_MISS_TTL_MS) {
        setIcon(null)
        return
      }
      setIcon(null)
    }
    void requestFavicon(key, url).then((value) => {
      if (!cancelled) setIcon(value)
    })
    return () => {
      cancelled = true
    }
  }, [key, url])

  return icon
}

function titleHue(title: string): number {
  let hash = 0
  for (const char of title) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 360
  return hash
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
    </svg>
  )
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  )
}

function EditIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m5 16-.8 3.8L8 19l10-10-3-3zM13.8 7.2l3 3" />
    </svg>
  )
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 7h14M9 7V4.5h6V7m-8 0 1 12.5h8L17 7M10 10.5v5M14 10.5v5" />
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m5 12.5 4.5 4.5L19 7" />
    </svg>
  )
}

interface BookmarkRowProps {
  bookmark: Bookmark
  top: number
  active: boolean
  busy: boolean
  saving: boolean
  confirmingDelete: boolean
  onOpen: (bookmark: Bookmark) => void
  onEdit: (bookmark: Bookmark) => void
  onRemove: (bookmark: Bookmark) => void
}

function BookmarkRow({
  bookmark,
  top,
  active,
  busy,
  saving,
  confirmingDelete,
  onOpen,
  onEdit,
  onRemove,
}: BookmarkRowProps) {
  const hue = titleHue(bookmark.title)
  const icon = useFavicon(bookmark.url)
  const [broken, setBroken] = useState(false)

  useEffect(() => {
    setBroken(false)
  }, [icon])

  return (
    <article
      class={`cp-rail-item${active ? ' is-active' : ''}`}
      style={{ top: `${top}px`, '--cp-hue': String(hue) } as Record<string, string>}
    >
      <button
        type="button"
        class="cp-rail-item-main"
        title={`${bookmark.title}\n${bookmark.url}\n${relativeTime(bookmark.lastOpenedAt)}`}
        disabled={busy || active}
        aria-current={active ? 'page' : undefined}
        onClick={() => onOpen(bookmark)}
      >
        <span class="cp-rail-favicon">
          {icon && !broken ? (
            <img
              src={icon}
              alt=""
              loading="lazy"
              draggable={false}
              onError={() => setBroken(true)}
            />
          ) : (
            <span>{initial(bookmark)}</span>
          )}
        </span>
        <span class="cp-rail-copy">
          <b>{bookmark.title}</b>
        </span>
      </button>
      <span class="cp-rail-actions">
        {confirmingDelete ? (
          <button
            type="button"
            class="is-danger"
            disabled={saving}
            title="再次点击确认删除"
            onClick={() => onRemove(bookmark)}
          >
            删除?
          </button>
        ) : (
          <>
            <button
              type="button"
              title="编辑"
              aria-label={`编辑 ${bookmark.title}`}
              onClick={() => onEdit(bookmark)}
            >
              <EditIcon />
            </button>
            <button
              type="button"
              title="删除"
              aria-label={`删除 ${bookmark.title}`}
              onClick={() => onRemove(bookmark)}
            >
              <TrashIcon />
            </button>
          </>
        )}
      </span>
    </article>
  )
}

type AppProps = {
  initialBookmarks?: Bookmark[]
  initialError?: string
}

export function App({ initialBookmarks, initialError = '' }: AppProps) {
  const [bookmarks, setBookmarks] = useState<Bookmark[]>(() => initialBookmarks ?? [])
  const [loading, setLoading] = useState(initialBookmarks === undefined)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(initialError)
  const [query, setQuery] = useState('')
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingId, setEditingId] = useState('')
  const [formError, setFormError] = useState('')
  const [confirmDelete, setConfirmDelete] = useState('')
  const [busyId, setBusyId] = useState('')
  const [activeUrl, setActiveUrl] = useState('')
  const [draft, setDraft] = useState<BookmarkDraft>({ url: '', title: '' })
  const mainRef = useRef<HTMLElement>(null)
  const urlInputRef = useRef<HTMLInputElement>(null)
  const titleInputRef = useRef<HTMLInputElement>(null)
  const editorRef = useRef<HTMLFormElement>(null)
  const virtualRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(700)
  const [listTop, setListTop] = useState(0)

  useEffect(() => {
    if (initialBookmarks !== undefined) return
    let cancelled = false
    void (async () => {
      try {
        const stored = await loadBookmarks()
        if (!cancelled) setBookmarks(stored)
      } catch (cause) {
        if (!cancelled) setError(errorText(cause))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [initialBookmarks])

  useEffect(() => onBrowserState(setActiveUrl), [])

  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    return bookmarks.filter((bookmark) => {
      if (editorOpen && editingId === bookmark.id) return true
      if (!needle) return true
      return [bookmark.title, bookmark.url].some((value) =>
        value.toLocaleLowerCase().includes(needle),
      )
    })
  }, [bookmarks, query, editorOpen, editingId])

  const rail = useMemo(() => {
    const rows: RailRow[] = []
    let top = 0
    if (editorOpen && !editingId) {
      rows.push({ kind: 'editor', key: 'editor', top, height: RAIL_EDITOR_HEIGHT })
      top += RAIL_EDITOR_HEIGHT
    }
    for (const bookmark of visible) {
      if (editorOpen && editingId === bookmark.id) {
        rows.push({ kind: 'editor', key: 'editor', top, height: RAIL_EDITOR_HEIGHT })
        top += RAIL_EDITOR_HEIGHT
        continue
      }
      rows.push({
        kind: 'bookmark',
        key: `bookmark:${bookmark.id}`,
        bookmark,
        top,
        height: RAIL_ROW_HEIGHT,
      })
      top += RAIL_ROW_HEIGHT
    }
    return {
      rows,
      height: top,
    }
  }, [visible, editorOpen, editingId])

  const renderedRows = useMemo(() => {
    const rangeTop = Math.max(0, scrollTop - listTop - RAIL_OVERSCAN)
    const rangeBottom = scrollTop - listTop + viewportHeight + RAIL_OVERSCAN
    return rail.rows.filter((row) => row.top < rangeBottom && row.top + row.height > rangeTop)
  }, [rail.rows, scrollTop, listTop, viewportHeight])

  useEffect(() => {
    const main = mainRef.current
    if (!main) return
    const sync = () => {
      const list = virtualRef.current
      const mainRect = main.getBoundingClientRect()
      const listRect = list?.getBoundingClientRect()
      setScrollTop(main.scrollTop)
      setViewportHeight(main.clientHeight)
      setListTop(listRect ? main.scrollTop + listRect.top - mainRect.top : 0)
    }
    sync()
    main.addEventListener('scroll', sync, { passive: true })
    window.addEventListener('resize', sync)
    const observer = new ResizeObserver(sync)
    observer.observe(main)
    return () => {
      main.removeEventListener('scroll', sync)
      window.removeEventListener('resize', sync)
      observer.disconnect()
    }
  }, [editorOpen, query, bookmarks.length, loading])

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 })
  }, [query])

  useEffect(() => {
    if (!editorOpen) return
    if (!editingId) mainRef.current?.scrollTo({ top: 0 })
    let second = 0
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        editorRef.current?.scrollIntoView({ block: 'nearest' })
        const input = editingId ? titleInputRef.current : urlInputRef.current
        input?.focus()
        if (editingId && input) input.setSelectionRange(input.value.length, input.value.length)
      })
    })
    return () => {
      cancelAnimationFrame(first)
      cancelAnimationFrame(second)
    }
  }, [editorOpen, editingId])

  async function commit(next: Bookmark[]): Promise<void> {
    const previous = bookmarks
    setBookmarks(next)
    try {
      await saveBookmarks(next)
    } catch (cause) {
      setBookmarks(previous)
      throw cause
    }
  }

  function startCreate(): void {
    setEditingId('')
    setDraft({ url: '', title: '' })
    setFormError('')
    setEditorOpen(true)
  }

  function startEdit(bookmark: Bookmark): void {
    setEditingId(bookmark.id)
    setDraft({ url: bookmark.url, title: bookmark.title })
    setFormError('')
    setEditorOpen(true)
  }

  function closeEditor(): void {
    if (saving) return
    setEditorOpen(false)
    setEditingId('')
    setFormError('')
    setDraft({ url: '', title: '' })
  }

  function changeDraft(field: keyof BookmarkDraft, value: string): void {
    setDraft((current) => ({ ...current, [field]: value }))
    if (formError) setFormError('')
  }

  async function submit(event: Event): Promise<void> {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setFormError('')
    try {
      const url = normalizeUrl(draft.url)
      const title = (draft.title.trim() || titleFromUrl(url)).slice(0, 200)
      const now = Date.now()
      const next = editingId
        ? bookmarks.map((bookmark) =>
            bookmark.id === editingId ? { ...bookmark, url, title, updatedAt: now } : bookmark,
          )
        : [
            {
              id: newId(),
              url,
              title,
              createdAt: now,
              updatedAt: now,
              lastOpenedAt: 0,
            },
            ...bookmarks,
          ]
      await commit(next)
      setEditorOpen(false)
      setEditingId('')
      setDraft({ url: '', title: '' })
    } catch (cause) {
      setFormError(errorText(cause))
    } finally {
      setSaving(false)
    }
  }

  async function open(bookmark: Bookmark): Promise<void> {
    if (busyId) return
    setBusyId(bookmark.id)
    setError('')
    try {
      await openBrowser(bookmark.url, true, bookmark.title)
      setActiveUrl(bookmark.url)
      const now = Date.now()
      await commit(
        bookmarks.map((item) =>
          item.id === bookmark.id ? { ...item, lastOpenedAt: now } : item,
        ),
      )
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusyId('')
    }
  }

  async function remove(bookmark: Bookmark): Promise<void> {
    if (confirmDelete !== bookmark.id) {
      setConfirmDelete(bookmark.id)
      return
    }
    setSaving(true)
    setError('')
    try {
      await commit(bookmarks.filter((item) => item.id !== bookmark.id))
      setConfirmDelete('')
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div class="cp-shell cp-rail-shell">
      <header class="cp-rail-head">
        <div class="cp-rail-heading"><b>固定页</b></div>
        <button
          type="button"
          class="cp-rail-add"
          title={editorOpen ? '请先完成当前编辑' : '添加固定页'}
          aria-label="添加固定页"
          disabled={editorOpen || saving}
          onClick={startCreate}
        >
          <PlusIcon />
        </button>
      </header>

      {bookmarks.length >= SHOW_SEARCH_AT ? (
        <label class="cp-rail-search">
          <SearchIcon />
          <input
            value={query}
            type="search"
            placeholder="搜索固定页"
            aria-label="搜索固定页"
            onInput={(event) => setQuery((event.currentTarget as HTMLInputElement).value)}
          />
          {query ? (
            <button type="button" title="清空搜索" aria-label="清空搜索" onClick={() => setQuery('')}>
              <CloseIcon />
            </button>
          ) : null}
        </label>
      ) : null}

      {error ? (
        <p class="cp-rail-note is-error" role="alert">
          <span>{error}</span>
          <button type="button" aria-label="关闭错误" onClick={() => setError('')}>
            <CloseIcon />
          </button>
        </p>
      ) : null}

      <main ref={mainRef} class="cp-rail-scroll">
        {loading ? (
          <QuietLoad label="正在读取固定页…" compact />
        ) : !bookmarks.length && !editorOpen ? (
          <div class="cp-rail-empty">
            <b>还没有固定页</b>
            <button type="button" onClick={() => startCreate()}>
              <PlusIcon /> 添加固定页
            </button>
          </div>
        ) : !visible.length && !editorOpen ? (
          <div class="cp-rail-empty is-compact">
            <b>没有匹配的固定页</b>
          </div>
        ) : (
          <div ref={virtualRef} class="cp-rail-virtual" style={{ height: `${rail.height}px` }}>
            {renderedRows.map((row) =>
              row.kind === 'editor' ? (
                <form
                  ref={editorRef}
                  key={row.key}
                  class={`cp-inline-editor${formError ? ' is-invalid' : ''}`}
                  style={{ top: `${row.top}px`, height: `${row.height}px` }}
                  aria-label={editingId ? '编辑固定页' : '添加固定页'}
                  onSubmit={submit}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault()
                      closeEditor()
                    }
                  }}
                >
                  <div class="cp-inline-row">
                    <span class="cp-inline-mark" aria-hidden="true">
                      {editingId ? <EditIcon /> : <PlusIcon />}
                    </span>
                    <input
                      ref={urlInputRef}
                      class="cp-inline-url"
                      value={draft.url}
                      type="text"
                      spellcheck={false}
                      autoComplete="off"
                      placeholder="网址"
                      aria-label="网址"
                      aria-invalid={Boolean(formError)}
                      onInput={(event) => changeDraft('url', (event.currentTarget as HTMLInputElement).value)}
                    />
                  </div>
                  <div class="cp-inline-row">
                    <span class="cp-inline-mark" aria-hidden="true" />
                    <span class="cp-inline-copy">
                      <input
                        ref={titleInputRef}
                        value={draft.title}
                        type="text"
                        maxLength={200}
                        placeholder="标题（可选）"
                        aria-label="标题"
                        onInput={(event) => changeDraft('title', (event.currentTarget as HTMLInputElement).value)}
                      />
                      {formError ? <small class="cp-inline-error">{formError}</small> : null}
                    </span>
                    <span class="cp-inline-actions">
                      <button type="button" title="取消" aria-label="取消" disabled={saving} onClick={closeEditor}>
                        <CloseIcon />
                      </button>
                      <button type="submit" class="is-primary" title="保存" aria-label="保存" disabled={saving}>
                        {saving ? <span class="cp-inline-saving" /> : <CheckIcon />}
                      </button>
                    </span>
                  </div>
                </form>
              ) : (
                <BookmarkRow
                  key={row.key}
                  bookmark={row.bookmark}
                  top={row.top}
                  active={Boolean(activeUrl) && pageKey(activeUrl) === pageKey(row.bookmark.url)}
                  busy={busyId === row.bookmark.id}
                  saving={saving}
                  confirmingDelete={confirmDelete === row.bookmark.id}
                  onOpen={(item) => void open(item)}
                  onEdit={startEdit}
                  onRemove={(item) => void remove(item)}
                />
              ),
            )}
          </div>
        )}
      </main>
    </div>
  )
}
