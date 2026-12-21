import { useServerStore } from '../store/serverStore'

/**
 * 项目接口返回 { ok: false, code, message } 时抛出的错误。
 * 其他失败（网络、HTTP 状态、响应格式等）以普通 Error 抛出，调用方统一 catch。
 */
export class ProjectError extends Error {
  code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'ProjectError'
    this.code = code
  }
}

const STALE_MESSAGE = '实例或会话已切换，已忽略过期响应'

let activeInstance = ''
let instanceEpoch = 0

function routeInstance(): string | null {
  if (typeof window === 'undefined') return null
  const hash = window.location?.hash ?? ''
  const match = /^#\/workbench\/([^/?#]+)/.exec(hash)
  if (!match) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

function isStale(session: string, token: string, name: string, epoch: number, route: string | null): boolean {
  if (session !== token) return true
  if (epoch !== instanceEpoch) return true
  const current = routeInstance()
  if (current !== null && current !== name) return true
  if (route !== null && current !== route) return true
  return false
}

export async function project<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const server = useServerStore.getState()
  // 每次请求实时读取会话，不缓存 token；请求期间会话或实例变化后丢弃迟到回复。
  const token = server.session
  if (activeInstance !== name) {
    activeInstance = name
    instanceEpoch += 1
  }
  const epoch = instanceEpoch
  const route = routeInstance()

  const res = await server.request('instances/' + encodeURIComponent(name) + '/project', body)
  if (isStale(useServerStore.getState().session, token, name, epoch, route)) {
    throw new Error(STALE_MESSAGE)
  }

  let payload: unknown
  try {
    payload = await res.json()
  } catch {
    throw new Error('项目接口返回了无法解析的响应')
  }
  if (isStale(useServerStore.getState().session, token, name, epoch, route)) {
    throw new Error(STALE_MESSAGE)
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('项目接口返回了无效响应')
  }
  const data = payload as Record<string, unknown>
  if (data.ok === true) return data as T
  if (data.ok === false) {
    const code = typeof data.code === 'string' && data.code ? data.code : 'unknown'
    const message = typeof data.message === 'string' && data.message ? data.message : '项目操作失败'
    throw new ProjectError(code, message)
  }
  throw new Error('项目接口返回了无效响应')
}
