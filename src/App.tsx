import { useEffect, useMemo, useRef, useState } from 'preact/hooks'

import { faviconGet, onBrowserState, openBrowser, storageGet, storageSet } from './transport'
import type { Bookmark, BookmarkDraft, BookmarkGroup } from './types'

const STORAGE_KEY = 'bookmarks.v1'
const STORAGE_VERSION = 2
const CHUNK_PREFIX = 'bookmarks.v2.'
const CHUNK_BYTES = 180 * 1024
const ALL_GROUPS = '__all'
const UNGROUPED = '未分组'
const RAIL_GROUP_HEIGHT = 24
const RAIL_ROW_HEIGHT = 34
const RAIL_GROUP_GAP = 6
const RAIL_OVERSCAN = 360

type SortMode = 'group' | 'recent'

type RailRow =
  | {
      kind: 'group'
      key: string
      name: string
      count: number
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

function siteKey(value: string): string {
  try {
    return new URL(value).origin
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
      group:
        typeof row.group === 'string' && row.group.trim()
          ? row.group.trim().slice(0, 60)
          : UNGROUPED,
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

const faviconCache = new Map<string, string | null>()
const faviconPending = new Map<string, Promise<string | null>>()

function faviconKey(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.protocol}//${parsed.host}`
  } catch {
    return url
  }
}

function useFavicon(url: string): string | null {
  const key = faviconKey(url)
  const [icon, setIcon] = useState<string | null>(() => faviconCache.get(key) ?? null)

  useEffect(() => {
    let cancelled = false
    const cached = faviconCache.get(key)
    if (cached !== undefined) {
      setIcon(cached)
      return
    }
    setIcon(null)
    let pending = faviconPending.get(key)
    if (!pending) {
      pending = faviconGet(url)
        .then((value) => {
          faviconCache.set(key, value)
          return value
        })
        .catch(() => null)
        .finally(() => faviconPending.delete(key))
      faviconPending.set(key, pending)
    }
    void pending.then((value) => {
      if (!cancelled) setIcon(value)
    })
    return () => {
      cancelled = true
    }
  }, [key, url])

  return icon
}

function groupHue(name: string): number {
  let hash = 0
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 360
  return hash
}

function groupList(bookmarks: Bookmark[]): BookmarkGroup[] {
  const counts = new Map<string, number>()
  for (const bookmark of bookmarks) {
    counts.set(bookmark.group, (counts.get(bookmark.group) || 0) + 1)
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'))
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
    </svg>
  )
}

function BookmarkIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6.5 4.5h11v15l-5.5-3.6-5.5 3.6z" />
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
  const hue = groupHue(bookmark.group)
  const icon = useFavicon(bookmark.url)
  const [broken, setBroken] = useState(false)

  useEffect(() => {
    setBroken(false)
  }, [icon])

  return (
    <article
      class={`cp-rail-item${active ? ' is-active' : ''}${busy ? ' is-busy' : ''}`}
      style={{ top: `${top}px`, '--cp-hue': String(hue) } as Record<string, string>}
    >
      <button
        type="button"
        class="cp-rail-item-main"
        title={`${bookmark.title}\n${bookmark.url}\n${bookmark.group} · ${relativeTime(bookmark.lastOpenedAt)}`}
        disabled={busy}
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
  const [status, setStatus] = useState('')
  const [query, setQuery] = useState('')
  const [selectedGroup, setSelectedGroup] = useState(ALL_GROUPS)
  const [sortMode, setSortMode] = useState<SortMode>('group')
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingId, setEditingId] = useState('')
  const [formError, setFormError] = useState('')
  const [confirmDelete, setConfirmDelete] = useState('')
  const [busyId, setBusyId] = useState('')
  const [activeUrl, setActiveUrl] = useState('')
  const [draft, setDraft] = useState<BookmarkDraft>({ url: '', title: '', group: '' })
  const mainRef = useRef<HTMLElement>(null)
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

  const groups = useMemo(() => groupList(bookmarks), [bookmarks])

  useEffect(() => {
    if (selectedGroup === ALL_GROUPS || groups.some((group) => group.name === selectedGroup)) return
    setSelectedGroup(ALL_GROUPS)
  }, [groups, selectedGroup])

  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    return bookmarks.filter((bookmark) => {
      if (selectedGroup !== ALL_GROUPS && bookmark.group !== selectedGroup) return false
      if (!needle) return true
      return [bookmark.title, bookmark.url, bookmark.group].some((value) =>
        value.toLocaleLowerCase().includes(needle),
      )
    })
  }, [bookmarks, query, selectedGroup])

  const grouped = useMemo(() => {
    if (sortMode === 'recent') {
      return [
        {
          name: '最近打开',
          items: [...visible].sort(
            (left, right) =>
              right.lastOpenedAt - left.lastOpenedAt || right.updatedAt - left.updatedAt,
          ),
        },
      ]
    }
    const map = new Map<string, Bookmark[]>()
    for (const bookmark of visible) {
      const list = map.get(bookmark.group) || []
      list.push(bookmark)
      map.set(bookmark.group, list)
    }
    return [...map.entries()]
      .sort(([left], [right]) => left.localeCompare(right, 'zh-CN'))
      .map(([name, items]) => ({
        name,
        items: items.sort((left, right) => left.title.localeCompare(right.title, 'zh-CN')),
      }))
  }, [sortMode, visible])

  const rail = useMemo(() => {
    const rows: RailRow[] = []
    let top = 0
    for (const group of grouped) {
      rows.push({
        kind: 'group',
        key: `group:${group.name}`,
        name: group.name,
        count: group.items.length,
        top,
        height: RAIL_GROUP_HEIGHT,
      })
      top += RAIL_GROUP_HEIGHT
      for (const bookmark of group.items) {
        rows.push({
          kind: 'bookmark',
          key: `bookmark:${bookmark.id}`,
          bookmark,
          top,
          height: RAIL_ROW_HEIGHT,
        })
        top += RAIL_ROW_HEIGHT
      }
      top += RAIL_GROUP_GAP
    }
    return { rows, height: Math.max(0, top - (grouped.length ? RAIL_GROUP_GAP : 0)) }
  }, [grouped])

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
  }, [editorOpen, query, selectedGroup, sortMode, bookmarks.length, loading])

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 })
  }, [query, selectedGroup, sortMode])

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

  function startCreate(group = selectedGroup === ALL_GROUPS ? '' : selectedGroup): void {
    setEditingId('')
    setDraft({ url: '', title: '', group })
    setFormError('')
    setEditorOpen(true)
  }

  function startEdit(bookmark: Bookmark): void {
    setEditingId(bookmark.id)
    setDraft({ url: bookmark.url, title: bookmark.title, group: bookmark.group })
    setFormError('')
    setEditorOpen(true)
  }

  function closeEditor(): void {
    if (saving) return
    setEditorOpen(false)
    setEditingId('')
    setFormError('')
    setDraft({ url: '', title: '', group: '' })
  }

  async function submit(event: Event): Promise<void> {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setFormError('')
    try {
      const url = normalizeUrl(draft.url)
      const title = (draft.title.trim() || titleFromUrl(url)).slice(0, 200)
      const group = (draft.group.trim() || UNGROUPED).slice(0, 60)
      const now = Date.now()
      const next = editingId
        ? bookmarks.map((bookmark) =>
            bookmark.id === editingId ? { ...bookmark, url, title, group, updatedAt: now } : bookmark,
          )
        : [
            {
              id: newId(),
              url,
              title,
              group,
              createdAt: now,
              updatedAt: now,
              lastOpenedAt: 0,
            },
            ...bookmarks,
          ]
      await commit(next)
      setEditorOpen(false)
      setEditingId('')
      setDraft({ url: '', title: '', group: '' })
      setStatus(editingId ? `已更新「${title}」` : `已固定「${title}」`)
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
      setStatus(`已在右侧浏览窗口打开「${bookmark.title}」`)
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
      setStatus(`已移除「${bookmark.title}」`)
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div class="cp-shell cp-rail-shell">
      <header class="cp-rail-head">
        <div class="cp-rail-heading">
          <b>固定页</b>
          <span>{bookmarks.length}</span>
        </div>
        <button
          type="button"
          class="cp-rail-add"
          title="添加固定页"
          aria-label="添加固定页"
          onClick={() => startCreate()}
        >
          <PlusIcon />
        </button>
      </header>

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

      <div class="cp-rail-tools">
        <label class="cp-rail-select">
          <span>分组</span>
          <select
            value={selectedGroup}
            aria-label="按分组筛选"
            onChange={(event) => setSelectedGroup((event.currentTarget as HTMLSelectElement).value)}
          >
            <option value={ALL_GROUPS}>全部分组</option>
            {groups.map((group) => (
              <option key={group.name} value={group.name}>
                {group.name} ({group.count})
              </option>
            ))}
          </select>
        </label>
        <div class="cp-rail-sort" role="group" aria-label="排序方式">
          <button
            type="button"
            class={sortMode === 'group' ? 'is-active' : ''}
            title="按分组排列"
            onClick={() => setSortMode('group')}
          >
            分组
          </button>
          <button
            type="button"
            class={sortMode === 'recent' ? 'is-active' : ''}
            title="按最近打开排列"
            onClick={() => setSortMode('recent')}
          >
            最近
          </button>
        </div>
      </div>

      {status ? (
        <div class="cp-rail-status" role="status">
          <span>{status}</span>
          <button type="button" aria-label="关闭提示" onClick={() => setStatus('')}>
            <CloseIcon />
          </button>
        </div>
      ) : null}
      {error ? (
        <div class="cp-rail-status is-error" role="alert">
          <span>{error}</span>
          <button type="button" aria-label="关闭错误" onClick={() => setError('')}>
            <CloseIcon />
          </button>
        </div>
      ) : null}

      <main ref={mainRef} class="cp-rail-scroll">
        {loading ? (
          <div class="cp-rail-skeleton" aria-label="正在读取固定页">
            {Array.from({ length: 9 }, (_, index) => (
              <span key={index}>
                <i />
                <b />
              </span>
            ))}
          </div>
        ) : !bookmarks.length ? (
          <div class="cp-rail-empty">
            <span class="cp-rail-empty-mark"><BookmarkIcon /></span>
            <b>还没有固定页</b>
            <p>添加后会一直固定在这里，右侧浏览窗口单独切换。</p>
            <button type="button" onClick={() => startCreate()}>
              <PlusIcon /> 添加第一个
            </button>
          </div>
        ) : !visible.length ? (
          <div class="cp-rail-empty is-compact">
            <b>没有匹配的固定页</b>
            <p>换个关键词，或清空分组筛选。</p>
          </div>
        ) : (
          <>
            <div ref={virtualRef} class="cp-rail-virtual" style={{ height: `${rail.height}px` }}>
              {renderedRows.map((row) =>
                row.kind === 'group' ? (
                  <div class="cp-rail-group" style={{ top: `${row.top}px`, height: `${row.height}px` }}>
                    <i
                      class="cp-rail-dot"
                      style={
                        { '--cp-hue': String(groupHue(row.name)) } as Record<string, string>
                      }
                    />
                    <span>{row.name}</span>
                    <em>{row.count}</em>
                  </div>
                ) : (
                  <BookmarkRow
                    key={row.key}
                    bookmark={row.bookmark}
                    top={row.top}
                    active={Boolean(activeUrl) && siteKey(activeUrl) === siteKey(row.bookmark.url)}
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
            <button type="button" class="cp-rail-add-row" onClick={() => startCreate()}>
              <PlusIcon />
              <span>添加固定页</span>
            </button>
            <p class="cp-rail-foot">
              <span>{visible.length} 个固定页</span>
              <span>链接保存在本机</span>
            </p>
          </>
        )}
      </main>

      {editorOpen ? (
        <div
          class="cp-dialog-layer"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeEditor()
          }}
        >
          <form class="cp-editor cp-rail-editor" onSubmit={submit}>
            <div class="cp-editor-head">
              <b>{editingId ? '编辑固定页' : '添加固定页'}</b>
              <button type="button" aria-label="关闭编辑" disabled={saving} onClick={closeEditor}>
                <CloseIcon />
              </button>
            </div>
            <label>
              <span>网址</span>
              <input
                value={draft.url}
                type="text"
                spellcheck={false}
                autoComplete="off"
                placeholder="https://example.com"
                onInput={(event) =>
                  setDraft((current) => ({
                    ...current,
                    url: (event.currentTarget as HTMLInputElement).value,
                  }))
                }
              />
            </label>
            <label>
              <span>标题</span>
              <input
                value={draft.title}
                type="text"
                maxLength={200}
                placeholder="留空则使用域名"
                onInput={(event) =>
                  setDraft((current) => ({
                    ...current,
                    title: (event.currentTarget as HTMLInputElement).value,
                  }))
                }
              />
            </label>
            <label>
              <span>分组</span>
              <input
                value={draft.group}
                type="text"
                maxLength={60}
                list="cp-groups"
                placeholder={UNGROUPED}
                onInput={(event) =>
                  setDraft((current) => ({
                    ...current,
                    group: (event.currentTarget as HTMLInputElement).value,
                  }))
                }
              />
              <datalist id="cp-groups">
                {groups.map((group) => (
                  <option key={group.name} value={group.name} />
                ))}
              </datalist>
            </label>
            {formError ? <p class="cp-form-error">{formError}</p> : null}
            <div class="cp-editor-actions">
              <button type="button" disabled={saving} onClick={closeEditor}>
                取消
              </button>
              <button type="submit" class="is-primary" disabled={saving}>
                {saving ? '保存中…' : '保存'}
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  )
}
