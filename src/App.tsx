import { useEffect, useMemo, useRef, useState } from 'preact/hooks'

import { openBrowser, storageGet, storageSet } from './transport'
import type { Bookmark, BookmarkDraft, BookmarkGroup } from './types'

const STORAGE_KEY = 'bookmarks.v1'
const STORAGE_VERSION = 2
const CHUNK_PREFIX = 'bookmarks.v2.'
const CHUNK_BYTES = 180 * 1024
const ALL_GROUPS = '__all'
const UNGROUPED = '未分组'
const GROUP_HEAD_HEIGHT = 25
const GROUP_ROWS_PADDING = 7
const GROUP_ROWS_INSET = 3
const GROUP_GAP = 18
const ROW_HEIGHT = 42
const ROW_STRIDE = 43
const ROW_OVERSCAN = 480

type SortMode = 'group' | 'recent'

interface GroupView {
  name: string
  items: Bookmark[]
}

interface GroupLayout extends GroupView {
  top: number
  height: number
  rowsTop: number
  rowsHeight: number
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

async function loadBookmarks(): Promise<Bookmark[]> {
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

function relativeTime(value: number): string {
  if (!value) return '尚未打开'
  const diff = Date.now() - value
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`
  return new Date(value).toLocaleDateString('zh-CN')
}

function initial(bookmark: Bookmark): string {
  const text = bookmark.title.trim() || titleFromUrl(bookmark.url)
  return Array.from(text)[0]?.toUpperCase() || '•'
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

function ExternalIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M14 5h5v5M19 5l-8 8M18 14v4.5H5.5V6H10" />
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
  busy: boolean
  saving: boolean
  confirmingDelete: boolean
  onOpen: (bookmark: Bookmark) => void
  onEdit: (bookmark: Bookmark) => void
  onRemove: (bookmark: Bookmark) => void
}

function BookmarkRow({
  bookmark,
  busy,
  saving,
  confirmingDelete,
  onOpen,
  onEdit,
  onRemove,
}: BookmarkRowProps) {
  return (
    <div class={busy ? 'cp-row is-busy' : 'cp-row'}>
      <button
        type="button"
        class="cp-row-open"
        title={bookmark.url}
        disabled={busy}
        onClick={() => onOpen(bookmark)}
      >
        <span class="cp-row-mark">{initial(bookmark)}</span>
        <span class="cp-row-copy">
          <b>{bookmark.title}</b>
          <small>
            {bookmark.url}
            {bookmark.lastOpenedAt ? ` · ${relativeTime(bookmark.lastOpenedAt)}` : ''}
          </small>
        </span>
      </button>
      <span class="cp-row-actions">
        {confirmingDelete ? (
          <button type="button" class="is-danger" disabled={saving} onClick={() => onRemove(bookmark)}>
            确认删除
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
        <button
          type="button"
          title="在页边浏览器打开"
          aria-label={`打开 ${bookmark.title}`}
          disabled={busy}
          onClick={() => onOpen(bookmark)}
        >
          <ExternalIcon />
        </button>
      </span>
    </div>
  )
}

export function App() {
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [query, setQuery] = useState('')
  const [selectedGroup, setSelectedGroup] = useState(ALL_GROUPS)
  const [sortMode, setSortMode] = useState<SortMode>('group')
  const [editorOpen, setEditorOpen] = useState(false)
  const [editingId, setEditingId] = useState('')
  const [formError, setFormError] = useState('')
  const [confirmDelete, setConfirmDelete] = useState('')
  const [busyId, setBusyId] = useState('')
  const [draft, setDraft] = useState<BookmarkDraft>({ url: '', title: '', group: '' })
  const mainRef = useRef<HTMLElement>(null)
  const virtualRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(700)
  const [listTop, setListTop] = useState(0)

  useEffect(() => {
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
  }, [])

  const groups = useMemo(() => groupList(bookmarks), [bookmarks])

  useEffect(() => {
    if (selectedGroup === ALL_GROUPS || groups.some((group) => group.name === selectedGroup)) return
    setSelectedGroup(ALL_GROUPS)
  }, [groups, selectedGroup])

  const recent = useMemo(
    () =>
      [...bookmarks]
        .filter((bookmark) => bookmark.lastOpenedAt > 0)
        .sort((left, right) => right.lastOpenedAt - left.lastOpenedAt)
        .slice(0, 6),
    [bookmarks],
  )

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

  const virtualGroups = useMemo(() => {
    let top = 0
    return grouped.map((group): GroupLayout => {
      const rowsHeight = group.items.length * ROW_STRIDE + GROUP_ROWS_PADDING
      const layout = {
        ...group,
        top,
        height: GROUP_HEAD_HEIGHT + rowsHeight,
        rowsTop: top + GROUP_HEAD_HEIGHT,
        rowsHeight,
      }
      top += layout.height + GROUP_GAP
      return layout
    })
  }, [grouped])

  const lastVirtualGroup = virtualGroups.at(-1)
  const virtualHeight = lastVirtualGroup ? lastVirtualGroup.top + lastVirtualGroup.height : 0

  const renderedGroups = useMemo(() => {
    const rangeTop = Math.max(0, scrollTop - listTop - ROW_OVERSCAN)
    const rangeBottom = Math.min(
      virtualHeight,
      scrollTop - listTop + viewportHeight + ROW_OVERSCAN,
    )
    return virtualGroups
      .filter((group) => group.top < rangeBottom && group.top + group.height > rangeTop)
      .map((group) => {
        const first = Math.max(
          0,
          Math.floor((rangeTop - group.rowsTop - GROUP_ROWS_INSET) / ROW_STRIDE),
        )
        const last = Math.min(
          group.items.length,
          Math.ceil((rangeBottom - group.rowsTop - GROUP_ROWS_INSET) / ROW_STRIDE),
        )
        return { group, first, items: group.items.slice(first, Math.max(first, last)) }
      })
  }, [virtualGroups, virtualHeight, scrollTop, listTop, viewportHeight])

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
  }, [editorOpen, recent.length, query, selectedGroup, sortMode, bookmarks.length])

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
      setStatus(editingId ? `已更新「${title}」` : `已添加「${title}」`)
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
      await openBrowser(bookmark.url)
      const now = Date.now()
      await commit(
        bookmarks.map((item) =>
          item.id === bookmark.id ? { ...item, lastOpenedAt: now } : item,
        ),
      )
      setStatus(`已在页边浏览器打开「${bookmark.title}」`)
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
    <div class="cp-shell">
      <header class="cp-head">
        <div class="cp-brand">
          <span class="cp-brand-mark"><BookmarkIcon /></span>
          <span class="cp-brand-copy">
            <b>常用页</b>
            <small>收藏夹 + 页边浏览</small>
          </span>
        </div>
        <label class="cp-search">
          <SearchIcon />
          <input
            value={query}
            type="search"
            placeholder="搜索标题、网址或分组"
            aria-label="搜索常用页"
            onInput={(event) => setQuery((event.currentTarget as HTMLInputElement).value)}
          />
          {query ? (
            <button type="button" title="清空搜索" aria-label="清空搜索" onClick={() => setQuery('')}>
              <CloseIcon />
            </button>
          ) : null}
        </label>
        <div class="cp-head-meta">
          <span>{bookmarks.length} 个收藏</span>
          <span class="cp-local-badge">本机 · 不同步</span>
        </div>
        <button type="button" class="cp-add" onClick={() => startCreate()}>
          <PlusIcon /> 添加
        </button>
      </header>

      {status ? (
        <div class="cp-status" role="status">
          <span>{status}</span>
          <button type="button" aria-label="关闭提示" onClick={() => setStatus('')}>
            <CloseIcon />
          </button>
        </div>
      ) : null}
      {error ? (
        <div class="cp-error" role="alert">
          <span>{error}</span>
          <button type="button" aria-label="关闭错误" onClick={() => setError('')}>
            <CloseIcon />
          </button>
        </div>
      ) : null}

      <div class="cp-body">
        <aside class="cp-side">
          <div class="cp-side-title">分组</div>
          <button
            type="button"
            class={selectedGroup === ALL_GROUPS ? 'cp-group is-active' : 'cp-group'}
            onClick={() => setSelectedGroup(ALL_GROUPS)}
          >
            <span>全部</span>
            <em>{bookmarks.length}</em>
          </button>
          {groups.map((group) => (
            <button
              key={group.name}
              type="button"
              class={selectedGroup === group.name ? 'cp-group is-active' : 'cp-group'}
              onClick={() => setSelectedGroup(group.name)}
            >
              <span>{group.name}</span>
              <em>{group.count}</em>
            </button>
          ))}
          {!groups.length && !loading ? <p class="cp-side-empty">添加收藏后可在这里分组。</p> : null}
          <div class="cp-side-foot">
            <span>存储上限 1 MiB</span>
            <span>只保存链接，不抓正文</span>
          </div>
        </aside>

        <main ref={mainRef} class="cp-main">
          {editorOpen ? (
            <form class="cp-editor" onSubmit={submit}>
              <div class="cp-editor-head">
                <b>{editingId ? '编辑收藏' : '添加收藏'}</b>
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
              <div class="cp-editor-grid">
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
              </div>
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
          ) : null}

          <div class="cp-toolbar">
            <div class="cp-segmented" role="group" aria-label="排序方式">
              <button
                type="button"
                class={sortMode === 'group' ? 'is-active' : ''}
                onClick={() => setSortMode('group')}
              >
                分组
              </button>
              <button
                type="button"
                class={sortMode === 'recent' ? 'is-active' : ''}
                onClick={() => setSortMode('recent')}
              >
                最近打开
              </button>
            </div>
            <span>{visible.length} 个结果</span>
          </div>

          {loading ? (
            <div class="cp-skeleton" aria-label="正在读取收藏">
              {Array.from({ length: 6 }, (_, index) => (
                <i key={index} />
              ))}
            </div>
          ) : !bookmarks.length ? (
            <div class="cp-empty">
              <span class="cp-empty-mark"><BookmarkIcon /></span>
              <b>还没有常用页</b>
              <p>先收藏一个网址。它只保存链接，不会下载网页或图标。</p>
              <button type="button" onClick={() => startCreate()}>
                <PlusIcon /> 添加第一个
              </button>
            </div>
          ) : !visible.length ? (
            <div class="cp-empty">
              <b>没有匹配的收藏</b>
              <p>换个关键词，或清空搜索/分组筛选。</p>
            </div>
          ) : (
            <div class="cp-content">
              {sortMode === 'group' && !query.trim() && recent.length ? (
                <section class="cp-recent">
                  <div class="cp-section-head">
                    <span>最近打开</span>
                    <em>{recent.length}</em>
                  </div>
                  <div class="cp-recent-grid">
                    {recent.map((bookmark) => (
                      <button
                        key={bookmark.id}
                        type="button"
                        onClick={() => void open(bookmark)}
                        disabled={busyId === bookmark.id}
                        title={bookmark.url}
                      >
                        <span class="cp-recent-mark">{initial(bookmark)}</span>
                        <span>
                          <b>{bookmark.title}</b>
                          <small>{relativeTime(bookmark.lastOpenedAt)}</small>
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}

              <div ref={virtualRef} class="cp-virtual-list" style={{ height: `${virtualHeight}px` }}>
                {renderedGroups.map(({ group, first, items }) => (
                  <section
                    class="cp-group-block cp-virtual-group"
                    key={group.name}
                    style={{ top: `${group.top}px`, height: `${group.height}px` }}
                  >
                    <div class="cp-section-head">
                      <span>{group.name}</span>
                      <em>{group.items.length}</em>
                    </div>
                    <div class="cp-rows is-virtual" style={{ height: `${group.rowsHeight}px` }}>
                      {items.map((bookmark, offset) => (
                        <div
                          key={bookmark.id}
                          class="cp-virtual-row"
                          style={{
                            top: `${GROUP_ROWS_INSET + (first + offset) * ROW_STRIDE}px`,
                            height: `${ROW_HEIGHT}px`,
                          }}
                        >
                          <BookmarkRow
                            bookmark={bookmark}
                            busy={busyId === bookmark.id}
                            saving={saving}
                            confirmingDelete={confirmDelete === bookmark.id}
                            onOpen={(item) => void open(item)}
                            onEdit={startEdit}
                            onRemove={(item) => void remove(item)}
                          />
                        </div>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  )
}
