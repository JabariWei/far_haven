import hljs from 'highlight.js/lib/core'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import python from 'highlight.js/lib/languages/python'
import json from 'highlight.js/lib/languages/json'
import bash from 'highlight.js/lib/languages/bash'
import rust from 'highlight.js/lib/languages/rust'
import xml from 'highlight.js/lib/languages/xml'
import css from 'highlight.js/lib/languages/css'
import sql from 'highlight.js/lib/languages/sql'

hljs.registerLanguage('javascript', javascript)
hljs.registerLanguage('typescript', typescript)
hljs.registerLanguage('python', python)
hljs.registerLanguage('json', json)
hljs.registerLanguage('bash', bash)
hljs.registerLanguage('rust', rust)
hljs.registerLanguage('xml', xml)
hljs.registerLanguage('css', css)
hljs.registerLanguage('sql', sql)

export interface CodeToken {
  text: string
  cls: string
}

export type DiffKind = 'add' | 'del' | 'context' | 'meta' | 'hunk'

export interface DiffLine {
  kind: DiffKind
  sign: string
  text: string
}

export interface DiffResult {
  additions: number
  deletions: number
  lines: DiffLine[]
  visibleLines: DiffLine[]
  truncated: boolean
}

const MAX_TOKENS = 2500
const MAX_HIGHLIGHT_CHARS = 40_000
const MAX_HIGHLIGHT_LINES = 1200
const MAX_DIFF_LINES = 1000
const MAX_TOKEN_DEPTH = 8
const SCOPE_CLASS_RE = /^(?:hljs-[a-z0-9_-]+|language-[a-z0-9_-]+)$/
const SUB_CLASS_RE = /^[a-z][a-z0-9_]*$/
const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/
const META_PREFIXES = [
  'diff --git ',
  'diff --cc ',
  'diff --combined ',
  'index ',
  'new file mode ',
  'deleted file mode ',
  'old mode ',
  'new mode ',
  'similarity index ',
  'dissimilarity index ',
  'rename from ',
  'rename to ',
  'copy from ',
  'copy to ',
  'Binary files ',
  'GIT binary patch',
  'literal ',
  'delta ',
  '*** '
]

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#x27': "'",
  '#39': "'"
}

