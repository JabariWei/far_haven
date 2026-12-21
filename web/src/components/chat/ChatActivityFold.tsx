import React, { useEffect, useMemo, useRef, useState } from 'react'
import * as Collapsible from '@radix-ui/react-collapsible'
import { RiArrowDownSLine, RiLoader4Line } from '@remixicon/react'
import {
  PHASE_LABELS,
  boundLiveActivity,
  formatActivitySummary,
  groupTurnActivity,
  summarizeActivity,
  type TurnToolPart
} from '@/chat/activity-groups'
import { ToolEvent } from './ToolEvent'

const LIVE_VISIBLE_LIMIT = 6

export interface ChatActivityFoldProps {
  toolParts: TurnToolPart[]
  live: boolean
  hasFinalAnswer: boolean
  disabledIds: Record<string, boolean>
  onDecision?: (id: string, allow: boolean) => void
  onOpenFile?: (path: string) => void
}

export const ChatActivityFold: React.FC<ChatActivityFoldProps> = React.memo(
  function ChatActivityFold({
    toolParts,
    live,
    hasFinalAnswer,
    disabledIds,
    onDecision,
    onOpenFile
  }) {
    const summary = useMemo(() => summarizeActivity(toolParts), [toolParts])
    const summaryText = useMemo(() => formatActivitySummary(summary), [summary])
    const segments = useMemo(() => groupTurnActivity(toolParts, live), [live, toolParts])
    const autoFolded = !live || hasFinalAnswer

    const [expanded, setExpanded] = useState(!autoFolded)
    const [showAllLive, setShowAllLive] = useState(false)
    const prevAutoFoldedRef = useRef(autoFolded)

    useEffect(() => {
      const prev = prevAutoFoldedRef.current
      prevAutoFoldedRef.current = autoFolded
      if (autoFolded && !prev && summary.pending === 0) {
        setExpanded(false)
        setShowAllLive(false)
      } else if (!autoFolded) {
        setExpanded(true)
      }
    }, [autoFolded, summary.pending])

    useEffect(() => {
      if (summary.pending > 0) setExpanded(true)
    }, [summary.pending])

    const dotColor =
      summary.pending > 0
        ? 'var(--status-warning)'
        : summary.running > 0
          ? 'var(--primary-base)'
          : summary.failed > 0
            ? 'var(--status-error)'
            : summary.denied > 0
              ? 'var(--status-warning)'
              : 'var(--status-success)'

    const boundedLive = useMemo(() => {
      if (autoFolded || showAllLive || toolParts.length <= LIVE_VISIBLE_LIMIT) {
        return { items: toolParts, hiddenCount: 0 }
      }
      const { visible, hiddenCount } = boundLiveActivity(toolParts, LIVE_VISIBLE_LIMIT)
      return { items: visible, hiddenCount }
    }, [autoFolded, showAllLive, toolParts])

    const displaySegments = useMemo(() => {
      if (autoFolded || showAllLive || boundedLive.hiddenCount === 0) return segments
      return groupTurnActivity(boundedLive.items, live)
    }, [autoFolded, boundedLive, live, segments, showAllLive])

    return (
      <Collapsible.Root
        open={expanded}
        onOpenChange={setExpanded}
        className="overflow-hidden rounded-lg border"
        style={{
          borderColor: 'var(--tools-border, var(--interactive-border))',
          backgroundColor: 'var(--surface-muted)'
        }}
      >
        <Collapsible.Trigger asChild>
          <button
            type="button"
            onClick={(event) => {
              if (event.altKey) {
                setShowAllLive(true)
                setExpanded(true)
              }
            }}
            className="flex min-h-9 w-full items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-[var(--interactive-hover)]"
            style={{ fontSize: 'var(--text-meta, 12px)' }}
            title={
              autoFolded
                ? '展开或收起工具活动（按住 Alt 点击展开全部）'
                : '实时工具执行'
            }
          >
            {summary.running > 0 ? (
              <RiLoader4Line
                className="h-3.5 w-3.5 shrink-0 animate-spin"
                style={{ color: dotColor }}
              />
            ) : (
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${summary.pending > 0 ? 'animate-pulse' : ''}`}
                style={{ backgroundColor: dotColor }}
                aria-hidden="true"
              />
            )}
            <span
              className="shrink-0 font-medium"
              style={{ color: 'var(--surface-foreground)' }}
            >
              {autoFolded ? '操作记录' : '执行中'}
            </span>
            <span style={{ color: 'var(--surface-muted-foreground)' }}>·</span>
            <span
              className="min-w-0 flex-1 truncate"
              style={{ color: 'var(--surface-muted-foreground)' }}
            >
              {summaryText}
            </span>
            <RiArrowDownSLine
              className="h-3.5 w-3.5 shrink-0 transition-transform duration-150"
              style={{
                color: 'var(--surface-muted-foreground)',
                transform: expanded ? 'rotate(180deg)' : 'rotate(0deg)'
              }}
            />
          </button>
        </Collapsible.Trigger>

        <Collapsible.Content>
          <div
            className="flex flex-col gap-2 border-t p-2.5"
            style={{
              borderColor: 'var(--tools-border, var(--interactive-border))',
              backgroundColor: 'var(--surface-background)'
            }}
          >
            {boundedLive.hiddenCount > 0 && (
              <button
                type="button"
                onClick={() => setShowAllLive(true)}
                className="self-start rounded-md border px-2 py-1 transition-colors hover:bg-[var(--interactive-hover)]"
                style={{
                  borderColor: 'var(--interactive-border)',
                  backgroundColor: 'var(--surface-elevated)',
                  color: 'var(--surface-muted-foreground)',
                  fontSize: 'var(--text-micro, 11px)'
                }}
              >
                显示更早的 {boundedLive.hiddenCount} 次工具调用
              </button>
            )}

            {displaySegments.map((segment) => (
              <div key={segment.key} className="flex flex-col gap-1.5">
                {(displaySegments.length > 1 || segment.grouped) && (
                  <div
                    className="flex items-center gap-1.5 px-1"
                    style={{
                      fontSize: 'var(--text-micro, 11px)',
                      color: 'var(--surface-muted-foreground)'
                    }}
                  >
                    <span className="font-medium">{PHASE_LABELS[segment.phase]}</span>
                    <span
                      className="rounded-full px-1.5 tabular-nums"
                      style={{ backgroundColor: 'var(--surface-muted)' }}
                    >
                      {segment.parts.length}
                    </span>
                  </div>
                )}
                <div className="flex flex-col gap-1.5">
                  {segment.parts.map((part) => (
                    <ToolEvent
                      key={part.key}
                      tool={part.tool}
                      disabled={Boolean(disabledIds[part.tool.id])}
                      compact
                      hideDecisionFooter={
                        part.live && !part.aborted && part.tool.status === 'pending'
                      }
                      onDecision={onDecision}
                      onOpenFile={onOpenFile}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Collapsible.Content>
      </Collapsible.Root>
    )
  }
)

export default ChatActivityFold
