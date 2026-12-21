import React, { useMemo } from 'react'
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

export interface ChatTurnViewProps {
  turn: ChatTurn
  isActiveTurn: boolean
  turnActive: boolean
  cancelling: boolean
  pendingEcho: boolean
  provider?: ProviderId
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

function formatTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}

function formatUsage(u?: UsageStats): string {
  if (!u) return ''
  const parts: string[] = []
  if (typeof u.duration_ms === 'number') parts.push(`${(u.duration_ms / 1000).toFixed(1)}s`)
  if (typeof u.input_tokens === 'number' || typeof u.output_tokens === 'number') {
    parts.push(`${formatTokens(u.input_tokens ?? 0)} / ${formatTokens(u.output_tokens ?? 0)} tok`)
  }
  if (typeof u.cost_usd === 'number') {
    parts.push(`$${u.cost_usd.toFixed(u.cost_usd < 0.01 ? 4 : 3)}`)
  }
  return parts.join(' · ')
}

export const ChatTurnView: React.FC<ChatTurnViewProps> = React.memo(function ChatTurnView({
  turn,
  isActiveTurn,
  turnActive,
  cancelling,
  pendingEcho,
  provider,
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

  const usageSummary = formatUsage(turn.usage)
  const copyKeyUser = `${turn.id}:user`
  const copyKeyAssistant = `${turn.id}:assistant`
  const providerLabel = provider ? PROVIDER_LABELS[provider] : '助手'

  return (
    <article
      ref={measureRef}
      data-turn-id={turn.id}
      className="group mx-auto flex w-full max-w-[820px] flex-col gap-3"
    >
      {turn.userText && (
        <div className="flex flex-col items-end gap-1 pt-1">
          <div
            className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-tr-md border px-3.5 py-2.5"
            style={{
              backgroundColor: 'var(--chat-user-message-background, var(--surface-muted))',
              borderColor: 'var(--interactive-border)',
              color: 'var(--surface-foreground)',
              fontSize: 'var(--text-markdown, 14px)',
              lineHeight: '1.55',
              boxShadow: 'var(--oc-elevation-raised)'
            }}
          >
            {turn.userText}
          </div>
          <div className="flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
            <button
              type="button"
              onClick={() => onCopy(copyKeyUser, turn.userText)}
              className="inline-flex h-6 items-center gap-1 rounded px-1.5 transition-colors hover:bg-[var(--interactive-hover)]"
              style={{
                fontSize: 'var(--text-micro, 11px)',
                color: 'var(--surface-muted-foreground)'
              }}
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
              className="inline-flex h-6 items-center gap-1 rounded px-1.5 transition-colors hover:bg-[var(--interactive-hover)]"
              style={{
                fontSize: 'var(--text-micro, 11px)',
                color: 'var(--surface-muted-foreground)'
              }}
            >
              <RiCornerUpLeftLine className="h-3 w-3" />
              <span>重用</span>
            </button>
          </div>
        </div>
      )}

      {(hasAssistantContent || awaitingModel || turn.error) && (
        <div className="flex min-w-0 items-start gap-3" data-assistant-body>
          <div
            className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border"
            style={{
              borderColor: 'var(--interactive-border)',
              backgroundColor: 'var(--surface-elevated)',
              color: 'var(--primary-base)'
            }}
            title={providerLabel}
            aria-hidden="true"
          >
            <RiSparkling2Line className="h-3.5 w-3.5" />
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-2.5">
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
                      className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono"
                      style={{
                        borderColor: 'var(--interactive-border)',
                        backgroundColor: 'var(--surface-muted)',
                        color: 'var(--surface-muted-foreground)',
                        fontSize: 'var(--text-micro, 11px)'
                      }}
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
                className="inline-flex min-h-7 items-center gap-2"
                style={{
                  fontSize: 'var(--text-meta, 12px)',
                  color: 'var(--surface-muted-foreground)'
                }}
                role="status"
                aria-live="polite"
              >
                <span
                  className="h-2 w-2 animate-pulse rounded-full"
                  style={{ backgroundColor: 'var(--primary-base)' }}
                />
                <span>
                  {cancelling ? '正在停止…' : pendingEcho ? '发送中…' : '思考中…'}
                </span>
              </div>
            )}

            {turn.error && (
              <div
                className="flex items-start gap-2 rounded-lg border px-3 py-2"
                style={{
                  borderColor: 'color-mix(in srgb, var(--status-error) 35%, transparent)',
                  backgroundColor: 'color-mix(in srgb, var(--status-error) 10%, transparent)',
                  color: 'var(--status-error)',
                  fontSize: 'var(--text-meta, 12.5px)'
                }}
                role="alert"
              >
                <RiErrorWarningLine className="mt-0.5 h-4 w-4 shrink-0" />
                <span className="break-words">{turn.error}</span>
              </div>
            )}

            {(fullAssistantText || usageSummary) && !turn.live && (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                {fullAssistantText && (
                  <button
                    type="button"
                    onClick={() => onCopy(copyKeyAssistant, fullAssistantText)}
                    className="inline-flex h-6 items-center gap-1 rounded px-1.5 opacity-0 transition-all hover:bg-[var(--interactive-hover)] group-hover:opacity-100 focus-visible:opacity-100"
                    style={{
                      fontSize: 'var(--text-micro, 11px)',
                      color: 'var(--surface-muted-foreground)'
                    }}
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
                {usageSummary && (
                  <span
                    className="tabular-nums"
                    style={{
                      fontSize: 'var(--text-micro, 11px)',
                      color: 'var(--surface-muted-foreground)'
                    }}
                  >
                    {usageSummary}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </article>
  )
})

export default ChatTurnView
