export type Role = 'user' | 'assistant'
export type ProviderId = 'claude' | 'codex' | 'antigravity' | 'opencode'
export type ProviderTransport = 'cli' | 'serve' | 'app-server'
export type ExecMode =
  | 'default'
  | 'plan'
  | 'build'
  | 'accept-edits'
  | 'auto'
  | 'read-only'
  | 'workspace-write'
  | 'full-access'
export type CatalogItemSource = 'builtin' | 'user' | 'project' | 'plugin' | 'live'
export type CommandExecution = 'native' | 'web' | 'terminal'
export type McpServerStatus = 'connected' | 'enabled' | 'disabled' | 'error' | 'unknown'
export type ExtensionKind = 'plugin' | 'mcp'
export type ExtensionActionName = 'enable' | 'disable' | 'install' | 'uninstall'
export type ToolStatus = 'pending' | 'running' | 'success' | 'failed' | 'denied'
export type HistoryToolStatus = 'success' | 'failed' | 'denied'

export const PROVIDER_IDS: readonly ProviderId[] = ['claude', 'codex', 'antigravity', 'opencode']
export const PROVIDER_TRANSPORTS: readonly ProviderTransport[] = ['cli', 'serve', 'app-server']
export const EXEC_MODES: readonly ExecMode[] = [
  'default',
  'plan',
  'build',
  'accept-edits',
  'auto',
  'read-only',
  'workspace-write',
  'full-access'
]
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
  effort?: boolean
  modes?: boolean
  agents?: boolean
  plugins?: boolean
  mcp?: boolean
  commands?: boolean
  skills?: boolean
}

export interface ProviderInfo {
  id: ProviderId
  label: string
  available: boolean
  version?: string
  transport?: ProviderTransport
  capabilities: ProviderCapabilities
}

export interface CatalogModel {
  id: string
  label: string
  group?: string
  efforts?: string[]
  supports_thinking?: boolean
}

export interface CatalogMode {
  id: ExecMode
  label: string
  description?: string
}

export interface CatalogAgent {
  id: string
  label: string
  description?: string
}

export interface CatalogCommand {
  name: string
  description?: string
  source: CatalogItemSource
  execution: CommandExecution
  args_hint?: string
  terminal_cmd?: string
}

export interface CatalogSkill {
  name: string
  description?: string
  source: CatalogItemSource
  trigger?: string
}

export interface CatalogPlugin {
  id: string
  name: string
  enabled: boolean
  version?: string
  description?: string
  source?: string
  manageable?: boolean
}

export interface CatalogMcpServer {
  name: string
  status: McpServerStatus
  transport?: string
  target?: string
  manageable?: boolean
}

export interface ProviderCatalog {
  provider: ProviderId
  default_model?: string
  transport?: ProviderTransport
  updated_at?: number
  models: CatalogModel[]
  efforts: string[]
  modes: CatalogMode[]
  agents: CatalogAgent[]
  commands: CatalogCommand[]
  skills: CatalogSkill[]
  plugins: CatalogPlugin[]
  mcp_servers: CatalogMcpServer[]
}

