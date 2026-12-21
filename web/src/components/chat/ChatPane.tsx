import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  RiArrowDownLine,
  RiCloseLine,
  RiErrorWarningLine,
  RiLoader4Line,
  RiRefreshLine,
  RiSparkling2Line
} from '@remixicon/react'
import { PROVIDER_IDS, PROVIDER_LABELS, type ProviderId } from '@/chat-protocol'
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
import { useWorkbenchUiStore, type DockTab } from '@/store/workbenchUiStore'

export interface ChatPaneProps {
  chat: ChatStreamController
  instanceName: string
  onOpenFile?: (path: string) => void
  onOpenDockTab?: (tab: DockTab) => void
}

const STARTERS = [
  '梳理当前仓库目录结构，并说明核心模块职责',
  '查看最近的 Git 变更，总结主要改动内容',
  '排查项目中潜在的性能瓶颈或类型问题'
] as const

export const ChatPane: React.FC<ChatPaneProps> = ({
  chat,
  instanceName,
  onOpenFile,
  onOpenDockTab
}) => {
  const composerRef = useRef<ChatComposerHandle | null>(null)
  const [showExample, setShowExample] = useState(false)
  const [copyState, setCopyState] = useState<{ key: string; ok: boolean } | null>(null)
  const [confirmReset, setConfirmReset] = useState(false)
  const copyTimerRef = useRef<number | null>(null)

  const expandReasoningWhileStreaming = useWorkbenchUiStore((s) => s.expandReasoningWhileStreaming)
  const filesIndex = useWorkspaceFilesIndex(instanceName)

  const telemetry = useMemo(
    () => computeSessionTelemetry(chat.turns, chat.activeProvider, chat.activeModel),
    [chat.activeModel, chat.activeProvider, chat.turns]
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

  const providerMap = useMemo(() => {
    const map = new Map<ProviderId, (typeof chat.providers)[number]>()
    for (const p of chat.providers) map.set(p.id, p)
    return map
  }, [chat.providers])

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
    (cmd: string) => {
      switch (cmd) {
        case 'claude':
        case 'codex':
        case 'antigravity':
        case 'opencode':
          chat.setProvider(cmd)
          break
        case 'clear':
          if (chat.canReset) setConfirmReset(true)
          break
        case 'new':
          if (!chat.menuDisabled) {
            chat.createSession(`会话 ${chat.sessions.length + 1}`, chat.activeProvider)
          }
          break
        case 'mode':
          if (chat.canChooseMode) chat.setToolsEnabled(!chat.toolsEnabled)
          break
        case 'status':
        case 'files':
        case 'git':
        case 'preview':
        case 'terminal':
          onOpenDockTab?.(cmd)
          break
      }
    },
    [chat, onOpenDockTab]
  )

  const jumpVisible = !showExample && (!engine.stick || engine.fresh) && chat.turns.length > 0
  const showDisconnectedPill =
    chat.connState === 'offline' || chat.connState === 'error' || chat.remoteBusy

  return (
    <section
      className="relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-transparent text-[var(--surface-foreground)]"
      aria-label="AI 对话工作区"
    >
      {/* Floating status / error pill (only when disconnected, erroring, or /clear confirm) */}
      {(chat.error || showDisconnectedPill || confirmReset) && (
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
      )}

      {/* Transcript Scroll Stage */}
      <div className="relative flex min-h-0 min-w-0 flex-1">
        <div
          ref={engine.scrollerRef}
          onScroll={engine.onScroll}
          className="oc-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-6"
          role="log"
          aria-live="polite"
          aria-label="对话记录"
        >
          {showExample ? (
            <div className="mx-auto flex max-w-[820px] flex-col gap-3">
              <div
                className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2"
                style={{
                  borderColor: 'var(--interactive-border)',
                  backgroundColor: 'var(--surface-muted)',
                  fontSize: 'var(--text-meta, 12px)',
                  color: 'var(--surface-muted-foreground)'
                }}
              >
                <span>本地 Markdown 与 OpenUI 数据卡片渲染示例</span>
                <button
                  type="button"
                  onClick={() => {
                    setShowExample(false)
                    engine.jumpToBottom(true)
                  }}
                  className="rounded border px-2 py-0.5 transition-colors hover:bg-[var(--interactive-hover)]"
                  style={{
                    borderColor: 'var(--interactive-border)',
                    color: 'var(--surface-foreground)'
                  }}
                >
                  关闭
                </button>
              </div>
              <MessageContent source={EXAMPLE_MARKDOWN} streaming={false} />
            </div>
          ) : chat.sessionLoading && chat.turns.length === 0 ? (
            <div className="flex min-h-full flex-col items-center justify-center gap-3">
              <RiLoader4Line
                className="h-5 w-5 animate-spin"
                style={{ color: 'var(--primary-base)' }}
              />
              <p
                style={{
                  fontSize: 'var(--text-meta, 12px)',
                  color: 'var(--surface-muted-foreground)'
                }}
              >
                正在加载会话历史…
              </p>
            </div>
          ) : chat.turns.length === 0 ? (
            <div className="mx-auto flex min-h-full max-w-[700px] flex-col items-center justify-center gap-6 px-2 py-8 text-center">
              <div className="flex flex-col items-center gap-2.5">
                <div
                  className="flex h-12 w-12 items-center justify-center rounded-2xl border"
                  style={{
                    borderColor: 'var(--interactive-border)',
                    backgroundColor: 'var(--surface-elevated)',
                    color: 'var(--primary-base)',
                    boxShadow: 'var(--oc-elevation-raised)'
                  }}
                >
                  <RiSparkling2Line className="h-6 w-6" />
                </div>
                <h3
                  className="m-0 font-semibold tracking-tight"
                  style={{ fontSize: '20px', color: 'var(--surface-foreground)' }}
                >
                  使用 {PROVIDER_LABELS[chat.activeProvider]} 开始协作
                </h3>
                <p
                  className="m-0 max-w-md"
                  style={{
                    fontSize: 'var(--text-markdown, 14px)',
                    color: 'var(--surface-muted-foreground)'
                  }}
                >
                  在下方切换任意 CLI 引擎，输入 <code>@</code> 引用工作区文件，或输入{' '}
                  <code>/</code> 执行快捷命令。
                </p>
              </div>

              {/* 4 CLI Engine Quick-Pick Chips */}
              <div className="flex flex-wrap items-center justify-center gap-2">
                {PROVIDER_IDS.map((id) => {
                  const info = providerMap.get(id)
                  const selected = id === chat.activeProvider
                  const dotColor = info
                    ? info.available
                      ? 'var(--status-success)'
                      : 'var(--status-error)'
                    : 'var(--surface-muted-foreground)'
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => chat.setProvider(id)}
                      className="inline-flex h-9 items-center gap-2 rounded-full border px-3.5 font-medium transition-all hover:bg-[var(--interactive-hover)]"
                      style={{
                        borderColor: selected
                          ? 'var(--primary-base)'
                          : 'var(--interactive-border)',
                        backgroundColor: selected
                          ? 'color-mix(in srgb, var(--primary-base) 12%, var(--surface-elevated))'
                          : 'var(--surface-elevated)',
                        color: 'var(--surface-foreground)',
                        fontSize: 'var(--text-meta, 12.5px)',
                        boxShadow: 'var(--oc-elevation-button)'
                      }}
                      title={
                        info
                          ? `${info.label}${info.version ? ` v${info.version}` : ''}（${
                              info.available ? '可用' : '不可用'
                            }）`
                          : PROVIDER_LABELS[id]
                      }
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: dotColor }}
                      />
                      <span>{info?.label || PROVIDER_LABELS[id]}</span>
                    </button>
                  )
                })}
              </div>

              {/* Starter Prompts */}
              <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-3">
                {STARTERS.map((starter) => (
                  <button
                    key={starter}
                    type="button"
                    onClick={() => {
                      chat.setDraft(starter)
                      window.requestAnimationFrame(() => composerRef.current?.focus())
                    }}
                    className="oc-tile cursor-pointer p-3 text-left"
                    style={{
                      color: 'var(--surface-foreground)',
                      fontSize: 'var(--text-meta, 12px)',
                      lineHeight: '1.5'
                    }}
                  >
                    {starter}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => {
                  setShowExample(true)
                  engine.resetScroll()
                }}
                className="bg-transparent hover:underline"
                style={{
                  fontSize: 'var(--text-meta, 12px)',
                  color: 'var(--primary-base)'
                }}
              >
                预览 Markdown 与 OpenUI 数据卡片渲染效果
              </button>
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

        {jumpVisible && (
          <button
            type="button"
            onClick={() => engine.jumpToBottom(false)}
            className="absolute bottom-3 left-1/2 z-20 inline-flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full border px-3.5 font-medium backdrop-blur-md transition-colors hover:bg-[var(--interactive-hover)]"
            style={{
              borderColor: engine.fresh
                ? 'var(--primary-base)'
                : 'var(--interactive-border)',
              backgroundColor: 'color-mix(in srgb, var(--surface-elevated) 92%, transparent)',
              color: engine.fresh
                ? 'var(--primary-base)'
                : 'var(--surface-foreground)',
              fontSize: 'var(--text-meta, 12px)',
              boxShadow: 'var(--oc-elevation-floating)'
            }}
          >
            <RiArrowDownLine className="h-3.5 w-3.5" />
            <span>{engine.fresh ? '有新内容 · 回到底部' : '回到底部'}</span>
          </button>
        )}
      </div>

      {/* Floating Composer Dock */}
      <footer className="shrink-0 bg-transparent px-4 pb-3 pt-1">
        <div className="mx-auto flex max-w-[760px] flex-col gap-2">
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
          <ChatComposer
            ref={composerRef}
            value={chat.draft}
            onChange={chat.setDraft}
            providers={chat.providers}
            activeProvider={chat.activeProvider}
            activeModel={chat.activeModel}
            onSelectProvider={chat.setProvider}
            onChangeModel={chat.setModel}
            onRefreshProviders={chat.refreshProviders}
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
        </div>
      </footer>
    </section>
  )
}

export default ChatPane
