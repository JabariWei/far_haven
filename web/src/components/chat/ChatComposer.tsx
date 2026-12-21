import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import * as Tooltip from '@radix-ui/react-tooltip'
import {
  RiArrowDownSLine,
  RiArrowUpLine,
  RiCheckLine,
  RiCloseLine,
  RiContractUpDownLine,
  RiCpuLine,
  RiExpandUpDownLine,
  RiRefreshLine,
  RiShieldKeyholeLine,
  RiStopFill,
  RiTimeLine,
  RiToolsLine
} from '@remixicon/react'
import { ContextUsagePill } from './ContextUsagePill'
import type { SessionTelemetry } from '@/chat/usageTelemetry'
import {
  PROVIDER_IDS,
  PROVIDER_LABELS,
  isModelId,
  sendPayload,
  type ProviderId,
  type ProviderInfo
} from '@/chat-protocol'
import {
  CHAT_COUNT_AT,
  CHAT_MAX_BYTES,
  CHAT_MAX_FRAME,
  type ConnState
} from '@/chat/useChatStream'

export interface ChatComposerHandle {
  focus: () => void
}

interface SlashCommandItem {
  id: string
  command: string
  description: string
}

interface PastedSnippet {
  id: number
  text: string
  lines: number
  expanded: boolean
}

const SLASH_COMMANDS: readonly SlashCommandItem[] = [
  { id: 'claude', command: '/claude', description: '切换 CLI 引擎为 Claude Code' },
  { id: 'codex', command: '/codex', description: '切换 CLI 引擎为 Codex' },
  { id: 'antigravity', command: '/antigravity', description: '切换 CLI 引擎为 Antigravity' },
  { id: 'opencode', command: '/opencode', description: '切换 CLI 引擎为 OpenCode' },
  { id: 'clear', command: '/clear', description: '清空当前会话消息' },
  { id: 'new', command: '/new', description: '新建对话会话' },
  { id: 'mode', command: '/mode', description: '开关工具调用模式' },
  { id: 'status', command: '/status', description: '打开工作状态与遥测面板' },
  { id: 'files', command: '/files', description: '打开文件面板' },
  { id: 'git', command: '/git', description: '打开 Git 面板' },
  { id: 'preview', command: '/preview', description: '打开预览面板' },
  { id: 'terminal', command: '/terminal', description: '打开终端面板' }
]

const LARGE_PASTE_THRESHOLD = 1200
const ESC_ABORT_WINDOW_MS = 900

export interface ChatComposerProps {
  value: string
  onChange: (value: string) => void
  providers: ProviderInfo[]
  activeProvider: ProviderId
  activeModel: string
  onSelectProvider: (id: ProviderId) => void
  onChangeModel: (model: string) => void
  onRefreshProviders: () => void
  toolsEnabled: boolean
  onToggleTools: (enabled: boolean) => void
  autoReadEnabled: boolean
  onToggleAutoRead: (enabled: boolean) => void
  canType: boolean
  canChooseMode: boolean
  turnActive: boolean
  remoteBusy: boolean
  cancelling: boolean
  connState: ConnState
  sessionLoading: boolean
  resetting: boolean
  workspaceFiles: string[]
  filesLoading: boolean
  promptHistory: string[]
  onSubmit: (text: string) => void
  onQueue: (text: string) => void
  onCancel: () => void
  onSlashCommand: (cmd: string) => void
  onEnsureFiles: () => void
  telemetry?: SessionTelemetry
  onOpenWorkStatus?: () => void
}

const PROVIDER_SHORT: Record<ProviderId, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  opencode: 'OpenCode'
}

