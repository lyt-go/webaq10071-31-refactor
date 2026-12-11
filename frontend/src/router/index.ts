import { reactive, readonly } from 'vue'

/**
 * 极简路由：只依赖 History API 与 Vue 的响应式。
 * 相比完整的路由库，首屏不必为未使用的匹配、导航守卫等能力付出体积；
 * 浏览器地址仍是真实路径，旧书签（如 /timeline）照样能直接打开。
 */
export interface RouteState {
  path: string
}

function normalize(pathname: string): string {
  const path = pathname.replace(/\/+$/, '')
  return path === '' ? '/' : path
}

const state = reactive<RouteState>({ path: normalize(window.location.pathname) })

export const route: Readonly<RouteState> = readonly(state)

function sync(): void {
  state.path = normalize(window.location.pathname)
}

export function navigate(to: string): void {
  if (to === state.path) return
  window.history.pushState(null, '', to)
  sync()
}

export function useRoute(): Readonly<RouteState> {
  return route
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', sync)
}
