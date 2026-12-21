/**
 * Pure telemetry helpers derived from chat turns, matching OpenChamber's
 * ContextUsageDisplay and WorkStatusPanel metrics.
 */
import type { ProviderId, UsageStats } from '../chat-protocol.ts'
import { extractToolFilePath, classifyToolPhase, type ChatTurn } from './activity-groups.ts'

export type UsageTone = 'safe' | 'warn' | 'critical'

export interface LatestTurnTelemetry {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheHitPercent: number | null
  durationMs: number | null
  tokensPerSec: number | null
}

export interface TelemetryComposition {
  userPct: number
  assistantPct: number
  toolsPct: number
  reasoningPct: number
}

export interface TelemetryTurnRow {
  turnId: string
  summary: string
  inputTokens: number
  outputTokens: number
  durationMs: number | null
  hasReasoning: boolean
  toolCount: number
}

export interface TelemetryToolRow {
  id: string
  turnId: string
  name: string
  status: 'pending' | 'running' | 'success' | 'failed' | 'denied'
  target: string
  filePath: string | null
}

export interface SessionTelemetry {
  turnCount: number
  userTurns: number
  assistantTurns: number
  totalMessages: number
  contextLimit: number
  latestContextTokens: number
  hasMeasuredContext: boolean
  contextPercent: number
  contextTone: UsageTone
  totalInputTokens: number
  totalOutputTokens: number
  totalCacheReadTokens: number
  cacheHitPercent: number | null
  recordedCostUsd: number
  estimatedCostUsd: number
  displayCostUsd: number
  costIsEstimated: boolean
  hasCostData: boolean
  lastDurationMs: number | null
  lastTokensPerSec: number | null
  totalDurationMs: number
  toolsTotal: number
  toolsRunning: number
  toolsExplore: number
  toolsEdit: number
  toolsRun: number
  toolsFailed: number
  toolsDenied: number
  touchedFiles: string[]
  latestTurn: LatestTurnTelemetry | null
  composition: TelemetryComposition
  turnRows: TelemetryTurnRow[]
  toolRows: TelemetryToolRow[]
}

const DEFAULT_CONTEXT_LIMITS: Record<ProviderId, number> = {
  claude: 200_000,
  codex: 200_000,
  antigravity: 1_000_000,
  opencode: 200_000
}

/** Public approximate per-1M-token USD pricing used ONLY when a CLI reports missing/zero cost. */
const FALLBACK_PRICING: Record<ProviderId, { input: number; output: number; cacheRead: number }> = {
  claude: { input: 3.0, output: 15.0, cacheRead: 0.3 },
  codex: { input: 1.5, output: 6.0, cacheRead: 0.375 },
  antigravity: { input: 1.25, output: 5.0, cacheRead: 0.3125 },
  opencode: { input: 3.0, output: 15.0, cacheRead: 0.3 }
}

export function resolveContextLimit(provider: ProviderId, model?: string): number {
  const m = (model || '').toLowerCase()
  if (m.includes('1m')) return 1_000_000
  if (m.includes('gemini')) return 1_000_000
  if (m.includes('gpt-5') || m.includes('codex')) return 400_000
  return DEFAULT_CONTEXT_LIMITS[provider] ?? 200_000
}

export function resolveUsageTone(percent: number): UsageTone {
  if (percent >= 90) return 'critical'
  if (percent >= 75) return 'warn'
  return 'safe'
}