export const ChatComposer = forwardRef<ChatComposerHandle, ChatComposerProps>(function ChatComposer(
  {
    value,
    onChange,
    providers,
    activeProvider,
    activeModel,
    onSelectProvider,
    onChangeModel,
    onRefreshProviders,
    toolsEnabled,
    onToggleTools,
    autoReadEnabled,
    onToggleAutoRead,
    canType,
    canChooseMode,
    turnActive,
    remoteBusy,
    cancelling,
    connState,
    sessionLoading,
    resetting,
    workspaceFiles,
    filesLoading,
    promptHistory,
    onSubmit,
    onQueue,
    onCancel,
    onSlashCommand,
    onEnsureFiles,
    telemetry,
    onOpenWorkStatus
  },
  ref
) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const encoderRef = useRef<TextEncoder | null>(null)
  if (!encoderRef.current) encoderRef.current = new TextEncoder()

  const [composing, setComposing] = useState(false)
  const [snippets, setSnippets] = useState<PastedSnippet[]>([])
  const snippetSeqRef = useRef(0)

  const [popupMode, setPopupMode] = useState<'none' | 'file' | 'slash'>('none')
  const [popupQuery, setPopupQuery] = useState('')
  const [popupIndex, setPopupIndex] = useState(0)
  const [mentionRange, setMentionRange] = useState<{ start: number; end: number } | null>(null)

  const [modelOpen, setModelOpen] = useState(false)
  const [modelDraft, setModelDraft] = useState(activeModel)
  const [modelError, setModelError] = useState('')

  const [historyIndex, setHistoryIndex] = useState(-1)
  const historySavedDraftRef = useRef('')

  const [escArmed, setEscArmed] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const escTimerRef = useRef<number | null>(null)

  useImperativeHandle(ref, () => ({
    focus: () => textareaRef.current?.focus()
  }))

  useEffect(() => {
    setModelDraft(activeModel)
  }, [activeModel])

  useEffect(() => {
    return () => {
      if (escTimerRef.current !== null) window.clearTimeout(escTimerRef.current)
    }
  }, [])

  const providerMap = useMemo(() => {
    const map = new Map<ProviderId, ProviderInfo>()
    for (const p of providers) map.set(p.id, p)
    return map
  }, [providers])

  const activeInfo = providerMap.get(activeProvider)
  const supportsTools = activeInfo ? activeInfo.capabilities.tools : true
  const supportsApproval = activeInfo ? activeInfo.capabilities.approval : true
  const effectiveTools = supportsTools && toolsEnabled

  const combinedOutgoing = useMemo(() => {
    const parts: string[] = []
    const body = value.trim()
    if (body) parts.push(body)
    for (const snippet of snippets) parts.push(snippet.text)
    return parts.join('\n\n')
  }, [snippets, value])

  const bytes = useMemo(() => encoderRef.current!.encode(combinedOutgoing).byteLength, [combinedOutgoing])
  const frameBytes = useMemo(
    () =>
      encoderRef.current!.encode(
        JSON.stringify(
          sendPayload(
            combinedOutgoing,
            effectiveTools,
            effectiveTools && autoReadEnabled,
            activeProvider,
            activeModel || undefined
          )
        )
      ).byteLength,
    [activeModel, activeProvider, autoReadEnabled, combinedOutgoing, effectiveTools]
  )

  const draftError = useMemo(() => {
    if (!combinedOutgoing) return ''
    if (bytes > CHAT_MAX_BYTES) {
      return `消息超过 ${CHAT_MAX_BYTES} 字节上限（当前 ${bytes} B）。`
    }
    if (frameBytes >= CHAT_MAX_FRAME) {
      return '编码后消息超过 64 KiB 帧大小上限。'
    }
    return ''
  }, [bytes, combinedOutgoing, frameBytes])

  const showCount = bytes >= CHAT_COUNT_AT
  const canSendNow =
    canType && !turnActive && !remoteBusy && !cancelling && combinedOutgoing.length > 0 && !draftError
  const canQueueNow =
    connState === 'ready' &&
    !sessionLoading &&
    !resetting &&
    (turnActive || remoteBusy) &&
    combinedOutgoing.length > 0 &&
    !draftError

  const actionKind: 'send' | 'queue' | 'stop' = turnActive
    ? combinedOutgoing.length > 0
      ? 'queue'
      : 'stop'
    : remoteBusy && combinedOutgoing.length > 0
      ? 'queue'
      : 'send'

  const placeholder =
    connState === 'connecting'
      ? '正在连接对话服务…'
      : connState === 'offline'
        ? '已断开连接 — 正在重连…'
        : connState === 'unauthorized'
          ? '登录已过期 — 请重新登录'
          : connState === 'error'
            ? '连接异常 — 正在重试…'
            : resetting
              ? '正在清空会话…'
              : sessionLoading
                ? '正在加载会话…'
                : turnActive
                  ? '正在回复… 输入内容可加入排队（连按两次 Esc 停止）'
                  : `向 ${PROVIDER_LABELS[activeProvider]} 提问…（@ 引用文件，/ 快捷命令）`

  const fileMatches = useMemo(() => {
    if (popupMode !== 'file') return []
    const q = popupQuery.trim().toLowerCase()
    if (!q) return workspaceFiles.slice(0, 10)
    const prefix: string[] = []
    const base: string[] = []
    const sub: string[] = []
    for (const file of workspaceFiles) {
      const lower = file.toLowerCase()
      const name = lower.slice(lower.lastIndexOf('/') + 1)
      if (name.startsWith(q)) prefix.push(file)
      else if (name.includes(q)) base.push(file)
      else if (lower.includes(q)) sub.push(file)
      if (prefix.length >= 10) break
    }
    return [...prefix, ...base, ...sub].slice(0, 10)
  }, [popupMode, popupQuery, workspaceFiles])

  const slashMatches = useMemo(() => {
    if (popupMode !== 'slash') return []
    const q = popupQuery.trim().toLowerCase()
    return SLASH_COMMANDS.filter(
      (item) =>
        !q || item.command.slice(1).startsWith(q) || item.description.toLowerCase().includes(q)
    )
  }, [popupMode, popupQuery])

  const popupCount = popupMode === 'file' ? fileMatches.length : popupMode === 'slash' ? slashMatches.length : 0

  const resize = useCallback(() => {
    const el = textareaRef.current
    if (!el) return
    if (expanded) {
      el.style.height = '260px'
      return
    }
    el.style.height = 'auto'
    el.style.height = `${Math.min(180, Math.max(44, el.scrollHeight))}px`
  }, [expanded])

  useEffect(() => {
    resize()
  }, [resize, value])

  const closePopup = () => {
    setPopupMode('none')
    setMentionRange(null)
  }

  const updatePopup = (el: HTMLTextAreaElement | null, text: string) => {
    if (!el) {
      closePopup()
      return
    }
    const caret = el.selectionStart ?? text.length
    const before = text.slice(0, caret)

    const slashMatch = /^\/([^\s/]*)$/.exec(before)
    if (slashMatch) {
      setPopupMode('slash')
      setPopupQuery(slashMatch[1])
      setPopupIndex(0)
      setMentionRange({ start: 0, end: caret })
      return
    }

    const fileMatch = /(?:^|[\s(])@([^\s@]*)$/.exec(before)
    if (fileMatch) {
      const query = fileMatch[1]
      const start = caret - query.length - 1
      setPopupMode('file')
      setPopupQuery(query)
      setPopupIndex(0)
      setMentionRange({ start, end: caret })
      onEnsureFiles()
      return
    }

    closePopup()
  }

  const applyFileMention = (path: string) => {
    if (!mentionRange) return
    const before = value.slice(0, mentionRange.start)
    const after = value.slice(mentionRange.end)
    const inserted = `@${path} `
    onChange(`${before}${inserted}${after}`)
    closePopup()
    window.requestAnimationFrame(() => {
      const el = textareaRef.current
      if (!el) return
      const pos = before.length + inserted.length
      el.focus()
      el.setSelectionRange(pos, pos)
      resize()
    })
  }

  const applySlashCommand = (item: SlashCommandItem) => {
    onChange('')
    closePopup()
    onSlashCommand(item.id)
    window.requestAnimationFrame(() => {
      resize()
      textareaRef.current?.focus()
    })
  }

  const acceptPopupItem = () => {
    if (popupMode === 'file') {
      const target = fileMatches[popupIndex]
      if (target) applyFileMention(target)
    } else if (popupMode === 'slash') {
      const target = slashMatches[popupIndex]
      if (target) applySlashCommand(target)
    }
  }

  const clearEscArm = () => {
    setEscArmed(false)
    if (escTimerRef.current !== null) {
      window.clearTimeout(escTimerRef.current)
      escTimerRef.current = null
    }
  }

  const triggerPrimaryAction = () => {
    if (actionKind === 'stop') {
      onCancel()
      return
    }
    const trimmed = value.trim()
    if (snippets.length === 0 && /^\/[a-z]+$/i.test(trimmed)) {
      const match = SLASH_COMMANDS.find((item) => item.command === trimmed.toLowerCase())
      if (match) {
        applySlashCommand(match)
        return
      }
    }
    if (!combinedOutgoing || draftError) return
    if (actionKind === 'queue') {
      if (!canQueueNow) return
      onQueue(combinedOutgoing)
      onChange('')
      setSnippets([])
      setHistoryIndex(-1)
      closePopup()
      return
    }
    if (!canSendNow) return
    onSubmit(combinedOutgoing)
    setSnippets([])
    setHistoryIndex(-1)
    closePopup()
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (composing || event.nativeEvent.isComposing) return

    if (popupMode !== 'none') {
      if (event.key === 'Escape') {
        event.preventDefault()
        closePopup()
        return
      }
      if (popupCount > 0) {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          setPopupIndex((i) => (i + 1) % popupCount)
          return
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          setPopupIndex((i) => (i - 1 + popupCount) % popupCount)
          return
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          event.preventDefault()
          acceptPopupItem()
          return
        }
      }
    }

    if (event.key === 'Escape' && turnActive && !cancelling) {
      event.preventDefault()
      if (escArmed) {
        clearEscArm()
        onCancel()
      } else {
        setEscArmed(true)
        escTimerRef.current = window.setTimeout(clearEscArm, ESC_ABORT_WINDOW_MS)
      }
      return
    }

    const el = textareaRef.current
    if (
      el &&
      promptHistory.length > 0 &&
      !event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      const caret = el.selectionStart ?? 0
      const end = el.selectionEnd ?? 0
      if (caret === end) {
        const onFirstLine = !value.slice(0, caret).includes('\n')
        const onLastLine = !value.slice(caret).includes('\n')
        if (event.key === 'ArrowUp' && onFirstLine && (value === '' || historyIndex >= 0)) {
          event.preventDefault()
          if (historyIndex === -1) historySavedDraftRef.current = value
          const nextIdx = Math.min(promptHistory.length - 1, historyIndex + 1)
          setHistoryIndex(nextIdx)
          onChange(promptHistory[nextIdx])
          return
        }
        if (event.key === 'ArrowDown' && onLastLine && historyIndex >= 0) {
          event.preventDefault()
          const nextIdx = historyIndex - 1
          setHistoryIndex(nextIdx)
          onChange(nextIdx === -1 ? historySavedDraftRef.current : promptHistory[nextIdx])
          return
        }
      }
    }

    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      triggerPrimaryAction()
    }
  }

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const text = event.clipboardData?.getData('text/plain')
    if (!text || text.length < LARGE_PASTE_THRESHOLD) return
    event.preventDefault()
    const id = ++snippetSeqRef.current
    setSnippets((prev) => [
      ...prev,
      { id, text, lines: text.split('\n').length, expanded: false }
    ])
  }

  const applyModelDraft = () => {
    const trimmed = modelDraft.trim()
    if (trimmed && !isModelId(trimmed)) {
      setModelError('模型名称包含无效字符')
      return
    }
    setModelError('')
    onChangeModel(trimmed)
    setModelOpen(false)
  }

  const availabilityDotColor = (info?: ProviderInfo) => {
    if (!info) return 'var(--surface-muted-foreground)'
    return info.available ? 'var(--status-success)' : 'var(--status-error)'
  }

  return (
    <Tooltip.Provider delayDuration={250}>
      <div className="relative flex flex-col gap-1.5">
        {popupMode !== 'none' && (
          <div
            className="absolute bottom-[calc(100%+8px)] left-0 right-0 z-30 max-h-60 overflow-y-auto rounded-xl border p-1 backdrop-blur-md"
            style={{
              borderColor: 'var(--interactive-border)',
              backgroundColor: 'color-mix(in srgb, var(--surface-elevated) 96%, transparent)',
              boxShadow: 'var(--oc-elevation-floating)'
            }}
            role="listbox"
            aria-label={popupMode === 'file' ? '工作区文件建议' : '斜杠命令'}
          >
            {popupMode === 'file' ? (
              fileMatches.length === 0 ? (
                <div
                  className="px-3 py-2"
                  style={{
                    fontSize: 'var(--text-meta, 12px)',
                    color: 'var(--surface-muted-foreground)'
                  }}
                >
                  {filesLoading ? '正在索引工作区文件…' : '没有匹配的文件'}
                </div>
              ) : (
                fileMatches.map((file, idx) => (
                  <button
                    key={file}
                    type="button"
                    role="option"
                    aria-selected={idx === popupIndex}
                    onMouseDown={(e) => {
                      e.preventDefault()
                      applyFileMention(file)
                    }}
                    className="flex w-full items-center rounded-lg px-3 py-1.5 text-left font-mono transition-colors"
                    style={{
                      fontSize: 'var(--text-meta, 12px)',
                      color: 'var(--surface-foreground)',
                      backgroundColor:
                        idx === popupIndex ? 'var(--interactive-hover)' : 'transparent'
                    }}
                  >
                    <span className="truncate">{file}</span>
                  </button>
                ))
              )
            ) : slashMatches.length === 0 ? (
              <div
                className="px-3 py-2"
                style={{
                  fontSize: 'var(--text-meta, 12px)',
                  color: 'var(--surface-muted-foreground)'
                }}
              >
                没有匹配的命令
              </div>
            ) : (
              slashMatches.map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={idx === popupIndex}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    applySlashCommand(item)
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-1.5 text-left transition-colors"
                  style={{
                    fontSize: 'var(--text-meta, 12px)',
                    backgroundColor:
                      idx === popupIndex ? 'var(--interactive-hover)' : 'transparent'
                  }}
                >
                  <span
                    className="shrink-0 font-mono font-semibold"
                    style={{ color: 'var(--primary-base)' }}
                  >
                    {item.command}
                  </span>
                  <span style={{ color: 'var(--surface-muted-foreground)' }}>
                    {item.description}
                  </span>
                </button>
              ))
            )}
          </div>
        )}

        {/* Floating raised composer card */}
        <div className="oc-composer-sheen relative flex flex-col gap-2 rounded-2xl p-2.5 transition-shadow focus-within:ring-1 focus-within:ring-[color-mix(in_srgb,var(--primary-base)_45%,transparent)]">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            title={expanded ? '收起输入框' : '展开多行输入'}
            aria-label={expanded ? '收起输入框' : '展开多行输入'}
            className="oc-quiet-icon absolute right-2 top-2 z-10 inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md opacity-60 hover:opacity-100"
          >
            {expanded ? (
              <RiContractUpDownLine className="h-3.5 w-3.5" />
            ) : (
              <RiExpandUpDownLine className="h-3.5 w-3.5" />
            )}
          </button>
          {snippets.length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-1">
              {snippets.map((snippet) => (
                <div
                  key={snippet.id}
                  className="flex max-w-full flex-wrap items-center gap-1 rounded-lg border px-2 py-0.5"
                  style={{
                    borderColor: 'var(--interactive-border)',
                    backgroundColor: 'var(--surface-muted)',
                    fontSize: 'var(--text-micro, 11px)',
                    color: 'var(--surface-foreground)'
                  }}
                >
                  <button
                    type="button"
                    onClick={() =>
                      setSnippets((prev) =>
                        prev.map((s) =>
                          s.id === snippet.id ? { ...s, expanded: !s.expanded } : s
                        )
                      )
                    }
                    className="bg-transparent"
                  >
                    粘贴片段 · {snippet.lines} 行
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSnippets((prev) => prev.filter((s) => s.id !== snippet.id))
                    }
                    className="hover:text-[var(--status-error)]"
                    aria-label="移除粘贴片段"
                  >
                    <RiCloseLine className="h-3 w-3" />
                  </button>
                  {snippet.expanded && (
                    <pre
                      className="mt-1 max-h-28 w-full overflow-auto whitespace-pre-wrap rounded p-2 font-mono"
                      style={{ backgroundColor: 'var(--surface-background)' }}
                    >
                      {snippet.text}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          )}

          <textarea
            ref={textareaRef}
            value={value}
            onChange={(e) => {
              onChange(e.target.value)
              setHistoryIndex(-1)
              resize()
              updatePopup(e.target, e.target.value)
            }}
            onPaste={handlePaste}
            onKeyDown={handleKeyDown}
            onClick={(e) => updatePopup(e.currentTarget, value)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            disabled={!canType && !turnActive && !remoteBusy}
            rows={1}
            placeholder={placeholder}
            aria-label="消息输入框"
            className="w-full resize-none border-0 bg-transparent py-1 pl-1.5 pr-8 outline-none disabled:cursor-not-allowed disabled:opacity-55"
            style={{
              minHeight: expanded ? '260px' : '44px',
              maxHeight: expanded ? '360px' : '180px',
              fontSize: 'var(--text-markdown, 14px)',
              lineHeight: '1.55',
              color: 'var(--surface-foreground)'
            }}
          />

          <div className="flex flex-wrap items-center gap-1.5 px-1">
            {/* 4-CLI Engine Selector Pill */}
            <DropdownMenu.Root>
              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <DropdownMenu.Trigger asChild>
                    <button
                      type="button"
                      className="inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 font-medium transition-colors hover:bg-[var(--interactive-hover)]"
                      style={{
                        borderColor: 'var(--interactive-border)',
                        backgroundColor: 'var(--surface-muted)',
                        color: 'var(--surface-foreground)',
                        fontSize: 'var(--text-micro, 11px)'
                      }}
                      aria-label="选择 CLI 引擎"
                    >
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: availabilityDotColor(activeInfo) }}
                      />
                      <span>{activeInfo?.label || PROVIDER_SHORT[activeProvider]}</span>
                      <RiArrowDownSLine className="h-3.5 w-3.5 opacity-70" />
                    </button>
                  </DropdownMenu.Trigger>
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content
                    sideOffset={6}
                    className="z-50 rounded-lg border px-2.5 py-1.5"
                    style={{
                      borderColor: 'var(--interactive-border)',
                      backgroundColor: 'var(--surface-elevated)',
                      color: 'var(--surface-foreground)',
                      fontSize: 'var(--text-micro, 11px)',
                      boxShadow: 'var(--oc-elevation-floating)'
                    }}
                  >
                    {activeInfo
                      ? `${activeInfo.label} · ${activeInfo.available ? '可用' : '不可用'}${
                          activeInfo.version ? ` · v${activeInfo.version}` : ''
                        }`
                      : `${PROVIDER_LABELS[activeProvider]}（检测中…）`}
                  </Tooltip.Content>
                </Tooltip.Portal>
              </Tooltip.Root>

              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  side="top"
                  align="start"
                  sideOffset={8}
                  className="z-50 min-w-56 rounded-xl border p-1.5 backdrop-blur-md"
                  style={{
                    borderColor: 'var(--interactive-border)',
                    backgroundColor: 'color-mix(in srgb, var(--surface-elevated) 96%, transparent)',
                    boxShadow: 'var(--oc-elevation-floating)'
                  }}
                >
                  <div className="flex items-center justify-between px-2 py-1">
                    <span
                      className="font-medium tracking-wider"
                      style={{
                        fontSize: '10px',
                        color: 'var(--surface-muted-foreground)'
                      }}
                    >
                      CLI 引擎
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        onRefreshProviders()
                      }}
                      className="inline-flex h-5 w-5 items-center justify-center rounded transition-colors hover:bg-[var(--interactive-hover)]"
                      style={{ color: 'var(--surface-muted-foreground)' }}
                      title="刷新引擎状态"
                      aria-label="刷新引擎状态"
                    >
                      <RiRefreshLine className="h-3 w-3" />
                    </button>
                  </div>
                  {PROVIDER_IDS.map((id) => {
                    const info = providerMap.get(id)
                    const selected = id === activeProvider
                    return (
                      <DropdownMenu.Item
                        key={id}
                        onSelect={() => onSelectProvider(id)}
                        className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
                        style={{
                          fontSize: 'var(--text-meta, 12px)',
                          color: 'var(--surface-foreground)'
                        }}
                      >
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: availabilityDotColor(info) }}
                        />
                        <div className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate font-medium">
                            {info?.label || PROVIDER_LABELS[id]}
                          </span>
                          <span
                            className="truncate"
                            style={{
                              fontSize: '10px',
                              color: 'var(--surface-muted-foreground)'
                            }}
                          >
                            {info
                              ? info.available
                                ? info.version || '可用'
                                : '未安装 / 不可用'
                              : '状态未知'}
                          </span>
                        </div>
                        {selected && (
                          <RiCheckLine
                            className="h-3.5 w-3.5 shrink-0"
                            style={{ color: 'var(--primary-base)' }}
                          />
                        )}
                      </DropdownMenu.Item>
                    )
                  })}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>

            {/* Optional Model Input Pill */}
            <div className="relative">
              <button
                type="button"
                disabled={!canChooseMode}
                onClick={() => setModelOpen((v) => !v)}
                className="inline-flex h-7 max-w-44 items-center gap-1 rounded-full border px-2.5 transition-colors hover:bg-[var(--interactive-hover)] disabled:cursor-not-allowed disabled:opacity-55"
                style={{
                  borderColor: activeModel ? 'var(--primary-base)' : 'var(--interactive-border)',
                  backgroundColor: 'transparent',
                  color: activeModel ? 'var(--primary-base)' : 'var(--surface-muted-foreground)',
                  fontSize: 'var(--text-micro, 11px)'
                }}
                title="自定义模型 ID（可选）"
              >
                <RiCpuLine className="h-3 w-3 shrink-0" />
                <span className="truncate font-mono">{activeModel || '默认模型'}</span>
              </button>
              {modelOpen && (
                <div
                  className="absolute bottom-[calc(100%+8px)] left-0 z-40 w-64 rounded-xl border p-2.5 backdrop-blur-md"
                  style={{
                    borderColor: 'var(--interactive-border)',
                    backgroundColor: 'var(--surface-elevated)',
                    boxShadow: 'var(--oc-elevation-floating)'
                  }}
                >
                  <label
                    className="mb-1 block font-medium"
                    style={{
                      fontSize: 'var(--text-micro, 11px)',
                      color: 'var(--surface-muted-foreground)'
                    }}
                  >
                    指定模型（可选）
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={modelDraft}
                      onChange={(e) => {
                        setModelDraft(e.target.value)
                        setModelError('')
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          applyModelDraft()
                        } else if (e.key === 'Escape') {
                          setModelOpen(false)
                        }
                      }}
                      placeholder="例如 sonnet、gpt-5、o3"
                      className="h-7 min-w-0 flex-1 rounded-md border px-2 font-mono outline-none focus:border-[var(--primary-base)]"
                      style={{
                        borderColor: 'var(--interactive-border)',
                        backgroundColor: 'var(--surface-background)',
                        color: 'var(--surface-foreground)',
                        fontSize: 'var(--text-micro, 11px)'
                      }}
                      autoFocus
                    />
                    <button
                      type="button"
                      onClick={applyModelDraft}
                      className="h-7 rounded-md px-2 font-medium"
                      style={{
                        backgroundColor: 'var(--primary-base)',
                        color: 'var(--primary-foreground, #ffffff)',
                        fontSize: 'var(--text-micro, 11px)'
                      }}
                    >
                      应用
                    </button>
                  </div>
                  {modelError && (
                    <p
                      className="mt-1"
                      style={{ fontSize: '10px', color: 'var(--status-error)' }}
                    >
                      {modelError}
                    </p>
                  )}
                  {activeModel && (
                    <button
                      type="button"
                      onClick={() => {
                        setModelDraft('')
                        onChangeModel('')
                        setModelOpen(false)
                      }}
                      className="mt-1.5 hover:underline"
                      style={{
                        fontSize: '10px',
                        color: 'var(--surface-muted-foreground)'
                      }}
                    >
                      恢复引擎默认模型
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Tools toggle pill (respects provider capability) */}
            {supportsTools && (
              <button
                type="button"
                disabled={!canChooseMode}
                aria-pressed={effectiveTools}
                onClick={() => onToggleTools(!toolsEnabled)}
                className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 font-medium transition-colors hover:bg-[var(--interactive-hover)] disabled:cursor-not-allowed disabled:opacity-55"
                style={{
                  borderColor: effectiveTools
                    ? 'var(--primary-base)'
                    : 'var(--interactive-border)',
                  backgroundColor: effectiveTools
                    ? 'color-mix(in srgb, var(--primary-base) 12%, transparent)'
                    : 'transparent',
                  color: effectiveTools
                    ? 'var(--primary-base)'
                    : 'var(--surface-muted-foreground)',
                  fontSize: 'var(--text-micro, 11px)'
                }}
                title="允许 CLI 代理调用工作区工具"
              >
                <RiToolsLine className="h-3 w-3" />
                <span>工具</span>
              </button>
            )}

            {/* Auto-Read toggle pill (only when tools enabled and approval supported) */}
            {effectiveTools && supportsApproval && (
              <button
                type="button"
                disabled={!canChooseMode}
                aria-pressed={autoReadEnabled}
                onClick={() => onToggleAutoRead(!autoReadEnabled)}
                className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 transition-colors hover:bg-[var(--interactive-hover)] disabled:cursor-not-allowed disabled:opacity-55"
                style={{
                  borderColor: autoReadEnabled
                    ? 'var(--status-success)'
                    : 'var(--interactive-border)',
                  backgroundColor: autoReadEnabled
                    ? 'color-mix(in srgb, var(--status-success) 12%, transparent)'
                    : 'transparent',
                  color: autoReadEnabled
                    ? 'var(--status-success)'
                    : 'var(--surface-muted-foreground)',
                  fontSize: 'var(--text-micro, 11px)'
                }}
                title="自动放行 Read / Glob / Grep；写入、编辑与命令执行仍需审批"
              >
                <RiShieldKeyholeLine className="h-3 w-3" />
                <span>自动只读</span>
              </button>
            )}

            {/* Right status hint + context pill + action button */}
            <div className="ml-auto flex items-center gap-1.5">
              {telemetry && (
                <ContextUsagePill
                  telemetry={telemetry}
                  onOpenWorkStatus={onOpenWorkStatus}
                />
              )}
              {escArmed ? (
                <span
                  style={{
                    fontSize: 'var(--text-micro, 11px)',
                    color: 'var(--status-warning)'
                  }}
                >
                  再按一次 Esc 停止回复
                </span>
              ) : showCount ? (
                <span
                  className="tabular-nums"
                  style={{
                    fontSize: 'var(--text-micro, 11px)',
                    color:
                      bytes > CHAT_MAX_BYTES
                        ? 'var(--status-error)'
                        : 'var(--surface-muted-foreground)'
                  }}
                >
                  {bytes} / {CHAT_MAX_BYTES} B
                </span>
              ) : null}

              {turnActive && actionKind !== 'stop' && (
                <button
                  type="button"
                  disabled={cancelling}
                  onClick={onCancel}
                  className="inline-flex h-7 items-center gap-1 rounded-full border px-2.5 font-medium transition-colors hover:bg-[var(--interactive-hover)] disabled:opacity-45"
                  style={{
                    borderColor: 'var(--interactive-border)',
                    color: 'var(--surface-foreground)',
                    fontSize: 'var(--text-micro, 11px)'
                  }}
                >
                  <RiStopFill className="h-3 w-3" />
                  <span>停止</span>
                </button>
              )}

              <button
                type="button"
                onClick={triggerPrimaryAction}
                disabled={
                  actionKind === 'send'
                    ? !canSendNow
                    : actionKind === 'queue'
                      ? !canQueueNow
                      : cancelling
                }
                className="inline-flex h-8 w-8 items-center justify-center rounded-full transition-all hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-65"
                style={{
                  backgroundColor:
                    actionKind === 'stop'
                      ? 'var(--status-error)'
                      : (actionKind === 'send' ? canSendNow : actionKind === 'queue' ? canQueueNow : !cancelling)
                        ? 'var(--primary-base)'
                        : 'color-mix(in srgb, var(--surface-foreground) 12%, var(--surface-elevated))',
                  color:
                    actionKind === 'stop' || (actionKind === 'send' ? canSendNow : actionKind === 'queue' ? canQueueNow : !cancelling)
                      ? 'var(--primary-foreground, #ffffff)'
                      : 'var(--surface-muted-foreground)',
                  boxShadow: 'var(--oc-elevation-button)'
                }}
                aria-label={
                  actionKind === 'stop'
                    ? '停止回复'
                    : actionKind === 'queue'
                      ? '加入排队'
                      : '发送消息'
                }
                title={
                  actionKind === 'stop'
                    ? '停止'
                    : actionKind === 'queue'
                      ? '加入排队'
                      : '发送 (Enter)'
                }
              >
                {actionKind === 'stop' ? (
                  <RiStopFill className="h-4 w-4" />
                ) : actionKind === 'queue' ? (
                  <RiTimeLine className="h-4 w-4" />
                ) : (
                  <RiArrowUpLine className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
        </div>

        {draftError && (
          <p
            className="m-0 px-2"
            style={{ fontSize: 'var(--text-micro, 11px)', color: 'var(--status-error)' }}
            role="alert"
          >
            {draftError}
          </p>
        )}
      </div>
    </Tooltip.Provider>
  )
})

export default ChatComposer
