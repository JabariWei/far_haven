import React, { useEffect, useMemo, useState } from 'react'
import { RiAlertLine, RiArrowUpSLine, RiShieldCheckLine } from '@remixicon/react'
import {
  MAX_WRITE_CHARS,
  MAX_WRITE_LINES,
  buildEditDiff,
  escapeCommandText,
  escapeUnsafeText,
  parseToolInput,
  resolveToolKind,
  singleLine,
  validateToolArgs
} from '@/tool-event'
import { extractToolFilePath, type TurnToolPart } from '@/chat/activity-groups'

const APPROVAL_TIMEOUT_SEC = 120

export interface ChatPermissionDockProps {
  pendingTools: TurnToolPart[]
  scrolledUp: boolean
  disabled: boolean
  onDecision: (id: string, allow: boolean) => void
  onOpenFile?: (path: string) => void
}

export const ChatPermissionDock: React.FC<ChatPermissionDockProps> = ({
  pendingTools,
  scrolledUp,
  disabled,
  onDecision,
  onOpenFile
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  const [rawOpen, setRawOpen] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const currentIndex = useMemo(() => {
    if (pendingTools.length === 0) return 0
    const idx = pendingTools.findIndex((p) => p.tool.id === selectedId)
    return idx >= 0 ? idx : 0
  }, [pendingTools, selectedId])

  const currentPart = pendingTools[currentIndex] ?? pendingTools[0] ?? null

  useEffect(() => {
    if (!currentPart) return
    setCollapsed(false)
    setRawOpen(false)
  }, [currentPart?.tool.id])

  useEffect(() => {
    if (pendingTools.length === 0) return
    setCollapsed(scrolledUp)
  }, [scrolledUp, pendingTools.length])

  useEffect(() => {
    if (pendingTools.length === 0) return
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [pendingTools.length])

  const kind = currentPart ? resolveToolKind(currentPart.tool.name) : 'Other'
  const parsed = useMemo(
    () => parseToolInput(currentPart?.tool.input ?? ''),
    [currentPart?.tool.input]
  )
  const incompleteReason = validateToolArgs(kind, parsed)
  const incomplete = incompleteReason !== ''
  const canDeny = Boolean(currentPart) && !disabled
  const canAllow = canDeny && !incomplete

  const field = (key: string): string | null => {
    if (!parsed.ok || !Object.hasOwn(parsed.data, key)) return null
    const val = parsed.data[key]
    return typeof val === 'string' ? val : null
  }
  const pick = (...keys: string[]): string | null => {
    for (const key of keys) {
      const val = field(key)
      if (val !== null && val.trim() !== '') return val
    }
    return null
  }

  const openablePath = currentPart ? extractToolFilePath(currentPart.tool) : null
  const remainingSec = currentPart
    ? Math.max(0, APPROVAL_TIMEOUT_SEC - Math.floor((nowMs - currentPart.receivedAt) / 1000))
    : APPROVAL_TIMEOUT_SEC

  const summary = useMemo(() => {
    if (!parsed.ok) return 'JSON 参数无效'
    if (kind === 'Bash') return singleLine(escapeCommandText(pick('command') ?? '')) || '未提供命令'
    if (kind === 'Read' || kind === 'Write' || kind === 'Edit') {
      return singleLine(escapeCommandText(pick('file_path', 'path', 'file') ?? '')) || '查看 JSON'
    }
    if (kind === 'Glob' || kind === 'Grep') {
      const pat = pick('pattern') ?? ''
      const p = pick('path') ?? ''
      return singleLine(escapeCommandText(pat + (p ? ` · ${p}` : ''))) || '查看 JSON'
    }
    return singleLine(escapeCommandText(pick('command', 'file_path', 'path', 'pattern') ?? '')) || '查看 JSON'
  }, [kind, parsed])

  const bashCommand = kind === 'Bash' ? pick('command') : null
  const editDiff = useMemo(() => {
    if (kind !== 'Edit') return null
    const oldText = field('old_string') ?? field('old_str') ?? field('oldText')
    const newText = field('new_string') ?? field('new_str') ?? field('newText')
    if (oldText === null && newText === null) return null
    return buildEditDiff(oldText ?? '', newText ?? '')
  }, [kind, parsed])
  const writePreview = useMemo(() => {
    if (kind !== 'Write') return null
    const content = field('content') ?? field('contents') ?? field('text')
    if (content === null) return null
    const lines = content.split('\n')
    let shown = lines.slice(0, MAX_WRITE_LINES).join('\n')
    let truncated = lines.length > MAX_WRITE_LINES
    if (shown.length > MAX_WRITE_CHARS) {
      shown = shown.slice(0, MAX_WRITE_CHARS)
      truncated = true
    }
    return { text: escapeUnsafeText(shown), truncated }
  }, [kind, parsed])

  const hasRichPreview =
    !incomplete &&
    ((kind === 'Bash' && bashCommand !== null) ||
      (kind === 'Edit' && Boolean(editDiff?.rows.length)) ||
      (kind === 'Write' && Boolean(writePreview)))

  useEffect(() => {
    if (!currentPart || collapsed || disabled) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      if (event.key === 'Enter' && canAllow) {
        event.preventDefault()
        event.stopPropagation()
        onDecision(currentPart.tool.id, true)
      } else if (event.key === 'Backspace' && canDeny) {
        event.preventDefault()
        event.stopPropagation()
        onDecision(currentPart.tool.id, false)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [canAllow, canDeny, collapsed, currentPart, disabled, onDecision])

  if (!currentPart) return null

  return (
    <section
      className="overflow-hidden rounded-xl border backdrop-blur-md"
      style={{
        borderColor: 'color-mix(in srgb, var(--status-warning) 45%, var(--interactive-border))',
        backgroundColor: 'color-mix(in srgb, var(--surface-elevated) 92%, transparent)',
        boxShadow: 'var(--oc-elevation-floating)'
      }}
      role="region"
      aria-label="工具审批栏"
    >
      <header
        className="flex min-h-10 items-center gap-2 px-3 py-1.5"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--status-warning) 10%, transparent)'
        }}
      >
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          aria-expanded={!collapsed}
        >
          <RiShieldCheckLine
            className="h-4 w-4 shrink-0 animate-pulse"
            style={{ color: 'var(--status-warning)' }}
          />
          <span
            className="shrink-0 font-semibold"
            style={{
              fontSize: 'var(--text-meta, 12px)',
              color: 'var(--surface-foreground)'
            }}
          >
            需要审批
          </span>
          <span
            className="rounded px-1.5 py-0.5 font-mono"
            style={{
              fontSize: 'var(--text-micro, 11px)',
              backgroundColor: 'var(--surface-muted)',
              color: 'var(--surface-foreground)'
            }}
          >
            {currentPart.tool.name}
          </span>
          {pendingTools.length > 1 && (
            <span
              className="tabular-nums"
              style={{
                fontSize: 'var(--text-micro, 11px)',
                color: 'var(--surface-muted-foreground)'
              }}
            >
              {currentIndex + 1} / {pendingTools.length}
            </span>
          )}
          <span
            className="ml-auto shrink-0 tabular-nums"
            style={{
              fontSize: 'var(--text-micro, 11px)',
              color: remainingSec <= 20 ? 'var(--status-error)' : 'var(--surface-muted-foreground)',
              fontWeight: remainingSec <= 20 ? 600 : 400
            }}
          >
            {remainingSec}s
          </span>
          <RiArrowUpSLine
            className="h-4 w-4 shrink-0 transition-transform duration-150"
            style={{
              color: 'var(--surface-muted-foreground)',
              transform: collapsed ? 'rotate(180deg)' : 'rotate(0deg)'
            }}
          />
        </button>

        {pendingTools.length > 1 && (
          <div className="flex items-center gap-1" role="tablist" aria-label="待审批列表">
            {pendingTools.map((entry, idx) => (
              <button
                key={entry.tool.id}
                type="button"
                role="tab"
                aria-selected={idx === currentIndex}
                onClick={() => {
                  setSelectedId(entry.tool.id)
                  setCollapsed(false)
                }}
                className="h-2 w-2 rounded-full transition-colors"
                style={{
                  backgroundColor:
                    idx === currentIndex
                      ? 'var(--primary-base)'
                      : 'var(--interactive-border)'
                }}
                aria-label={`选择第 ${idx + 1} 项审批`}
              />
            ))}
          </div>
        )}
      </header>

      {!collapsed && (
        <div
          className="flex max-h-[34vh] flex-col gap-2 overflow-y-auto border-t px-3 py-2.5"
          style={{ borderColor: 'var(--interactive-border)' }}
        >
          <div className="flex items-center gap-2">
            {openablePath && onOpenFile ? (
              <button
                type="button"
                onClick={() => onOpenFile(openablePath)}
                className="min-w-0 flex-1 truncate bg-transparent p-0 text-left font-mono hover:underline"
                style={{
                  fontSize: 'var(--text-meta, 12px)',
                  color: 'var(--primary-base)'
                }}
              >
                {summary}
              </button>
            ) : (
              <span
                className="min-w-0 flex-1 truncate font-mono"
                style={{
                  fontSize: 'var(--text-meta, 12px)',
                  color: 'var(--surface-foreground)'
                }}
              >
                {summary}
              </span>
            )}
            {hasRichPreview && (
              <button
                type="button"
                onClick={() => setRawOpen((v) => !v)}
                className="shrink-0 rounded border px-2 py-0.5 transition-colors hover:bg-[var(--interactive-hover)]"
                style={{
                  borderColor: 'var(--interactive-border)',
                  fontSize: 'var(--text-micro, 11px)',
                  color: 'var(--surface-muted-foreground)'
                }}
              >
                {rawOpen ? '隐藏 JSON' : 'JSON'}
              </button>
            )}
          </div>

          {kind === 'Bash' && (
            <div
              className="flex items-center gap-1.5 rounded-md px-2 py-1"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--status-warning) 10%, transparent)',
                fontSize: 'var(--text-micro, 11px)',
                color: 'var(--surface-foreground)'
              }}
            >
              <RiAlertLine className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--status-warning)' }} />
              <span>将在沙箱内以 <code>abc</code> 用户执行，请确认后放行。</span>
            </div>
          )}

          {kind === 'Bash' && bashCommand !== null && (
            <pre
              className="m-0 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border px-2.5 py-2 font-mono"
              style={{
                borderColor: 'var(--interactive-border)',
                backgroundColor: 'var(--surface-muted)',
                fontSize: 'var(--text-code, 12px)'
              }}
            >
              {escapeCommandText(bashCommand)}
            </pre>
          )}

          {kind === 'Edit' && editDiff && editDiff.rows.length > 0 && (
            <div
              className="max-h-40 overflow-auto rounded-md border py-1 font-mono"
              style={{
                borderColor: 'var(--interactive-border)',
                backgroundColor: 'var(--surface-muted)',
                fontSize: 'var(--text-code, 12px)'
              }}
            >
              {editDiff.rows.map((row, idx) => (
                <div
                  key={idx}
                  className="flex px-2 whitespace-pre"
                  style={{
                    backgroundColor:
                      row.kind === 'add'
                        ? 'color-mix(in srgb, var(--status-success) 13%, transparent)'
                        : row.kind === 'del'
                          ? 'color-mix(in srgb, var(--status-error) 13%, transparent)'
                          : undefined
                  }}
                >
                  <span className="w-4 shrink-0 opacity-70">{row.marker}</span>
                  <span>{row.text}</span>
                </div>
              ))}
            </div>
          )}

          {kind === 'Write' && writePreview?.text && (
            <pre
              className="m-0 max-h-40 overflow-auto rounded-md border px-2.5 py-2 font-mono"
              style={{
                borderColor: 'var(--interactive-border)',
                backgroundColor: 'var(--surface-muted)',
                fontSize: 'var(--text-code, 12px)'
              }}
            >
              {writePreview.text}
            </pre>
          )}

          {(!hasRichPreview || rawOpen) && (
            <pre
              className="m-0 max-h-40 overflow-auto rounded-md border px-2.5 py-2 font-mono"
              style={{
                borderColor: 'var(--interactive-border)',
                backgroundColor: 'var(--surface-muted)',
                fontSize: 'var(--text-code, 12px)'
              }}
            >
              {escapeUnsafeText(currentPart.tool.input)}
            </pre>
          )}

          {incomplete && (
            <p
              className="m-0"
              style={{
                fontSize: 'var(--text-meta, 12px)',
                color: 'var(--status-error)'
              }}
            >
              {incompleteReason} — 仅可拒绝。
            </p>
          )}
        </div>
      )}

      <footer
        className="flex items-center justify-between gap-2 border-t px-3 py-2"
        style={{
          borderColor: 'var(--interactive-border)',
          backgroundColor: 'var(--surface-muted)'
        }}
      >
        <span
          className="hidden sm:inline"
          style={{
            fontSize: 'var(--text-micro, 11px)',
            color: 'var(--surface-muted-foreground)'
          }}
        >
          Alt+Enter 放行 · Alt+Backspace 拒绝
        </span>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            disabled={!canDeny}
            onClick={() => onDecision(currentPart.tool.id, false)}
            className="h-8 rounded-lg border px-3 font-medium transition-colors hover:bg-[var(--interactive-hover)] disabled:cursor-not-allowed disabled:opacity-45"
            style={{
              borderColor: 'var(--interactive-border)',
              backgroundColor: 'var(--surface-elevated)',
              color: 'var(--surface-foreground)',
              fontSize: 'var(--text-meta, 12px)'
            }}
          >
            拒绝
          </button>
          <button
            type="button"
            disabled={!canAllow}
            onClick={() => onDecision(currentPart.tool.id, true)}
            className="h-8 rounded-lg px-3.5 font-medium transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
            style={{
              backgroundColor: 'var(--primary-base)',
              color: 'var(--primary-foreground, #ffffff)',
              fontSize: 'var(--text-meta, 12px)',
              boxShadow: 'var(--oc-elevation-button)'
            }}
          >
            单次放行
          </button>
        </div>
      </footer>
    </section>
  )
}

export default ChatPermissionDock
