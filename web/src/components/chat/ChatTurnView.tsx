import React, { useMemo, useState } from 'react'
import {
  RiCheckLine,
  RiCornerUpLeftLine,
  RiErrorWarningLine,
  RiFileCopyLine,
  RiSparkling2Line
} from '@remixicon/react'
import type { HistoryTool, ProviderId, UsageStats } from '@/chat-protocol'
import { PROVIDER_LABELS } from '@/chat-protocol'
import { hasShownStreamedText } from '@/chat/stream-text-commit'
import type { ChatTurn, TurnReasoningPart, TurnToolPart } from '@/chat/activity-groups'
import { MessageContent } from '@/components/content/MessageContent'
import { ChatActivityFold } from './ChatActivityFold'
import { ChatReasoningBlock } from './ChatReasoningBlock'
import { cn } from '@/lib/utils'

export interface ChatTurnViewProps {
  turn: ChatTurn
  isActiveTurn: boolean
  turnActive: boolean
  cancelling: boolean
  pendingEcho: boolean
  provider?: ProviderId
  model?: string
  expandReasoningWhileStreaming?: boolean
  disabledIds: Record<string, boolean>
  copiedKey: string | null
  copyOk: boolean
  onCopy: (key: string, text: string) => void
  onReusePrompt: (text: string) => void
  onDecision: (id: string, allow: boolean) => void
  onOpenFile?: (path: string) => void
  measureRef?: (el: HTMLElement | null) => void
}

const HISTORY_TOOL_LABELS: Record<HistoryTool['status'], string> = {
  success: '成功',
  failed: '失败',
  denied: '已拒绝'
}

const USER_COLLAPSE_CHARS = 280
const USER_COLLAPSE_LINES = 6

function formatDuration(u?: UsageStats): string {
  if (!u || typeof u.duration_ms !== 'number' || u.duration_ms <= 0) return ''
  const secs = u.duration_ms / 1000
  if (secs < 60) return `${secs.toFixed(1)}s`
  const mins = Math.floor(secs / 60)
  const rem = Math.round(secs % 60)
  return `${mins}m${rem > 0 ? `${rem}s` : ''}`
}

