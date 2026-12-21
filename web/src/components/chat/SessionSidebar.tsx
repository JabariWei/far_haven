import React, { useMemo, useState } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import * as Tooltip from '@radix-ui/react-tooltip'
import {
  RiAddLine,
  RiArrowDownSLine,
  RiCheckLine,
  RiCloseLine,
  RiDeleteBin6Line,
  RiEditBoxLine,
  RiEditLine,
  RiLayoutLeftLine,
  RiPushpin2Fill,
  RiPushpin2Line,
  RiRefreshLine,
  RiSearchLine,
  RiSettings3Line
} from '@remixicon/react'
import { PROVIDER_IDS, PROVIDER_LABELS, type ProviderId, type SessionItem } from '@/chat-protocol'
import type { ChatStreamController } from '@/chat/useChatStream'
import { useWorkbenchUiStore, type SettingsTab } from '@/store/workbenchUiStore'
import { cn } from '@/lib/utils'

export interface SessionSidebarProps {
  chat: ChatStreamController
  collapsed?: boolean
  onToggleSidebar?: () => void
  onOpenSettings?: (tab?: SettingsTab) => void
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

function SidebarIconTip({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Tooltip.Root delayDuration={200}>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side="bottom"
          sideOffset={6}
          className="oc-glass-popover z-50 border border-[var(--oc-edge)] px-2 py-1 text-xs text-[var(--surface-foreground)]"
        >
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

export const SessionSidebar: React.FC<SessionSidebarProps> = ({
  chat,
  collapsed = false,
  onToggleSidebar,
  onOpenSettings,
  onCloseMobile
}) => {
  const [search, setSearch] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [pinnedOpen, setPinnedOpen] = useState(true)
  const [chatsOpen, setChatsOpen] = useState(true)

  const pinnedSessionIds = useWorkbenchUiStore((s) => s.pinnedSessionIds)
  const togglePinSession = useWorkbenchUiStore((s) => s.togglePinSession)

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

  const pinnedSet = useMemo(() => new Set(pinnedSessionIds), [pinnedSessionIds])

  const pinnedSessions = useMemo(
    () => filteredSessions.filter((item) => pinnedSet.has(item.id)),
    [filteredSessions, pinnedSet]
  )
  const regularSessions = useMemo(
    () => filteredSessions.filter((item) => !pinnedSet.has(item.id)),
    [filteredSessions, pinnedSet]
  )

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

  const renderSessionRow = (item: SessionItem) => {
    const isActive = item.id === chat.activeSessionId
    const isEditing = editingId === item.id
    const isConfirmDelete = confirmDeleteId === item.id
    const isPinned = pinnedSet.has(item.id)
    const badgeProvider = item.provider ?? (isActive ? chat.activeProvider : undefined)

    return (
      <li
        key={item.id}
        className={cn(
          'group flex min-h-[30px] items-center gap-1 rounded-lg px-2 transition-colors',
          isActive
            ? 'bg-[color-mix(in_srgb,var(--surface-foreground)_7.5%,transparent)]'
            : 'hover:bg-[var(--interactive-hover)]'
        )}
      >
        {isEditing ? (
          <div className="flex flex-1 items-center gap-1 py-0.5">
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
              className="h-6.5 min-w-0 flex-1 rounded-md border border-[var(--interactive-border)] bg-[var(--surface-background)] px-2 text-[12.5px] text-[var(--surface-foreground)] outline-none focus:border-[var(--primary-base)]"
            />
            <button
              type="button"
              onClick={() => commitRename(item.id)}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--primary-base)] hover:bg-[var(--interactive-hover)]"
              aria-label="保存标题"
            >
              <RiCheckLine className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setEditingId(null)}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--surface-muted-foreground)] hover:bg-[var(--interactive-hover)]"
              aria-label="取消重命名"
            >
              <RiCloseLine className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : isConfirmDelete ? (
          <div className="flex flex-1 items-center justify-between gap-1.5 py-0.5">
            <span className="truncate text-[11.5px] text-[var(--status-error)]">确认删除？</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  chat.deleteSession(item.id)
                  setConfirmDeleteId(null)
                }}
                className="cursor-pointer rounded bg-[var(--status-error)] px-1.5 py-0.5 text-[10.5px] font-medium text-white"
              >
                删除
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeleteId(null)}
                className="cursor-pointer rounded border border-[var(--interactive-border)] px-1.5 py-0.5 text-[10.5px] text-[var(--surface-muted-foreground)]"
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
              className={cn(
                'flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1 text-left text-[13px]',
                isActive
                  ? 'font-medium text-[var(--surface-foreground)]'
                  : 'text-[var(--surface-muted-foreground)] group-hover:text-[var(--surface-foreground)]'
              )}
            >
              {isActive && chat.turnActive && (
                <span
                  className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--primary-base)]"
                  aria-label="回复中"
                />
              )}
              <span className="min-w-0 flex-1 truncate" title={item.title}>
                {item.title}
              </span>
              {badgeProvider && (
                <span
                  className="shrink-0 font-mono text-[10px] text-[var(--surface-muted-foreground)] opacity-60 group-hover:hidden"
                  title={PROVIDER_LABELS[badgeProvider]}
                >
                  {PROVIDER_SHORT_BADGE[badgeProvider]}
                </span>
              )}
            </button>

            <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex group-focus-within:flex">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  togglePinSession(item.id)
                }}
                className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--surface-muted-foreground)] hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)]"
                title={isPinned ? '取消置顶' : '置顶会话'}
                aria-label={isPinned ? `取消置顶 ${item.title}` : `置顶 ${item.title}`}
              >
                {isPinned ? (
                  <RiPushpin2Fill className="h-3 w-3 text-[var(--primary-base)]" />
                ) : (
                  <RiPushpin2Line className="h-3 w-3" />
                )}
              </button>
              <button
                type="button"
                disabled={chat.menuDisabled}
                onClick={(e) => {
                  e.stopPropagation()
                  startRename(item)
                }}
                className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--surface-muted-foreground)] hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)] disabled:opacity-35"
                title="重命名"
                aria-label={`重命名 ${item.title}`}
              >
                <RiEditLine className="h-3 w-3" />
              </button>
              {item.id !== 'main' && (
                <button
                  type="button"
                  disabled={chat.menuDisabled}
                  onClick={(e) => {
                    e.stopPropagation()
                    setEditingId(null)
                    setConfirmDeleteId(item.id)
                  }}
                  className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--surface-muted-foreground)] hover:bg-[var(--interactive-hover)] hover:text-[var(--status-error)] disabled:opacity-35"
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
  }

  return (
    <Tooltip.Provider delayDuration={200}>
      <aside
        className="flex h-full min-h-0 w-full select-none flex-col bg-transparent px-2.5 text-[var(--surface-foreground)]"
        aria-label="会话列表"
      >
        {/* Top 40px OpenChamber Icon Bar */}
        <header className="flex h-10 shrink-0 items-center justify-between gap-1 px-0.5">
          <div className="flex items-center gap-0.5">
            {onToggleSidebar && !onCloseMobile && (
              <SidebarIconTip label="收起会话栏">
                <button
                  type="button"
                  onClick={onToggleSidebar}
                  aria-label="收起会话栏"
                  className="oc-quiet-icon inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md"
                >
                  <RiLayoutLeftLine className="h-[17px] w-[17px]" />
                </button>
              </SidebarIconTip>
            )}
            <DropdownMenu.Root>
              <SidebarIconTip label="新建对话（选择编程工具）">
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    disabled={chat.menuDisabled}
                    aria-label="新建会话"
                    className="oc-quiet-icon inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <RiEditBoxLine className="h-[17px] w-[17px]" />
                  </button>
                </DropdownMenu.Trigger>
              </SidebarIconTip>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="start"
                  sideOffset={6}
                  className="oc-glass-popover z-50 min-w-52 border border-[var(--oc-edge)] p-1"
                >
                  <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--surface-muted-foreground)]">
                    选择编程工具新建对话
                  </div>
                  {PROVIDER_IDS.map((id) => {
                    const info = providerMap.get(id)
                    const isDefault = id === chat.activeProvider
                    return (
                      <DropdownMenu.Item
                        key={id}
                        onSelect={() => handleCreate(id)}
                        className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-[var(--surface-foreground)] outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
                      >
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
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
                        {isDefault && (
                          <span className="shrink-0 text-[10px] text-[var(--surface-muted-foreground)]">
                            当前
                          </span>
                        )}
                      </DropdownMenu.Item>
                    )
                  })}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>

          <div className="flex items-center gap-0.5">
            <DropdownMenu.Root>
              <SidebarIconTip label="指定引擎新建会话">
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    disabled={chat.menuDisabled}
                    aria-label="指定 CLI 引擎新建会话"
                    className="oc-quiet-icon inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <RiAddLine className="h-[17px] w-[17px]" />
                  </button>
                </DropdownMenu.Trigger>
              </SidebarIconTip>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="end"
                  sideOffset={6}
                  className="oc-glass-popover z-50 min-w-52 border border-[var(--oc-edge)] p-1"
                >
                  <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--surface-muted-foreground)]">
                    选择编程工具新建对话
                  </div>
                  {PROVIDER_IDS.map((id) => {
                    const info = providerMap.get(id)
                    const isDefault = id === chat.activeProvider
                    return (
                      <DropdownMenu.Item
                        key={id}
                        onSelect={() => handleCreate(id)}
                        className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-[var(--surface-foreground)] outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
                      >
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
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
                        {isDefault && (
                          <span className="shrink-0 text-[10px] text-[var(--surface-muted-foreground)]">
                            当前
                          </span>
                        )}
                      </DropdownMenu.Item>
                    )
                  })}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>

            {onCloseMobile && (
              <button
                type="button"
                onClick={onCloseMobile}
                className="oc-quiet-icon inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md"
                aria-label="关闭会话栏"
              >
                <RiCloseLine className="h-4 w-4" />
              </button>
            )}
          </div>
        </header>

        {/* Flat Search Input */}
        <div className="mt-0.5 flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[color-mix(in_srgb,var(--surface-foreground)_4.5%,transparent)] px-2.5 transition-colors focus-within:bg-[color-mix(in_srgb,var(--surface-foreground)_6.5%,transparent)]">
          <RiSearchLine className="h-3.5 w-3.5 shrink-0 text-[var(--surface-muted-foreground)]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索"
            aria-label="搜索会话"
            className="min-w-0 flex-1 border-0 bg-transparent text-[13px] text-[var(--surface-foreground)] outline-none placeholder:text-[var(--surface-muted-foreground)]"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="cursor-pointer text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)]"
              aria-label="清除搜索"
            >
              <RiCloseLine className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {chat.menuError && (
          <p
            className="mt-2 rounded-lg bg-[color-mix(in_srgb,var(--status-error)_10%,transparent)] px-2.5 py-1 text-[11px] text-[var(--status-error)]"
            role="alert"
          >
            {chat.menuError}
          </p>
        )}

        {/* Grouped Session List */}
        <div className="oc-scroll flex flex-1 flex-col gap-3 overflow-y-auto py-3">
          {pinnedSessions.length > 0 && (
            <section>
              <button
                type="button"
                onClick={() => setPinnedOpen((v) => !v)}
                className="mb-1 flex w-full cursor-pointer items-center gap-1 px-2 text-left text-[11.5px] font-medium text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)]"
              >
                <span>已置顶</span>
                <RiArrowDownSLine
                  className={cn(
                    'h-3.5 w-3.5 transition-transform',
                    !pinnedOpen && '-rotate-90'
                  )}
                />
              </button>
              {pinnedOpen && (
                <ul className="m-0 flex list-none flex-col gap-0.5 p-0" role="listbox" aria-label="已置顶会话">
                  {pinnedSessions.map(renderSessionRow)}
                </ul>
              )}
            </section>
          )}

          <section>
            <button
              type="button"
              onClick={() => setChatsOpen((v) => !v)}
              className="mb-1 flex w-full cursor-pointer items-center gap-1 px-2 text-left text-[11.5px] font-medium text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)]"
            >
              <span>聊天</span>
              <RiArrowDownSLine
                className={cn(
                  'h-3.5 w-3.5 transition-transform',
                  !chatsOpen && '-rotate-90'
                )}
              />
            </button>
            {chatsOpen && (
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0" role="listbox" aria-label="对话列表">
                {regularSessions.map(renderSessionRow)}
              </ul>
            )}
          </section>

          {filteredSessions.length === 0 && (
            <div className="px-3 py-6 text-center text-xs text-[var(--surface-muted-foreground)]">
              没有匹配的会话
            </div>
          )}
        </div>

        {/* OpenChamber minimal bottom footer: gear icon only (plus reconnect on error) */}
        <footer className="flex h-10 shrink-0 items-center justify-between gap-2 px-0.5 pb-1">
          <button
            type="button"
            onClick={() => onOpenSettings?.('general')}
            aria-label="设置"
            title="设置"
            className="oc-quiet-icon inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md"
          >
            <RiSettings3Line className="h-[17px] w-[17px]" />
          </button>

          {(chat.connState === 'offline' || chat.connState === 'error') && (
            <button
              type="button"
              onClick={chat.reconnect}
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--status-error)_12%,transparent)] px-2.5 text-[11px] font-medium text-[var(--status-error)] transition-colors hover:bg-[color-mix(in_srgb,var(--status-error)_20%,transparent)]"
            >
              <RiRefreshLine className="h-3 w-3" />
              <span>重连</span>
            </button>
          )}
        </footer>
      </aside>
    </Tooltip.Provider>
  )
}

export default SessionSidebar
