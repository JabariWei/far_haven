import React, { useEffect, useMemo, useRef, useState } from 'react'
import MarkdownIt, { type Token } from 'markdown-it'
import {
  RiAlarmWarningLine,
  RiAlertLine,
  RiErrorWarningLine,
  RiInformationLine,
  RiLightbulbLine
} from '@remixicon/react'
import { commitStreamedText, splitMarkdownBlocks } from '@/chat/stream-text-commit'
import { CodeBlock } from './CodeBlock'
import { DataBlock } from './DataBlock'
import { MathBlock } from './MathBlock'
import { MermaidBlock } from './MermaidBlock'
import { SvgBlock } from './SvgBlock'

export interface MessageContentProps {
  source: string
  streaming?: boolean
}

const MAX_SOURCE_LENGTH = 64 * 1024
const MAX_TOKEN_COUNT = 3000
const MAX_DATA_BLOCKS = 8
const MAX_BLOCK_CACHE = 400
const THROTTLE_MS = 50
const REF_DEF_RE = /^ {0,3}\[[^\]]+\]:\s+\S/m
const STREAM_FENCE_OPEN_RE = /^\s*(?:`{3,}|~{3,})[^\n]*$/

const blockCache = new Map<string, React.ReactNode>()

const md = new MarkdownIt({
  html: false,
  breaks: true,
  linkify: false,
  typographer: false,
  maxNesting: 24
})
md.enable(['table', 'strikethrough'])

// Display math block rule: supports single-line `$$...$$` and multi-line fenced `$$` blocks.
md.block.ruler.before('fence', 'math_block', (state, startLine, endLine, silent) => {
  const pos = state.bMarks[startLine] + state.tShift[startLine]
  const max = state.eMarks[startLine]
  if (pos + 2 > max) return false
  if (state.src.charCodeAt(pos) !== 0x24 /* $ */ || state.src.charCodeAt(pos + 1) !== 0x24) {
    return false
  }
  const firstLine = state.src.slice(pos + 2, max).trim()
  let content = ''
  let nextLine = startLine

  if (firstLine.endsWith('$$') && firstLine.length >= 2) {
    content = firstLine.slice(0, -2).trim()
    nextLine = startLine
  } else {
    let found = false
    const lines: string[] = []
    if (firstLine.length > 0) lines.push(firstLine)
    while (nextLine + 1 < endLine) {
      nextLine += 1
      const linePos = state.bMarks[nextLine] + state.tShift[nextLine]
      const lineMax = state.eMarks[nextLine]
      const lineText = state.src.slice(linePos, lineMax)
      const trimmed = lineText.trim()
      if (trimmed.endsWith('$$')) {
        const before = trimmed.slice(0, -2).trim()
        if (before) lines.push(before)
        found = true
        break
      }
      lines.push(lineText)
    }
    if (!found) return false
    content = lines.join('\n').trim()
  }

  if (silent) return true
  const token = state.push('math_block', 'math', 0)
  token.block = true
  token.content = content
  token.map = [startLine, nextLine + 1]
  token.markup = '$$'
  state.line = nextLine + 1
  return true
})

// Inline math rule: `$...$`, carefully skipping prices ($100) and shell variables ($VAR).
md.inline.ruler.before('escape', 'math_inline', (state, silent) => {
  const start = state.pos
  if (state.src.charCodeAt(start) !== 0x24 /* $ */) return false
  if (state.src.charCodeAt(start + 1) === 0x24) return false
  if (start > 0 && state.src.charCodeAt(start - 1) === 0x5c /* \\ */) return false

  const nextChar = state.src[start + 1]
  if (!nextChar || /\s/.test(nextChar)) return false

  let end = -1
  for (let i = start + 1; i < state.posMax; i += 1) {
    const ch = state.src[i]
    if (ch === '\n') return false
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '$') {
      end = i
      break
    }
  }
  if (end <= start + 1) return false

  const prevChar = state.src[end - 1]
  if (!prevChar || /\s/.test(prevChar)) return false
  const afterChar = state.src[end + 1]
  if (afterChar && /[0-9A-Za-z_]/.test(afterChar)) return false

  const content = state.src.slice(start + 1, end)
  // Avoid matching currency amounts like `$100` / `$100, $200` or shell variables like `$HOME`
  if (/^\d[\d.,]*$/.test(content)) return false
  if (/^\d[\d.,]*\s+[A-Za-z]/.test(content)) return false

  if (!silent) {
    const token = state.push('math_inline', 'math', 0)
    token.markup = '$'
    token.content = content
  }
  state.pos = end + 1
  return true
})

type AlertKind = 'NOTE' | 'TIP' | 'IMPORTANT' | 'WARNING' | 'CAUTION'

const ALERT_META: Record<
  AlertKind,
  { label: string; color: string; Icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }> }
> = {
  NOTE: {
    label: '说明',
    color: 'var(--status-info, var(--primary-base))',
    Icon: RiInformationLine
  },
  TIP: {
    label: '提示',
    color: 'var(--status-success)',
    Icon: RiLightbulbLine
  },
  IMPORTANT: {
    label: '重要',
    color: 'var(--primary-base)',
    Icon: RiErrorWarningLine
  },
  WARNING: {
    label: '警告',
    color: 'var(--status-warning)',
    Icon: RiAlertLine
  },
  CAUTION: {
    label: '注意',
    color: 'var(--status-error)',
    Icon: RiAlarmWarningLine
  }
}

const ALERT_MARKER_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*)/i

function extractAlertKind(tokens: Token[], start: number, end: number): AlertKind | null {
  let cursor = start
  if (tokens[cursor]?.type !== 'paragraph_open') return null
  cursor += 1
  const inline = tokens[cursor]
  if (inline?.type !== 'inline' || !inline.children?.length) return null
  const first = inline.children[0]
  if (first.type !== 'text') return null
  const match = ALERT_MARKER_RE.exec(first.content)
  if (!match) return null
  const kind = match[1].toUpperCase() as AlertKind
  first.content = first.content.slice(match[0].length)
  // Drop leading softbreak/hardbreak right after the marker token
  if (
    first.content.length === 0 &&
    inline.children[1] &&
    (inline.children[1].type === 'softbreak' || inline.children[1].type === 'hardbreak')
  ) {
    inline.children.splice(0, 2)
  }
  return cursor < end ? kind : null
}

interface TaskMeta {
  task?: boolean
  checked?: boolean
  taskList?: boolean
}

interface InlineFrame {
  tag: 'strong' | 'em' | 'del' | 'a'
  children: React.ReactNode[]
  href?: string
}

interface TableFrame {
  tag: 'table' | 'thead' | 'tbody' | 'tr' | 'th' | 'td'
  children: React.ReactNode[]
  style?: React.CSSProperties
}

interface RenderContext {
  streaming: boolean
  lastContent: number
  lines: string[]
  dataBlocks: number
}

function safeExternalUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!/^https?:\/\//i.test(raw)) return null
  try {
    const url = new URL(raw)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

function popInline(stack: InlineFrame[], key: number) {
  if (stack.length <= 1) return
  const frame = stack.pop()!
  const target = stack[stack.length - 1].children
  if (frame.tag === 'a') {
    target.push(
      frame.href ? (
        <a
          key={key}
          href={frame.href}
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-2"
          style={{ color: 'var(--primary-base)' }}
        >
          {frame.children}
        </a>
      ) : (
        <span key={key}>{frame.children}</span>
      )
    )
  } else if (frame.tag === 'strong') {
    target.push(
      <strong key={key} className="font-semibold">
        {frame.children}
      </strong>
    )
  } else if (frame.tag === 'em') {
    target.push(<em key={key}>{frame.children}</em>)
  } else {
    target.push(<del key={key}>{frame.children}</del>)
  }
}

function renderInline(tokens: Token[] | null): React.ReactNode[] {
  if (!tokens?.length) return []
  const stack: InlineFrame[] = [{ tag: 'a', children: [] }]
  let key = 0
  for (const token of tokens) {
    key += 1
    switch (token.type) {
      case 'text':
      case 'html_inline':
        if (token.content) stack[stack.length - 1].children.push(token.content)
        break
      case 'softbreak':
      case 'hardbreak':
        stack[stack.length - 1].children.push(<br key={key} />)
        break
      case 'code_inline':
        stack[stack.length - 1].children.push(
          <code
            key={key}
            className="whitespace-pre-wrap rounded px-1.5 py-0.5 font-mono"
            style={{
              backgroundColor: 'var(--surface-muted)',
              color: 'var(--surface-foreground)',
              fontSize: '0.9em'
            }}
          >
            {token.content}
          </code>
        )
        break
      case 'math_inline':
        stack[stack.length - 1].children.push(
          <MathBlock key={key} source={token.content} display={false} />
        )
        break
      case 'image':
        if (token.content) {
          stack[stack.length - 1].children.push(
            <span key={key} style={{ color: 'var(--surface-muted-foreground)' }}>
              {token.content}
            </span>
          )
        }
        break
      case 'strong_open':
      case 'em_open':
      case 's_open':
      case 'del_open':
        stack.push({
          tag:
            token.type === 'strong_open'
              ? 'strong'
              : token.type === 'em_open'
                ? 'em'
                : 'del',
          children: []
        })
        break
      case 'strong_close':
      case 'em_close':
      case 's_close':
      case 'del_close':
      case 'link_close':
        popInline(stack, key)
        break
      case 'link_open':
        stack.push({
          tag: 'a',
          href: safeExternalUrl(token.attrGet('href')) ?? undefined,
          children: []
        })
        break
      default:
        if (token.content) stack[stack.length - 1].children.push(token.content)
    }
  }
  while (stack.length > 1) popInline(stack, ++key)
  return stack[0].children
}

function countTokens(tokens: Token[]): number {
  let count = 0
  for (const token of tokens) {
    count += 1 + (token.children?.length ?? 0)
    if (count > MAX_TOKEN_COUNT) return count
  }
  return count
}

function lastContentIndex(tokens: Token[]): number {
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const type = tokens[i].type
    if (
      type === 'inline' ||
      type === 'fence' ||
      type === 'code_block' ||
      type === 'math_block' ||
      type === 'hr'
    ) {
      return i
    }
  }
  return -1
}

function isClosedFence(lines: string[], token: Token): boolean {
  const map = token.map
  if (!map || !token.markup) return false
  const closing = lines[map[1] - 1]
  if (closing === undefined) return false
  const marker = token.markup[0] === '`' ? '`' : '~'
  return new RegExp(`^\\s*${marker}{${token.markup.length},}\\s*$`).test(closing)
}

function findClose(tokens: Token[], start: number, end: number): number {
  const openType = tokens[start].type
  const closeType = openType.replace(/_open$/, '_close')
  let depth = 0
  for (let i = start; i < end; i += 1) {
    if (tokens[i].type === openType) depth += 1
    else if (tokens[i].type === closeType) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return end - 1
}

function prepareTasks(tokens: Token[]) {
  const lists: Token[] = []
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') {
      lists.push(token)
      continue
    }
    if (token.type === 'bullet_list_close' || token.type === 'ordered_list_close') {
      lists.pop()
      continue
    }
    if (token.type !== 'list_item_open') continue
    let cursor = i + 1
    while (
      cursor < tokens.length &&
      tokens[cursor].type !== 'inline' &&
      tokens[cursor].type !== 'list_item_close' &&
      tokens[cursor].type !== 'bullet_list_open' &&
      tokens[cursor].type !== 'ordered_list_open'
    ) {
      cursor += 1
    }
    const inline = tokens[cursor]
    if (inline?.type !== 'inline') continue
    const first = inline.children?.[0]
    if (!first || first.type !== 'text') continue
    const match = /^\[([ xX])\](?:\s+|$)/.exec(first.content)
    if (!match) continue
    const checked = match[1].toLowerCase() === 'x'
    first.content = first.content.slice(match[0].length)
    token.meta = { ...(token.meta as object | null), task: true, checked }
    const parent = lists[lists.length - 1]
    if (parent) parent.meta = { ...(parent.meta as object | null), taskList: true }
  }
}

function tableCellAlign(token: Token): React.CSSProperties | undefined {
  const style = token.attrGet('style')
  if (typeof style !== 'string') return undefined
  const align = /text-align:\s*(left|center|right)/i.exec(style)?.[1]?.toLowerCase()
  if (align === 'left' || align === 'center' || align === 'right') {
    return { textAlign: align }
  }
  return undefined
}

function renderTable(tokens: Token[], start: number, end: number, key: number): React.ReactNode {
  const root: TableFrame = { tag: 'table', children: [] }
  const stack: TableFrame[] = [root]
  let seq = 0
  const close = () => {
    if (stack.length <= 1) return
    const frame = stack.pop()!
    const elKey = ++seq
    let el: React.ReactNode
    if (frame.tag === 'thead') el = <thead key={elKey}>{frame.children}</thead>
    else if (frame.tag === 'tbody') el = <tbody key={elKey}>{frame.children}</tbody>
    else if (frame.tag === 'tr') el = <tr key={elKey}>{frame.children}</tr>
    else if (frame.tag === 'th') {
      el = (
        <th
          key={elKey}
          className="min-w-24 max-w-80 border-b border-r px-3 py-2 text-left font-medium last:border-r-0"
          style={{
            borderColor: 'var(--interactive-border)',
            backgroundColor: 'var(--surface-muted)',
            color: 'var(--surface-foreground)',
            ...frame.style
          }}
        >
          {frame.children}
        </th>
      )
    } else {
      el = (
        <td
          key={elKey}
          className="min-w-24 max-w-80 border-b border-r px-3 py-2 text-left align-top last:border-r-0"
          style={{
            borderColor: 'var(--interactive-border)',
            color: 'var(--surface-foreground)',
            ...frame.style
          }}
        >
          {frame.children}
        </td>
      )
    }
    stack[stack.length - 1].children.push(el)
  }

  for (let i = start + 1; i < end; i += 1) {
    const token = tokens[i]
    switch (token.type) {
      case 'thead_open':
        stack.push({ tag: 'thead', children: [] })
        break
      case 'tbody_open':
        stack.push({ tag: 'tbody', children: [] })
        break
      case 'tr_open':
        stack.push({ tag: 'tr', children: [] })
        break
      case 'th_open':
      case 'td_open':
        stack.push({
          tag: token.type === 'th_open' ? 'th' : 'td',
          style: tableCellAlign(token),
          children: []
        })
        break
      case 'inline':
        stack[stack.length - 1].children.push(...renderInline(token.children))
        break
      case 'thead_close':
      case 'tbody_close':
      case 'tr_close':
      case 'th_close':
      case 'td_close':
        close()
        break
      default:
        if (token.content) stack[stack.length - 1].children.push(token.content)
    }
  }
  while (stack.length > 1) close()
  return (
    <div
      key={key}
      className="my-3 max-w-full overflow-x-auto rounded-lg border"
      style={{
        borderColor: 'var(--interactive-border)',
        backgroundColor: 'var(--surface-elevated)'
      }}
      tabIndex={0}
      role="region"
      aria-label="表格"
    >
      <table
        className="w-max min-w-full border-collapse"
        style={{ fontSize: 'var(--text-markdown, 13.5px)', lineHeight: '1.45' }}
      >
        {root.children}
      </table>
    </div>
  )
}

function renderBlocks(
  tokens: Token[],
  start: number,
  end: number,
  ctx: RenderContext
): React.ReactNode[] {
  const out: React.ReactNode[] = []
  let i = start
  while (i < end) {
    const token = tokens[i]
    if (token.hidden) {
      i += 1
      continue
    }
    switch (token.type) {
      case 'inline':
        out.push(<React.Fragment key={i}>{renderInline(token.children)}</React.Fragment>)
        i += 1
        break
      case 'paragraph_open': {
        const close = findClose(tokens, i, end)
        const children: React.ReactNode[] = []
        for (let j = i + 1; j < close; j += 1) {
          if (tokens[j].type === 'inline') {
            children.push(...renderInline(tokens[j].children))
          }
        }
        out.push(
          <p key={i} className="my-2.5 first:mt-0 last:mb-0">
            {children}
          </p>
        )
        i = close + 1
        break
      }
      case 'heading_open': {
        const close = findClose(tokens, i, end)
        const children: React.ReactNode[] = []
        for (let j = i + 1; j < close; j += 1) {
          if (tokens[j].type === 'inline') {
            children.push(...renderInline(tokens[j].children))
          }
        }
        const level = token.tag
        if (level === 'h1') {
          out.push(
            <h1 key={i} className="mb-2 mt-4 font-semibold first:mt-0" style={{ fontSize: '19px' }}>
              {children}
            </h1>
          )
        } else if (level === 'h2') {
          out.push(
            <h2 key={i} className="mb-2 mt-4 font-semibold first:mt-0" style={{ fontSize: '17px' }}>
              {children}
            </h2>
          )
        } else if (level === 'h3') {
          out.push(
            <h3 key={i} className="mb-1.5 mt-3.5 font-semibold first:mt-0" style={{ fontSize: '15px' }}>
              {children}
            </h3>
          )
        } else {
          out.push(
            <h4 key={i} className="mb-1 mt-3 font-semibold first:mt-0" style={{ fontSize: '14px' }}>
              {children}
            </h4>
          )
        }
        i = close + 1
        break
      }
      case 'blockquote_open': {
        const close = findClose(tokens, i, end)
        const alertKind = extractAlertKind(tokens, i + 1, close)
        if (alertKind) {
          const meta = ALERT_META[alertKind]
          const Icon = meta.Icon
          out.push(
            <aside
              key={i}
              className="my-2.5 flex gap-2.5 rounded-lg border border-l-[3px] px-3.5 py-2.5"
              style={{
                borderColor: `color-mix(in srgb, ${meta.color} 26%, transparent)`,
                borderLeftColor: meta.color,
                backgroundColor: `color-mix(in srgb, ${meta.color} 8%, transparent)`
              }}
              role="note"
              aria-label={meta.label}
            >
              <Icon
                className="mt-0.5 h-4 w-4 shrink-0"
                style={{ color: meta.color }}
              />
              <div className="min-w-0 flex-1">
                <div
                  className="mb-1 font-medium"
                  style={{ fontSize: 'var(--text-meta, 12.5px)', color: meta.color }}
                >
                  {meta.label}
                </div>
                <div className="min-w-0" style={{ color: 'var(--surface-foreground)' }}>
                  {renderBlocks(tokens, i + 1, close, ctx)}
                </div>
              </div>
            </aside>
          )
        } else {
          out.push(
            <blockquote
              key={i}
              className="my-2.5 border-l-2 pl-3"
              style={{
                borderColor: 'var(--interactive-border)',
                color: 'var(--surface-muted-foreground)'
              }}
            >
              {renderBlocks(tokens, i + 1, close, ctx)}
            </blockquote>
          )
        }
        i = close + 1
        break
      }
      case 'bullet_list_open':
      case 'ordered_list_open': {
        const close = findClose(tokens, i, end)
        const items: React.ReactNode[] = []
        let cursor = i + 1
        while (cursor < close) {
          const item = tokens[cursor]
          if (item.type !== 'list_item_open') {
            cursor += 1
            continue
          }
          const itemClose = findClose(tokens, cursor, close + 1)
          const meta = item.meta as TaskMeta | null
          const blocks = renderBlocks(tokens, cursor + 1, itemClose, ctx)
          items.push(
            <li
              key={cursor}
              className={meta?.task ? 'my-1 list-none' : 'my-1'}
            >
              {meta?.task && (
                <input
                  type="checkbox"
                  checked={Boolean(meta.checked)}
                  disabled
                  readOnly
                  className="mr-2 align-middle"
                  style={{ accentColor: 'var(--primary-base)' }}
                  aria-label={meta.checked ? '已完成' : '未完成'}
                />
              )}
              {blocks}
            </li>
          )
          cursor = itemClose + 1
        }
        const taskList = Boolean((token.meta as TaskMeta | null)?.taskList)
        if (token.type === 'ordered_list_open') {
          const rawStart = token.attrGet('start')
          const startNumber =
            typeof rawStart === 'string' && /^\d{1,9}$/.test(rawStart) ? Number(rawStart) : undefined
          out.push(
            <ol
              key={i}
              start={startNumber && startNumber !== 1 ? startNumber : undefined}
              className={taskList ? 'my-2.5 list-none pl-1' : 'my-2.5 list-decimal pl-6'}
            >
              {items}
            </ol>
          )
        } else {
          out.push(
            <ul
              key={i}
              className={taskList ? 'my-2.5 list-none pl-1' : 'my-2.5 list-disc pl-6'}
            >
              {items}
            </ul>
          )
        }
        i = close + 1
        break
      }
      case 'table_open': {
        const close = findClose(tokens, i, end)
        out.push(renderTable(tokens, i, close, i))
        i = close + 1
        break
      }
      case 'hr':
        out.push(
          <hr
            key={i}
            className="my-4 border-0 border-t"
            style={{ borderColor: 'var(--chat-divider, var(--interactive-border))' }}
          />
        )
        i += 1
        break
      case 'math_block':
        out.push(
          <div key={`math-${i}`} className="min-w-0 max-w-full">
            <MathBlock source={token.content} display />
          </div>
        )
        i += 1
        break
      case 'fence':
      case 'code_block': {
        const info = token.type === 'fence' ? token.info.trim() : ''
        const word = (info ? info.split(/\s+/)[0] : '').toLowerCase()
        const streamingBlock = ctx.streaming && i === ctx.lastContent
        const closed = token.type === 'fence' && isClosedFence(ctx.lines, token)
        const finalUnclosed = !ctx.streaming && !closed
        const canData =
          word === 'openui-lang' && !finalUnclosed && ctx.dataBlocks < MAX_DATA_BLOCKS
        if (canData) {
          ctx.dataBlocks += 1
          out.push(
            <div key={`db-${i}`} className="min-w-0 max-w-full">
              <DataBlock source={token.content} streaming={streamingBlock} />
            </div>
          )
        } else if (word === 'mermaid' && !finalUnclosed) {
          out.push(
            <div key={`mm-${i}`} className="min-w-0 max-w-full">
              <MermaidBlock source={token.content} streaming={streamingBlock} />
            </div>
          )
        } else if (word === 'svg' && !finalUnclosed) {
          out.push(
            <div key={`svg-${i}`} className="min-w-0 max-w-full">
              <SvgBlock source={token.content} streaming={streamingBlock} />
            </div>
          )
        } else {
          out.push(
            <div key={`cb-${i}`} className="min-w-0 max-w-full">
              <CodeBlock code={token.content} language={word} streaming={streamingBlock} />
            </div>
          )
        }
        i += 1
        break
      }
      default:
        if (token.content) {
          out.push(
            <p key={i} className="my-2 whitespace-pre-wrap">
              {token.content}
            </p>
          )
        }
        if (token.nesting === 1) {
          const close = findClose(tokens, i, end)
          out.push(...renderBlocks(tokens, i + 1, close, ctx))
          i = close + 1
        } else {
          i += 1
        }
    }
  }
  return out
}

function renderMarkdownFull(source: string, streaming: boolean): React.ReactNode {
  const fallback = (message: string) => (
    <div>
      <p
        className="mb-1.5"
        style={{ fontSize: 'var(--text-meta, 12px)', color: 'var(--surface-muted-foreground)' }}
      >
        {message}
      </p>
      <div className="whitespace-pre-wrap break-words">{source}</div>
    </div>
  )

  if (source.length > MAX_SOURCE_LENGTH) {
    return fallback('内容过长，已降级为纯文本显示。')
  }

  let tokens: Token[]
  try {
    tokens = md.parse(source, {})
  } catch {
    return fallback('无法解析 Markdown，已降级为纯文本显示。')
  }
  if (countTokens(tokens) > MAX_TOKEN_COUNT) {
    return fallback('内容结构过于复杂，已降级为纯文本显示。')
  }

  prepareTasks(tokens)
  try {
    const children = renderBlocks(tokens, 0, tokens.length, {
      streaming,
      lastContent: lastContentIndex(tokens),
      lines: source.split(/\r?\n/),
      dataBlocks: 0
    })
    return <div className="space-y-2">{children}</div>
  } catch {
    return fallback('无法渲染 Markdown，已降级为纯文本显示。')
  }
}

function getCachedBlock(block: string): React.ReactNode | null {
  const hit = blockCache.get(block)
  if (hit === undefined) return null
  blockCache.delete(block)
  blockCache.set(block, hit)
  return hit
}

function setCachedBlock(block: string, node: React.ReactNode): void {
  if (block.length > 8192) return
  if (blockCache.size >= MAX_BLOCK_CACHE) {
    const oldest = blockCache.keys().next().value
    if (oldest !== undefined) blockCache.delete(oldest)
  }
  blockCache.set(block, node)
}

function renderCommittedBlocks(source: string): React.ReactNode {
  const blocks = splitMarkdownBlocks(source)
  if (blocks.length === 0) return null
  let dataBlocks = 0
  return (
    <div className="space-y-2.5">
      {blocks.map((block, i) => {
        const isData = block.includes('openui-lang')
        if (isData) {
          if (dataBlocks >= MAX_DATA_BLOCKS) {
            return (
              <p key={`blk-${i}`} className="whitespace-pre-wrap">
                {block}
              </p>
            )
          }
          dataBlocks += 1
        }
        let node = isData ? null : getCachedBlock(block)
        if (!node) {
          node = renderMarkdownFull(block, false)
          if (!isData) setCachedBlock(block, node)
        }
        return <div key={`blk-${i}-${block.length}`}>{node}</div>
      })}
    </div>
  )
}

export const MessageContent: React.FC<MessageContentProps> = React.memo(function MessageContent({
  source,
  streaming = false
}) {
  const [renderedSource, setRenderedSource] = useState(source)
  const [renderedStreaming, setRenderedStreaming] = useState(streaming)
  const timerRef = useRef<number | null>(null)
  const lastRenderRef = useRef(0)

  useEffect(() => {
    const clear = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }

    if (!streaming) {
      clear()
      setRenderedSource(source)
      setRenderedStreaming(false)
      lastRenderRef.current = Date.now()
      return clear
    }

    const wait = THROTTLE_MS - (Date.now() - lastRenderRef.current)
    if (wait <= 0) {
      clear()
      setRenderedSource(source)
      setRenderedStreaming(true)
      lastRenderRef.current = Date.now()
      return clear
    }
    if (timerRef.current === null) {
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        setRenderedSource(source)
        setRenderedStreaming(streaming)
        lastRenderRef.current = Date.now()
      }, wait)
    }
    return clear
  }, [source, streaming])

  const content = useMemo(() => {
    const text = typeof renderedSource === 'string' ? renderedSource : ''
    if (!text) return null
    if (text.length > MAX_SOURCE_LENGTH || REF_DEF_RE.test(text)) {
      return renderMarkdownFull(text, renderedStreaming)
    }
    if (!renderedStreaming) {
      return renderCommittedBlocks(text)
    }
    const committed = commitStreamedText(text)
    const pending = text.slice(committed.length)
    const looksLikeOpenFence = STREAM_FENCE_OPEN_RE.test(pending.split('\n')[0] ?? '')
    return (
      <div className="space-y-2.5">
        {committed && renderCommittedBlocks(committed)}
        {pending && pending.trim().length > 0 && (
          <div
            className={
              looksLikeOpenFence
                ? 'whitespace-pre-wrap break-words rounded-xl border p-3 font-mono'
                : 'whitespace-pre-wrap break-words'
            }
            style={
              looksLikeOpenFence
                ? {
                    borderColor: 'var(--interactive-border)',
                    backgroundColor: 'var(--surface-muted)',
                    fontSize: 'var(--text-code, 12.5px)',
                    lineHeight: '1.6'
                  }
                : undefined
            }
          >
            {pending}
            <span
              className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-sm align-middle"
              style={{ backgroundColor: 'var(--primary-base)' }}
              aria-hidden="true"
            />
          </div>
        )}
      </div>
    )
  }, [renderedSource, renderedStreaming])

  return (
    <div
      className="min-w-0 max-w-full break-words"
      style={{
        fontSize: 'var(--text-markdown, 14px)',
        lineHeight: '1.65',
        color: 'var(--surface-foreground)'
      }}
    >
      {content}
    </div>
  )
})

export default MessageContent