export const ChatTurnView: React.FC<ChatTurnViewProps> = React.memo(function ChatTurnView({
  turn,
  isActiveTurn,
  turnActive,
  cancelling,
  pendingEcho,
  provider,
  model,
  expandReasoningWhileStreaming = true,
  disabledIds,
  copiedKey,
  copyOk,
  onCopy,
  onReusePrompt,
  onDecision,
  onOpenFile,
  measureRef
}) {
  const [userExpanded, setUserExpanded] = useState(false)

  const toolParts = useMemo(
    () => turn.parts.filter((p): p is TurnToolPart => p.kind === 'tool'),
    [turn.parts]
  )
  const reasoningParts = useMemo(
    () => turn.parts.filter((p): p is TurnReasoningPart => p.kind === 'reasoning'),
    [turn.parts]
  )
  const historyToolItems = useMemo(() => {
    const out: HistoryTool[] = []
    for (const part of turn.parts) {
      if (part.kind === 'history-tools') out.push(...part.tools)
    }
    return out
  }, [turn.parts])
  const textParts = useMemo(
    () => turn.parts.filter((p) => p.kind === 'text'),
    [turn.parts]
  )

  const hasFinalAnswer = useMemo(() => {
    if (!turn.live) return true
    let lastToolIdx = -1
    turn.parts.forEach((p, i) => {
      if (p.kind === 'tool') lastToolIdx = i
    })
    if (lastToolIdx < 0) return textParts.some((p) => hasShownStreamedText(p.text))
    for (let i = lastToolIdx + 1; i < turn.parts.length; i += 1) {
      const part = turn.parts[i]
      if (part.kind === 'text' && hasShownStreamedText(part.text)) return true
    }
    return false
  }, [textParts, turn.live, turn.parts])

  const fullAssistantText = useMemo(
    () => textParts.map((p) => p.text).filter(Boolean).join('\n\n'),
    [textParts]
  )

  const hasAssistantContent =
    textParts.some((p) => p.text.length > 0) ||
    toolParts.length > 0 ||
    reasoningParts.length > 0 ||
    historyToolItems.length > 0

  const awaitingModel =
    isActiveTurn &&
    turnActive &&
    !textParts.some((p) => p.streaming && p.text.length > 0) &&
    !toolParts.some(
      (p) => p.live && !p.aborted && (p.tool.status === 'pending' || p.tool.status === 'running')
    ) &&
    !reasoningParts.some((p) => p.streaming)

  const isLongUserMessage = useMemo(() => {
    if (!turn.userText) return false
    if (turn.userText.length > USER_COLLAPSE_CHARS) return true
    return turn.userText.split('\n').length > USER_COLLAPSE_LINES
  }, [turn.userText])

  const durationText = formatDuration(turn.usage)
  const copyKeyUser = `${turn.id}:user`
  const copyKeyAssistant = `${turn.id}:assistant`
  const providerLabel = provider ? PROVIDER_LABELS[provider] : '助手'
  const modeLabel = toolParts.length > 0 || historyToolItems.length > 0 ? '开发' : '对话'

  return (
    <article
      ref={measureRef}
      data-turn-id={turn.id}
      className="group mx-auto flex w-full max-w-[768px] flex-col gap-3"
    >
      {/* OpenChamber warm-beige borderless user bubble with collapsible long text */}
      {turn.userText && (
        <div className="flex flex-col items-end gap-1 pt-1">
          <div
            className="max-w-[80%] rounded-2xl px-4 py-2.5 text-[14px] leading-[1.55] text-[var(--surface-foreground)]"
            style={{
              backgroundColor: 'var(--chat-user-message-background, var(--surface-muted))'
            }}
          >
            <div
              className={cn(
                'whitespace-pre-wrap break-words',
                isLongUserMessage && !userExpanded && 'line-clamp-5'
              )}
            >
              {turn.userText}
            </div>
            {isLongUserMessage && (
              <div className="mt-1.5 flex justify-end">
                <button
                  type="button"
                  onClick={() => setUserExpanded((v) => !v)}
                  className="cursor-pointer bg-transparent text-[11.5px] font-medium text-[var(--surface-muted-foreground)] transition-colors hover:text-[var(--surface-foreground)]"
                >
                  {userExpanded ? '收起' : '显示更多'}
                </button>
              </div>
            )}
          </div>
          <div className="flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
            <button
              type="button"
              onClick={() => onCopy(copyKeyUser, turn.userText)}
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] text-[var(--surface-muted-foreground)] transition-colors hover:bg-[var(--interactive-hover)]"
            >
              {copiedKey === copyKeyUser && copyOk ? (
                <RiCheckLine className="h-3 w-3" />
              ) : (
                <RiFileCopyLine className="h-3 w-3" />
              )}
              <span>{copiedKey === copyKeyUser ? (copyOk ? '已复制' : '失败') : '复制'}</span>
            </button>
            <button
              type="button"
              onClick={() => onReusePrompt(turn.userText)}
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] text-[var(--surface-muted-foreground)] transition-colors hover:bg-[var(--interactive-hover)]"
            >
              <RiCornerUpLeftLine className="h-3 w-3" />
              <span>重用</span>
            </button>
          </div>
        </div>
      )}

      {/* Frameless full-column assistant body (no square left avatar box) */}
      {(hasAssistantContent || awaitingModel || turn.error) && (
        <div className="flex min-w-0 flex-col gap-2" data-assistant-body>
          {historyToolItems.length > 0 && (
            <div className="flex flex-wrap gap-1.5" aria-label="历史工具摘要">
              {historyToolItems.map((item, idx) => {
                const dotColor =
                  item.status === 'failed'
                    ? 'var(--status-error)'
                    : item.status === 'denied'
                      ? 'var(--status-warning)'
                      : 'var(--status-success)'
                return (
                  <span
                    key={idx}
                    className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-muted)] px-2 py-0.5 font-mono text-[11px] text-[var(--surface-muted-foreground)]"
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: dotColor }}
                    />
                    <span>{item.name}</span>
                    <span>·</span>
                    <span>{HISTORY_TOOL_LABELS[item.status]}</span>
                  </span>
                )
              })}
            </div>
          )}

          {reasoningParts.map((part) => (
            <ChatReasoningBlock
              key={part.key}
              text={part.text}
              streaming={part.streaming}
              expandWhileStreaming={expandReasoningWhileStreaming}
            />
          ))}

          {toolParts.length > 0 && (
            <ChatActivityFold
              toolParts={toolParts}
              live={turn.live}
              hasFinalAnswer={hasFinalAnswer}
              disabledIds={disabledIds}
              onDecision={onDecision}
              onOpenFile={onOpenFile}
            />
          )}

          {textParts.map((part) => (
            <MessageContent key={part.key} source={part.text} streaming={part.streaming} />
          ))}

          {awaitingModel && (
            <div
              className="inline-flex min-h-6 items-center gap-2 text-[12px] text-[var(--surface-muted-foreground)]"
              role="status"
              aria-live="polite"
            >
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--primary-base)]" />
              <span>{cancelling ? '正在停止…' : pendingEcho ? '发送中…' : '思考中…'}</span>
            </div>
          )}

          {turn.error && (
            <div
              className="flex items-start gap-2 rounded-lg border border-[color-mix(in_srgb,var(--status-error)_35%,transparent)] bg-[color-mix(in_srgb,var(--status-error)_8%,transparent)] px-3 py-2 text-[12.5px] text-[var(--status-error)]"
              role="alert"
            >
              <RiErrorWarningLine className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="break-words">{turn.error}</span>
            </div>
          )}

          {/* OpenChamber signature quiet metadata footer */}
          {(fullAssistantText || durationText) && !turn.live && (
            <div className="flex flex-wrap items-center gap-2 pt-1 text-[11.5px] text-[var(--surface-muted-foreground)]">
              <span className="inline-flex items-center gap-1.5 tabular-nums">
                <RiSparkling2Line className="h-3 w-3 opacity-70" aria-hidden="true" />
                <span>
                  {providerLabel}
                  {model ? ` / ${model}` : ''}
                </span>
                <span className="opacity-50">·</span>
                <span>{modeLabel}</span>
                {durationText && (
                  <>
                    <span className="opacity-50">·</span>
                    <span>{durationText}</span>
                  </>
                )}
              </span>

              {fullAssistantText && (
                <button
                  type="button"
                  onClick={() => onCopy(copyKeyAssistant, fullAssistantText)}
                  className="inline-flex h-5 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] opacity-0 transition-all hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)] group-hover:opacity-100 focus-visible:opacity-100"
                >
                  {copiedKey === copyKeyAssistant && copyOk ? (
                    <RiCheckLine className="h-3 w-3" />
                  ) : (
                    <RiFileCopyLine className="h-3 w-3" />
                  )}
                  <span>
                    {copiedKey === copyKeyAssistant
                      ? copyOk
                        ? '已复制'
                        : '失败'
                      : '复制 Markdown'}
                  </span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </article>
  )
})

export default ChatTurnView
