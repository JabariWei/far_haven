import React, { useMemo } from 'react'
import katex from 'katex'
import 'katex/dist/katex.min.css'

export interface MathBlockProps {
  source: string
  display?: boolean
}

const ALLOWED_TAGS: ReadonlySet<string> = new Set([
  'span',
  'div',
  'svg',
  'path',
  'line',
  'rect',
  'circle',
  'g',
  'use'
])

const VOID_TAGS: ReadonlySet<string> = new Set(['path', 'line', 'rect', 'circle', 'use'])

const ALLOWED_ATTRS: ReadonlyMap<string, string> = new Map([
  ['class', 'className'],
  ['aria-hidden', 'aria-hidden'],
  ['xmlns', 'xmlns'],
  ['width', 'width'],
  ['height', 'height'],
  ['viewbox', 'viewBox'],
  ['preserveaspectratio', 'preserveAspectRatio'],
  ['d', 'd'],
  ['x', 'x'],
  ['y', 'y'],
  ['x1', 'x1'],
  ['y1', 'y1'],
  ['x2', 'x2'],
  ['y2', 'y2'],
  ['stroke', 'stroke'],
  ['stroke-width', 'strokeWidth'],
  ['fill', 'fill']
])

const ALLOWED_STYLE_PROPS: ReadonlySet<string> = new Set([
  'height',
  'width',
  'min-width',
  'max-width',
  'top',
  'bottom',
  'left',
  'right',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'vertical-align',
  'position',
  'display',
  'text-align',
  'line-height',
  'font-size',
  'font-weight',
  'font-style',
  'color',
  'background-color',
  'border-color',
  'border-style',
  'border-width',
  'border-top-width',
  'border-right-width',
  'border-bottom-width',
  'border-left-width',
  'transform',
  'opacity',
  'overflow',
  'white-space',
  'letter-spacing',
  'text-decoration'
])

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  minus: '\u2212',
  times: '\u00d7',
  divide: '\u00f7',
  middot: '\u00b7',
  plusmn: '\u00b1',
  le: '\u2264',
  ge: '\u2265',
  ne: '\u2260',
  infin: '\u221e',
  hellip: '\u2026',
  larr: '\u2190',
  rarr: '\u2192'
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = parseInt(entity.slice(2), 16)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full
    }
    if (entity.startsWith('#')) {
      const code = parseInt(entity.slice(1), 10)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full
    }
    return NAMED_ENTITIES[entity] ?? full
  })
}

function kebabToCamel(prop: string): string {
  return prop.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
}

function parseSafeStyle(raw: string): React.CSSProperties | undefined {
  const result: Record<string, string> = {}
  let hasAny = false
  for (const part of raw.split(';')) {
    const colon = part.indexOf(':')
    if (colon === -1) continue
    const prop = part.slice(0, colon).trim().toLowerCase()
    const val = part.slice(colon + 1).trim()
    if (!prop || !val || !ALLOWED_STYLE_PROPS.has(prop)) continue
    if (/url\s*\(|expression\s*\(|javascript:|@import/i.test(val)) continue
    result[kebabToCamel(prop)] = val
    hasAny = true
  }
  return hasAny ? (result as React.CSSProperties) : undefined
}

const ATTR_RE = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g

function parseSafeProps(rawAttrs: string, key: number): Record<string, unknown> {
  const props: Record<string, unknown> = { key }
  ATTR_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = ATTR_RE.exec(rawAttrs)) !== null) {
    const name = match[1].toLowerCase()
    const rawVal = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '')
    if (name === 'style') {
      const styleObj = parseSafeStyle(rawVal)
      if (styleObj) props.style = styleObj
      continue
    }
    const mapped = ALLOWED_ATTRS.get(name)
    if (!mapped) continue
    if (mapped === 'aria-hidden') {
      props[mapped] = rawVal === 'true' || rawVal === ''
    } else {
      props[mapped] = rawVal
    }
  }
  return props
}

interface AstFrame {
  tag: string
  props: Record<string, unknown>
  children: React.ReactNode[]
}

const TAG_RE = /<!--[\s\S]*?-->|<\/([a-zA-Z][a-zA-Z0-9:-]*)\s*>|<([a-zA-Z][a-zA-Z0-9:-]*)(\s[^<>]*?)?\s*(\/?)>/g

/**
 * Converts KaTeX's HTML string into React elements using a strict allowlist
 * tokenizer without `dangerouslySetInnerHTML`, `innerHTML`, or `DOMParser`.
 */
function htmlToReact(html: string): React.ReactNode[] {
  const root: AstFrame = { tag: '', props: {}, children: [] }
  const stack: AstFrame[] = [root]
  let lastIndex = 0
  let seq = 0
  TAG_RE.lastIndex = 0

  let match: RegExpExecArray | null
  while ((match = TAG_RE.exec(html)) !== null) {
    if (match.index > lastIndex) {
      const text = decodeEntities(html.slice(lastIndex, match.index))
      if (text) stack[stack.length - 1].children.push(text)
    }
    lastIndex = TAG_RE.lastIndex

    // Comment
    if (match[0].startsWith('<!--')) continue

    const closeTag = match[1]?.toLowerCase()
    if (closeTag) {
      if (!ALLOWED_TAGS.has(closeTag)) continue
      // Pop matching frame if present
      let targetIdx = -1
      for (let i = stack.length - 1; i >= 1; i -= 1) {
        if (stack[i].tag === closeTag) {
          targetIdx = i
          break
        }
      }
      if (targetIdx === -1) continue
      while (stack.length - 1 >= targetIdx) {
        const frame = stack.pop()!
        const el = React.createElement(
          frame.tag,
          frame.props,
          frame.children.length > 0 ? frame.children : undefined
        )
        stack[stack.length - 1].children.push(el)
      }
      continue
    }

    const openTag = match[2]?.toLowerCase()
    if (!openTag || !ALLOWED_TAGS.has(openTag)) continue
    const rawAttrs = match[3] ?? ''
    const selfClosing = match[4] === '/' || VOID_TAGS.has(openTag)
    const props = parseSafeProps(rawAttrs, ++seq)
    if (selfClosing) {
      stack[stack.length - 1].children.push(React.createElement(openTag, props))
    } else {
      stack.push({ tag: openTag, props, children: [] })
    }
  }

  if (lastIndex < html.length) {
    const tail = decodeEntities(html.slice(lastIndex))
    if (tail) stack[stack.length - 1].children.push(tail)
  }

  while (stack.length > 1) {
    const frame = stack.pop()!
    const el = React.createElement(
      frame.tag,
      frame.props,
      frame.children.length > 0 ? frame.children : undefined
    )
    stack[stack.length - 1].children.push(el)
  }

  return root.children
}

export const MathBlock: React.FC<MathBlockProps> = React.memo(function MathBlock({
  source,
  display = false
}) {
  const nodes = useMemo(() => {
    try {
      const html = katex.renderToString(source, {
        displayMode: display,
        throwOnError: false,
        output: 'html'
      })
      return htmlToReact(html)
    } catch {
      return [source]
    }
  }, [source, display])

  if (display) {
    return (
      <div
        className="my-2.5 max-w-full overflow-x-auto rounded-lg px-2 py-1.5 text-center"
        style={{ color: 'var(--surface-foreground)' }}
        role="math"
        aria-label={source}
      >
        {nodes}
      </div>
    )
  }

  return (
    <span className="inline-block max-w-full align-baseline" role="math" aria-label={source}>
      {nodes}
    </span>
  )
})

export default MathBlock
