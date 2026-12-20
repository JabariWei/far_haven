import { h, type VNode, type VNodeChild } from 'vue'
import MarkdownIt, { type Token } from 'markdown-it'
import CodeBlock from './CodeBlock.vue'
import DataBlock from './DataBlock.vue'
import { commitStreamedText, splitMarkdownBlocks } from '../chat/stream-text-commit.ts'

const MAX_SOURCE_LENGTH = 64 * 1024
const MAX_TOKEN_COUNT = 3000
const MAX_DATA_BLOCKS = 8
const MAX_BLOCK_CACHE = 400
const REF_DEF_RE = /^ {0,3}\[[^\]]+\]:\s+\S/m

const blockVNodeCache = new Map<string, VNode>()

const md = new MarkdownIt({
  html: false,
  breaks: true,
  linkify: false,
  typographer: false,
  maxNesting: 24
})
md.enable(['table', 'strikethrough'])

interface TaskMeta {
  task?: boolean
  checked?: boolean
  taskList?: boolean
}

interface InlineFrame {
  tag: 'strong' | 'em' | 'del' | 'a'
  children: VNodeChild[]
  href?: string
}

interface TableFrame {
  tag: 'table' | 'thead' | 'tbody' | 'tr' | 'th' | 'td'
  children: VNodeChild[]
  attrs?: Record<string, unknown>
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

function popInline(stack: InlineFrame[]) {
  if (stack.length <= 1) return
  const frame = stack.pop()!
  const target = stack[stack.length - 1].children
  if (frame.tag === 'a') {
    target.push(
      frame.href
        ? h('a', { class: 'md-link', href: frame.href, target: '_blank', rel: 'noopener noreferrer' }, frame.children)
        : h('span', { class: 'md-link-blocked' }, frame.children)
    )
  } else {
    target.push(h(frame.tag, frame.children))
  }
}

function renderInline(tokens: Token[] | null): VNodeChild[] {
  if (!tokens?.length) return []
  const stack: InlineFrame[] = [{ tag: 'a', children: [] }]
  for (const token of tokens) {
    switch (token.type) {
      case 'text':
      case 'html_inline':
        if (token.content) stack[stack.length - 1].children.push(token.content)
        break
      case 'softbreak':
      case 'hardbreak':
        stack[stack.length - 1].children.push(h('br'))
        break
      case 'code_inline':
        stack[stack.length - 1].children.push(h('code', { class: 'md-inline-code' }, token.content))
        break
      case 'image':
        if (token.content) stack[stack.length - 1].children.push(h('span', { class: 'md-image-alt' }, token.content))
        break
      case 'strong_open':
      case 'em_open':
      case 's_open':
      case 'del_open':
        stack.push({
          tag: token.type === 'strong_open' ? 'strong' : token.type === 'em_open' ? 'em' : 'del',
          children: []
        })
        break
      case 'strong_close':
      case 'em_close':
      case 's_close':
      case 'del_close':
        popInline(stack)
        break
      case 'link_open':
        stack.push({ tag: 'a', href: safeExternalUrl(token.attrGet('href')) ?? undefined, children: [] })
        break
      case 'link_close':
        popInline(stack)
        break
      default:
        if (token.content) stack[stack.length - 1].children.push(token.content)
    }
  }
  while (stack.length > 1) popInline(stack)
  return stack[0].children
}

function countTokens(tokens: Token[]) {
  let count = 0
  for (const token of tokens) {
    count += 1 + (token.children?.length ?? 0)
    if (count > MAX_TOKEN_COUNT) return count
  }
  return count
}

function lastContentIndex(tokens: Token[]) {
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const type = tokens[i].type
    if (type === 'inline' || type === 'fence' || type === 'code_block' || type === 'hr') return i
  }
  return -1
}

function isClosedFence(lines: string[], token: Token) {
  const map = token.map
  if (!map || !token.markup) return false
  const closing = lines[map[1] - 1]
  if (closing === undefined) return false
  const marker = token.markup[0] === '`' ? '`' : '~'
  return new RegExp(`^\\s*${marker}{${token.markup.length},}\\s*$`).test(closing)
}

