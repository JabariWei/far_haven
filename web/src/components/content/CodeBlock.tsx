import React, { useEffect, useMemo, useRef, useState } from 'react'
import { RiArrowDownSLine, RiCheckLine, RiFileCopyLine } from '@remixicon/react'
import {
  highlightCode,
  isPlainLanguage,
  looksLikeDiff,
  parseDiff,
  type CodeToken,
  type DiffResult
} from '@/content/highlight'
import { useWorkbenchUiStore } from '@/store/workbenchUiStore'

export interface CodeBlockProps {
  code: string
  language?: string
  streaming?: boolean
}

const COPY_RESET_MS = 1800

function tokenColorStyle(cls: string): React.CSSProperties | undefined {
  if (!cls) return undefined
  if (cls.includes('hljs-comment') || cls.includes('hljs-quote')) {
    return { color: 'var(--surface-muted-foreground)', fontStyle: 'italic' }
  }
  if (
    cls.includes('hljs-keyword') ||
    cls.includes('hljs-literal') ||
    cls.includes('hljs-name') ||
    cls.includes('hljs-tag') ||
    cls.includes('hljs-selector-tag') ||
    cls.includes('hljs-doctag')
  ) {
    return { color: 'var(--primary-base)' }
  }
  if (
    cls.includes('hljs-string') ||
    cls.includes('hljs-regexp') ||
    cls.includes('hljs-addition') ||
    cls.includes('hljs-attribute') ||
    cls.includes('hljs-template-tag')
  ) {
    return { color: 'var(--status-success)' }
  }
  if (
    cls.includes('hljs-number') ||
    cls.includes('hljs-symbol') ||
    cls.includes('hljs-bullet') ||
    cls.includes('hljs-variable') ||
    cls.includes('hljs-template-variable') ||
    cls.includes('hljs-attr') ||
    cls.includes('hljs-property') ||
    cls.includes('hljs-meta')
  ) {
    return { color: 'var(--status-warning)' }
  }
  if (cls.includes('hljs-deletion')) {
    return { color: 'var(--status-error)' }
  }
  if (
    cls.includes('hljs-title') ||
    cls.includes('hljs-section') ||
    cls.includes('hljs-built_in') ||
    cls.includes('hljs-type') ||
    cls.includes('hljs-params')
  ) {
    return { color: 'color-mix(in srgb, var(--primary-base) 75%, var(--surface-foreground))' }
  }
  if (cls.includes('hljs-emphasis')) return { fontStyle: 'italic' }
  if (cls.includes('hljs-strong')) return { fontWeight: 600 }
  return undefined
}

function legacyCopy(text: string): boolean {
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.setAttribute('aria-hidden', 'true')
  area.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0;pointer-events:none'
  document.body.appendChild(area)
  let ok = false
  try {
    area.select()
    ok = document.execCommand('copy')
  } catch {
    ok = false
  } finally {
    area.remove()
  }
  return ok
}

