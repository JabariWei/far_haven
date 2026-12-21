import React, { useEffect, useMemo, useState } from 'react'
import { RiLoader4Line, RiShieldCheckLine, RiSparklingLine } from '@remixicon/react'
import { PROVIDER_LABELS, type ProviderId } from '@/chat-protocol'
import { extractToolFilePath, type ChatTurn, type TurnToolPart } from '@/chat/activity-groups'

export interface WorkingStatusPillProps {
  turnActive: boolean
  pendingEcho: boolean
  cancelling: boolean
  provider: ProviderId
  turns: readonly ChatTurn[]
  pendingApprovals: readonly TurnToolPart[]
}

function basename(path: string): string {
  const clean = path.trim()
  const idx = clean.lastIndexOf('/')
  return idx >= 0 ? clean.slice(idx + 1) : clean
}

function formatElapsed(sec: number): string {
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

export const WorkingStatusPill: React.FC<WorkingStatusPillProps> = React.memo(
  function WorkingStatusPill({
    turnActive,
    pendingEcho,
    cancelling,
    provider,
    turns,
    pendingApprovals
  }) {
    const visible = turnActive || pendingApprovals.length > 0
    const [startedAt, setStartedAt] = useState<number | null>(null)
    const [elapsedSec, setElapsedSec] = useState(0)

    useEffect(() => {
      if (!visible) {
        setStartedAt(null)
        setElapsedSec(0)
        return
      }
      const start = Date.now()
      setStartedAt(start)
      setElapsedSec(0)
      const timer = window.setInterval(() => {
        setElapsedSec(Math.max(0, Math.floor((Date.now() - start) / 1000)))
      }, 1000)
      return () => window.clearInterval(timer)
    }, [visible])

    const statusInfo = useMemo<{ label: string; waiting: boolean }>(() => {
      if (cancelling) return { label: '正在停止…', waiting: false }
      if (pendingApprovals.length > 0) {
        const first = pendingApprovals[0]
        return { label: `等待审批 · ${first.tool.name}`, waiting: true }
      }
      const lastTurn = turns[turns.length - 1]
      if (lastTurn && lastTurn.live) {
        for (let i = lastTurn.parts.length - 1; i >= 0; i -= 1) {
          const part = lastTurn.parts[i]
          if (part.kind === 'tool' && part.live && !part.aborted && part.tool.status === 'running') {
            const rel = extractToolFilePath(part.tool)
            const file = rel ? basename(rel) : ''
            if (part.tool.name === 'Read') {
              return { label: file ? `正在读取 ${file}` : '正在读取文件…', waiting: false }
            }
            if (part.tool.name === 'Edit' || part.tool.name === 'Write') {
              return { label: file ? `正在修改 ${file}` : '正在修改文件…', waiting: false }
            }
            if (part.tool.name === 'Bash') {
              return { label: '正在执行命令…', waiting: false }
            }
            if (part.tool.name === 'Glob' || part.tool.name === 'Grep') {
              return { label: '正在搜索代码…', waiting: false }
            }
            return { label: `正在运行 ${part.tool.name}…`, waiting: false }
          }
          if (part.kind === 'reasoning' && part.streaming) {
            return { label: '正在深度思考…', waiting: false }
          }
          if (part.kind === 'text' && part.streaming && part.text.length > 0) {
            return { label: '正在生成回复…', waiting: false }
          }
        }
      }
      if (pendingEcho) return { label: '正在发送请求…', waiting: false }
      return { label: '正在思考…', waiting: false }
    }, [cancelling, pendingApprovals, pendingEcho, turns])

    if (!visible) return null

    return (
      <div className="flex justify-start px-0.5">
        <div
          role="status"
          aria-live={statusInfo.waiting ? 'assertive' : 'polite'}
          data-waiting={statusInfo.waiting ? 'true' : undefined}
          className="oc-glass-popover inline-flex h-7 max-w-full items-center gap-2 rounded-full border border-[var(--oc-edge)] px-2.5 text-xs"
        >
          {statusInfo.waiting ? (
            <RiShieldCheckLine
              className="h-3.5 w-3.5 shrink-0"
              style={{ color: 'var(--status-warning)' }}
            />
          ) : statusInfo.label.includes('思考') ? (
            <RiSparklingLine
              className="h-3.5 w-3.5 shrink-0 animate-pulse"
              style={{ color: 'var(--primary-base)' }}
            />
          ) : (
            <RiLoader4Line
              className="h-3.5 w-3.5 shrink-0 animate-spin"
              style={{ color: 'var(--primary-base)' }}
            />
          )}

          <span
            className={
              statusInfo.waiting
                ? 'truncate font-medium text-[var(--surface-foreground)]'
                : 'oc-shimmer-text truncate font-medium'
            }
          >
            {statusInfo.label}
          </span>

          <span className="h-3 w-px shrink-0 bg-[var(--oc-edge-muted)]" aria-hidden="true" />

          <span className="shrink-0 text-[10px] text-[var(--surface-muted-foreground)]">
            {PROVIDER_LABELS[provider]}
          </span>

          {startedAt !== null && (
            <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--surface-muted-foreground)]">
              {formatElapsed(elapsedSec)}
            </span>
          )}
        </div>
      </div>
    )
  }
)

export default WorkingStatusPill