function findClose(tokens: Token[], start: number, end: number) {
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

function tableAttrs(token: Token): Record<string, unknown> | undefined {
  const style = token.attrGet('style')
  if (typeof style !== 'string') return undefined
  const align = /text-align:\s*(left|center|right)/i.exec(style)?.[1]?.toLowerCase()
  return align ? { class: `md-align-${align}` } : undefined
}

function renderTable(tokens: Token[], start: number, end: number): VNode {
  const root: TableFrame = { tag: 'table', children: [] }
  const stack: TableFrame[] = [root]
  const close = () => {
    if (stack.length <= 1) return
    const frame = stack.pop()!
    stack[stack.length - 1].children.push(h(frame.tag, frame.attrs ?? null, frame.children))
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
        stack.push({ tag: token.type === 'th_open' ? 'th' : 'td', attrs: tableAttrs(token), children: [] })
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
  return h(
    'div',
    { class: 'md-table-wrap', tabindex: 0, role: 'region', 'aria-label': '表格，可横向滚动' },
    [h('table', root.children)]
  )
}

function renderBlocks(tokens: Token[], start: number, end: number, ctx: RenderContext): VNodeChild[] {
  const out: VNodeChild[] = []
  let i = start
  while (i < end) {
    const token = tokens[i]
    if (token.hidden) {
      i += 1
      continue
    }
    switch (token.type) {
      case 'inline':
        out.push(...renderInline(token.children))
        i += 1
        break
      case 'paragraph_open': {
        const close = findClose(tokens, i, end)
        const children: VNodeChild[] = []
        for (let j = i + 1; j < close; j += 1) {
          if (tokens[j].type === 'inline') children.push(...renderInline(tokens[j].children))
        }
        out.push(h('p', children))
        i = close + 1
        break
      }
      case 'heading_open': {
        const close = findClose(tokens, i, end)
        const tag = /^h[1-6]$/.test(token.tag) ? token.tag : 'p'
        const children: VNodeChild[] = []
        for (let j = i + 1; j < close; j += 1) {
          if (tokens[j].type === 'inline') children.push(...renderInline(tokens[j].children))
        }
        out.push(h(tag, children))
        i = close + 1
        break
      }
      case 'blockquote_open': {
        const close = findClose(tokens, i, end)
        out.push(h('blockquote', renderBlocks(tokens, i + 1, close, ctx)))
        i = close + 1
        break
      }
      case 'bullet_list_open':
      case 'ordered_list_open': {
        const close = findClose(tokens, i, end)
        const items: VNode[] = []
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
          if (meta?.task) {
            blocks.unshift(
              h('input', {
                type: 'checkbox',
                class: 'md-task-checkbox',
                checked: !!meta.checked,
                disabled: true,
                'aria-label': meta.checked ? '已完成' : '未完成'
              })
            )
          }
          items.push(h('li', { class: meta?.task ? 'md-task-item' : undefined }, blocks))
          cursor = itemClose + 1
        }
        const taskList = !!(token.meta as TaskMeta | null)?.taskList
        if (token.type === 'ordered_list_open') {
          const rawStart = token.attrGet('start')
          const startNumber = typeof rawStart === 'string' && /^\d{1,9}$/.test(rawStart) ? Number(rawStart) : null
          out.push(
            h(
              'ol',
              {
                class: taskList ? 'md-task-list' : undefined,
                ...(startNumber && startNumber !== 1 ? { start: startNumber } : {})
              },
              items
            )
          )
        } else {
          out.push(h('ul', { class: taskList ? 'md-task-list' : undefined }, items))
        }
        i = close + 1
        break
      }
      case 'table_open': {
        const close = findClose(tokens, i, end)
        out.push(renderTable(tokens, i, close))
        i = close + 1
        break
      }
      case 'hr':
        out.push(h('hr'))
        i += 1
        break
      case 'fence':
      case 'code_block': {
        const info = token.type === 'fence' ? token.info.trim() : ''
        const word = info ? info.split(/\s+/)[0] : ''
        const streaming = ctx.streaming && i === ctx.lastContent
        const closed = token.type === 'fence' && isClosedFence(ctx.lines, token)
        const finalUnclosed = !ctx.streaming && !closed
        const canData = word === 'openui-lang' && !finalUnclosed && ctx.dataBlocks < MAX_DATA_BLOCKS
        if (canData) {
          const dataIndex = ctx.dataBlocks
          ctx.dataBlocks += 1
          out.push(
            h('div', { key: `db-${dataIndex}-${i}`, class: 'md-block' }, [
              h(DataBlock, { key: `data-${dataIndex}-${i}`, source: token.content, streaming })
            ])
          )
        } else {
          out.push(
            h('div', { key: `cb-${i}`, class: 'md-block' }, [
              h(CodeBlock, { key: `code-${i}-${word}`, code: token.content, language: word, streaming })
            ])
          )
        }
        i += 1
        break
      }
      case 'html_block':
        if (token.content) out.push(h('p', { class: 'md-plain-block' }, token.content))
        i += 1
        break
      default:
        if (token.content) out.push(h('p', { class: 'md-plain-block' }, token.content))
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

export function renderMarkdown(source: string, streaming = false): VNode {
  const text = typeof source === 'string' ? source : ''
  const fallback = (message: string) =>
    h('div', { class: 'md-fallback' }, [
      h('p', { class: 'md-fallback-note' }, message),
      h('div', { class: 'md-fallback-text' }, text)
    ])

  if (text.length > MAX_SOURCE_LENGTH) return fallback('内容较长，已按纯文本显示。')

  let tokens: Token[]
  try {
    tokens = md.parse(text, {})
  } catch {
    return fallback('内容无法解析，已按纯文本显示。')
  }
  if (countTokens(tokens) > MAX_TOKEN_COUNT) return fallback('内容较长或结构较复杂，已按纯文本显示。')

  prepareTasks(tokens)
  try {
    const children = renderBlocks(tokens, 0, tokens.length, {
      streaming,
      lastContent: lastContentIndex(tokens),
      lines: text.split(/\r?\n/),
      dataBlocks: 0
    })
    return h('div', { class: 'md-content' }, children)
  } catch {
    return fallback('内容无法渲染，已按纯文本显示。')
  }
}

function getCachedBlock(block: string): VNode | null {
  const hit = blockVNodeCache.get(block)
  if (!hit) return null
  // Refresh LRU order.
  blockVNodeCache.delete(block)
  blockVNodeCache.set(block, hit)
  return hit
}

function setCachedBlock(block: string, node: VNode) {
  if (block.length > 8192) return
  if (blockVNodeCache.size >= MAX_BLOCK_CACHE) {
    const oldest = blockVNodeCache.keys().next().value
    if (oldest !== undefined) blockVNodeCache.delete(oldest)
  }
  blockVNodeCache.set(block, node)
}

function renderCommittedBlocks(source: string): VNode {
  const blocks = splitMarkdownBlocks(source)
  if (blocks.length === 0) return h('div', { class: 'md-content' })

  const children: VNode[] = []
  let dataBlocks = 0
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]
    const isData = block.includes('openui-lang')
    if (isData) {
      if (dataBlocks >= MAX_DATA_BLOCKS) {
        children.push(
          h('div', { key: `blk-${i}`, class: 'md-block-wrap' }, [
            h('p', { class: 'md-plain-block' }, block)
          ])
        )
        continue
      }
      dataBlocks += 1
    }
    let node = isData ? null : getCachedBlock(block)
    if (!node) {
      node = renderMarkdown(block, false)
      if (!isData) setCachedBlock(block, node)
    }
    children.push(h('div', { key: `blk-${i}-${block.length}`, class: 'md-block-wrap' }, [node]))
  }
  return h('div', { class: 'md-content md-block-list' }, children)
}

const STREAM_FENCE_OPEN_RE = /^\s*(?:`{3,}|~{3,})[^\n]*$/

/**
 * Block-cached streaming Markdown renderer inspired by OpenChamber's
 * streamTextCommit + AST block cache. Closed blocks are parsed once and reused
 * verbatim; only the trailing uncommitted fragment renders as lightweight text.
 */
export function renderStreamedMarkdown(source: string, streaming = false): VNode {
  const text = typeof source === 'string' ? source : ''
  if (!text) return h('div', { class: 'md-content' })
  if (text.length > MAX_SOURCE_LENGTH || REF_DEF_RE.test(text)) {
    return renderMarkdown(text, streaming)
  }
  if (!streaming) {
    return renderCommittedBlocks(text)
  }

  const committed = commitStreamedText(text)
  const pending = text.slice(committed.length)
  const children: VNodeChild[] = []
  if (committed) {
    children.push(renderCommittedBlocks(committed))
  }
  if (pending && pending.trim().length > 0) {
    const looksLikeOpenFence = STREAM_FENCE_OPEN_RE.test(pending.split('\n')[0] ?? '')
    children.push(
      h(
        'div',
        {
          key: 'stream-tail',
          class: looksLikeOpenFence ? 'md-streaming-tail is-code' : 'md-streaming-tail'
        },
        [pending]
      )
    )
  }
  return h('div', { class: 'md-content md-streaming-wrap' }, children)
}
