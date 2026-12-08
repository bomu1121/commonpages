const embedded = window.parent !== window
const REQUEST_TIMEOUT_MS = 8_000

interface HostReply {
  ok?: boolean
  error?: string
  value?: string | null
}

interface Waiting {
  resolve: (reply: HostReply) => void
  reject: (error: Error) => void
  timer: number
}

const waiting = new Map<string, Waiting>()
let sequence = 0

window.addEventListener('message', (event) => {
  if (!embedded || event.source !== window.parent) return
  const data = event.data as
    | { type?: string; id?: string; ok?: boolean; error?: string; value?: string | null }
    | undefined
  if (
    !data ||
    (data.type !== 'host:storage-result' && data.type !== 'host:browser-result') ||
    typeof data.id !== 'string'
  ) {
    return
  }
  const entry = waiting.get(data.id)
  if (!entry) return
  waiting.delete(data.id)
  window.clearTimeout(entry.timer)
  entry.resolve(data)
})

function nextId(): string {
  sequence += 1
  return `commonpages-${Date.now().toString(36)}-${sequence}`
}

function askHost(type: string, payload: Record<string, unknown>): Promise<HostReply> {
  if (!embedded) return Promise.reject(new Error('当前不在文溯插件面板中'))
  const id = nextId()
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      waiting.delete(id)
      reject(new Error('宿主没有响应'))
    }, REQUEST_TIMEOUT_MS)
    waiting.set(id, { resolve, reject, timer })
    window.parent.postMessage({ type, id, ...payload }, '*')
  })
}

function localValue(key: string): string | null {
  try {
    return window.localStorage.getItem(`commonpages.dev.${key}`)
  } catch {
    return null
  }
}

function setLocalValue(key: string, value: string): void {
  try {
    window.localStorage.setItem(`commonpages.dev.${key}`, value)
  } catch {
    throw new Error('浏览器本地存储不可用')
  }
}

export async function storageGet(key: string): Promise<string | null> {
  if (!embedded) return localValue(key)
  const reply = await askHost('host:storage-get', { key })
  if (!reply.ok) throw new Error(reply.error || '读取插件存储失败')
  return typeof reply.value === 'string' ? reply.value : null
}

export async function storageSet(key: string, value: string): Promise<void> {
  if (!embedded) {
    setLocalValue(key, value)
    return
  }
  const reply = await askHost('host:storage-set', { key, value })
  if (!reply.ok) throw new Error(reply.error || '保存插件存储失败')
}

export async function openBrowser(url: string): Promise<void> {
  if (!embedded) {
    const opened = window.open(url, '_blank', 'noopener,noreferrer')
    if (!opened) throw new Error('浏览器拦截了新窗口')
    return
  }
  const reply = await askHost('host:browser-open', { url })
  if (!reply.ok) throw new Error(reply.error || '宿主没有打开链接')
}

export function postHostReady(): void {
  if (embedded) window.parent.postMessage({ type: 'pane:ready' }, '*')
}

export function postHostPainted(): void {
  if (embedded) window.parent.postMessage({ type: 'pane:painted' }, '*')
}
