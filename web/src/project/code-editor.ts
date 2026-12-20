/** 项目文件服务的硬限制：UTF-8 编码后不超过 512 KiB，且不能包含 NUL。 */
export const MAX_FILE_BYTES = 512 * 1024
/** 没有现成缩进时，Tab 键插入的空格数。 */
export const INDENT_UNIT = '  '

export type EolMode = '\n' | '\r\n' | '\r'
export type TextConstraintIssue = 'nul' | 'too_large' | null

/**
 * 识别文件原有换行风格。优先保留纯 CRLF / LF / CR；
 * 混用时取占多数的风格，CRLF 与 LF 数量相同时偏向 CRLF，避免无意改成 LF。
 */
export function detectEol(raw: string): EolMode {
  let crlf = 0
  let lf = 0
  let cr = 0
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    if (code === 13) {
      if (raw.charCodeAt(i + 1) === 10) {
        crlf += 1
        i += 1
      } else {
        cr += 1
      }
    } else if (code === 10) {
      lf += 1
    }
  }
  if (crlf >= lf && crlf >= cr) return crlf > 0 ? '\r\n' : '\n'
  return cr > lf ? '\r' : '\n'
}

/** 浏览器 textarea 的值始终使用 LF；编辑时统一在 LF 模型上进行。 */
export function normalizeNewlines(raw: string): string {
  return raw.replace(/\r\n?/g, '\n')
}

/** 写回文件时恢复原始换行风格，不依赖浏览器或操作系统。 */
export function serializeText(text: string, eol: EolMode): string {
  return eol === '\n' ? text : text.replace(/\n/g, eol)
}

export function eolLabel(eol: EolMode): string {
  if (eol === '\r\n') return 'CRLF'
  if (eol === '\r') return 'CR'
  return 'LF'
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length
}

/** 传入即将写入或刚从磁盘读取的原始文本。 */
export function checkTextConstraints(text: string): TextConstraintIssue {
  if (text.includes('\u0000')) return 'nul'
  if (utf8ByteLength(text) > MAX_FILE_BYTES) return 'too_large'
  return null
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kib = bytes / 1024
  if (kib < 1024) {
    const rounded = kib >= 100 ? Math.round(kib) : Math.round(kib * 10) / 10
    return `${String(rounded).replace(/\.0$/, '')} KiB`
  }
  const mib = bytes / (1024 * 1024)
  return `${mib.toFixed(1).replace(/\.0$/, '')} MiB`
}

export interface LanguageInfo {
  id: string | null
  label: string
  plain: boolean
}

// Mirrors the registrations in ../content/highlight.ts. Keeping the table here
// makes this helper dependency-free (so it can be unit-tested directly in Node).
const EXTENSION_LANGUAGES: Record<string, string> = {
  javascript: 'javascript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  node: 'javascript',
  typescript: 'typescript',
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  python: 'python',
  py: 'python',
  json: 'json',
  bash: 'bash',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  rust: 'rust',
  rs: 'rust',
  html: 'xml',
  htm: 'xml',
  xhtml: 'xml',
  xml: 'xml',
  svg: 'xml',
  css: 'css',
  sql: 'sql'
}

const LANGUAGE_LABELS: Record<string, string> = {
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  python: 'Python',
  json: 'JSON',
  bash: 'Shell',
  rust: 'Rust',
  xml: 'XML',
  css: 'CSS',
  sql: 'SQL'
}

/** path 是相对工作区根的路径；只按文件名扩展名决定语言，未知类型退回纯文本。 */
export function languageForPath(rawPath: string): LanguageInfo {
  const parts = rawPath.split(/[\\/]+/).filter(Boolean)
  const base = (parts[parts.length - 1] ?? '').toLowerCase()
  const dot = base.lastIndexOf('.')
  const ext = dot > 0 ? base.slice(dot + 1) : ''
  const id = Object.hasOwn(EXTENSION_LANGUAGES, ext) ? EXTENSION_LANGUAGES[ext] : null
  if (!id) return { id: null, label: '纯文本', plain: true }
  let label = LANGUAGE_LABELS[id] ?? id.toUpperCase()
  if (id === 'xml') {
    if (ext === 'html' || ext === 'htm' || ext === 'xhtml') label = 'HTML'
    else if (ext === 'svg') label = 'SVG'
  }
  return { id, label, plain: false }
}

export function fileBaseName(rawPath: string): string {
  const parts = rawPath.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? rawPath
}