export const CodeBlock: React.FC<CodeBlockProps> = React.memo(function CodeBlock({
  code,
  language = '',
  streaming = false
}) {
  const [collapsed, setCollapsed] = useState(false)
  const [copyState, setCopyState] = useState<'idle' | 'ok' | 'fail'>('idle')
  const codeBlockLineWrap = useWorkbenchUiStore((s) => s.codeBlockLineWrap)
  const copyTimerRef = useRef<number | undefined>(undefined)
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      if (copyTimerRef.current !== undefined) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (copyTimerRef.current !== undefined) {
      window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = undefined
    }
    setCopyState('idle')
  }, [code])

  const rawLanguage = language.trim().toLowerCase()
  const diffMode = useMemo(() => {
    if (rawLanguage === 'diff' || rawLanguage === 'patch') return true
    if (!isPlainLanguage(rawLanguage)) return false
    return looksLikeDiff(code)
  }, [code, rawLanguage])

  const diff = useMemo<DiffResult | null>(
    () => (diffMode ? parseDiff(code) : null),
    [code, diffMode]
  )

  const highlighted = useMemo<CodeToken[] | null>(() => {
    if (collapsed || diffMode) return null
    return highlightCode(code, rawLanguage, streaming)
  }, [code, collapsed, diffMode, rawLanguage, streaming])

  const displayLanguage = diffMode
    ? rawLanguage === 'patch'
      ? 'patch'
      : 'diff'
    : rawLanguage
      ? rawLanguage.slice(0, 24)
      : 'text'

  const handleCopy = async () => {
    if (copyTimerRef.current !== undefined) {
      window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = undefined
    }
    let ok = false
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code)
        ok = true
      }
    } catch {
      ok = false
    }
    if (!aliveRef.current) return
    if (!ok) ok = legacyCopy(code)
    setCopyState(ok ? 'ok' : 'fail')
    copyTimerRef.current = window.setTimeout(() => {
      if (aliveRef.current) setCopyState('idle')
    }, COPY_RESET_MS)
  }

  return (
    <section
      className="my-2 w-full min-w-0 max-w-full overflow-hidden rounded-xl border"
      style={{
        borderColor: 'var(--interactive-border)',
        backgroundColor: 'var(--surface-muted)',
        color: 'var(--surface-foreground)'
      }}
      aria-label={`${displayLanguage} 代码块`}
    >
      <header
        className="flex min-h-9 items-center justify-between gap-2 px-3 py-1.5"
        style={{
          borderBottom: collapsed ? 'none' : '1px solid var(--interactive-border)',
          backgroundColor: 'var(--surface-elevated)'
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="truncate font-mono font-medium"
            style={{
              fontSize: 'var(--text-meta, 12px)',
              color: 'var(--surface-muted-foreground)'
            }}
            title={displayLanguage}
          >
            {displayLanguage}
          </span>
          {diff && (
            <span
              className="inline-flex items-center gap-1.5 font-mono tabular-nums"
              style={{ fontSize: 'var(--text-micro, 11px)' }}
            >
              <span style={{ color: 'var(--status-success)' }}>+{diff.additions}</span>
              <span style={{ color: 'var(--status-error)' }}>-{diff.deletions}</span>
            </span>
          )}
          {streaming && (
            <span
              className="inline-flex items-center gap-1"
              style={{
                fontSize: 'var(--text-micro, 11px)',
                color: 'var(--surface-muted-foreground)'
              }}
            >
              <span
                className="h-1.5 w-1.5 animate-pulse rounded-full"
                style={{ backgroundColor: 'var(--primary-base)' }}
              />
              输出中
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex h-7 items-center gap-1 rounded-md px-2 transition-colors hover:bg-[var(--interactive-hover)]"
            style={{
              fontSize: 'var(--text-meta, 12px)',
              color:
                copyState === 'ok'
                  ? 'var(--primary-base)'
                  : copyState === 'fail'
                    ? 'var(--status-error)'
                    : 'var(--surface-muted-foreground)'
            }}
            aria-label={copyState === 'ok' ? '已复制' : '复制代码'}
          >
            {copyState === 'ok' ? (
              <RiCheckLine className="h-3.5 w-3.5" />
            ) : (
              <RiFileCopyLine className="h-3.5 w-3.5" />
            )}
            <span>{copyState === 'ok' ? '已复制' : copyState === 'fail' ? '失败' : '复制'}</span>
          </button>
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="inline-flex h-7 items-center gap-0.5 rounded-md px-1.5 transition-colors hover:bg-[var(--interactive-hover)]"
            style={{
              fontSize: 'var(--text-meta, 12px)',
              color: 'var(--surface-muted-foreground)'
            }}
            aria-expanded={!collapsed}
            aria-label={collapsed ? '展开代码块' : '收起代码块'}
          >
            <RiArrowDownSLine
              className="h-3.5 w-3.5 transition-transform duration-150"
              style={{ transform: collapsed ? 'rotate(-90deg)' : 'rotate(0deg)' }}
            />
          </button>
        </div>
      </header>

      {!collapsed && (
        <div className="min-w-0">
          {diff ? (
            <>
              <div
                className="max-w-full overflow-x-auto overscroll-x-contain py-1 font-mono"
                style={{ fontSize: 'var(--text-code, 12.5px)', lineHeight: '1.6' }}
                tabIndex={0}
                role="group"
                aria-label={`${displayLanguage} 差异`}
              >
                <div className="w-max min-w-full">
                  {diff.visibleLines.map((line, idx) => {
                    const bg =
                      line.kind === 'add'
                        ? 'color-mix(in srgb, var(--status-success) 13%, transparent)'
                        : line.kind === 'del'
                          ? 'color-mix(in srgb, var(--status-error) 13%, transparent)'
                          : line.kind === 'hunk'
                            ? 'color-mix(in srgb, var(--primary-base) 8%, transparent)'
                            : undefined
                    const signColor =
                      line.kind === 'add'
                        ? 'var(--status-success)'
                        : line.kind === 'del'
                          ? 'var(--status-error)'
                          : 'var(--surface-muted-foreground)'
                    return (
                      <div
                        key={idx}
                        className="flex min-w-full items-start pr-4"
                        style={{ backgroundColor: bg }}
                      >
                        <span
                          className="w-8 shrink-0 select-none text-center font-medium"
                          style={{ color: signColor }}
                          aria-hidden="true"
                        >
                          {line.sign}
                        </span>
                        <span
                          className={
                            codeBlockLineWrap
                              ? 'flex-1 whitespace-pre-wrap break-all'
                              : 'flex-1 whitespace-pre'
                          }
                          style={{
                            tabSize: 2,
                            color:
                              line.kind === 'meta'
                                ? 'var(--surface-muted-foreground)'
                                : 'var(--surface-foreground)'
                          }}
                        >
                          {line.text}
                        </span>
                      </div>
                    )
                  })}
                </div>
              </div>
              {diff.truncated && (
                <p
                  className="px-3 py-1.5"
                  style={{
                    borderTop: '1px solid var(--interactive-border)',
                    fontSize: 'var(--text-micro, 11px)',
                    color: 'var(--surface-muted-foreground)'
                  }}
                >
                  仅展示前 {diff.visibleLines.length} 行，点击复制可获取完整差异。
                </p>
              )}
            </>
          ) : (
            <pre
              className="m-0 overflow-x-auto overscroll-x-contain px-4 py-3 font-mono"
              style={{
                fontSize: 'var(--text-code, 12.5px)',
                lineHeight: '1.65',
                tabSize: 2
              }}
              tabIndex={0}
            >
              <code
                className={
                  codeBlockLineWrap
                    ? 'whitespace-pre-wrap break-all font-mono'
                    : 'whitespace-pre font-mono'
                }
              >
                {highlighted
                  ? highlighted.map((token, idx) =>
                      token.cls ? (
                        <span key={idx} style={tokenColorStyle(token.cls)}>
                          {token.text}
                        </span>
                      ) : (
                        <React.Fragment key={idx}>{token.text}</React.Fragment>
                      )
                    )
                  : code}
              </code>
            </pre>
          )}
        </div>
      )}
    </section>
  )
})

export default CodeBlock
