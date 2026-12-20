/**
 * Turn data model and phase-based tool activity grouping, adapted from
 * OpenChamber's activityGroups.ts for FarHaven's Claude Code tool set.
 */
import type { HistoryTool, ToolSnapshot, UsageStats } from '../chat-protocol.ts'
import { parseToolInput } from '../tool-event.ts'
import { normalizeWorkspacePath } from '../project/paths.ts'

export type ActivityPhase = 'explore' | 'edit' | 'run' | 'other'

export interface TurnToolPart {
  kind: 'tool'
  key: string
  tool: ToolSnapshot
  live: boolean
  aborted: boolean
  receivedAt: number
}

export interface TurnTextPart {
  kind: 'text'
  key: string
  text: string
  streaming: boolean
}

/** Stage 2 ready: streaming or persisted model reasoning blocks. */
export interface TurnReasoningPart {
  kind: 'reasoning'
  key: string
  text: string
  streaming: boolean
}

export interface TurnHistoryToolsPart {
  kind: 'history-tools'
  key: string
  tools: HistoryTool[]
}

export type TurnPart = TurnToolPart | TurnTextPart | TurnReasoningPart | TurnHistoryToolsPart

export interface ChatTurn {
  id: string
  userText: string
  parts: TurnPart[]
  live: boolean
  error?: string
  usage?: UsageStats
}

export interface ActivitySegment {
  key: string
  phase: ActivityPhase
  parts: TurnToolPart[]
  grouped: boolean
}

export interface ActivitySummary {
  total: number
  explore: number
  edit: number
  run: number
  other: number
  failed: number
  denied: number
  running: number
  pending: number
  files: string[]
}

const MAX_ABSORBED_LOOKUPS = 5

export const PHASE_LABELS: Record<ActivityPhase, string> = {
  explore: '探索',
  edit: '文件修改',
  run: '命令执行',
  other: '其他操作'
}

export function classifyToolPhase(name: string): ActivityPhase {
  switch (name) {
    case 'Read':
    case 'Glob':
    case 'Grep':
      return 'explore'
    case 'Write':
    case 'Edit':
      return 'edit'
    case 'Bash':
      return 'run'
    default:
      return 'other'
  }
}

export function extractToolFilePath(tool: ToolSnapshot): string | null {
  if (tool.name !== 'Read' && tool.name !== 'Write' && tool.name !== 'Edit') {
    return null
  }
  const parsed = parseToolInput(tool.input)
  if (!parsed.ok) return null
  for (const key of ['file_path', 'path', 'file']) {
    const raw = parsed.data[key]
    if (typeof raw !== 'string' || !raw.trim()) continue
    const normalized = normalizeWorkspacePath(raw)
    if (normalized.ok) return normalized.rel
  }
  return null
}

function mergeNeighbours(
  runs: Array<{ phase: ActivityPhase; items: TurnToolPart[] }>
): Array<{ phase: ActivityPhase; items: TurnToolPart[] }> {
  const merged: Array<{ phase: ActivityPhase; items: TurnToolPart[] }> = []
  for (const run of runs) {
    const prev = merged[merged.length - 1]
    if (prev && prev.phase === run.phase) {
      prev.items.push(...run.items)
    } else {
      merged.push({ phase: run.phase, items: [...run.items] })
    }
  }
  return merged
}

/**
 * Groups consecutive tool calls into semantic phases and absorbs small
 * exploration runs (<= 5 calls) into neighboring edit/run phases so read-edit
 * loops read as clean steps instead of noisy alternating groups.
 */
