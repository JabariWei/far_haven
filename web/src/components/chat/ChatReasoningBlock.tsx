import React, { useEffect, useMemo, useRef, useState } from 'react'
import * as Collapsible from '@radix-ui/react-collapsible'
import { RiArrowDownSLine, RiArrowRightSLine, RiBrainLine } from '@remixicon/react'
import { MessageContent } from '@/components/content/MessageContent'

export interface ChatReasoningBlockProps {
  text: string
  streaming: boolean
  expandWhileStreaming?: boolean
}

function firstSummaryLine(text: string): string {
  const first = text
    .split('\n')
    .map((line) => line.replace(/^[#>*\-\s]+/, '').trim())
    .find((line) => line.length > 0)
  if (!first) return ''
  return first.length > 72 ? `${first.slice(0, 72)}…` : first
}

export const ChatReasoningBlock: React.FC<ChatReasoningBlockProps> = React.memo(
  function ChatReasoningBlock({ text, streaming, expandWhileStreaming = true }) {
    const canAutoExpand = streaming && expandWhileStreaming
    const [expansion, setExpansion] = useState<{ open: boolean; source: 'auto' | 'user' }>(() => ({
      open: canAutoExpand,
      source: 'auto'
    }))
    const startedAtRef = useRef<number | null>(streaming ? Date.now() : null)
    const [elapsedSec, setElapsedSec] = useState(0)
    const [durationSec, setDurationSec] = useState<number | null>(null)
    const prevStreamingRef = useRef(streaming)

    useEffect(() => {
      const prev = prevStreamingRef.current
      prevStreamingRef.current = streaming
      if (streaming && !prev) {
        startedAtRef.current = Date.now()
        setElapsedSec(0)
        setDurationSec(null)
        setExpansion((cur) =>
          cur.source === 'user' ? cur : { open: expandWhileStreaming, source: 'auto' }
        )
      } else if (!streaming && prev) {
        if (startedAtRef.current !== null) {
          const secs = Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000))
          setDurationSec(secs)
        }
        setExpansion((cur) => (cur.source === 'user' ? cur : { open: false, source: 'auto' }))
      }
    }, [expandWhileStreaming, streaming])

    useEffect(() => {
      if (!streaming) return
      const start = startedAtRef.current ?? Date.now()
      startedAtRef.current = start
      const timer = window.setInterval(() => {
        setElapsedSec(Math.max(1, Math.floor((Date.now() - start) / 1000)))
      }, 1000)
      return () => window.clearInterval(timer)
    }, [streaming])

    const isOpen = expansion.source === 'auto' ? canAutoExpand && expansion.open : expansion.open
    const summary = useMemo(() => (streaming ? '' : firstSummaryLine(text)), [streaming, text])

    const title = streaming
      ? elapsedSec > 0
        ? `思考中 · ${elapsedSec} 秒`
        : '思考中'
      : durationSec
        ? `已思考 ${durationSec} 秒`
        : '思考过程'

    const handleOpenChange = (next: boolean) => {
      setExpansion({ open: next, source: 'user' })
    }

    return (
      <Collapsible.Root
        open={isOpen}
        onOpenChange={handleOpenChange}
        className="min-w-0"
      >
        <Collapsible.Trigger asChild>
          <button
            type="button"
            className="group/reason flex w-full cursor-pointer items-center gap-1.5 rounded-lg py-1 pe-2 ps-0.5 text-left transition-colors hover:bg-[color-mix(in_srgb,var(--surface-foreground)_4%,transparent)]"
            style={{
              fontSize: 'var(--text-meta, 12px)',
              color: 'var(--tools-description, var(--surface-muted-foreground))'
            }}
            aria-label={isOpen ? '收起思考过程' : '展开思考过程'}
          >
            <span className="relative h-3.5 w-3.5 shrink-0">
              <span
                className={`absolute inset-0 flex items-center justify-center transition-opacity ${
                  isOpen ? 'opacity-0' : 'group-hover/reason:opacity-0'
                }`}
                style={{
                  color: streaming
                    ? 'var(--primary-base)'
                    : 'var(--tools-icon, var(--surface-muted-foreground))'
                }}
              >
                <RiBrainLine className="h-3.5 w-3.5" />
              </span>
              <span
                className={`absolute inset-0 flex items-center justify-center transition-opacity ${
                  isOpen ? 'opacity-100' : 'opacity-0 group-hover/reason:opacity-100'
                }`}
                style={{ color: 'var(--tools-icon, var(--surface-muted-foreground))' }}
              >
                {isOpen ? (
                  <RiArrowDownSLine className="h-3.5 w-3.5" />
                ) : (
                  <RiArrowRightSLine className="h-3.5 w-3.5" />
                )}
              </span>
            </span>

            <span className="flex shrink-0 items-center gap-1.5 font-medium">
              <span>{title}</span>
              {streaming && (
                <span className="oc-busy-dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
              )}
            </span>

            {!streaming && !isOpen && summary && (
              <span
                className="min-w-0 flex-1 truncate opacity-75"
                title={summary}
              >
                · {summary}
              </span>
            )}
          </button>
        </Collapsible.Trigger>
        <Collapsible.Content>
          <div
            className="ml-2 mt-1 max-h-64 overflow-y-auto border-l-2 py-1 pl-3 pr-2"
            style={{
              borderColor: 'color-mix(in srgb, var(--tools-border, var(--interactive-border)) 90%, transparent)',
              fontSize: 'var(--text-meta, 12px)',
              lineHeight: '1.6',
              color: 'var(--surface-muted-foreground)'
            }}
          >
            {text ? (
              <MessageContent source={text} streaming={streaming} />
            ) : (
              <span>正在推理…</span>
            )}
          </div>
        </Collapsible.Content>
      </Collapsible.Root>
    )
  }
)

export default ChatReasoningBlock
