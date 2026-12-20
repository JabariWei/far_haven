/**
 * Pure helpers for ToolEvent.vue: tool-name whitelist, required-arg validation,
 * bidi/control/zero-width text escaping, and bounded Edit LCS diff builder.
 */

export type ToolStatus = 'pending' | 'running' | 'success' | 'failed' | 'denied'
export type KnownTool = 'Read' | 'Glob' | 'Grep' | 'Write' | 'Edit' | 'Bash'
export type ToolKind = KnownTool | 'Other'

export const TOOL_NAMES: Record<string, KnownTool> = {
  Read: 'Read',
  Glob: 'Glob',
  Grep: 'Grep',
  Write: 'Write',
  Edit: 'Edit',
  Bash: 'Bash'
}

export const STATUS_LABEL: Record<ToolStatus, string> = {
  pending: '待审批',
  running: '运行中',
  success: '已完成',
  failed: '失败',
  denied: '已拒绝'
}

export const MAX_EDIT_LINES = 120
export const MAX_DIFF_ROWS = 160
export const MAX_WRITE_LINES = 100
export const MAX_WRITE_CHARS = 6000

const UNSAFE_DISPLAY_RE = /[\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g
const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/g
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g

export interface DiffRow {
  kind: 'ctx' | 'add' | 'del'
  marker: string
  text: string
}

export interface EditDiff {
  rows: DiffRow[]
  truncated: boolean
}

export type ParsedInput = { ok: true; data: Record<string, unknown> } | { ok: false }

function hexEscape(ch: string): string {
  return `\\u${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`
}

export function escapeUnsafeText(text: string): string {
  return text.replace(UNSAFE_DISPLAY_RE, hexEscape).replace(CONTROL_RE, hexEscape)
}

export function escapeCommandText(text: string): string {
  return escapeUnsafeText(text).replace(ZERO_WIDTH_RE, hexEscape)
}

export function singleLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

export function resolveToolKind(name: string): ToolKind {
  return Object.hasOwn(TOOL_NAMES, name) ? TOOL_NAMES[name] : 'Other'
}

export function parseToolInput(raw: string): ParsedInput {
  try {
    const value: unknown = JSON.parse(raw)
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      return { ok: true, data: value as Record<string, unknown> }
    }
  } catch {
    // Malformed input stays available as raw text.
  }
  return { ok: false }
}

export function validateToolArgs(kind: ToolKind, parsed: ParsedInput): string {
  if (!parsed.ok) return '参数不完整：不是有效的 JSON 对象'
  const hasString = (key: string) =>
    Object.hasOwn(parsed.data, key) && typeof parsed.data[key] === 'string'
  const hasText = (key: string) =>
    hasString(key) && (parsed.data[key] as string).trim() !== ''
  let missing = ''
  switch (kind) {
    case 'Bash':
      if (!hasText('command')) missing = 'command'
      break
    case 'Read':
      if (!hasText('file_path')) missing = 'file_path'
      break
    case 'Write':
      if (!hasText('file_path')) missing = 'file_path'
      else if (!hasString('content')) missing = 'content'
      break
    case 'Edit':
      if (!hasText('file_path')) missing = 'file_path'
      else if (!hasString('old_string')) missing = 'old_string'
      else if (!hasString('new_string')) missing = 'new_string'
      break
    case 'Grep':
    case 'Glob':
      if (!hasText('pattern')) missing = 'pattern'
      break
    default:
      return '参数不完整：未识别的工具，无法校验参数'
  }
  return missing ? `参数不完整：缺少或无效的 ${missing}` : ''
}

function makeRow(kind: DiffRow['kind'], text: string): DiffRow {
  return {
    kind,
    marker: kind === 'add' ? '+' : kind === 'del' ? '-' : ' ',
    text: escapeUnsafeText(text)
  }
}

export function buildEditDiff(oldText: string, newText: string): EditDiff {
  const oldLines = oldText.split('\n')
  const newLines = newText.split('\n')
  if (oldLines.length > MAX_EDIT_LINES || newLines.length > MAX_EDIT_LINES) {
    const half = MAX_EDIT_LINES >> 1
    const rows: DiffRow[] = []
    for (const line of oldLines.slice(0, half)) rows.push(makeRow('del', line))
    for (const line of newLines.slice(0, half)) rows.push(makeRow('add', line))
    return { rows, truncated: true }
  }
  const n = oldLines.length
  const m = newLines.length
  const table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i][j] =
        oldLines[i] === newLines[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }
  const rows: DiffRow[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (oldLines[i] === newLines[j]) {
      rows.push(makeRow('ctx', oldLines[i]))
      i += 1
      j += 1
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      rows.push(makeRow('del', oldLines[i]))
      i += 1
    } else {
      rows.push(makeRow('add', newLines[j]))
      j += 1
    }
  }
  while (i < n) {
    rows.push(makeRow('del', oldLines[i]))
    i += 1
  }
  while (j < m) {
    rows.push(makeRow('add', newLines[j]))
    j += 1
  }
  return { rows: rows.slice(0, MAX_DIFF_ROWS), truncated: rows.length > MAX_DIFF_ROWS }
}
