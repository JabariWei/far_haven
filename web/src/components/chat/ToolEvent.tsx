import React, { useEffect, useMemo, useState } from 'react'
import {
  RiAlertLine,
  RiArrowDownSLine,
  RiCheckLine,
  RiCloseCircleLine,
  RiFileEditLine,
  RiFileTextLine,
  RiLoader4Line,
  RiSearchLine,
  RiTerminalBoxLine,
  RiToolsLine
} from '@remixicon/react'
import {
  MAX_WRITE_CHARS,
  MAX_WRITE_LINES,
  STATUS_LABEL,
  buildEditDiff,
  escapeCommandText,
  escapeUnsafeText,
  parseToolInput,
  resolveToolKind,
  singleLine,
  validateToolArgs,
  type ToolKind,
  type ToolStatus
} from '@/tool-event'
import { extractToolFilePath } from '@/chat/activity-groups'

export interface ToolEventData {
  id: string
  name: string
  status: ToolStatus
  input: string
  output: string
}

export interface ToolEventProps {
  tool: ToolEventData
  disabled: boolean
  compact?: boolean
  hideDecisionFooter?: boolean
  onDecision?: (id: string, allow: boolean) => void
  onOpenFile?: (path: string) => void
}

function ToolIcon({ kind }: { kind: ToolKind }) {
  const cls = 'h-3.5 w-3.5 shrink-0'
  const style = { color: 'var(--tools-icon, var(--surface-muted-foreground))' }
  switch (kind) {
    case 'Bash':
      return <RiTerminalBoxLine className={cls} style={style} />
    case 'Read':
      return <RiFileTextLine className={cls} style={style} />
    case 'Write':
    case 'Edit':
      return <RiFileEditLine className={cls} style={style} />
    case 'Glob':
    case 'Grep':
      return <RiSearchLine className={cls} style={style} />
    default:
      return <RiToolsLine className={cls} style={style} />
  }
}

function statusColor(status: ToolStatus): string {
  switch (status) {
    case 'pending':
      return 'var(--status-warning)'
    case 'running':
      return 'var(--primary-base)'
    case 'success':
      return 'var(--status-success)'
    case 'failed':
      return 'var(--status-error)'
    case 'denied':
      return 'var(--surface-muted-foreground)'
  }
}