export function groupTurnActivity(
  toolParts: readonly TurnToolPart[],
  live: boolean
): ActivitySegment[] {
  if (toolParts.length === 0) return []
  const raw: Array<{ phase: ActivityPhase; items: TurnToolPart[] }> = []
  for (const part of toolParts) {
    const phase = classifyToolPhase(part.tool.name)
    const prev = raw[raw.length - 1]
    if (prev && phase === 'other' && prev.phase !== 'other') {
      prev.items.push(part)
    } else if (prev && prev.phase === 'other') {
      prev.phase = phase
      prev.items.push(part)
    } else if (prev && prev.phase === phase) {
      prev.items.push(part)
    } else {
      raw.push({ phase, items: [part] })
    }
  }

  const merged = mergeNeighbours(raw)
  const absorbed: Array<{ phase: ActivityPhase; items: TurnToolPart[] }> = []
  let carried: TurnToolPart[] = []
  const growingIndex = live ? merged.length - 1 : -1

  merged.forEach((run, index) => {
    const prev = absorbed[absorbed.length - 1]
    const next = merged[index + 1]
    const smallExplore = run.phase === 'explore' && run.items.length <= MAX_ABSORBED_LOOKUPS

    if (smallExplore && next?.phase === 'edit') {
      carried = [...carried, ...run.items]
      return
    }
    if (
      smallExplore &&
      index !== growingIndex &&
      (prev?.phase === 'edit' || prev?.phase === 'run')
    ) {
      prev.items.push(...carried, ...run.items)
      carried = []
      return
    }
    absorbed.push({ phase: run.phase, items: [...carried, ...run.items] })
    carried = []
  })

  if (carried.length > 0) {
    const last = absorbed[absorbed.length - 1]
    if (last) last.items.push(...carried)
    else absorbed.push({ phase: 'explore', items: carried })
  }

  const finalRuns = mergeNeighbours(absorbed)
  return finalRuns.map((run) => ({
    key: `seg:${run.items[0].key}`,
    phase: run.phase,
    parts: run.items,
    grouped: run.items.length > 1
  }))
}

export function summarizeActivity(toolParts: readonly TurnToolPart[]): ActivitySummary {
  const summary: ActivitySummary = {
    total: toolParts.length,
    explore: 0,
    edit: 0,
    run: 0,
    other: 0,
    failed: 0,
    denied: 0,
    running: 0,
    pending: 0,
    files: []
  }
  const seenFiles = new Set<string>()
  for (const part of toolParts) {
    const phase = classifyToolPhase(part.tool.name)
    summary[phase] += 1
    if (part.tool.status === 'failed') summary.failed += 1
    else if (part.tool.status === 'denied') summary.denied += 1
    else if (part.tool.status === 'running' && !part.aborted) summary.running += 1
    else if (part.tool.status === 'pending' && !part.aborted) summary.pending += 1

    if (phase === 'edit') {
      const rel = extractToolFilePath(part.tool)
      if (rel && !seenFiles.has(rel)) {
        seenFiles.add(rel)
        summary.files.push(rel)
      }
    }
  }
  return summary
}

export function formatActivitySummary(summary: ActivitySummary): string {
  const chunks: string[] = []
  if (summary.edit > 0) {
    const count = summary.files.length > 0 ? summary.files.length : summary.edit
    chunks.push(`修改 ${count} 个文件`)
  }
  if (summary.run > 0) {
    chunks.push(`运行 ${summary.run} 条命令`)
  }
  if (summary.explore > 0) {
    chunks.push(`探索 ${summary.explore} 次`)
  }
  if (summary.other > 0) {
    chunks.push(`其他 ${summary.other} 次`)
  }
  if (summary.pending > 0) {
    chunks.push(`待审批 ${summary.pending}`)
  }
  if (summary.failed > 0) {
    chunks.push(`失败 ${summary.failed}`)
  }
  if (summary.denied > 0) {
    chunks.push(`已拒绝 ${summary.denied}`)
  }
  return chunks.length > 0 ? chunks.join(' · ') : `共 ${summary.total} 项操作`
}

export function boundLiveActivity<T>(
  items: readonly T[],
  maxItems = 6
): { visible: T[]; hiddenCount: number } {
  if (maxItems <= 0 || items.length <= maxItems) {
    return { visible: items.slice(), hiddenCount: 0 }
  }
  return {
    visible: items.slice(items.length - maxItems),
    hiddenCount: items.length - maxItems
  }
}
