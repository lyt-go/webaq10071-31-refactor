import type { EntryRow } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
const STORAGE_KEY = 'load-timeline:entries'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

type DataMap = Record<string, EntryRow[]>

let cache: DataMap | null = null
let loading: Promise<DataMap> | null = null

// 示例数据单独打成一个按需加载的包：运营概览/工作台真正要读数据时再取，
// 未办理模块的业务代码不会跟着首屏一起进浏览器。
async function loadSeed(): Promise<DataMap> {
  const { SEED_ROWS } = await import('./seed')
  return clone(SEED_ROWS)
}

function readStored(): DataMap | null {
  if (typeof window === 'undefined' || !window.localStorage) return null
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) return null
  try {
    return JSON.parse(raw) as DataMap
  } catch {
    return null
  }
}

/**
 * 确保数据已就绪。首次访问时会从 localStorage 读取，没有存档才用示例数据播种。
 * 所有读写业务数据的方法都要先 await 它。
 */
export function ensureStore(): Promise<DataMap> {
  if (cache !== null) return Promise.resolve(cache)
  if (loading !== null) return loading

  loading = loadSeed().then((seed) => {
    // 存档里已有的模块优先；缺失的模块仍回落到示例数据。
    const merged = { ...seed, ...(readStored() ?? {}) }
    cache = merged
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(merged))
    }
    loading = null
    return merged
  }).catch((error) => {
    loading = null
    throw error
  })
  return loading
}

export function allRows(): DataMap {
  if (cache === null) {
    throw new Error('本地数据尚未就绪，请先调用 ensureStore()')
  }
  return cache
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

export function notifyChange(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('load-timeline:data-changed'))
  }
}

/** 落盘成功才更新内存缓存；写失败会抛出，界面不应呈现成「已办理」。 */
export function saveRows(key: string, rows: EntryRow[]): void {
  const next = { ...allRows(), [key]: rows }
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  }
  cache = next
  notifyChange()
}

export async function resetRows(key: string): Promise<EntryRow[]> {
  await ensureStore()
  const { SEED_ROWS } = await import('./seed')
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  return rows
}

export function storageKey(): string {
  return STORAGE_KEY
}
