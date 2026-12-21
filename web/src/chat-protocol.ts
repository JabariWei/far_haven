export type Role = 'user' | 'assistant'
export type ProviderId = 'claude' | 'codex' | 'antigravity' | 'opencode'
export type ToolStatus = 'pending' | 'running' | 'success' | 'failed' | 'denied'
export type HistoryToolStatus = 'success' | 'failed' | 'denied'

export const PROVIDER_IDS: readonly ProviderId[] = ['claude', 'codex', 'antigravity', 'opencode']
export const PROVIDER_LABELS: Record<ProviderId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  opencode: 'OpenCode'
}

export interface ProviderCapabilities {
  tools: boolean
  approval: boolean
  thinking: boolean
  resume: boolean
}

export interface ProviderInfo {
  id: ProviderId
  label: string
  available: boolean
  version?: string
  capabilities: ProviderCapabilities
}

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
  input?: string
  output?: string
}

export interface UsageStats {
  duration_ms?: number
  input_tokens?: number
  output_tokens?: number
  cache_read_tokens?: number
  cost_usd?: number
}

export interface SessionItem {
  id: string
  title: string
  provider?: ProviderId
  model?: string
}

export type MenuCommand =
  | { type: 'providers' }
  | { type: 'sessions' }
  | { type: 'create'; title: string; provider?: ProviderId; model?: string }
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
  | { type: 'history'; role: Role; text: string; tools?: HistoryTool[]; thinking?: string; usage?: UsageStats }
  | { type: 'ready'; busy: boolean; provider?: ProviderId; model?: string }
  | { type: 'providers'; items: ProviderInfo[] }
  | { type: 'user'; text: string }
  | { type: 'delta'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'done'; usage?: UsageStats }
  | { type: 'error'; message: string; reason?: ErrorReason }
  | { type: 'reset' }
  | { type: 'busy' }
  | { type: 'sessions'; active: string; items: SessionItem[] }
  | { type: 'selected'; id: string }
  | { type: 'management_error'; message: string }
  | { type: 'tool'; tool: ToolSnapshot }

const TOOL_STATUSES: ReadonlySet<string> = new Set(['pending', 'running', 'success', 'failed', 'denied'])
const HISTORY_TOOL_STATUSES: ReadonlySet<string> = new Set(['success', 'failed', 'denied'])
const PROVIDER_SET: ReadonlySet<string> = new Set(PROVIDER_IDS)
const TOOL_NAME_RE = /^[A-Za-z0-9_.:/-]{1,64}$/
const MODEL_ID_RE = /^[A-Za-z0-9_.:/@-]{1,128}$/
const ERROR_REASONS: ReadonlySet<string> = new Set(['unauthorized', 'unavailable', 'bad_request'])
const TOOL_ID_RE = /^[0-9a-f]{32}$/
const SESSION_ID_RE = /^(?:main|[0-9a-f]{32})$/
const MAX_HISTORY_TOOLS = 32
const MAX_HISTORY_THINKING_BYTES = 32 * 1024
const MAX_HISTORY_TOOL_INPUT_BYTES = 4 * 1024
const MAX_HISTORY_TOOL_OUTPUT_BYTES = 4 * 1024
const MAX_SESSIONS = 24
const usageEncoder = new TextEncoder()

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === 'string' && PROVIDER_SET.has(value)
}

export function isModelId(value: unknown): value is string {
  return typeof value === 'string' && MODEL_ID_RE.test(value)
}

export function isToolName(value: unknown): value is string {
  return typeof value === 'string' && TOOL_NAME_RE.test(value)
}

function parseUsage(value: unknown): UsageStats | null {
  const record = asRecord(value)
  if (!record) return null
  const keys = Object.keys(record)
  if (keys.length === 0) return null
  const out: UsageStats = {}
  for (const key of keys) {
    const v = record[key]
    if (key === 'duration_ms' || key === 'input_tokens' || key === 'output_tokens' || key === 'cache_read_tokens') {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) return null
      out[key] = v
    } else if (key === 'cost_usd') {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null
      out.cost_usd = v
    } else {
      return null
    }
  }
  return out
}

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
    if (!record || !hasOnlyKeys(record, ['name', 'status', 'input', 'output'])) continue
    if (!isToolName(record.name)) continue
    if (typeof record.status !== 'string' || !HISTORY_TOOL_STATUSES.has(record.status)) continue
    if (
      record.input !== undefined &&
      (typeof record.input !== 'string' || usageEncoder.encode(record.input).byteLength > MAX_HISTORY_TOOL_INPUT_BYTES)
    ) {
      continue
    }
    if (
      record.output !== undefined &&
      (typeof record.output !== 'string' || usageEncoder.encode(record.output).byteLength > MAX_HISTORY_TOOL_OUTPUT_BYTES)
    ) {
      continue
    }
    const entry: HistoryTool = { name: record.name, status: record.status as HistoryToolStatus }
    if (typeof record.input === 'string') entry.input = record.input
    if (typeof record.output === 'string') entry.output = record.output
    tools.push(entry)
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
    if (!record || !hasOnlyKeys(record, ['id', 'title', 'provider', 'model'])) return null
    if (!isSessionId(record.id) || typeof record.title !== 'string' || seen.has(record.id)) return null
    if (record.provider !== undefined && !isProviderId(record.provider)) return null
    if (record.model !== undefined && !isModelId(record.model)) return null
    seen.add(record.id)
    const entry: SessionItem = { id: record.id, title: record.title }
    if (record.provider !== undefined) entry.provider = record.provider
    if (record.model !== undefined) entry.model = record.model
    items.push(entry)
  }
  return seen.has(active) ? { active, items } : null
}

