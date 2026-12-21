import React, { useMemo, useState } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  RiAddLine,
  RiArrowDownSLine,
  RiCheckLine,
  RiCloseLine,
  RiDeleteBin6Line,
  RiEditLine,
  RiMessage3Line,
  RiRefreshLine,
  RiSearchLine
} from '@remixicon/react'
import { PROVIDER_IDS, PROVIDER_LABELS, type ProviderId, type SessionItem } from '@/chat-protocol'
import type { ChatStreamController } from '@/chat/useChatStream'

export interface SessionSidebarProps {
  chat: ChatStreamController
  collapsed?: boolean
  onCloseMobile?: () => void
}

const PROVIDER_SHORT_BADGE: Record<ProviderId, string> = {
  claude: 'CL',
  codex: 'CX',
  antigravity: 'AG',
  opencode: 'OC'
}

function nextDefaultTitle(sessions: readonly SessionItem[]): string {
  const used = new Set(sessions.map((item) => item.title.trim()))
  for (let i = 2; i <= sessions.length + 3; i += 1) {
    const candidate = `会话 ${i}`
    if (!used.has(candidate)) return candidate
  }
  return `会话 ${sessions.length + 2}`
}

export const SessionSidebar: React.FC<SessionSidebarProps> = ({
  chat,
  collapsed = false,
  onCloseMobile
}) => {
  const [search, setSearch] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)

  const filteredSessions = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return chat.sessions
    return chat.sessions.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        (item.provider && item.provider.toLowerCase().includes(q))
    )
  }, [chat.sessions, search])

  const providerMap = useMemo(() => {
    const map = new Map<ProviderId, (typeof chat.providers)[number]>()
    for (const p of chat.providers) map.set(p.id, p)
    return map
  }, [chat.providers])

  if (collapsed) return null

  const handleCreate = (provider?: ProviderId) => {
    const title = nextDefaultTitle(chat.sessions)
    const ok = chat.createSession(title, provider ?? chat.activeProvider)
    if (ok) onCloseMobile?.()
  }

  const startRename = (item: SessionItem) => {
    setConfirmDeleteId(null)
    setEditingId(item.id)
    setEditingTitle(item.title)
  }

  const commitRename = (id: string) => {
    const trimmed = editingTitle.trim()
    if (!trimmed) {
      setEditingId(null)
      return
    }
    chat.renameSession(id, trimmed)
    setEditingId(null)
  }

  const statusDotColor =
    chat.connState === 'ready'
      ? chat.turnActive
        ? 'var(--primary-base)'
        : 'var(--status-success)'
      : chat.connState === 'connecting'
        ? 'var(--status-warning)'
        : 'var(--status-error)'

  return (
    <aside
      className="flex h-full min-h-0 w-full flex-col bg-transparent pl-2.5 pr-1 text-[var(--surface-foreground)]"
      aria-label="会话列表"
    >
      {/* Compact Section Header */}
      <header className="flex h-9 shrink-0 items-center justify-between gap-2 px-1.5 pt-1">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              chat.connState === 'connecting' || chat.turnActive ? 'animate-pulse' : ''
            }`}
            style={{ backgroundColor: statusDotColor }}
          />
          <span
            className="truncate font-semibold tracking-wider"
            style={{ fontSize: '11px', color: 'var(--surface-muted-foreground)' }}
          >
            会话
          </span>
          <span
            className="rounded-full px-1.5 tabular-nums"
            style={{
              fontSize: '10px',
              backgroundColor: 'color-mix(in srgb, var(--surface-foreground) 7%, transparent)',
              color: 'var(--surface-muted-foreground)'
            }}
          >
            {chat.sessions.length}
          </span>
        </div>

        <div className="flex items-center gap-1">
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              className="oc-quiet-icon inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md"
              aria-label="关闭会话栏"
            >
              <RiCloseLine className="h-4 w-4" />
            </button>
          )}
        </div>
      </header>

      {/* New Session + CLI Engine Dropdown */}
      <div className="flex shrink-0 flex-col gap-2 px-0.5 pt-1">
        <div className="flex items-stretch gap-1">
          <button
            type="button"
            disabled={chat.menuDisabled}
            onClick={() => handleCreate(chat.activeProvider)}
            className="flex h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2.5 font-medium transition-colors hover:bg-[var(--interactive-hover)] disabled:cursor-not-allowed disabled:opacity-45"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--surface-background) 85%, transparent)',
              color: 'var(--surface-foreground)',
              fontSize: 'var(--text-meta, 12px)',
              boxShadow: 'var(--oc-elevation-button)'
            }}
          >
            <RiAddLine className="h-3.5 w-3.5" />
            <span>新建会话</span>
          </button>

          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                disabled={chat.menuDisabled}
                className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-[var(--interactive-hover)] disabled:cursor-not-allowed disabled:opacity-45"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--surface-background) 85%, transparent)',
                  color: 'var(--surface-muted-foreground)',
                  boxShadow: 'var(--oc-elevation-button)'
                }}
                aria-label="选择 CLI 引擎新建会话"
                title="选择 CLI 引擎新建会话"
              >
                <RiArrowDownSLine className="h-4 w-4" />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="end"
                sideOffset={6}
                className="z-50 min-w-48 rounded-xl border p-1 backdrop-blur-md"
                style={{
                  borderColor: 'var(--interactive-border)',
                  backgroundColor: 'var(--surface-elevated)',
                  boxShadow: 'var(--oc-elevation-floating)'
                }}
              >
                <div
                  className="px-2 py-1 font-medium tracking-wider"
                  style={{ fontSize: '10px', color: 'var(--surface-muted-foreground)' }}
                >
                  使用指定 CLI 新建
                </div>
                {PROVIDER_IDS.map((id) => {
                  const info = providerMap.get(id)
                  return (
                    <DropdownMenu.Item
                      key={id}
                      onSelect={() => handleCreate(id)}
                      className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
                      style={{
                        fontSize: 'var(--text-meta, 12px)',
                        color: 'var(--surface-foreground)'
                      }}
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{
                          backgroundColor: info
                            ? info.available
                              ? 'var(--status-success)'
                              : 'var(--status-error)'
                            : 'var(--surface-muted-foreground)'
                        }}
                      />
                      <span className="flex-1 truncate">
                        {info?.label || PROVIDER_LABELS[id]}
                      </span>
                    </DropdownMenu.Item>
                  )
                })}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>

        {/* Search input */}
        <div
          className="flex h-8 items-center gap-1.5 rounded-lg px-2.5 transition-colors focus-within:ring-1 focus-within:ring-[color-mix(in_srgb,var(--primary-base)_40%,transparent)]"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--surface-foreground) 5%, transparent)',
            boxShadow: 'inset 0 0 0 0.5px var(--oc-edge)'
          }}
        >
          <RiSearchLine
            className="h-3.5 w-3.5 shrink-0"
            style={{ color: 'var(--surface-muted-foreground)' }}
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索会话…"
            aria-label="搜索会话"
            className="min-w-0 flex-1 border-0 bg-transparent outline-none"
            style={{
              fontSize: 'var(--text-meta, 12px)',
              color: 'var(--surface-foreground)'
            }}
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              style={{ color: 'var(--surface-muted-foreground)' }}
              aria-label="清除搜索"
            >
              <RiCloseLine className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {chat.menuError && (
        <p
          className="mx-2.5 mt-2 rounded-lg px-2 py-1"
          style={{
            fontSize: 'var(--text-micro, 11px)',
            backgroundColor: 'color-mix(in srgb, var(--status-error) 10%, transparent)',
            color: 'var(--status-error)'
          }}
          role="alert"
        >
          {chat.menuError}
        </p>
      )}

      {/* Session List */}
      <ul
        className="oc-scroll m-0 flex flex-1 list-none flex-col gap-0.5 overflow-y-auto px-0.5 py-2"
        role="listbox"
        aria-label="对话列表"
      >
        {filteredSessions.map((item) => {
          const isActive = item.id === chat.activeSessionId
          const isEditing = editingId === item.id
          const isConfirmDelete = confirmDeleteId === item.id
          const badgeProvider = item.provider ?? (isActive ? chat.activeProvider : undefined)

          return (
            <li
              key={item.id}
              className="group flex min-h-8.5 items-center gap-1 rounded-lg px-2 transition-colors hover:bg-[var(--interactive-hover)]"
              style={{
                backgroundColor: isActive
                  ? 'color-mix(in srgb, var(--surface-foreground) 8%, transparent)'
                  : undefined,
                boxShadow: isActive ? 'inset 0 0 0 0.5px var(--oc-elevation-ring)' : undefined
              }}
            >
              {isEditing ? (
                <div className="flex flex-1 items-center gap-1 py-1">
                  <input
                    type="text"
                    value={editingTitle}
                    onChange={(e) => setEditingTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        commitRename(item.id)
                      } else if (e.key === 'Escape') {
                        setEditingId(null)
                      }
                    }}
                    maxLength={60}
                    autoFocus
                    className="h-7 min-w-0 flex-1 rounded border px-2 outline-none focus:border-[var(--primary-base)]"
                    style={{
                      borderColor: 'var(--interactive-border)',
                      backgroundColor: 'var(--surface-background)',
                      color: 'var(--surface-foreground)',
                      fontSize: 'var(--text-meta, 12px)'
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => commitRename(item.id)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--interactive-hover)]"
                    style={{ color: 'var(--primary-base)' }}
                    aria-label="保存标题"
                  >
                    <RiCheckLine className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingId(null)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--interactive-hover)]"
                    style={{ color: 'var(--surface-muted-foreground)' }}
                    aria-label="取消重命名"
                  >
                    <RiCloseLine className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : isConfirmDelete ? (
                <div className="flex flex-1 items-center justify-between gap-1.5 px-1 py-1">
                  <span
                    className="truncate"
                    style={{
                      fontSize: 'var(--text-micro, 11px)',
                      color: 'var(--status-error)'
                    }}
                  >
                    确认删除？
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        chat.deleteSession(item.id)
                        setConfirmDeleteId(null)
                      }}
                      className="rounded px-1.5 py-0.5 font-medium"
                      style={{
                        backgroundColor: 'var(--status-error)',
                        color: '#ffffff',
                        fontSize: '10px'
                      }}
                    >
                      删除
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="rounded border px-1.5 py-0.5"
                      style={{
                        borderColor: 'var(--interactive-border)',
                        fontSize: '10px'
                      }}
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    disabled={chat.menuDisabled && !isActive}
                    onClick={() => {
                      chat.selectSession(item.id)
                      onCloseMobile?.()
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left"
                    style={{
                      fontSize: 'var(--text-meta, 12.5px)',
                      color: isActive
                        ? 'var(--surface-foreground)'
                        : 'var(--surface-muted-foreground)',
                      fontWeight: isActive ? 500 : 400
                    }}
                  >
                    {isActive && chat.turnActive ? (
                      <span
                        className="h-2 w-2 shrink-0 animate-pulse rounded-full"
                        style={{ backgroundColor: 'var(--primary-base)' }}
                        aria-label="回复中"
                      />
                    ) : (
                      <RiMessage3Line className="h-3.5 w-3.5 shrink-0 opacity-65" />
                    )}
                    <span className="min-w-0 flex-1 truncate" title={item.title}>
                      {item.title}
                    </span>
                    {badgeProvider && (
                      <span
                        className="shrink-0 rounded px-1 py-0.5 font-mono"
                        style={{
                          fontSize: '9px',
                          lineHeight: '10px',
                          backgroundColor: 'var(--surface-muted)',
                          color: 'var(--surface-muted-foreground)'
                        }}
                        title={PROVIDER_LABELS[badgeProvider]}
                      >
                        {PROVIDER_SHORT_BADGE[badgeProvider]}
                      </span>
                    )}
                  </button>

                  <div
                    className={`flex shrink-0 items-center gap-0.5 transition-opacity ${
                      isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={chat.menuDisabled}
                      onClick={() => startRename(item)}
                      className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--interactive-hover)] disabled:opacity-35"
                      style={{ color: 'var(--surface-muted-foreground)' }}
                      title="重命名"
                      aria-label={`重命名 ${item.title}`}
                    >
                      <RiEditLine className="h-3 w-3" />
                    </button>
                    {item.id !== 'main' && (
                      <button
                        type="button"
                        disabled={chat.menuDisabled}
                        onClick={() => {
                          setEditingId(null)
                          setConfirmDeleteId(item.id)
                        }}
                        className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-[var(--interactive-hover)] hover:text-[var(--status-error)] disabled:opacity-35"
                        style={{ color: 'var(--surface-muted-foreground)' }}
                        title="删除"
                        aria-label={`删除 ${item.title}`}
                      >
                        <RiDeleteBin6Line className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </>
              )}
            </li>
          )
        })}

        {filteredSessions.length === 0 && (
          <li
            className="px-3 py-6 text-center"
            style={{
              fontSize: 'var(--text-meta, 12px)',
              color: 'var(--surface-muted-foreground)'
            }}
          >
            没有匹配的会话
          </li>
        )}
      </ul>

      {/* Footer */}
      <footer
        className="flex h-10 shrink-0 items-center justify-between gap-2 px-1.5 pt-1"
        style={{
          fontSize: 'var(--text-micro, 11px)',
          color: 'var(--surface-muted-foreground)'
        }}
      >
        <span className="min-w-0 flex-1 truncate">{chat.statusText}</span>
        {chat.connState === 'offline' || chat.connState === 'error' ? (
          <button
            type="button"
            onClick={chat.reconnect}
            className="oc-quiet-icon inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 font-medium"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--surface-foreground) 6%, transparent)',
              color: 'var(--surface-foreground)'
            }}
          >
            <RiRefreshLine className="h-3 w-3" />
            <span>重连</span>
          </button>
        ) : confirmReset ? (
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => {
                chat.resetSession()
                setConfirmReset(false)
              }}
              className="cursor-pointer rounded-full px-2 py-0.5 font-medium"
              style={{ backgroundColor: 'var(--status-error)', color: '#ffffff' }}
            >
              确认清空
            </button>
            <button
              type="button"
              onClick={() => setConfirmReset(false)}
              className="oc-quiet-icon cursor-pointer rounded-full px-2 py-0.5"
            >
              取消
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={!chat.canReset}
            onClick={() => setConfirmReset(true)}
            className="oc-quiet-icon h-6 shrink-0 cursor-pointer rounded-full px-2 transition-colors disabled:opacity-40"
          >
            清空
          </button>
        )}
      </footer>
    </aside>
  )
}

export default SessionSidebar