export interface CursorPosition {
  line: number
  column: number
  selected: number
}

/** 行、列都从 1 开始；selected 是选区内 UTF-16 码元数。 */
export function cursorPosition(text: string, rawStart: number, rawEnd: number): CursorPosition {
  const max = text.length
  const start = Math.min(Math.max(Number.isFinite(rawStart) ? Math.trunc(rawStart) : 0, 0), max)
  const end = Math.min(Math.max(Number.isFinite(rawEnd) ? Math.trunc(rawEnd) : 0, start), max)
  let line = 1
  for (let i = 0; i < start; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1
  }
  const lastNewline = start > 0 ? text.lastIndexOf('\n', start - 1) : -1
  return { line, column: start - lastNewline, selected: end - start }
}

export interface IndentEdit {
  changed: boolean
  value: string
  start: number
  end: number
  /** 用 insert 替换原文的 [replaceStart, replaceEnd)，便于接入原生撤销。 */
  replaceStart: number
  replaceEnd: number
  insert: string
}

function lineStartAt(text: string, index: number): number {
  if (index <= 0) return 0
  return text.lastIndexOf('\n', index - 1) + 1
}

const LEADING_INDENT_RE = /^(?:\t| {1,2})/

/**
 * 计算 Tab / Shift+Tab 的编辑结果：
 * - 无选区：Tab 插入两个空格；Shift+Tab 删除当前行最多两个前导空格（或一个 Tab）。
 * - 有选区：Tab 为所有涉及的行加两个空格；Shift+Tab 逐行回退最多两个前导空格。
 * 纯函数，不修改入参，便于单测与接入浏览器原生编辑命令。
 */
export function indentSelection(text: string, rawStart: number, rawEnd: number, outdent = false): IndentEdit {
  const max = text.length
  let start = Math.min(Math.max(Number.isFinite(rawStart) ? Math.trunc(rawStart) : 0, 0), max)
  let end = Math.min(Math.max(Number.isFinite(rawEnd) ? Math.trunc(rawEnd) : 0, 0), max)
  if (start > end) [start, end] = [end, start]

  const unchanged = (): IndentEdit => ({
    changed: false,
    value: text,
    start,
    end,
    replaceStart: start,
    replaceEnd: end,
    insert: ''
  })

  if (start === end) {
    const lineStart = lineStartAt(text, start)
    if (!outdent) {
      const value = text.slice(0, start) + INDENT_UNIT + text.slice(start)
      return {
        changed: true,
        value,
        start: start + INDENT_UNIT.length,
        end: start + INDENT_UNIT.length,
        replaceStart: start,
        replaceEnd: start,
        insert: INDENT_UNIT
      }
    }
    const lead = LEADING_INDENT_RE.exec(text.slice(lineStart))
    if (!lead) return unchanged()
    const removed = lead[0].length
    const value = text.slice(0, lineStart) + text.slice(lineStart + removed)
    const caret = start - Math.min(removed, Math.max(0, start - lineStart))
    return {
      changed: true,
      value,
      start: caret,
      end: caret,
      replaceStart: lineStart,
      replaceEnd: lineStart + removed,
      insert: ''
    }
  }

  const blockStart = lineStartAt(text, start)
  const segment = text.slice(blockStart, end)
  const trailingNewline = segment.endsWith('\n')
  const parts = segment.split('\n')
  const lineTotal = trailingNewline ? parts.length - 1 : parts.length

  if (!outdent) {
    const insert = parts
      .map((line, index) => (trailingNewline && index === parts.length - 1 ? line : INDENT_UNIT + line))
      .join('\n')
    const value = text.slice(0, blockStart) + insert + text.slice(end)
    return {
      changed: true,
      value,
      start: blockStart,
      end: end + INDENT_UNIT.length * lineTotal,
      replaceStart: blockStart,
      replaceEnd: end,
      insert
    }
  }

  let removedTotal = 0
  let any = false
  const insert = parts
    .map((line, index) => {
      if (trailingNewline && index === parts.length - 1) return line
      const lead = LEADING_INDENT_RE.exec(line)
      if (!lead) return line
      any = true
      removedTotal += lead[0].length
      return line.slice(lead[0].length)
    })
    .join('\n')
  if (!any) return unchanged()
  const value = text.slice(0, blockStart) + insert + text.slice(end)
  return {
    changed: true,
    value,
    start: blockStart,
    end: Math.max(blockStart, end - removedTotal),
    replaceStart: blockStart,
    replaceEnd: end,
    insert
  }
}