export function formatTokensCompact(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0'
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`
  return String(Math.round(tokens))
}

export function formatUsd(cost: number, estimated = false): string {
  if (!Number.isFinite(cost) || cost <= 0) return '$0.00'
  const prefix = estimated ? '≈$' : '$'
  if (cost < 0.001) return `${prefix}${cost.toFixed(4)}`
  if (cost < 0.1) return `${prefix}${cost.toFixed(3)}`
  return `${prefix}${cost.toFixed(2)}`
}

export function formatDurationCompact(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s'
  if (ms < 1000) return `${Math.round(ms)}ms`
  const secs = ms / 1000
  if (secs < 60) return `${secs.toFixed(1)}s`
  const mins = Math.floor(secs / 60)
  const rem = Math.round(secs % 60)
  return `${mins}m${rem > 0 ? `${rem}s` : ''}`
}

export function estimateTurnCostUsd(usage: UsageStats, provider: ProviderId, model?: string): number {
  const m = (model || '').toLowerCase()
  let rate = FALLBACK_PRICING[provider] ?? FALLBACK_PRICING.claude
  if (m.includes('opus')) {
    rate = { input: 15.0, output: 75.0, cacheRead: 1.5 }
  } else if (m.includes('haiku')) {
    rate = { input: 0.8, output: 4.0, cacheRead: 0.08 }
  } else if (m.includes('flash')) {
    rate = { input: 0.15, output: 0.6, cacheRead: 0.0375 }
  } else if (m.includes('mini')) {
    rate = { input: 0.4, output: 1.6, cacheRead: 0.1 }
  }
  const input = Math.max(0, usage.input_tokens ?? 0)
  const output = Math.max(0, usage.output_tokens ?? 0)
  const cacheRead = Math.max(0, usage.cache_read_tokens ?? 0)
  return (input * rate.input + output * rate.output + cacheRead * rate.cacheRead) / 1_000_000
}

const TOOL_TARGET_KEYS = ['command', 'cmd', 'pattern', 'query', 'url', 'path', 'file_path', 'description'] as const
const MAX_TOOL_ROWS = 40

function truncateLine(text: string, maxLen = 72): string {
  const single = text.replace(/\s+/g, ' ').trim()
  if (!single) return ''
  return single.length > maxLen ? `${single.slice(0, maxLen - 1)}…` : single
}

function summarizeToolTarget(rawInput: string, filePath: string | null): string {
  if (filePath && filePath.trim()) return filePath.trim()
  const raw = rawInput.trim()
  if (!raw) return ''
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>
      for (const key of TOOL_TARGET_KEYS) {
        const v = record[key]
        if (typeof v === 'string' && v.trim()) {
          return truncateLine(v)
        }
      }
    }
  } catch {
    // not JSON; fall through to raw line summary
  }
  const firstLine = raw.split('\n').find((line) => line.trim().length > 0) ?? ''
  return truncateLine(firstLine)
}

export function computeSessionTelemetry(
  turns: readonly ChatTurn[],
  provider: ProviderId,
  model?: string
): SessionTelemetry {
  const contextLimit = resolveContextLimit(provider, model)
  let userTurns = 0
  let assistantTurns = 0
  let totalInputTokens = 0
  let totalOutputTokens = 0
  let totalCacheReadTokens = 0
  let recordedCostUsd = 0
  let estimatedCostUsd = 0
  let hasRecordedPositiveCost = false
  let hasAnyTokens = false
  let latestContextTokens = 0
  let lastDurationMs: number | null = null
  let lastTokensPerSec: number | null = null
  let totalDurationMs = 0
  let latestTurn: LatestTurnTelemetry | null = null

  let userChars = 0
  let assistantChars = 0
  let toolChars = 0
  let reasoningChars = 0

  let toolsTotal = 0
  let toolsRunning = 0
  let toolsExplore = 0
  let toolsEdit = 0
  let toolsRun = 0
  let toolsFailed = 0
  let toolsDenied = 0
  const fileSet = new Set<string>()
  const touchedFiles: string[] = []
  const turnRows: TelemetryTurnRow[] = []
  const toolRows: TelemetryToolRow[] = []

  const recordFile = (path: string | null) => {
    if (!path || fileSet.has(path)) return
    fileSet.add(path)
    touchedFiles.push(path)
  }

  for (const turn of turns) {
    if (turn.userText) {
      userTurns += 1
      userChars += turn.userText.length
    }

    let turnHasText = false
    let turnHasReasoning = false
    let turnToolCount = 0
    let turnInput = 0
    let turnOutput = 0
    let turnCache = 0
    let turnDuration: number | null = null
    let turnTps: number | null = null

    const u = turn.usage
    if (u) {
      const inp = Math.max(0, u.input_tokens ?? 0)
      const out = Math.max(0, u.output_tokens ?? 0)
      const cache = Math.max(0, u.cache_read_tokens ?? 0)
      turnInput = inp
      turnOutput = out
      turnCache = cache
      if (inp > 0 || out > 0 || cache > 0) {
        hasAnyTokens = true
        totalInputTokens += inp
        totalOutputTokens += out
        totalCacheReadTokens += cache
        if (inp + cache > 0) {
          latestContextTokens = inp + cache
        }
      }
      if (typeof u.cost_usd === 'number' && Number.isFinite(u.cost_usd) && u.cost_usd > 0) {
        recordedCostUsd += u.cost_usd
        hasRecordedPositiveCost = true
      } else if (inp > 0 || out > 0 || cache > 0) {
        estimatedCostUsd += estimateTurnCostUsd(u, provider, model)
      }
      if (typeof u.duration_ms === 'number' && Number.isFinite(u.duration_ms) && u.duration_ms > 0) {
        totalDurationMs += u.duration_ms
        lastDurationMs = u.duration_ms
        turnDuration = u.duration_ms
        lastTokensPerSec = out > 0 ? out / (u.duration_ms / 1000) : null
        turnTps = lastTokensPerSec
      }
    }

    for (const part of turn.parts) {
      if (part.kind === 'text') {
        if (part.text.length > 0) {
          turnHasText = true
          assistantChars += part.text.length
        }
      } else if (part.kind === 'reasoning') {
        if (part.text.length > 0) {
          turnHasReasoning = true
          reasoningChars += part.text.length
        }
      } else if (part.kind === 'tool') {
        toolsTotal += 1
        turnToolCount += 1
        toolChars += part.tool.input.length + part.tool.output.length
        const phase = classifyToolPhase(part.tool.name)
        if (phase === 'explore') toolsExplore += 1
        else if (phase === 'edit') toolsEdit += 1
        else if (phase === 'run') toolsRun += 1
        if (part.tool.status === 'pending' || part.tool.status === 'running') toolsRunning += 1
        else if (part.tool.status === 'failed') toolsFailed += 1
        else if (part.tool.status === 'denied') toolsDenied += 1
        const filePath = extractToolFilePath(part.tool)
        recordFile(filePath)
        toolRows.push({
          id: part.tool.id,
          turnId: turn.id,
          name: part.tool.name,
          status: part.tool.status,
          target: summarizeToolTarget(part.tool.input, filePath),
          filePath
        })
      } else if (part.kind === 'history-tools') {
        for (let idx = 0; idx < part.tools.length; idx += 1) {
          const item = part.tools[idx]
          toolsTotal += 1
          turnToolCount += 1
          toolChars += (item.input?.length ?? 0) + (item.output?.length ?? 0)
          const phase = classifyToolPhase(item.name)
          if (phase === 'explore') toolsExplore += 1
          else if (phase === 'edit') toolsEdit += 1
          else if (phase === 'run') toolsRun += 1
          if (item.status === 'failed') toolsFailed += 1
          else if (item.status === 'denied') toolsDenied += 1
          const filePath = item.input
            ? extractToolFilePath({
                id: '00000000000000000000000000000000',
                name: item.name,
                status: item.status,
                input: item.input,
                output: item.output ?? ''
              })
            : null
          recordFile(filePath)
          toolRows.push({
            id: `${turn.id}:h:${idx}`,
            turnId: turn.id,
            name: item.name,
            status: item.status,
            target: summarizeToolTarget(item.input ?? '', filePath),
            filePath
          })
        }
      }
    }

    const hasAssistant = turnHasText || turnHasReasoning || turnToolCount > 0
    if (hasAssistant) {
      assistantTurns += 1
      if (turnInput > 0 || turnOutput > 0 || turnCache > 0 || turnDuration !== null) {
        const promptBasis = turnInput + turnCache
        latestTurn = {
          inputTokens: turnInput,
          outputTokens: turnOutput,
          cacheReadTokens: turnCache,
          cacheHitPercent: promptBasis > 0 && turnCache > 0 ? (turnCache / promptBasis) * 100 : null,
          durationMs: turnDuration,
          tokensPerSec: turnTps
        }
      }

      const tags: string[] = []
      if (turnHasReasoning) tags.push('reasoning')
      if (turnToolCount > 0) tags.push(`tools(${turnToolCount})`)
      if (turnHasText) tags.push('text')
      turnRows.push({
        turnId: turn.id,
        summary: tags.join(' + ') || 'assistant',
        inputTokens: turnInput + turnCache,
        outputTokens: turnOutput,
        durationMs: turnDuration,
        hasReasoning: turnHasReasoning,
        toolCount: turnToolCount
      })
    } else if (turn.userText) {
      turnRows.push({
        turnId: turn.id,
        summary: 'user',
        inputTokens: 0,
        outputTokens: 0,
        durationMs: null,
        hasReasoning: false,
        toolCount: 0
      })
    }
  }

  turnRows.reverse()
  toolRows.reverse()
  if (toolRows.length > MAX_TOOL_ROWS) {
    toolRows.length = MAX_TOOL_ROWS
  }

  const totalChars = userChars + assistantChars + toolChars + reasoningChars
  const composition: TelemetryComposition =
    totalChars > 0
      ? {
          userPct: Math.round((userChars / totalChars) * 100),
          assistantPct: Math.round((assistantChars / totalChars) * 100),
          toolsPct: Math.round((toolChars / totalChars) * 100),
          reasoningPct: Math.round((reasoningChars / totalChars) * 100)
        }
      : { userPct: 0, assistantPct: 0, toolsPct: 0, reasoningPct: 0 }

  const hasMeasuredContext = hasAnyTokens && latestContextTokens > 0
  const effectiveContextLimit =
    !model && hasMeasuredContext && latestContextTokens > contextLimit
      ? latestContextTokens <= 400_000
        ? 400_000
        : latestContextTokens <= 1_048_576
          ? 1_048_576
          : contextLimit
      : contextLimit
  const contextPercent = hasMeasuredContext ? (latestContextTokens / effectiveContextLimit) * 100 : 0
  const totalPromptBasis = totalInputTokens + totalCacheReadTokens
  const cacheHitPercent =
    totalPromptBasis > 0 && totalCacheReadTokens > 0
      ? (totalCacheReadTokens / totalPromptBasis) * 100
      : null

  const displayCostUsd = hasRecordedPositiveCost ? recordedCostUsd + estimatedCostUsd : estimatedCostUsd
  const costIsEstimated = !hasRecordedPositiveCost && estimatedCostUsd > 0

  return {
    turnCount: turns.length,
    userTurns,
    assistantTurns,
    totalMessages: userTurns + assistantTurns,
    contextLimit: effectiveContextLimit,
    latestContextTokens,
    hasMeasuredContext,
    contextPercent,
    contextTone: resolveUsageTone(contextPercent),
    totalInputTokens,
    totalOutputTokens,
    totalCacheReadTokens,
    cacheHitPercent,
    recordedCostUsd,
    estimatedCostUsd,
    displayCostUsd,
    costIsEstimated,
    hasCostData: hasRecordedPositiveCost || estimatedCostUsd > 0,
    lastDurationMs,
    lastTokensPerSec,
    totalDurationMs,
    toolsTotal,
    toolsRunning,
    toolsExplore,
    toolsEdit,
    toolsRun,
    toolsFailed,
    toolsDenied,
    touchedFiles,
    latestTurn,
    composition,
    turnRows,
    toolRows
  }
}
