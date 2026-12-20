export type Role = 'user' | 'assistant'
export type ToolStatus = 'pending' | 'running' | 'success' | 'failed' | 'denied'
export type HistoryToolStatus = 'success' | 'failed' | 'denied'

export interface ToolSnapshot {
  id: string
  name: string
  status: ToolStatus
  input: string
  output: string
}

export interface HistoryTool {
  name: string
  status: HistoryToolStatus
}

export interface SessionItem {
  id: string
  title: string
}

export type MenuCommand =
  | { type: 'sessions' }
  | { type: 'create'; title: string }
  | { type: 'select'; id: string }
  | { type: 'rename'; id: string; title: string }
  | { type: 'delete'; id: string }
  | { type: 'reset' }

export interface ToolDecision {
  id: string
  allow: boolean
}

export type ErrorReason = 'unauthorized' | 'unavailable' | 'bad_request'

export type ServerEvent =
  | { type: 'history'; role: Role; text: string; tools?: HistoryTool[] }
  | { type: 'ready'; busy: boolean }
  | { type: 'user'; text: string }
  | { type: 'delta'; text: string }
  | { type: 'done' }
  | { type: 'error'; message: string; reason?: ErrorReason }
  | { type: 'reset' }
  | { type: 'busy' }
  | { type: 'sessions'; active: string; items: SessionItem[] }
  | { type: 'selected'; id: string }
  | { type: 'management_error'; message: string }
  | { type: 'tool'; tool: ToolSnapshot }

const TOOL_STATUSES: ReadonlySet<string> = new Set(['pending', 'running', 'success', 'failed', 'denied'])
const HISTORY_TOOL_STATUSES: ReadonlySet<string> = new Set(['success', 'failed', 'denied'])
const HISTORY_TOOL_NAMES: ReadonlySet<string> = new Set(['Read', 'Glob', 'Grep', 'Write', 'Edit', 'Bash'])
const ERROR_REASONS: ReadonlySet<string> = new Set(['unauthorized', 'unavailable', 'bad_request'])
const TOOL_ID_RE = /^[0-9a-f]{32}$/
const SESSION_ID_RE = /^(?:main|[0-9a-f]{32})$/
const MAX_HISTORY_TOOLS = 32
const MAX_SESSIONS = 24

export function isToolId(value: unknown): value is string {
  return typeof value === 'string' && TOOL_ID_RE.test(value)
}

export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID_RE.test(value)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function hasOnlyKeys(record: Record<string, unknown>, keys: readonly string[]) {
  return Object.keys(record).every((key) => keys.includes(key))
}

function parseHistoryTools(value: unknown): HistoryTool[] | undefined {
  if (!Array.isArray(value)) return undefined
  const tools: HistoryTool[] = []
  for (const item of value) {
    if (tools.length >= MAX_HISTORY_TOOLS) break
    const record = asRecord(item)
    if (!record || !hasOnlyKeys(record, ['name', 'status'])) continue
    if (typeof record.name !== 'string' || !HISTORY_TOOL_NAMES.has(record.name)) continue
    if (typeof record.status !== 'string' || !HISTORY_TOOL_STATUSES.has(record.status)) continue
    tools.push({ name: record.name, status: record.status as HistoryToolStatus })
  }
  return tools.length ? tools : undefined
}

function normalizeTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const title = value.trim()
  if (!title || /[\p{Cc}]/u.test(title) || Array.from(title).length > 60) return null
  return title
}

function parseSessions(active: unknown, value: unknown): { active: string; items: SessionItem[] } | null {
  if (!isSessionId(active) || !Array.isArray(value) || value.length === 0 || value.length > MAX_SESSIONS) return null
  const items: SessionItem[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const record = asRecord(item)
    if (!record || !hasOnlyKeys(record, ['id', 'title'])) return null
    if (!isSessionId(record.id) || typeof record.title !== 'string' || seen.has(record.id)) return null
    seen.add(record.id)
    items.push({ id: record.id, title: record.title })
  }
  return seen.has(active) ? { active, items } : null
}

function parseTool(value: unknown): ToolSnapshot | null {
  const record = asRecord(value)
  if (!record || !hasOnlyKeys(record, ['type', 'id', 'name', 'status', 'input', 'output'])) return null
  if (!isToolId(record.id) || typeof record.name !== 'string' || !record.name) return null
  if (typeof record.status !== 'string' || !TOOL_STATUSES.has(record.status)) return null
  if (typeof record.input !== 'string' || typeof record.output !== 'string') return null
  return { id: record.id, name: record.name, status: record.status as ToolStatus, input: record.input, output: record.output }
}

