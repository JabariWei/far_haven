import React, { useEffect, useMemo, useRef, useState } from 'react'
import * as Collapsible from '@radix-ui/react-collapsible'
import {
  RiArrowDownSLine,
  RiCheckboxCircleLine,
  RiCloseCircleLine,
  RiLoader4Line
} from '@remixicon/react'
import {
  PHASE_LABELS,
  boundLiveActivity,
  formatActivitySummary,
  groupTurnActivity,
  summarizeActivity,
  type TurnToolPart
} from '@/chat/activity-groups'
import { ToolEvent } from './ToolEvent'
import { cn } from '@/lib/utils'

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

    const iconColor =
      summary.pending > 0
        ? 'var(--status-warning)'
        : summary.running > 0
          ? 'var(--primary-base)'
          : summary.failed > 0
            ? 'var(--status-error)'
            : summary.denied > 0
              ? 'var(--status-warning)'
              : 'var(--surface-muted-foreground)'

    return (
      <Collapsible.Root
        open={expanded}
        onOpenChange={setExpanded}
        className="min-w-0"
      >
        {/* Borderless inline activity row matching OpenChamber 1:1 */}
        <Collapsible.Trigger asChild>
          <button
            type="button"
            onClick={(event) => {
              if (event.altKey) {
                setShowAllLive(true)
                setExpanded(true)
              }
            }}
            className="group/act flex w-full cursor-pointer items-center gap-1.5 py-0.5 text-left text-[12.5px] text-[var(--surface-muted-foreground)] transition-colors hover:text-[var(--surface-foreground)]"
            title={
              autoFolded
                ? '展开或收起操作记录（按住 Alt 展开全部）'
                : '实时工具执行'
            }
          >
            {summary.running > 0 ? (
              <RiLoader4Line
                className="h-3.5 w-3.5 shrink-0 animate-spin"
                style={{ color: iconColor }}
              />
            ) : summary.failed > 0 ? (
              <RiCloseCircleLine
                className="h-3.5 w-3.5 shrink-0"
                style={{ color: iconColor }}
              />
            ) : (
              <RiCheckboxCircleLine
                className="h-3.5 w-3.5 shrink-0 opacity-75"
                style={{ color: iconColor }}
              />
            )}
            <span className="min-w-0 truncate">
              <span className="font-medium text-[var(--surface-foreground)]">
                {autoFolded ? '已完成' : '执行中'}
              </span>
              <span className="mx-1.5 opacity-60">·</span>
              <span>{summaryText}</span>
            </span>
            <RiArrowDownSLine
              className={cn(
                'h-3.5 w-3.5 shrink-0 opacity-60 transition-transform duration-150 group-hover/act:opacity-100',
                expanded ? 'rotate-180' : 'rotate-0'
              )}
            />
          </button>
        </Collapsible.Trigger>

        {/* Clean indented timeline without outer gray box */}
        <Collapsible.Content>
          <div className="ml-1.5 mt-2 flex flex-col gap-2.5 border-l border-[var(--oc-edge-muted)] pl-3.5">
            {boundedLive.hiddenCount > 0 && (
              <button
                type="button"
                onClick={() => setShowAllLive(true)}
                className="self-start rounded-md border border-[var(--interactive-border)] bg-[var(--surface-muted)] px-2 py-1 text-[11px] text-[var(--surface-muted-foreground)] transition-colors hover:bg-[var(--interactive-hover)]"
              >
                显示更早的 {boundedLive.hiddenCount} 次工具调用
              </button>
            )}

            {displaySegments.map((segment) => (
              <div key={segment.key} className="flex flex-col gap-1.5">
                {(displaySegments.length > 1 || segment.grouped) && (
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--surface-muted-foreground)]">
                    <span className="font-medium">{PHASE_LABELS[segment.phase]}</span>
                    <span className="rounded-full bg-[var(--surface-muted)] px-1.5 tabular-nums">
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
