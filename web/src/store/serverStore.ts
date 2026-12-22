import { create } from 'zustand'

export interface InstanceMountConfig {
  enabled: boolean
  hostPath: string
  readOnly: boolean
}

export interface Instance {
  name: string
  port: number
  status: 'unknown' | 'stopped' | 'partial' | 'ready'
  job: string | null
  mount?: InstanceMountConfig
}

// Editor draft registry (kept outside Zustand state to avoid re-renders on every keystroke).
// Each open editor tab registers a unique symbol token when dirty and unregisters on save/close/unmount.
const unsavedEditors = new Set<symbol>()

export function markEditorUnsaved(token: symbol, unsaved: boolean): void {
  if (unsaved) unsavedEditors.add(token)
  else unsavedEditors.delete(token)
}

export function hasUnsavedEditors(): boolean {
  return unsavedEditors.size > 0
}

const SESSION_STORAGE_KEY = 'session'

function readInitialSession(): string {
  try {
    if (typeof localStorage !== 'undefined') {
      const stored = localStorage.getItem(SESSION_STORAGE_KEY)
      if (stored) return stored
    }
    if (typeof sessionStorage !== 'undefined') {
      const legacy = sessionStorage.getItem(SESSION_STORAGE_KEY)
      if (legacy) {
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(SESSION_STORAGE_KEY, legacy)
          }
          sessionStorage.removeItem(SESSION_STORAGE_KEY)
        } catch {
          // ignore storage errors
        }
        return legacy
      }
    }
    return ''
  } catch {
    return ''
  }
}

function persistSession(token: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SESSION_STORAGE_KEY, token)
    }
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(SESSION_STORAGE_KEY)
    }
  } catch {
    // ignore storage errors
  }
}

function clearStoredSession(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(SESSION_STORAGE_KEY)
    }
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(SESSION_STORAGE_KEY)
    }
  } catch {
    // ignore storage errors
  }
}

interface ServerStoreState {
  session: string
  authInitialized: boolean | null
  instances: Instance[]
  platform: string
  canNativePick: boolean
  inContainer: boolean
  refreshing: boolean
  error: string
  clear: () => void
  request: (path: string, body?: object) => Promise<Response>
  checkAuthStatus: () => Promise<boolean>
  setupPassword: (password: string) => Promise<void>
  login: (password: string) => Promise<void>
  logout: () => Promise<void>
  refresh: () => Promise<void>
  patchInstanceJob: (name: string, job: string | null) => void
}

export const useServerStore = create<ServerStoreState>((set, get) => ({
  session: readInitialSession(),
  authInitialized: null,
  instances: [],
  platform: '',
  canNativePick: false,
  inContainer: false,
  refreshing: false,
  error: '',

  clear: () => {
    clearStoredSession()
    unsavedEditors.clear()
    set({
      session: '',
      instances: [],
      error: '',
      platform: '',
      canNativePick: false,
      inContainer: false,
      refreshing: false
    })
  },

  request: async (path, body) => {
    const id = get().session
    const res = await fetch('/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(id ? { Authorization: `Bearer ${id}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(65000)
    })
    if (!res.ok) {
      if (res.status === 401 && id === get().session) {
        get().clear()
      }
      throw new Error((await res.text()) || `请求失败：${res.status}`)
    }
    return res
  },

  checkAuthStatus: async () => {
    try {
      const data = await (await get().request('auth/status')).json()
      const initialized = Boolean(data.initialized)
      set({ authInitialized: initialized })
      return initialized
    } catch {
      set({ authInitialized: true })
      return true
    }
  },

  setupPassword: async (password) => {
    const data = await (await get().request('auth/setup', { password })).json()
    persistSession(data.session)
    set({ session: data.session, authInitialized: true, error: '' })
  },

  login: async (password) => {
    const data = await (await get().request('login', { password })).json()
    persistSession(data.session)
    set({ session: data.session, authInitialized: true, error: '' })
  },

  logout: async () => {
    const pending = get().request('logout', {})
    get().clear()
    await pending.catch(() => {})
  },

  refresh: async () => {
    const state = get()
    if (!state.session || state.refreshing) return
    const id = state.session
    set({ refreshing: true })
    try {
      const data = await (await get().request('instances')).json()
      if (get().session !== id) return
      set({
        instances: Array.isArray(data.instances) ? data.instances : [],
        platform: typeof data.platform === 'string' ? data.platform : '',
        canNativePick: Boolean(data.canNativePick),
        inContainer: Boolean(data.inContainer),
        error: typeof data.dockerError === 'string' ? data.dockerError : ''
      })
    } catch (e) {
      if (get().session === id) {
        set({ error: (e as Error).message })
      }
    } finally {
      if (get().session === id) {
        set({ refreshing: false })
      } else {
        set({ refreshing: false })
      }
    }
  },

  patchInstanceJob: (name, job) => {
    set((state) => ({
      instances: state.instances.map((item) => (item.name === name ? { ...item, job } : item))
    }))
  }
}))

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (
      typeof localStorage !== 'undefined' &&
      event.storageArea === localStorage &&
      (event.key === SESSION_STORAGE_KEY || event.key === null)
    ) {
      const next = event.newValue || ''
      if (next === useServerStore.getState().session) return
      if (!next) {
        useServerStore.getState().clear()
      } else {
        useServerStore.setState({ session: next, authInitialized: true, error: '' })
      }
    }
  })
}