export function parseServerEvent(raw: unknown): ServerEvent | null {
  let data: unknown = raw
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw)
    } catch {
      return null
    }
  }
  const frame = asRecord(data)
  if (!frame || typeof frame.type !== 'string') return null

  switch (frame.type) {
    case 'history': {
      if (!hasOnlyKeys(frame, ['type', 'role', 'text', 'tools'])) return null
      if ((frame.role !== 'user' && frame.role !== 'assistant') || typeof frame.text !== 'string') return null
      if (frame.tools !== undefined && !Array.isArray(frame.tools)) return null
      const tools = parseHistoryTools(frame.tools)
      return tools
        ? { type: 'history', role: frame.role, text: frame.text, tools }
        : { type: 'history', role: frame.role, text: frame.text }
    }
    case 'ready':
      if (!hasOnlyKeys(frame, ['type', 'busy']) || typeof frame.busy !== 'boolean') return null
      return { type: 'ready', busy: frame.busy }
    case 'user':
      if (!hasOnlyKeys(frame, ['type', 'text']) || typeof frame.text !== 'string') return null
      return { type: 'user', text: frame.text }
    case 'delta':
      if (!hasOnlyKeys(frame, ['type', 'text']) || typeof frame.text !== 'string') return null
      return { type: 'delta', text: frame.text }
    case 'done':
      return hasOnlyKeys(frame, ['type']) ? { type: 'done' } : null
    case 'reset':
      return hasOnlyKeys(frame, ['type']) ? { type: 'reset' } : null
    case 'busy':
      return hasOnlyKeys(frame, ['type']) ? { type: 'busy' } : null
    case 'error': {
      if (!hasOnlyKeys(frame, ['type', 'message', 'reason']) || typeof frame.message !== 'string') return null
      if (frame.reason !== undefined && (typeof frame.reason !== 'string' || !ERROR_REASONS.has(frame.reason))) return null
      const message = frame.message.trim() || '请求失败，请稍后重试。'
      return frame.reason
        ? { type: 'error', message, reason: frame.reason as ErrorReason }
        : { type: 'error', message }
    }
    case 'sessions': {
      if (!hasOnlyKeys(frame, ['type', 'active', 'items'])) return null
      const sessions = parseSessions(frame.active, frame.items)
      return sessions ? { type: 'sessions', active: sessions.active, items: sessions.items } : null
    }
    case 'selected':
      if (!hasOnlyKeys(frame, ['type', 'id']) || !isSessionId(frame.id)) return null
      return { type: 'selected', id: frame.id }
    case 'management_error': {
      if (!hasOnlyKeys(frame, ['type', 'message']) || typeof frame.message !== 'string') return null
      const message = frame.message.trim() || '会话管理失败，请稍后重试。'
      return { type: 'management_error', message }
    }
    case 'tool': {
      const tool = parseTool(frame)
      return tool ? { type: 'tool', tool } : null
    }
    default:
      return null
  }
}

export function parseMenuCommand(raw: unknown): MenuCommand | null {
  const command = asRecord(raw)
  if (!command || typeof command.type !== 'string') return null
  switch (command.type) {
    case 'sessions':
      return hasOnlyKeys(command, ['type']) ? { type: 'sessions' } : null
    case 'reset':
      return hasOnlyKeys(command, ['type']) ? { type: 'reset' } : null
    case 'create': {
      if (!hasOnlyKeys(command, ['type', 'title'])) return null
      const title = normalizeTitle(command.title)
      return title ? { type: 'create', title } : null
    }
    case 'select':
      return hasOnlyKeys(command, ['type', 'id']) && isSessionId(command.id) ? { type: 'select', id: command.id } : null
    case 'rename': {
      if (!hasOnlyKeys(command, ['type', 'id', 'title'])) return null
      const title = normalizeTitle(command.title)
      return isSessionId(command.id) && title ? { type: 'rename', id: command.id, title } : null
    }
    case 'delete':
      return hasOnlyKeys(command, ['type', 'id']) && isToolId(command.id) ? { type: 'delete', id: command.id } : null
    default:
      return null
  }
}

export function parseToolDecision(raw: unknown): ToolDecision | null {
  const decision = asRecord(raw)
  if (!decision || !hasOnlyKeys(decision, ['id', 'allow'])) return null
  if (!isToolId(decision.id) || typeof decision.allow !== 'boolean') return null
  return { id: decision.id, allow: decision.allow }
}

export function sendPayload(text: string, tools: boolean): { type: 'send'; text: string; tools?: true } {
  return tools ? { type: 'send', text, tools: true } : { type: 'send', text }
}

export function decisionPayload(id: string, allow: boolean): { type: 'decision'; id: string; allow: boolean } {
  return { type: 'decision', id, allow }
}
