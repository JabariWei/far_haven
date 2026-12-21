import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  RiArrowDownLine,
  RiCloseLine,
  RiErrorWarningLine,
  RiLoader4Line,
  RiMenu3Line,
  RiRefreshLine,
  RiTerminalLine
} from '@remixicon/react'
import type { ProviderId } from '@/chat-protocol'
import { useTranscriptEngine } from '@/chat/engine/useTranscriptEngine'
import type { ChatStreamController } from '@/chat/useChatStream'
import { useWorkspaceFilesIndex } from '@/chat/useWorkspaceFilesIndex'
import { EXAMPLE_MARKDOWN } from '@/content/example'
import { MessageContent } from '@/components/content/MessageContent'
import { ChatComposer, type ChatComposerHandle } from './ChatComposer'
import { ChatPermissionDock } from './ChatPermissionDock'
import { ChatQueueStrip } from './ChatQueueStrip'
import { ChatTurnView } from './ChatTurnView'
import { WorkingStatusPill } from './WorkingStatusPill'
import { computeSessionTelemetry } from '@/chat/usageTelemetry'
import { useWorkbenchUiStore, type DockTab, type WorkStatusSectionId } from '@/store/workbenchUiStore'
import { cn } from '@/lib/utils'

export interface ChatPaneHandle {
  focusComposer: () => void
  openModelPicker: () => void
  openEffortPicker: () => void
  openModePicker: () => void
}

export interface ChatPaneProps {
  chat: ChatStreamController
  instanceName: string
  onOpenFile?: (path: string) => void
  onOpenDockTab?: (tab: DockTab) => void
  onOpenWorkStatusSection?: (section: WorkStatusSectionId) => void
  onSwitchOrCreateProvider?: (provider: ProviderId) => void
  onRunTerminalCommand?: (cmd: string) => void
  onJumpToTurn?: (turnId: string) => void
}

