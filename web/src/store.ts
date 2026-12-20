import { defineStore } from 'pinia'
import { ref } from 'vue'

export interface Instance {
  name: string
  port: number
  status: 'unknown' | 'stopped' | 'partial' | 'ready'
  job: string | null
}

// 编辑器草稿登记表（不放进 Pinia state，避免持久化或响应式开销）。
// 每个已挂载的 CodeEditor 用独立 token 登记是否有未保存修改；卸载/登出时注销。
const unsavedEditors = new Set<symbol>()

export function markEditorUnsaved(token: symbol, unsaved: boolean): void {
  if (unsaved) unsavedEditors.add(token)
  else unsavedEditors.delete(token)
}

export function hasUnsavedEditors(): boolean {
  return unsavedEditors.size > 0
}

export const useServer = defineStore('server', () => {
  const session = ref(sessionStorage.getItem('session') || '')
  const instances = ref<Instance[]>([])
  const error = ref('')
  const platform = ref('')
  const refreshing = ref(false)

  function clear() {
    session.value = ''
    sessionStorage.removeItem('session')
    instances.value = []
    error.value = ''
    platform.value = ''
    // 认证失效或已确认退出后，旧编辑器的脏状态不能留给下一次会话。
    unsavedEditors.clear()
  }

  async function request(path: string, body?: object) {
    const id = session.value
    const res = await fetch('/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(id ? { Authorization: `Bearer ${id}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(65000)
    })
    if (!res.ok) {
      if (res.status === 401 && id === session.value) clear()
      throw new Error(await res.text() || `请求失败：${res.status}`)
    }
    return res
  }

  async function login(key: string) {
    const data = await (await request('login', { key })).json()
    session.value = data.session
    sessionStorage.setItem('session', data.session)
  }

  async function logout() {
    const pending = request('logout', {})
    clear()
    await pending.catch(() => {})
  }

  async function refresh() {
    if (!session.value || refreshing.value) return
    const id = session.value
    refreshing.value = true
    try {
      const data = await (await request('instances')).json()
      if (session.value !== id) return
      instances.value = data.instances
      platform.value = data.platform
      error.value = data.dockerError || ''
    } catch (e) {
      if (session.value === id) error.value = (e as Error).message
    } finally {
      refreshing.value = false
    }
  }

  return { session, instances, platform, refreshing, error, login, logout, request, refresh, clear }
})
