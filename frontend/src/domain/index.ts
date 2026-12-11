import type { EntryRow } from '@/data/types'

/**
 * 每个业务模块的领域逻辑单独打包：只有真正打开该模块（或对它执行动作）时，
 * 对应的小块 JS 才会被请求，未办理的模块不会随首屏一起进浏览器。
 */
export interface DomainModule {
  validate: (values: Record<string, string>) => string[]
  actionTarget: (action: string) => string | undefined
  calculateStats?: (rows: EntryRow[]) => object
  classifyPerformance?: (value: number) => string
  classifyLcpPerformance?: (value: number) => string
  classifyFcpPerformance?: (value: number) => string
}

const loaders = import.meta.glob<DomainModule>(['./*.ts', '!./index.ts'])

const cache = new Map<string, Promise<DomainModule>>()

export function loadDomain(key: string): Promise<DomainModule> {
  const cached = cache.get(key)
  if (cached) return cached

  const path = `./${key}.ts`
  const loader = loaders[path]
  if (!loader) {
    return Promise.reject(new Error(`没有登记名为 ${key} 的本地领域模块`))
  }

  // 加载失败不缓存：资源临时取不到时，下一次办理还能重试。
  const promise: Promise<DomainModule> = loader().catch((error) => {
    if (cache.get(key) === promise) cache.delete(key)
    throw error
  })
  cache.set(key, promise)
  return promise
}