export interface ExtensionActionResult {
  provider: ProviderId
  kind: ExtensionKind
  action: ExtensionActionName
  target: string
  ok: boolean
  message: string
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
  | {
      type: 'ready'
      busy: boolean
      provider?: ProviderId
      model?: string
      effort?: string
      mode?: ExecMode
      agent?: string
      native_extensions?: boolean
    }
  | { type: 'providers'; items: ProviderInfo[] }
  | ({ type: 'catalog' } & ProviderCatalog)
  | ({ type: 'extension_result' } & ExtensionActionResult)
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
const TRANSPORT_SET: ReadonlySet<string> = new Set(PROVIDER_TRANSPORTS)
const EXEC_MODE_SET: ReadonlySet<string> = new Set(EXEC_MODES)
const ITEM_SOURCE_SET: ReadonlySet<string> = new Set(['builtin', 'user', 'project', 'plugin', 'live'])
const CMD_EXEC_SET: ReadonlySet<string> = new Set(['native', 'web', 'terminal'])
const MCP_STATUS_SET: ReadonlySet<string> = new Set(['connected', 'enabled', 'disabled', 'error', 'unknown'])
const EXT_KIND_SET: ReadonlySet<string> = new Set(['plugin', 'mcp'])
const EXT_ACTION_SET: ReadonlySet<string> = new Set(['enable', 'disable', 'install', 'uninstall'])
const TOOL_NAME_RE = /^[A-Za-z0-9_.:/-]{1,64}$/
const MODEL_ID_RE = /^[A-Za-z0-9_.:/@#-]{1,128}$/
const EFFORT_RE = /^[A-Za-z0-9_-]{1,32}$/
const AGENT_ID_RE = /^(?!-)[A-Za-z0-9_.:/-]{1,64}$/
const EXT_TARGET_RE = /^(?!-)[A-Za-z0-9_.:/@-]{1,128}$/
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

export function isProviderTransport(value: unknown): value is ProviderTransport {
  return typeof value === 'string' && TRANSPORT_SET.has(value)
}

export function isModelId(value: unknown): value is string {
  return typeof value === 'string' && MODEL_ID_RE.test(value)
}

export function isEffort(value: unknown): value is string {
  return typeof value === 'string' && EFFORT_RE.test(value)
}

export function isExecMode(value: unknown): value is ExecMode {
  return typeof value === 'string' && EXEC_MODE_SET.has(value)
}

export function isAgentId(value: unknown): value is string {
  return typeof value === 'string' && AGENT_ID_RE.test(value)
}

export function isExtensionTarget(value: unknown): value is string {
  return typeof value === 'string' && EXT_TARGET_RE.test(value)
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

function isBoundedStr(value: unknown, max: number, allowEmpty = false): value is string {
  return typeof value === 'string' && (allowEmpty || value.length > 0) && value.length <= max
}

function parseProviders(value: unknown): ProviderInfo[] | null {
  if (!Array.isArray(value) || value.length > PROVIDER_IDS.length) return null
  const items: ProviderInfo[] = []
  const seen = new Set<string>()
  const optCapKeys = ['effort', 'modes', 'agents', 'plugins', 'mcp', 'commands', 'skills'] as const
  for (const item of value) {
    const record = asRecord(item)
    if (!record || !hasOnlyKeys(record, ['id', 'label', 'available', 'version', 'transport', 'capabilities'])) return null
    if (!isProviderId(record.id) || seen.has(record.id)) return null
    if (!isBoundedStr(record.label, 64)) return null
    if (typeof record.available !== 'boolean') return null
    if (record.version !== undefined && !isBoundedStr(record.version, 128, true)) return null
    if (record.transport !== undefined && !isProviderTransport(record.transport)) return null
    const caps = asRecord(record.capabilities)
    if (
      !caps ||
      !hasOnlyKeys(caps, ['tools', 'approval', 'thinking', 'resume', ...optCapKeys]) ||
      typeof caps.tools !== 'boolean' ||
      typeof caps.approval !== 'boolean' ||
      typeof caps.thinking !== 'boolean' ||
      typeof caps.resume !== 'boolean'
    ) {
      return null
    }
    const parsedCaps: ProviderCapabilities = {
      tools: caps.tools,
      approval: caps.approval,
      thinking: caps.thinking,
      resume: caps.resume
    }
    for (const k of optCapKeys) {
      if (caps[k] !== undefined) {
        if (typeof caps[k] !== 'boolean') return null
        parsedCaps[k] = caps[k] as boolean
      }
    }
    seen.add(record.id)
    items.push({
      id: record.id,
      label: record.label,
      available: record.available,
      ...(record.version !== undefined ? { version: record.version } : {}),
      ...(record.transport !== undefined ? { transport: record.transport } : {}),
      capabilities: parsedCaps
    })
  }
  return items
}

function parseCatalog(frame: Record<string, unknown>): ProviderCatalog | null {
  if (
    !hasOnlyKeys(frame, [
      'type',
      'provider',
      'default_model',
      'transport',
      'updated_at',
      'models',
      'efforts',
      'modes',
      'agents',
      'commands',
      'skills',
      'plugins',
      'mcp_servers'
    ])
  ) {
    return null
  }
  if (!isProviderId(frame.provider)) return null
  if (frame.default_model !== undefined && !isModelId(frame.default_model)) return null
  if (frame.transport !== undefined && !isProviderTransport(frame.transport)) return null
  if (frame.updated_at !== undefined && (typeof frame.updated_at !== 'number' || !Number.isInteger(frame.updated_at) || frame.updated_at < 0)) {
    return null
  }
  if (!Array.isArray(frame.models) || frame.models.length > 120) return null
  if (!Array.isArray(frame.efforts) || frame.efforts.length > 16) return null
  if (!Array.isArray(frame.modes) || frame.modes.length > 16) return null
  if (!Array.isArray(frame.agents) || frame.agents.length > 32) return null
  if (!Array.isArray(frame.commands) || frame.commands.length > 80) return null
  if (!Array.isArray(frame.skills) || frame.skills.length > 80) return null
  if (!Array.isArray(frame.plugins) || frame.plugins.length > 64) return null
  if (!Array.isArray(frame.mcp_servers) || frame.mcp_servers.length > 64) return null

  const models: CatalogModel[] = []
  for (const raw of frame.models) {
    const r = asRecord(raw)
    if (!r || !hasOnlyKeys(r, ['id', 'label', 'group', 'efforts', 'supports_thinking'])) return null
    if (!isModelId(r.id) || !isBoundedStr(r.label, 128)) return null
    if (r.group !== undefined && !isBoundedStr(r.group, 64, true)) return null
    if (r.supports_thinking !== undefined && typeof r.supports_thinking !== 'boolean') return null
    let mEfforts: string[] | undefined
    if (r.efforts !== undefined) {
      if (!Array.isArray(r.efforts) || r.efforts.length > 16 || !r.efforts.every(isEffort)) return null
      mEfforts = r.efforts
    }
    models.push({
      id: r.id,
      label: r.label,
      ...(r.group !== undefined ? { group: r.group } : {}),
      ...(mEfforts !== undefined ? { efforts: mEfforts } : {}),
      ...(r.supports_thinking !== undefined ? { supports_thinking: r.supports_thinking } : {})
    })
  }

  if (!frame.efforts.every(isEffort)) return null

  const modes: CatalogMode[] = []
  for (const raw of frame.modes) {
    const r = asRecord(raw)
    if (!r || !hasOnlyKeys(r, ['id', 'label', 'description'])) return null
    if (!isExecMode(r.id) || !isBoundedStr(r.label, 64)) return null
    if (r.description !== undefined && !isBoundedStr(r.description, 256, true)) return null
    modes.push({
      id: r.id,
      label: r.label,
      ...(r.description !== undefined ? { description: r.description } : {})
    })
  }

  const agents: CatalogAgent[] = []
  for (const raw of frame.agents) {
    const r = asRecord(raw)
    if (!r || !hasOnlyKeys(r, ['id', 'label', 'description'])) return null
    if (!isAgentId(r.id) || !isBoundedStr(r.label, 64)) return null
    if (r.description !== undefined && !isBoundedStr(r.description, 256, true)) return null
    agents.push({
      id: r.id,
      label: r.label,
      ...(r.description !== undefined ? { description: r.description } : {})
    })
  }

  const commands: CatalogCommand[] = []
  for (const raw of frame.commands) {
    const r = asRecord(raw)
    if (!r || !hasOnlyKeys(r, ['name', 'description', 'source', 'execution', 'args_hint', 'terminal_cmd'])) return null
    if (!isBoundedStr(r.name, 64)) return null
    if (typeof r.source !== 'string' || !ITEM_SOURCE_SET.has(r.source)) return null
    if (typeof r.execution !== 'string' || !CMD_EXEC_SET.has(r.execution)) return null
    if (r.description !== undefined && !isBoundedStr(r.description, 256, true)) return null
    if (r.args_hint !== undefined && !isBoundedStr(r.args_hint, 64, true)) return null
    if (r.terminal_cmd !== undefined && !isBoundedStr(r.terminal_cmd, 160, true)) return null
    commands.push({
      name: r.name,
      source: r.source as CatalogItemSource,
      execution: r.execution as CommandExecution,
      ...(r.description !== undefined ? { description: r.description } : {}),
      ...(r.args_hint !== undefined ? { args_hint: r.args_hint } : {}),
      ...(r.terminal_cmd !== undefined ? { terminal_cmd: r.terminal_cmd } : {})
    })
  }

  const skills: CatalogSkill[] = []
  for (const raw of frame.skills) {
    const r = asRecord(raw)
    if (!r || !hasOnlyKeys(r, ['name', 'description', 'source', 'trigger'])) return null
    if (!isBoundedStr(r.name, 64)) return null
    if (typeof r.source !== 'string' || !ITEM_SOURCE_SET.has(r.source)) return null
    if (r.description !== undefined && !isBoundedStr(r.description, 256, true)) return null
    if (r.trigger !== undefined && !isBoundedStr(r.trigger, 80, true)) return null
    skills.push({
      name: r.name,
      source: r.source as CatalogItemSource,
      ...(r.description !== undefined ? { description: r.description } : {}),
      ...(r.trigger !== undefined ? { trigger: r.trigger } : {})
    })
  }

  const plugins: CatalogPlugin[] = []
  for (const raw of frame.plugins) {
    const r = asRecord(raw)
    if (!r || !hasOnlyKeys(r, ['id', 'name', 'enabled', 'version', 'description', 'source', 'manageable'])) return null
    if (!isBoundedStr(r.id, 128) || !isBoundedStr(r.name, 128) || typeof r.enabled !== 'boolean') return null
    if (r.version !== undefined && !isBoundedStr(r.version, 64, true)) return null
    if (r.description !== undefined && !isBoundedStr(r.description, 256, true)) return null
    if (r.source !== undefined && !isBoundedStr(r.source, 64, true)) return null
    if (r.manageable !== undefined && typeof r.manageable !== 'boolean') return null
    plugins.push({
      id: r.id,
      name: r.name,
      enabled: r.enabled,
      ...(r.version !== undefined ? { version: r.version } : {}),
      ...(r.description !== undefined ? { description: r.description } : {}),
      ...(r.source !== undefined ? { source: r.source } : {}),
      ...(r.manageable !== undefined ? { manageable: r.manageable } : {})
    })
  }

  const mcp_servers: CatalogMcpServer[] = []
  for (const raw of frame.mcp_servers) {
    const r = asRecord(raw)
    if (!r || !hasOnlyKeys(r, ['name', 'status', 'transport', 'target', 'manageable'])) return null
    if (!isBoundedStr(r.name, 128)) return null
    if (typeof r.status !== 'string' || !MCP_STATUS_SET.has(r.status)) return null
    if (r.transport !== undefined && !isBoundedStr(r.transport, 32, true)) return null
    if (r.target !== undefined && !isBoundedStr(r.target, 256, true)) return null
    if (r.manageable !== undefined && typeof r.manageable !== 'boolean') return null
    mcp_servers.push({
      name: r.name,
      status: r.status as McpServerStatus,
      ...(r.transport !== undefined ? { transport: r.transport } : {}),
      ...(r.target !== undefined ? { target: r.target } : {}),
      ...(r.manageable !== undefined ? { manageable: r.manageable } : {})
    })
  }

  return {
    provider: frame.provider,
    ...(frame.default_model !== undefined ? { default_model: frame.default_model } : {}),
    ...(frame.transport !== undefined ? { transport: frame.transport } : {}),
    ...(frame.updated_at !== undefined ? { updated_at: frame.updated_at as number } : {}),
    models,
    efforts: frame.efforts as string[],
    modes,
    agents,
    commands,
    skills,
    plugins,
    mcp_servers
  }
}

function parseExtensionResult(frame: Record<string, unknown>): ExtensionActionResult | null {
  if (!hasOnlyKeys(frame, ['type', 'provider', 'kind', 'action', 'target', 'ok', 'message'])) return null
  if (!isProviderId(frame.provider)) return null
  if (typeof frame.kind !== 'string' || !EXT_KIND_SET.has(frame.kind)) return null
  if (typeof frame.action !== 'string' || !EXT_ACTION_SET.has(frame.action)) return null
  if (!isExtensionTarget(frame.target)) return null
  if (typeof frame.ok !== 'boolean') return null
  if (!isBoundedStr(frame.message, 1024, true)) return null
  return {
    provider: frame.provider,
    kind: frame.kind as ExtensionKind,
    action: frame.action as ExtensionActionName,
    target: frame.target,
    ok: frame.ok,
    message: frame.message
  }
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
      if (
        !hasOnlyKeys(frame, [
          'type',
          'busy',
          'provider',
          'model',
          'effort',
          'mode',
          'agent',
          'native_extensions'
        ]) ||
        typeof frame.busy !== 'boolean'
      ) {
        return null
      }
      if (frame.provider !== undefined && !isProviderId(frame.provider)) return null
      if (frame.model !== undefined && !isModelId(frame.model)) return null
      if (frame.effort !== undefined && !isEffort(frame.effort)) return null
      if (frame.mode !== undefined && !isExecMode(frame.mode)) return null
      if (frame.agent !== undefined && !isAgentId(frame.agent)) return null
      if (frame.native_extensions !== undefined && typeof frame.native_extensions !== 'boolean') return null
      return {
        type: 'ready',
        busy: frame.busy,
        ...(frame.provider !== undefined ? { provider: frame.provider } : {}),
        ...(frame.model !== undefined ? { model: frame.model } : {}),
        ...(frame.effort !== undefined ? { effort: frame.effort } : {}),
        ...(frame.mode !== undefined ? { mode: frame.mode } : {}),
        ...(frame.agent !== undefined ? { agent: frame.agent } : {}),
        ...(frame.native_extensions !== undefined ? { native_extensions: frame.native_extensions } : {})
      }
    }
    case 'providers': {
      if (!hasOnlyKeys(frame, ['type', 'items'])) return null
      const items = parseProviders(frame.items)
      return items ? { type: 'providers', items } : null
    }
    case 'catalog': {
      const catalog = parseCatalog(frame)
      return catalog ? { type: 'catalog', ...catalog } : null
    }
    case 'extension_result': {
      const res = parseExtensionResult(frame)
      return res ? { type: 'extension_result', ...res } : null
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

export interface SendPayloadOptions {
  effort?: string
  mode?: ExecMode
  agent?: string
  nativeExtensions?: boolean
}

export interface SendPayload {
  type: 'send'
  text: string
  tools?: true
  auto_read?: true
  provider?: ProviderId
  model?: string
  effort?: string
  mode?: ExecMode
  agent?: string
  native_extensions?: boolean
}

export function sendPayload(
  text: string,
  tools: boolean,
  autoRead = false,
  provider?: ProviderId,
  model?: string,
  options?: SendPayloadOptions
): SendPayload {
  const out: SendPayload = {
    type: 'send',
    text
  }
  if (tools) {
    out.tools = true
    if (autoRead) out.auto_read = true
  }
  if (provider && isProviderId(provider)) out.provider = provider
  if (model && isModelId(model)) out.model = model
  if (options?.effort && isEffort(options.effort)) out.effort = options.effort
  if (options?.mode && isExecMode(options.mode)) out.mode = options.mode
  if (options?.agent && isAgentId(options.agent)) out.agent = options.agent
  if (typeof options?.nativeExtensions === 'boolean') {
    out.native_extensions = options.nativeExtensions
  }
  return out
}

export function catalogPayload(
  provider?: ProviderId,
  refresh = false
): { type: 'catalog'; provider?: ProviderId; refresh?: true } {
  const out: { type: 'catalog'; provider?: ProviderId; refresh?: true } = { type: 'catalog' }
  if (provider && isProviderId(provider)) out.provider = provider
  if (refresh) out.refresh = true
  return out
}

export function extensionActionPayload(
  provider: ProviderId,
  kind: ExtensionKind,
  action: ExtensionActionName,
  target: string
): {
  type: 'extension_action'
  provider: ProviderId
  kind: ExtensionKind
  action: ExtensionActionName
  target: string
} {
  return { type: 'extension_action', provider, kind, action, target }
}

export function decisionPayload(id: string, allow: boolean): { type: 'decision'; id: string; allow: boolean } {
  return { type: 'decision', id, allow }
}