export const ChatPane = forwardRef<ChatPaneHandle, ChatPaneProps>(function ChatPane(
  {
    chat,
    instanceName,
    onOpenFile,
    onOpenDockTab,
    onOpenWorkStatusSection,
    onSwitchOrCreateProvider,
    onRunTerminalCommand,
    onJumpToTurn
  },
  ref
) {
  const composerRef = useRef<ChatComposerHandle | null>(null)
  const [showExample, setShowExample] = useState(false)
  const [copyState, setCopyState] = useState<{ key: string; ok: boolean } | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)
  const copyTimerRef = useRef<number | null>(null)

  useImperativeHandle(ref, () => ({
    focusComposer: () => composerRef.current?.focus(),
    openModelPicker: () => composerRef.current?.openModelPicker(),
    openEffortPicker: () => composerRef.current?.openEffortPicker(),
    openModePicker: () => composerRef.current?.openModePicker()
  }))

  const activeCatalog = chat.catalogs[chat.activeProvider]

  const expandReasoningWhileStreaming = useWorkbenchUiStore((s) => s.expandReasoningWhileStreaming)
  const filesIndex = useWorkspaceFilesIndex(instanceName)

  const telemetry = useMemo(
    () => computeSessionTelemetry(chat.turns, chat.activeProvider, chat.activeModel),
    [chat.activeModel, chat.activeProvider, chat.turns]
  )

  const userPrompts = useMemo(
    () =>
      chat.turns
        .filter((t) => Boolean(t.userText.trim()))
        .map((t, i) => ({
          id: t.id,
          index: i + 1,
          text: t.userText.replace(/\s+/g, ' ').trim()
        })),
    [chat.turns]
  )

  const engineRows = useMemo(
    () =>
      chat.turns.map((turn) => ({
        id: turn.id,
        sticky: false,
        estimate: Math.max(
          120,
          Math.min(
            900,
            80 +
              turn.parts.reduce((acc, part) => {
                if (part.kind === 'text') return acc + Math.ceil(part.text.length / 3)
                if (part.kind === 'tool') return acc + 72
                if (part.kind === 'reasoning') return acc + 48
                return acc + 36
              }, 0)
          )
        )
      })),
    [chat.turns]
  )

  const engine = useTranscriptEngine({
    scope: `${instanceName}:${chat.activeSessionId || 'default'}`,
    rows: engineRows,
    isStreaming: chat.streaming,
    paused: showExample,
    contentKey: chat.contentTick,
    instantContent: chat.contentInstant,
    resetKey: chat.resetTick
  })

  useEffect(() => {
    if (chat.turns.length > 0 && showExample) {
      setShowExample(false)
    }
  }, [chat.turns.length, showExample])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  const handleCopy = useCallback(async (key: string, text: string) => {
    let ok = false
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        ok = true
      }
    } catch {
      ok = false
    }
    setCopyState({ key, ok })
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => setCopyState(null), 2200)
  }, [])

  const handleReusePrompt = useCallback(
    (text: string) => {
      chat.setDraft(text)
      window.requestAnimationFrame(() => composerRef.current?.focus())
    },
    [chat]
  )

  const handleSubmit = useCallback(
    (text: string) => {
      setShowExample(false)
      engine.resetForNewTurn()
      const ok = chat.sendMessage(text)
      if (ok) {
        chat.setDraft('')
        engine.jumpToBottom(true)
      }
    },
    [chat, engine]
  )

  const handleQueue = useCallback(
    (text: string) => {
      chat.queueMessage(text)
    },
    [chat]
  )

  const handleSlashCommand = useCallback(
    (rawInput: string) => {
      const trimmed = rawInput.trim()
      if (!trimmed) return
      const token = trimmed.replace(/^\/+/, '').split(/\s+/)[0].toLowerCase()
      const rawText = trimmed.startsWith('/') ? trimmed : `/${trimmed}`

      // 1. Fixed workbench commands
      switch (token) {
        case 'claude':
        case 'codex':
        case 'antigravity':
        case 'opencode':
          if (onSwitchOrCreateProvider) onSwitchOrCreateProvider(token)
          else chat.setProvider(token)
          return
        case 'clear':
          if (chat.canReset) setConfirmReset(true)
          return
        case 'new':
          if (!chat.menuDisabled) {
            chat.createSession(`会话 ${chat.sessions.length + 1}`, chat.activeProvider)
          }
          return
        case 'files':
        case 'git':
        case 'preview':
        case 'terminal':
          onOpenDockTab?.(token)
          return
      }

      const routeWebCommand = (name: string) => {
        switch (name) {
          case 'model':
            composerRef.current?.openModelPicker()
            break
          case 'effort':
            composerRef.current?.openEffortPicker()
            break
          case 'mode':
            if (
              (activeCatalog?.modes?.length ?? 0) > 0 ||
              (activeCatalog?.agents?.length ?? 0) > 0
            ) {
              composerRef.current?.openModePicker()
            } else if (chat.canChooseMode) {
              chat.setToolsEnabled(!chat.toolsEnabled)
            }
            break
          case 'mcp':
            onOpenWorkStatusSection?.('mcp')
            break
          case 'plugin':
          case 'plugins':
            onOpenWorkStatusSection?.('plugins')
            break
          case 'status':
          case 'usage':
            if (onOpenWorkStatusSection) onOpenWorkStatusSection('usage')
            else onOpenDockTab?.('status')
            break
          default:
            onOpenDockTab?.('status')
            break
        }
      }

      // 2. Catalog-driven 3-category routing
      const catCmd = activeCatalog?.commands.find(
        (c) => c.name.trim().replace(/^\/+/, '').toLowerCase() === token
      )
      if (catCmd) {
        if (catCmd.execution === 'web') {
          routeWebCommand(token)
          return
        }
        if (catCmd.execution === 'terminal') {
          const fallback = `${chat.activeProvider} ${token}`
          const cmdLine = catCmd.terminal_cmd?.trim() || fallback
          if (onRunTerminalCommand) onRunTerminalCommand(cmdLine)
          else onOpenDockTab?.('terminal')
          return
        }
        // native: send full command straight to CLI
        handleSubmit(rawText)
        return
      }

      // 3. Built-in web UI commands even before catalog arrives
      if (
        token === 'model' ||
        token === 'effort' ||
        token === 'mode' ||
        token === 'mcp' ||
        token === 'plugin' ||
        token === 'plugins' ||
        token === 'status' ||
        token === 'usage'
      ) {
        routeWebCommand(token)
        return
      }

      // 4. Unrecognized /command -> forward natively to CLI
      handleSubmit(rawText)
    },
    [
      activeCatalog?.agents?.length,
      activeCatalog?.commands,
      activeCatalog?.modes?.length,
      chat,
      handleSubmit,
      onOpenDockTab,
      onOpenWorkStatusSection,
      onRunTerminalCommand,
      onSwitchOrCreateProvider
    ]
  )

  const composerElement = (
    <ChatComposer
      ref={composerRef}
      value={chat.draft}
      onChange={chat.setDraft}
      providers={chat.providers}
      activeProvider={chat.activeProvider}
      activeModel={chat.activeModel}
      catalog={activeCatalog}
      catalogLoading={chat.catalogLoading}
      activeEffort={chat.activeEffort}
      activeMode={chat.activeMode}
      activeAgent={chat.activeAgent}
      nativeExtensions={chat.nativeExtensions}
      onChangeModel={chat.setModel}
      onSelectEffort={chat.selectEffort}
      onSelectMode={chat.selectMode}
      onSelectAgent={chat.selectAgent}
      onToggleNativeExtensions={chat.setNativeExtensions}
      onRefreshProviders={chat.refreshProviders}
      onRefreshCatalog={chat.refreshCatalog}
      toolsEnabled={chat.toolsEnabled}
      onToggleTools={chat.setToolsEnabled}
      autoReadEnabled={chat.autoReadEnabled}
      onToggleAutoRead={chat.setAutoReadEnabled}
      canType={chat.canType}
      canChooseMode={chat.canChooseMode}
      turnActive={chat.turnActive}
      remoteBusy={chat.remoteBusy}
      cancelling={chat.cancelling}
      connState={chat.connState}
      sessionLoading={chat.sessionLoading}
      resetting={chat.resetting}
      workspaceFiles={filesIndex.files}
      filesLoading={filesIndex.loading}
      promptHistory={chat.promptHistory}
      onSubmit={handleSubmit}
      onQueue={handleQueue}
      onCancel={chat.cancelTurn}
      onSlashCommand={handleSlashCommand}
      onEnsureFiles={filesIndex.ensureIndexed}
      telemetry={telemetry}
      onOpenWorkStatus={onOpenDockTab ? () => onOpenDockTab('status') : undefined}
    />
  )

  const isHeroEmpty = !showExample && !chat.sessionLoading && chat.turns.length === 0
  const jumpVisible = !showExample && (!engine.stick || engine.fresh) && chat.turns.length > 0
  const showDisconnectedPill =
    chat.connState === 'offline' || chat.connState === 'error' || chat.remoteBusy

  const floatingAlerts = (chat.error || showDisconnectedPill || confirmReset) && (
    <div className="pointer-events-none absolute inset-x-0 top-3 z-20 flex flex-col items-center gap-1.5 px-4">
      {showDisconnectedPill && (
        <div
          className="oc-glass-popover pointer-events-auto inline-flex items-center gap-2 rounded-full border border-[color-mix(in_srgb,var(--status-error)_30%,transparent)] px-3 py-1 text-xs text-[var(--surface-foreground)]"
          role="status"
        >
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-error)]" aria-hidden="true" />
          <span className="max-w-[260px] truncate text-[var(--surface-muted-foreground)]">
            {chat.statusText}
          </span>
          <button
            type="button"
            onClick={chat.reconnect}
            className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--surface-foreground)_8%,transparent)] px-2 py-0.5 text-[11px] font-medium text-[var(--surface-foreground)] transition-colors hover:bg-[color-mix(in_srgb,var(--surface-foreground)_14%,transparent)]"
          >
            <RiRefreshLine className="h-3 w-3" />
            <span>重连</span>
          </button>
        </div>
      )}

      {chat.error && (
        <div
          className="oc-glass-popover pointer-events-auto inline-flex max-w-[min(560px,100%)] items-center gap-2 rounded-full border border-[color-mix(in_srgb,var(--status-error)_35%,transparent)] px-3 py-1 text-xs text-[var(--status-error)]"
          role="alert"
        >
          <RiErrorWarningLine className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 truncate">{chat.error}</span>
          <button
            type="button"
            onClick={chat.clearError}
            className="shrink-0 cursor-pointer opacity-75 hover:opacity-100"
            aria-label="关闭错误提示"
          >
            <RiCloseLine className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {confirmReset && (
        <div className="oc-glass-popover pointer-events-auto inline-flex items-center gap-2 rounded-full border border-[var(--oc-edge)] px-3 py-1 text-xs">
          <span className="text-[var(--surface-muted-foreground)]">确认清空当前会话？</span>
          <button
            type="button"
            onClick={() => {
              chat.resetSession()
              setConfirmReset(false)
            }}
            className="cursor-pointer rounded-full bg-[var(--status-error)] px-2.5 py-0.5 text-[11px] font-medium text-white"
          >
            确认清空
          </button>
          <button
            type="button"
            onClick={() => setConfirmReset(false)}
            className="oc-quiet-icon cursor-pointer rounded-full px-2 py-0.5 text-[11px]"
          >
            取消
          </button>
        </div>
      )}
    </div>
  )

  /* OpenChamber 1:1 Centered Hero Empty State */
  if (isHeroEmpty) {
    return (
      <section
        className="relative flex h-full min-h-0 min-w-0 flex-col items-center justify-center overflow-hidden bg-transparent px-6 pb-12 text-[var(--surface-foreground)]"
        aria-label="AI 对话工作区"
      >
        {floatingAlerts}

        <div className="flex w-full max-w-[768px] flex-col items-center">
          <h1 className="m-0 mb-8 text-center text-[28px] font-medium tracking-tight text-[var(--surface-foreground)] sm:text-[32px]">
            我们今天要做什么？
          </h1>

          <div className="w-full">
            {/* Subtle bar directly above composer matching OpenChamber empty state */}
            <div className="flex items-center justify-between gap-2 px-1 pb-2 text-[12px] text-[var(--surface-muted-foreground)]">
              <div className="flex min-w-0 items-center gap-2">
                <RiTerminalLine className="h-3.5 w-3.5 shrink-0 text-[var(--surface-muted-foreground)]" />
                <span className="truncate font-medium text-[var(--surface-foreground)]">
                  {instanceName || '工作区'}
                </span>
              </div>

              <button
                type="button"
                onClick={() => {
                  setShowExample(true)
                  engine.resetScroll()
                }}
                className="cursor-pointer bg-transparent text-[12px] text-[var(--surface-muted-foreground)] transition-colors hover:text-[var(--surface-foreground)]"
              >
                渲染示例
              </button>
            </div>

            {composerElement}
          </div>
        </div>
      </section>
    )
  }

  /* Active Conversation View */
  return (
    <section
      className="relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-transparent text-[var(--surface-foreground)]"
      aria-label="AI 对话工作区"
    >
      {floatingAlerts}

      {/* OpenChamber subtle inner strip: left "打开概览", right prompt nav */}
      {!showExample && chat.turns.length > 0 && (
        <div className="flex h-8 shrink-0 items-center justify-between px-4 text-[12px] text-[var(--surface-muted-foreground)]">
          <button
            type="button"
            onClick={() => onOpenDockTab?.('status')}
            className="cursor-pointer rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)]"
          >
            打开上下文
          </button>

          {userPrompts.length > 0 && (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  aria-label="提示词导航"
                  title="提示词导航"
                  className="oc-quiet-icon inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md"
                >
                  <RiMenu3Line className="h-3.5 w-3.5" />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="end"
                  sideOffset={6}
                  className="oc-glass-popover z-50 max-h-72 w-72 overflow-y-auto border border-[var(--oc-edge)] p-1.5 text-xs"
                >
                  <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--surface-muted-foreground)]">
                    提示词导航（{userPrompts.length}）
                  </div>
                  {userPrompts.map((item) => (
                    <DropdownMenu.Item
                      key={item.id}
                      onSelect={() => {
                        if (onJumpToTurn) {
                          onJumpToTurn(item.id)
                        } else {
                          const el = document.querySelector(`[data-turn-id="${item.id}"]`)
                          el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                        }
                      }}
                      className="flex cursor-pointer items-baseline gap-2 rounded-lg px-2 py-1.5 text-[var(--surface-foreground)] outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
                    >
                      <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--surface-muted-foreground)]">
                        {item.index}.
                      </span>
                      <span className="min-w-0 flex-1 truncate">{item.text}</span>
                    </DropdownMenu.Item>
                  ))}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          )}
        </div>
      )}

      {/* Transcript Scroll Stage */}
      <div className="relative flex min-h-0 min-w-0 flex-1">
        <div
          ref={engine.scrollerRef}
          onScroll={engine.onScroll}
          className="oc-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4"
          role="log"
          aria-live="polite"
          aria-label="对话记录"
        >
          {showExample ? (
            <div className="mx-auto flex max-w-[768px] flex-col gap-3">
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--interactive-border)] bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--surface-muted-foreground)]">
                <span>本地 Markdown 与 OpenUI 数据卡片渲染示例</span>
                <button
                  type="button"
                  onClick={() => {
                    setShowExample(false)
                    engine.jumpToBottom(true)
                  }}
                  className="cursor-pointer rounded border border-[var(--interactive-border)] px-2 py-0.5 text-[var(--surface-foreground)] transition-colors hover:bg-[var(--interactive-hover)]"
                >
                  关闭
                </button>
              </div>
              <MessageContent source={EXAMPLE_MARKDOWN} streaming={false} />
            </div>
          ) : chat.sessionLoading && chat.turns.length === 0 ? (
            <div className="flex min-h-full flex-col items-center justify-center gap-3">
              <RiLoader4Line className="h-5 w-5 animate-spin text-[var(--primary-base)]" />
              <p className="m-0 text-xs text-[var(--surface-muted-foreground)]">
                正在加载会话历史…
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-6 pb-4">
              {chat.turns.map((turn, idx) => {
                const isTail = idx >= chat.turns.length - 8
                const isBuilt = isTail || engine.builtIds.has(turn.id)
                if (!isBuilt) {
                  return (
                    <div
                      key={turn.id}
                      data-turn-id={turn.id}
                      style={{
                        minHeight: `${engine.getRowHeight(turn.id, 180)}px`
                      }}
                      aria-hidden="true"
                    />
                  )
                }
                return (
                  <ChatTurnView
                    key={turn.id}
                    turn={turn}
                    isActiveTurn={idx === chat.turns.length - 1}
                    turnActive={chat.turnActive}
                    cancelling={chat.cancelling}
                    pendingEcho={chat.pendingEcho !== null}
                    provider={chat.activeProvider}
                    model={chat.activeModel}
                    expandReasoningWhileStreaming={expandReasoningWhileStreaming}
                    disabledIds={chat.disabledToolIds}
                    copiedKey={copyState?.key ?? null}
                    copyOk={copyState?.ok ?? false}
                    onCopy={handleCopy}
                    onReusePrompt={handleReusePrompt}
                    onDecision={chat.decideTool}
                    onOpenFile={onOpenFile}
                    measureRef={(el) => engine.measureRow(turn.id, el)}
                  />
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Floating Composer Dock */}
      <footer className="relative shrink-0 bg-transparent px-4 pb-3 pt-1">
        <div className="mx-auto flex max-w-[768px] flex-col gap-2">
          {jumpVisible && (
            <button
              type="button"
              onClick={() => engine.jumpToBottom(false)}
              aria-label={engine.fresh ? '有新内容，回到底部' : '滚动到底部'}
              title={engine.fresh ? '有新内容 · 回到底部' : '滚动到底部'}
              className={cn(
                'inline-flex h-8 w-8 cursor-pointer items-center justify-center self-start rounded-full border transition-colors hover:bg-[var(--interactive-hover)]',
                engine.fresh
                  ? 'border-[var(--primary-base)] bg-[var(--surface-background)] text-[var(--primary-base)]'
                  : 'border-[var(--interactive-border)] bg-[var(--surface-background)] text-[var(--surface-foreground)]'
              )}
              style={{ boxShadow: 'var(--oc-elevation-button)' }}
            >
              <RiArrowDownLine className="h-4 w-4" />
            </button>
          )}

          <WorkingStatusPill
            turnActive={chat.turnActive}
            pendingEcho={chat.pendingEcho !== null}
            cancelling={chat.cancelling}
            provider={chat.activeProvider}
            turns={chat.turns}
            pendingApprovals={chat.pendingApprovals}
          />
          <ChatPermissionDock
            pendingTools={chat.pendingApprovals}
            scrolledUp={engine.scrolledUp}
            disabled={chat.connState !== 'ready' || chat.cancelling}
            onDecision={chat.decideTool}
            onOpenFile={onOpenFile}
          />
          <ChatQueueStrip
            items={chat.queuedMessages}
            canSendNow={chat.canType && !chat.turnActive && !chat.remoteBusy}
            onRemove={chat.removeQueued}
            onEdit={(id) => chat.editQueued(id)}
            onMove={chat.moveQueued}
            onSendNow={(id) => {
              engine.resetForNewTurn()
              chat.sendQueuedNow(id)
            }}
          />
          {composerElement}
        </div>
      </footer>
    </section>
  )
})

export default ChatPane