function parseProviders(value: unknown): ProviderInfo[] | null {
  if (!Array.isArray(value) || value.length > PROVIDER_IDS.length) return null
  const items: ProviderInfo[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const record = asRecord(item)
    if (!record || !hasOnlyKeys(record, ['id', 'label', 'available', 'version', 'capabilities'])) return null
    if (!isProviderId(record.id) || seen.has(record.id)) return null
    if (typeof record.label !== 'string' || !record.label || record.label.length > 64) return null
    if (typeof record.available !== 'boolean') return null
    if (record.version !== undefined && (typeof record.version !== 'string' || record.version.length > 128)) return null
    const caps = asRecord(record.capabilities)
    if (
      !caps ||
      !hasOnlyKeys(caps, ['tools', 'approval', 'thinking', 'resume']) ||
      typeof caps.tools !== 'boolean' ||
      typeof caps.approval !== 'boolean' ||
      typeof caps.thinking !== 'boolean' ||
      typeof caps.resume !== 'boolean'
    ) {
      return null
    }
    seen.add(record.id)
    items.push({
      id: record.id,
      label: record.label,
      available: record.available,
      ...(record.version !== undefined ? { version: record.version } : {}),
      capabilities: {
        tools: caps.tools,
        approval: caps.approval,
        thinking: caps.thinking,
        resume: caps.resume
      }
    })
  }
  return items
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
      if ((frame.role !== 'user' && frame.role !== 'assistant') || typeof frame.text !== 'string') return null
      if (frame.role === 'user') {
        if (!hasOnlyKeys(frame, ['type', 'role', 'text'])) return null
        return { type: 'history', role: 'user', text: frame.text }
      }
      if (!hasOnlyKeys(frame, ['type', 'role', 'text', 'tools', 'thinking', 'usage'])) return null
      if (frame.tools !== undefined && !Array.isArray(frame.tools)) return null
      let thinking: string | undefined
      if (frame.thinking !== undefined) {
        if (typeof frame.thinking !== 'string' || usageEncoder.encode(frame.thinking).byteLength > MAX_HISTORY_THINKING_BYTES) {
          return null
        }
        thinking = frame.thinking
      }
      let usage: UsageStats | undefined
      if (frame.usage !== undefined) {
        const parsedUsage = parseUsage(frame.usage)
        if (!parsedUsage) return null
        usage = parsedUsage
      }
      const tools = parseHistoryTools(frame.tools)
      return {
        type: 'history',
        role: 'assistant',
        text: frame.text,
        ...(tools ? { tools } : {}),
        ...(thinking !== undefined ? { thinking } : {}),
        ...(usage ? { usage } : {})
      }
    }
    case 'ready': {
      if (!hasOnlyKeys(frame, ['type', 'busy', 'provider', 'model']) || typeof frame.busy !== 'boolean') return null
      if (frame.provider !== undefined && !isProviderId(frame.provider)) return null
      if (frame.model !== undefined && !isModelId(frame.model)) return null
      return {
        type: 'ready',
        busy: frame.busy,
        ...(frame.provider !== undefined ? { provider: frame.provider } : {}),
        ...(frame.model !== undefined ? { model: frame.model } : {})
      }
    }
    case 'providers': {
      if (!hasOnlyKeys(frame, ['type', 'items'])) return null
      const items = parseProviders(frame.items)
      return items ? { type: 'providers', items } : null
    }
    case 'user':
      if (!hasOnlyKeys(frame, ['type', 'text']) || typeof frame.text !== 'string') return null
      return { type: 'user', text: frame.text }
    case 'delta':
      if (!hasOnlyKeys(frame, ['type', 'text']) || typeof frame.text !== 'string') return null
      return { type: 'delta', text: frame.text }
    case 'thinking':
      if (!hasOnlyKeys(frame, ['type', 'text']) || typeof frame.text !== 'string') return null
      return { type: 'thinking', text: frame.text }
    case 'done': {
      if (hasOnlyKeys(frame, ['type'])) return { type: 'done' }
      if (!hasOnlyKeys(frame, ['type', 'usage'])) return null
      const usage = parseUsage(frame.usage)
      return usage ? { type: 'done', usage } : null
    }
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
    case 'providers':
      return hasOnlyKeys(command, ['type']) ? { type: 'providers' } : null
    case 'sessions':
      return hasOnlyKeys(command, ['type']) ? { type: 'sessions' } : null
    case 'reset':
      return hasOnlyKeys(command, ['type']) ? { type: 'reset' } : null
    case 'create': {
      if (!hasOnlyKeys(command, ['type', 'title', 'provider', 'model'])) return null
      const title = normalizeTitle(command.title)
      if (!title) return null
      if (command.provider !== undefined && !isProviderId(command.provider)) return null
      if (command.model !== undefined && !isModelId(command.model)) return null
      return {
        type: 'create',
        title,
        ...(command.provider !== undefined ? { provider: command.provider } : {}),
        ...(command.model !== undefined ? { model: command.model } : {})
      }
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

export function sendPayload(
  text: string,
  tools: boolean,
  autoRead = false,
  provider?: ProviderId,
  model?: string
): { type: 'send'; text: string; tools?: true; auto_read?: true; provider?: ProviderId; model?: string } {
  const out: { type: 'send'; text: string; tools?: true; auto_read?: true; provider?: ProviderId; model?: string } = {
    type: 'send',
    text
  }
  if (tools) {
    out.tools = true
    if (autoRead) out.auto_read = true
  }
  if (provider && isProviderId(provider)) out.provider = provider
  if (model && isModelId(model)) out.model = model
  return out
}

export function decisionPayload(id: string, allow: boolean): { type: 'decision'; id: string; allow: boolean } {
  return { type: 'decision', id, allow }
}