const LANGUAGES: Record<string, string> = {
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

const PLAIN_NAMES = new Set(['', 'text', 'txt', 'plain', 'plaintext', 'none'])

/** Only whitelisted grammars are registered; unknown languages stay plain text. */
export function resolveLanguage(raw: string): string | null {
  const name = raw.trim().toLowerCase()
  return Object.hasOwn(LANGUAGES, name) ? LANGUAGES[name] : null
}

function stripCR(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line
}

function isMetaLine(line: string): boolean {
  return (
    line.startsWith('--- ') ||
    line.startsWith('+++ ') ||
    line === '---' ||
    line === '+++' ||
    META_PREFIXES.some((prefix) => line.startsWith(prefix))
  )
}

function exceedsHighlightBudget(code: string): boolean {
  if (code.length > MAX_HIGHLIGHT_CHARS) return true
  let lines = 1
  for (let i = 0; i < code.length; i += 1) {
    if (code.charCodeAt(i) === 10) {
      lines += 1
      if (lines > MAX_HIGHLIGHT_LINES) return true
    }
  }
  return false
}

function decodeHighlightText(raw: string): string | null {
  let out = ''
  let i = 0
  while (i < raw.length) {
    const amp = raw.indexOf('&', i)
    if (amp === -1) {
      out += raw.slice(i)
      break
    }
    out += raw.slice(i, amp)
    const semi = raw.indexOf(';', amp + 1)
    if (semi === -1) return null
    const key = raw.slice(amp + 1, semi)
    if (!Object.hasOwn(ENTITIES, key)) return null
    out += ENTITIES[key]
    i = semi + 1
  }
  return out
}

/**
 * Strict whitelist parser for highlight.js HTML output. It accepts only
 * `<span class="hljs-* | language-*">`, `</span>` and highlight.js' five
 * escaped entities; anything else rejects the whole output back to plain text.
 * No DOMParser, innerHTML or HTML insertion is involved.
 */
export function parseHighlightHtml(html: string, original: string): CodeToken[] | null {
  const tokens: CodeToken[] = []
  const stack: string[] = []
  let i = 0
  while (i < html.length) {
    if (html.charCodeAt(i) === 60) {
      if (html.startsWith('</span>', i)) {
        if (!stack.length) return null
        stack.pop()
        i += 7
        continue
      }
      if (html.startsWith('<span class="', i)) {
        const end = html.indexOf('">', i + 13)
        if (end < 0) return null
        const cls = html.slice(i + 13, end)
        if (!cls || cls.length > 120) return null
        const parts = cls.split(' ')
        if (parts.length > 6 || !SCOPE_CLASS_RE.test(parts[0]) || parts.slice(1).some((part) => !SUB_CLASS_RE.test(part))) return null
        stack.push(cls)
        if (stack.length > MAX_TOKEN_DEPTH) return null
        i = end + 2
        continue
      }
      return null
    }
    const next = html.indexOf('<', i)
    const text = decodeHighlightText(html.slice(i, next < 0 ? html.length : next))
    if (text === null) return null
    if (text) {
      if (tokens.length >= MAX_TOKENS) return null
      tokens.push({ text, cls: stack[stack.length - 1] ?? '' })
    }
    i = next < 0 ? html.length : next
  }
  if (stack.length) return null
  return tokens.map((token) => token.text).join('') === original ? tokens : null
}

/** Returns null when highlighting is skipped (streaming, long input, unknown language or failure). */
export function highlightCode(code: string, language: string, streaming: boolean): CodeToken[] | null {
  if (!code || streaming || exceedsHighlightBudget(code)) return null
  const grammar = resolveLanguage(language)
  if (!grammar) return null
  try {
    const html = hljs.highlight(code, { language: grammar, ignoreIllegals: true }).value
    return parseHighlightHtml(html, code)
  } catch {
    return null
  }
}

export function looksLikeDiff(code: string): boolean {
  if (!code) return false
  const lines = code.split('\n', 80)
  let sawGit = false
  let sawPatch = false
  let sawOld = false
  let sawNew = false
  let sawHunk = false
  let plus = 0
  let minus = 0
  let other = 0
  for (const raw of lines) {
    const line = stripCR(raw)
    if (!line || line.startsWith('\\')) continue
    if (line.startsWith('diff --git ') || line.startsWith('diff --cc ') || line.startsWith('diff --combined ')) {
      sawGit = true
      other += 1
    } else if (line.startsWith('*** Begin Patch') || line.startsWith('*** Update File:') || line.startsWith('*** Add File:') || line.startsWith('*** Delete File:')) {
      sawPatch = true
      other += 1
    } else if (line.startsWith('--- ')) {
      sawOld = true
    } else if (line.startsWith('+++ ')) {
      sawNew = true
    } else if (HUNK_RE.test(line) || line === '@@' || line.startsWith('@@ ')) {
      sawHunk = true
    } else if (line.startsWith('*** ')) {
      other += 1
    } else if (line.startsWith('+')) {
      plus += 1
    } else if (line.startsWith('-')) {
      minus += 1
    } else {
      other += 1
    }
  }
  // Hunkless model replies such as "-old\n+new" are common; require both sides and no other content.
  return sawGit || sawPatch || (sawOld && sawNew && sawHunk) || (plus > 0 && minus > 0 && other === 0)
}

/**
 * Line-based unified diff / apply_patch parser. File headers and hunk metadata
 * are kept as displayed lines but never counted in +/- stats; hunk counts keep
 * real content lines such as `-- x` / `++ x` from being mistaken for headers.
 */
export function parseDiff(code: string): DiffResult {
  const rawLines = code.split('\n').map(stripCR)
  if (rawLines.length && rawLines[rawLines.length - 1] === '') rawLines.pop()
  const lines: DiffLine[] = []
  let additions = 0
  let deletions = 0
  let inHunk = false
  let hasCounts = false
  let oldLeft = 0
  let newLeft = 0

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i]
    const hunk = HUNK_RE.exec(line)
    if (hunk) {
      lines.push({ kind: 'hunk', sign: '', text: line })
      inHunk = true
      hasCounts = true
      oldLeft = hunk[2] === undefined ? 1 : Number(hunk[2])
      newLeft = hunk[4] === undefined ? 1 : Number(hunk[4])
      continue
    }
    if (line === '@@' || line.startsWith('@@ ')) {
      lines.push({ kind: 'hunk', sign: '', text: line })
      inHunk = true
      hasCounts = false
      oldLeft = 0
      newLeft = 0
      continue
    }
    if (line.startsWith('\\')) {
      lines.push({ kind: 'meta', sign: '', text: line })
      continue
    }
    if (inHunk && hasCounts && oldLeft <= 0 && newLeft <= 0) inHunk = false
    if (inHunk && (line.startsWith('diff --git ') || line.startsWith('diff --cc ') || line.startsWith('diff --combined ') || line.startsWith('*** '))) {
      inHunk = false
    }
    if (!inHunk) {
      if (isMetaLine(line)) {
        lines.push({ kind: 'meta', sign: '', text: line })
        continue
      }
      // Hunkless replies still get +/- classification; headers and git metadata stay meta.
      if (line.startsWith('+')) {
        lines.push({ kind: 'add', sign: '+', text: line.slice(1) })
        additions += 1
        continue
      }
      if (line.startsWith('-')) {
        lines.push({ kind: 'del', sign: '-', text: line.slice(1) })
        deletions += 1
        continue
      }
      lines.push({ kind: 'meta', sign: '', text: line })
      continue
    }
    if (line.startsWith('+')) {
      lines.push({ kind: 'add', sign: '+', text: line.slice(1) })
      additions += 1
      if (hasCounts) newLeft -= 1
      continue
    }
    if (line.startsWith('-')) {
      lines.push({ kind: 'del', sign: '-', text: line.slice(1) })
      deletions += 1
      if (hasCounts) oldLeft -= 1
      continue
    }
    lines.push({ kind: 'context', sign: ' ', text: line.startsWith(' ') ? line.slice(1) : line })
    if (hasCounts) {
      oldLeft -= 1
      newLeft -= 1
    }
  }

  return {
    additions,
    deletions,
    lines,
    visibleLines: lines.slice(0, MAX_DIFF_LINES),
    truncated: lines.length > MAX_DIFF_LINES
  }
}

export function isPlainLanguage(raw: string): boolean {
  return PLAIN_NAMES.has(raw.trim().toLowerCase())
}
