import React from 'react'
import {
  RiArrowDownSLine,
  RiArrowUpLine,
  RiArrowUpSLine,
  RiCloseLine,
  RiEditLine
} from '@remixicon/react'
import type { QueuedPrompt } from '@/chat/useChatStream'

export interface ChatQueueStripProps {
  items: QueuedPrompt[]
  canSendNow?: boolean
  onRemove: (id: string) => void
  onEdit: (id: string) => void
  onMove?: (id: string, dir: -1 | 1) => void
  onSendNow?: (id: string) => void
}

function previewText(text: string): string {
  const single = text.replace(/\s+/g, ' ').trim()
  return single.length > 96 ? `${single.slice(0, 96)}…` : single
}

export const ChatQueueStrip: React.FC<ChatQueueStripProps> = ({
  items,
  canSendNow = false,
  onRemove,
  onEdit,
  onMove,
  onSendNow
}) => {
  if (items.length === 0) return null

  return (
    <section
      className="overflow-hidden rounded-xl border"
      style={{
        borderColor: 'var(--interactive-border)',
        backgroundColor: 'var(--surface-elevated)'
      }}
      aria-label="待发送队列"
    >
      <div
        className="flex items-center gap-2 border-b px-3 py-1.5"
        style={{
          borderColor: 'var(--interactive-border)',
          backgroundColor: 'var(--surface-muted)',
          fontSize: 'var(--text-micro, 11px)',
          color: 'var(--surface-muted-foreground)'
        }}
      >
        <span
          className="h-1.5 w-1.5 rounded-full"
          style={{ backgroundColor: 'var(--primary-base)' }}
        />
        <span className="font-medium" style={{ color: 'var(--surface-foreground)' }}>
          排队中 · {items.length}
        </span>
        <span className="ml-auto hidden truncate sm:inline">
          当前回复结束后自动发送
        </span>
      </div>
      <ul className="m-0 flex list-none flex-col p-1">
        {items.map((item, index) => (
          <li
            key={item.id}
            className="flex min-h-8 items-center gap-2 rounded-lg px-2 py-1"
            style={{
              borderTop: index > 0 ? '1px solid var(--interactive-border)' : 'none'
            }}
          >
            <span
              className="shrink-0 rounded px-1.5 py-0.5 font-medium"
              style={{
                fontSize: '10px',
                backgroundColor:
                  item.mode === 'tool'
                    ? 'color-mix(in srgb, var(--primary-base) 14%, transparent)'
                    : 'var(--surface-muted)',
                color:
                  item.mode === 'tool'
                    ? 'var(--primary-base)'
                    : 'var(--surface-muted-foreground)'
              }}
            >
              {item.mode === 'tool' ? '工具' : '对话'}
            </span>
            <span
              className="min-w-0 flex-1 truncate"
              style={{
                fontSize: 'var(--text-meta, 12px)',
                color: 'var(--surface-foreground)'
              }}
              title={item.text}
            >
              {previewText(item.text)}
            </span>
            <div className="flex shrink-0 items-center gap-0.5">
              {onSendNow && canSendNow && (
                <button
                  type="button"
                  onClick={() => onSendNow(item.id)}
                  className="inline-flex h-6 w-6 items-center justify-center rounded transition-colors hover:bg-[var(--interactive-hover)]"
                  style={{ color: 'var(--primary-base)' }}
                  title="立即发送"
                  aria-label="立即发送"
                >
                  <RiArrowUpLine className="h-3.5 w-3.5" />
                </button>
              )}
              {onMove && (
                <>
                  <button
                    type="button"
                    disabled={index === 0}
                    onClick={() => onMove(item.id, -1)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded transition-colors hover:bg-[var(--interactive-hover)] disabled:opacity-30"
                    style={{ color: 'var(--surface-muted-foreground)' }}
                    title="上移"
                    aria-label="上移"
                  >
                    <RiArrowUpSLine className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={index === items.length - 1}
                    onClick={() => onMove(item.id, 1)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded transition-colors hover:bg-[var(--interactive-hover)] disabled:opacity-30"
                    style={{ color: 'var(--surface-muted-foreground)' }}
                    title="下移"
                    aria-label="下移"
                  >
                    <RiArrowDownSLine className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => onEdit(item.id)}
                className="inline-flex h-6 w-6 items-center justify-center rounded transition-colors hover:bg-[var(--interactive-hover)]"
                style={{ color: 'var(--surface-muted-foreground)' }}
                title="放回输入框编辑"
                aria-label="编辑排队消息"
              >
                <RiEditLine className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onRemove(item.id)}
                className="inline-flex h-6 w-6 items-center justify-center rounded transition-colors hover:bg-[var(--interactive-hover)]"
                style={{ color: 'var(--surface-muted-foreground)' }}
                title="移除"
                aria-label="移除排队消息"
              >
                <RiCloseLine className="h-3.5 w-3.5" />
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

export default ChatQueueStrip