export const ToolEvent: React.FC<ToolEventProps> = React.memo(function ToolEvent({
  tool,
  disabled,
  compact = false,
  hideDecisionFooter = false,
  onDecision,
  onOpenFile
}) {
  const isTerminal =
    tool.status === 'success' || tool.status === 'failed' || tool.status === 'denied'
  const [collapsed, setCollapsed] = useState(isTerminal)
  const [locked, setLocked] = useState(false)
  const [decision, setDecision] = useState<'allow' | 'deny' | null>(null)

  useEffect(() => {
    setCollapsed(isTerminal)
    if (tool.status === 'pending') {
      setLocked(false)
      setDecision(null)
    }
  }, [tool.id, tool.status, isTerminal])

  const toolKind = useMemo<ToolKind>(() => resolveToolKind(tool.name), [tool.name])
  const toolLabel =
    toolKind !== 'Other'
      ? toolKind
      : escapeUnsafeText(tool.name.trim()).slice(0, 32) || '工具'
  const statusLabel = Object.hasOwn(STATUS_LABEL, tool.status)
    ? STATUS_LABEL[tool.status]
    : escapeUnsafeText(String(tool.status).slice(0, 24))

  const parsed = useMemo(() => parseToolInput(tool.input), [tool.input])
  const field = (key: string): string | null => {
    if (!parsed.ok || !Object.hasOwn(parsed.data, key)) return null
    const value = parsed.data[key]
    return typeof value === 'string' ? value : null
  }
  const pick = (...keys: string[]): string | null => {
    for (const key of keys) {
      const value = field(key)
      if (value !== null && value.trim() !== '') return value
    }
    return null
  }

  const incompleteReason = useMemo(() => validateToolArgs(toolKind, parsed), [parsed, toolKind])
  const incomplete = incompleteReason !== ''

  const summary = useMemo(() => {
    if (!parsed.ok) return 'JSON 参数无效'
    let text = ''
    if (toolKind === 'Bash') {
      text = pick('command') ?? ''
    } else if (toolKind === 'Read' || toolKind === 'Write' || toolKind === 'Edit') {
      text = pick('file_path', 'path', 'file') ?? ''
    } else if (toolKind === 'Glob' || toolKind === 'Grep') {
      const pattern = pick('pattern') ?? ''
      const path = pick('path') ?? ''
      text = pattern + (path ? ` · ${path}` : '')
    } else {
      text = pick('command', 'file_path', 'path', 'pattern') ?? ''
    }
    if (!text) return toolKind === 'Bash' ? '未提供命令' : '查看原始输入'
    return singleLine(escapeCommandText(text))
  }, [parsed, toolKind])

  const openablePath = useMemo(() => extractToolFilePath(tool), [tool])
  const bashCommand = toolKind === 'Bash' ? pick('command') : null
  const bashCommandText = bashCommand === null ? '' : escapeCommandText(bashCommand)

  const editDiff = useMemo(() => {
    if (toolKind !== 'Edit') return null
    const oldText = field('old_string') ?? field('old_str') ?? field('oldText')
    const newText = field('new_string') ?? field('new_str') ?? field('newText')
    if (oldText === null && newText === null) return null
    return buildEditDiff(oldText ?? '', newText ?? '')
  }, [parsed, toolKind])

  const writePreview = useMemo(() => {
    if (toolKind !== 'Write') return null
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
  }, [parsed, toolKind])

  const hasRichPreview =
    !incomplete &&
    ((toolKind === 'Bash' && bashCommand !== null) ||
      (toolKind === 'Edit' && Boolean(editDiff?.rows.length)) ||
      (toolKind === 'Write' && Boolean(writePreview)))

  const [rawOpen, setRawOpen] = useState(!hasRichPreview)
  useEffect(() => {
    if (!hasRichPreview || incomplete) setRawOpen(true)
  }, [tool.id, hasRichPreview, incomplete])

  const canDeny = tool.status === 'pending' && !disabled && !locked
  const canAllow = canDeny && !incomplete
  const bodyVisible = tool.status === 'pending' || !collapsed
  const canToggle = tool.status !== 'pending'
  const showOutput = isTerminal || (tool.status === 'running' && tool.output !== '')
  const color = statusColor(tool.status)

  const handleDecide = (allow: boolean) => {
    if (allow ? !canAllow : !canDeny) return
    setLocked(true)
    setDecision(allow ? 'allow' : 'deny')
    onDecision?.(tool.id, allow)
  }

  return (
    <article
      data-tool-id={tool.id}
      className="min-w-0 max-w-full overflow-hidden rounded-lg border transition-colors"
      style={{
        borderColor: 'var(--tools-border, var(--interactive-border))',
        backgroundColor: 'var(--surface-elevated)',
        color: 'var(--surface-foreground)'
      }}
      aria-label={`${toolLabel} 工具调用`}
    >
      <header
        className={`flex min-w-0 items-center justify-between gap-2 ${
          compact ? 'min-h-8 px-2.5 py-1' : 'min-h-9 px-3 py-1.5'
        }`}
        style={{
          backgroundColor: 'var(--surface-muted)',
          borderBottom: bodyVisible
            ? '1px solid var(--tools-border, var(--interactive-border))'
            : 'none'
        }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <ToolIcon kind={toolKind} />
          <span
            className="shrink-0 rounded px-1.5 py-0.5 font-mono font-semibold"
            style={{
              fontSize: 'var(--text-micro, 11px)',
              backgroundColor: 'var(--surface-background)',
              color: 'var(--surface-foreground)'
            }}
          >
            {toolLabel}
          </span>
          {openablePath && onOpenFile ? (
            <button
              type="button"
              onClick={() => onOpenFile(openablePath)}
              className="min-w-0 truncate bg-transparent p-0 text-left font-mono hover:underline"
              style={{
                fontSize: 'var(--text-meta, 12px)',
                color: 'var(--primary-base)'
              }}
              title={`打开 ${openablePath}`}
            >
              {summary}
            </button>
          ) : (
            <span
              className="min-w-0 truncate font-mono"
              style={{
                fontSize: 'var(--text-meta, 12px)',
                color: 'var(--surface-muted-foreground)'
              }}
              title={summary}
            >
              {summary}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium"
            style={{
              fontSize: 'var(--text-micro, 11px)',
              color,
              backgroundColor: `color-mix(in srgb, ${color} 12%, transparent)`
            }}
          >
            {tool.status === 'running' ? (
              <RiLoader4Line className="h-3 w-3 animate-spin" />
            ) : tool.status === 'success' ? (
              <RiCheckLine className="h-3 w-3" />
            ) : tool.status === 'failed' ? (
              <RiCloseCircleLine className="h-3 w-3" />
            ) : (
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: color }}
              />
            )}
            <span>{statusLabel}</span>
          </span>
          {canToggle && (
            <button
              type="button"
              onClick={() => setCollapsed((v) => !v)}
              className="inline-flex h-6 w-6 items-center justify-center rounded transition-colors hover:bg-[var(--interactive-hover)]"
              style={{ color: 'var(--surface-muted-foreground)' }}
              aria-expanded={bodyVisible}
              aria-label={bodyVisible ? `收起 ${toolLabel}` : `展开 ${toolLabel}`}
            >
              <RiArrowDownSLine
                className="h-3.5 w-3.5 transition-transform duration-150"
                style={{ transform: bodyVisible ? 'rotate(0deg)' : 'rotate(-90deg)' }}
              />
            </button>
          )}
        </div>
      </header>

      {bodyVisible && (
        <div
          className="flex max-h-[40vh] flex-col gap-2.5 overflow-auto overscroll-contain p-3"
          style={{ backgroundColor: 'var(--surface-elevated)' }}
        >
          {toolKind === 'Bash' && (
            <>
              <div
                className="flex items-start gap-2 rounded-md border px-2.5 py-1.5"
                style={{
                  borderColor: 'color-mix(in srgb, var(--status-warning) 35%, transparent)',
                  backgroundColor: 'color-mix(in srgb, var(--status-warning) 10%, transparent)',
                  fontSize: 'var(--text-meta, 12px)',
                  color: 'var(--surface-foreground)'
                }}
                role="note"
              >
                <RiAlertLine
                  className="mt-0.5 h-3.5 w-3.5 shrink-0"
                  style={{ color: 'var(--status-warning)' }}
                />
                <span>
                  <strong>Bash</strong> 将在沙箱实例中以 <code>abc</code> 用户执行。
                </span>
              </div>
              {bashCommand !== null && (
                <pre
                  className="m-0 whitespace-pre-wrap break-words rounded-md border px-2.5 py-2 font-mono"
                  style={{
                    borderColor: 'var(--interactive-border)',
                    backgroundColor: 'var(--surface-muted)',
                    fontSize: 'var(--text-code, 12px)',
                    lineHeight: '1.55'
                  }}
                >
                  {bashCommandText}
                </pre>
              )}
            </>
          )}

          {toolKind === 'Edit' && editDiff && editDiff.rows.length > 0 && (
            <div
              className="max-w-full overflow-x-auto rounded-md border py-1 font-mono"
              style={{
                borderColor: 'var(--interactive-border)',
                backgroundColor: 'var(--surface-muted)',
                fontSize: 'var(--text-code, 12px)',
                lineHeight: '1.55'
              }}
            >
              {editDiff.rows.map((row, idx) => (
                <div
                  key={idx}
                  className="flex min-w-full px-2 whitespace-pre"
                  style={{
                    backgroundColor:
                      row.kind === 'add'
                        ? 'color-mix(in srgb, var(--status-success) 13%, transparent)'
                        : row.kind === 'del'
                          ? 'color-mix(in srgb, var(--status-error) 13%, transparent)'
                          : undefined
                  }}
                >
                  <span
                    className="w-4 shrink-0 select-none"
                    style={{
                      color:
                        row.kind === 'add'
                          ? 'var(--status-success)'
                          : row.kind === 'del'
                            ? 'var(--status-error)'
                            : 'var(--surface-muted-foreground)'
                    }}
                  >
                    {row.marker}
                  </span>
                  <span>{row.text}</span>
                </div>
              ))}
            </div>
          )}

          {toolKind === 'Write' && writePreview?.text && (
            <pre
              className="m-0 overflow-x-auto rounded-md border px-2.5 py-2 font-mono"
              style={{
                borderColor: 'var(--interactive-border)',
                backgroundColor: 'var(--surface-muted)',
                fontSize: 'var(--text-code, 12px)',
                lineHeight: '1.55'
              }}
            >
              {writePreview.text}
            </pre>
          )}

          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <span
                style={{
                  fontSize: 'var(--text-micro, 11px)',
                  color: 'var(--surface-muted-foreground)'
                }}
              >
                {incomplete ? `参数不完整：${incompleteReason}` : '输入参数 JSON'}
              </span>
              {hasRichPreview && (
                <button
                  type="button"
                  onClick={() => setRawOpen((v) => !v)}
                  className="rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--interactive-hover)]"
                  style={{
                    fontSize: 'var(--text-micro, 11px)',
                    color: 'var(--surface-muted-foreground)'
                  }}
                >
                  {rawOpen ? '隐藏 JSON' : '查看 JSON'}
                </button>
              )}
            </div>
            {(rawOpen || !hasRichPreview) && (
              <pre
                className="m-0 overflow-x-auto rounded-md border px-2.5 py-2 font-mono"
                style={{
                  borderColor: 'var(--interactive-border)',
                  backgroundColor: 'var(--surface-muted)',
                  fontSize: 'var(--text-code, 12px)',
                  lineHeight: '1.55'
                }}
              >
                {escapeUnsafeText(tool.input)}
              </pre>
            )}
          </div>

          {showOutput && (
            <div className="flex flex-col gap-1">
              <span
                style={{
                  fontSize: 'var(--text-micro, 11px)',
                  color: 'var(--surface-muted-foreground)'
                }}
              >
                输出结果
              </span>
              {tool.output ? (
                <pre
                  className="m-0 whitespace-pre-wrap break-words rounded-md border px-2.5 py-2 font-mono"
                  style={{
                    borderColor: 'var(--interactive-border)',
                    backgroundColor: 'var(--surface-muted)',
                    fontSize: 'var(--text-code, 12px)',
                    lineHeight: '1.55'
                  }}
                >
                  {escapeUnsafeText(tool.output)}
                </pre>
              ) : (
                <p
                  className="m-0"
                  style={{
                    fontSize: 'var(--text-meta, 12px)',
                    color: 'var(--surface-muted-foreground)'
                  }}
                >
                  无输出。
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {tool.status === 'pending' && !hideDecisionFooter && (
        <footer
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
          style={{
            borderTop: '1px solid var(--tools-border, var(--interactive-border))',
            backgroundColor: 'var(--surface-muted)'
          }}
        >
          <span
            style={{
              fontSize: 'var(--text-micro, 11px)',
              color: locked
                ? 'var(--surface-foreground)'
                : incomplete
                  ? 'var(--status-warning)'
                  : 'var(--surface-muted-foreground)'
            }}
          >
            {locked && decision
              ? decision === 'allow'
                ? '已单次放行，等待执行…'
                : '已拒绝，等待返回结果…'
              : incomplete
                ? `${incompleteReason} — 仅可拒绝。`
                : '120 秒无操作将自动拒绝，本次授权仅生效一次。'}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!canDeny}
              onClick={() => handleDecide(false)}
              className="h-7 rounded-md border px-2.5 font-medium transition-colors hover:bg-[var(--interactive-hover)] disabled:cursor-not-allowed disabled:opacity-45"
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
              onClick={() => handleDecide(true)}
              className="h-7 rounded-md px-2.5 font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45"
              style={{
                backgroundColor: 'var(--primary-base)',
                color: 'var(--primary-foreground, #ffffff)',
                fontSize: 'var(--text-meta, 12px)'
              }}
            >
              单次放行
            </button>
          </div>
        </footer>
      )}
    </article>
  )
})

export default ToolEvent
