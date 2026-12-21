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
  RiAddCircleLine,
  RiArrowUpLine,
  RiChat3Line,
  RiCheckLine,
  RiCloseLine,
  RiContractUpDownLine,
  RiExpandUpDownLine,
  RiHammerLine,
  RiRefreshLine,
  RiShieldCheckLine,
  RiShieldKeyholeLine,
  RiShieldLine,
  RiSparkling2Line,
  RiStopFill,
  RiTimeLine
} from '@remixicon/react'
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
import { cn } from '@/lib/utils'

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
  { id: 'status', command: '/status', description: '打开上下文与遥测面板' },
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
    onEnsureFiles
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

  const [engineMenuOpen, setEngineMenuOpen] = useState(false)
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
                  : '规划、构建或提问。@ 提及文件，/ 快捷命令'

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
    el.style.height = `${Math.min(180, Math.max(40, el.scrollHeight))}px`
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

  const triggerFileMention = () => {
    const el = textareaRef.current
    const needsSpace = value.length > 0 && !/\s$/.test(value)
    const nextVal = `${value}${needsSpace ? ' ' : ''}@`
    onChange(nextVal)
    onEnsureFiles()
    window.requestAnimationFrame(() => {
      const target = textareaRef.current ?? el
      if (!target) return
      target.focus()
      const pos = nextVal.length
      target.setSelectionRange(pos, pos)
      updatePopup(target, nextVal)
    })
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
    setEngineMenuOpen(false)
  }

  const availabilityDotColor = (info?: ProviderInfo) => {
    if (!info) return 'var(--surface-muted-foreground)'
    return info.available ? 'var(--status-success)' : 'var(--status-error)'
  }

  const permissionLabel = !effectiveTools
    ? '仅对话（禁用工具）'
    : autoReadEnabled
      ? '自动放行只读'
      : '每次询问'

  const primaryEnabled =
    actionKind === 'send' ? canSendNow : actionKind === 'queue' ? canQueueNow : !cancelling

  return (
    <Tooltip.Provider delayDuration={250}>
      <div className="relative flex flex-col gap-1.5">
        {popupMode !== 'none' && (
          <div
            className="oc-glass-popover absolute bottom-[calc(100%+8px)] left-0 right-0 z-30 max-h-60 overflow-y-auto border border-[var(--oc-edge)] p-1"
            role="listbox"
            aria-label={popupMode === 'file' ? '工作区文件建议' : '斜杠命令'}
          >
            {popupMode === 'file' ? (
              fileMatches.length === 0 ? (
                <div className="px-3 py-2 text-xs text-[var(--surface-muted-foreground)]">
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
                    className={cn(
                      'flex w-full cursor-pointer items-center rounded-lg px-3 py-1.5 text-left font-mono text-xs text-[var(--surface-foreground)] transition-colors',
                      idx === popupIndex ? 'bg-[var(--interactive-hover)]' : 'bg-transparent'
                    )}
                  >
                    <span className="truncate">{file}</span>
                  </button>
                ))
              )
            ) : slashMatches.length === 0 ? (
              <div className="px-3 py-2 text-xs text-[var(--surface-muted-foreground)]">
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
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-1.5 text-left text-xs transition-colors',
                    idx === popupIndex ? 'bg-[var(--interactive-hover)]' : 'bg-transparent'
                  )}
                >
                  <span className="shrink-0 font-mono font-semibold text-[var(--primary-base)]">
                    {item.command}
                  </span>
                  <span className="text-[var(--surface-muted-foreground)]">{item.description}</span>
                </button>
              ))
            )}
          </div>
        )}

        {/* OpenChamber pure warm-white raised composer card */}
        <div className="oc-composer-card group/composer relative flex flex-col gap-2 rounded-2xl px-3.5 pb-2.5 pt-3">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            title={expanded ? '收起输入框' : '展开多行输入'}
            aria-label={expanded ? '收起输入框' : '展开多行输入'}
            className={cn(
              'oc-quiet-icon absolute right-2 top-2 z-10 inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md transition-opacity',
              expanded ? 'opacity-80' : 'opacity-0 group-hover/composer:opacity-65 hover:!opacity-100'
            )}
          >
            {expanded ? (
              <RiContractUpDownLine className="h-3.5 w-3.5" />
            ) : (
              <RiExpandUpDownLine className="h-3.5 w-3.5" />
            )}
          </button>

          {snippets.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {snippets.map((snippet) => (
                <div
                  key={snippet.id}
                  className="flex max-w-full flex-wrap items-center gap-1 rounded-lg border border-[var(--interactive-border)] bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] text-[var(--surface-foreground)]"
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
                    className="cursor-pointer bg-transparent"
                  >
                    粘贴片段 · {snippet.lines} 行
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSnippets((prev) => prev.filter((s) => s.id !== snippet.id))
                    }
                    className="cursor-pointer hover:text-[var(--status-error)]"
                    aria-label="移除粘贴片段"
                  >
                    <RiCloseLine className="h-3 w-3" />
                  </button>
                  {snippet.expanded && (
                    <pre className="mt-1 max-h-28 w-full overflow-auto whitespace-pre-wrap rounded bg-[var(--surface-background)] p-2 font-mono">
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
            className="w-full resize-none border-0 bg-transparent py-0.5 pr-6 text-[14px] leading-[1.55] text-[var(--surface-foreground)] outline-none placeholder:text-[color-mix(in_srgb,var(--surface-muted-foreground)_72%,transparent)] disabled:cursor-not-allowed disabled:opacity-55"
            style={{
              minHeight: expanded ? '260px' : '40px',
              maxHeight: expanded ? '360px' : '180px'
            }}
          />

          {/* Bottom Toolbar — OpenChamber 1:1 left icons / right inline text controls */}
          <div className="flex items-center justify-between gap-2">
            {/* Left quiet icon buttons */}
            <div className="flex items-center gap-0.5">
              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <button
                    type="button"
                    disabled={!canType && !turnActive}
                    onClick={triggerFileMention}
                    aria-label="引用工作区文件"
                    className="oc-quiet-icon inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full disabled:opacity-40"
                  >
                    <RiAddCircleLine className="h-[17px] w-[17px]" />
                  </button>
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content
                    side="top"
                    sideOffset={6}
                    className="oc-glass-popover z-50 border border-[var(--oc-edge)] px-2 py-1 text-xs"
                  >
                    引用工作区文件 (@)
                  </Tooltip.Content>
                </Tooltip.Portal>
              </Tooltip.Root>

              {supportsTools && (
                <DropdownMenu.Root>
                  <Tooltip.Root>
                    <Tooltip.Trigger asChild>
                      <DropdownMenu.Trigger asChild>
                        <button
                          type="button"
                          disabled={!canChooseMode}
                          aria-label={`权限：${permissionLabel}`}
                          className={cn(
                            'inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-[var(--interactive-hover)] disabled:opacity-40',
                            !effectiveTools
                              ? 'text-[var(--surface-muted-foreground)]'
                              : autoReadEnabled
                                ? 'text-[var(--status-success)]'
                                : 'text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)]'
                          )}
                        >
                          {!effectiveTools ? (
                            <RiShieldLine className="h-[16px] w-[16px]" />
                          ) : autoReadEnabled ? (
                            <RiShieldCheckLine className="h-[16px] w-[16px]" />
                          ) : (
                            <RiShieldKeyholeLine className="h-[16px] w-[16px]" />
                          )}
                        </button>
                      </DropdownMenu.Trigger>
                    </Tooltip.Trigger>
                    <Tooltip.Portal>
                      <Tooltip.Content
                        side="top"
                        sideOffset={6}
                        className="oc-glass-popover z-50 border border-[var(--oc-edge)] px-2 py-1 text-xs"
                      >
                        权限：{permissionLabel}
                      </Tooltip.Content>
                    </Tooltip.Portal>
                  </Tooltip.Root>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content
                      side="top"
                      align="start"
                      sideOffset={8}
                      className="oc-glass-popover z-50 min-w-52 border border-[var(--oc-edge)] p-1 text-xs"
                    >
                      <DropdownMenu.Label className="px-2 py-1 text-[10.5px] font-medium text-[var(--surface-muted-foreground)]">
                        工具执行权限
                      </DropdownMenu.Label>
                      <DropdownMenu.Item
                        onSelect={() => {
                          onToggleTools(true)
                          onToggleAutoRead(false)
                        }}
                        className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
                      >
                        <span>每次询问</span>
                        {effectiveTools && !autoReadEnabled && (
                          <RiCheckLine className="h-3.5 w-3.5 text-[var(--primary-base)]" />
                        )}
                      </DropdownMenu.Item>
                      {supportsApproval && (
                        <DropdownMenu.Item
                          onSelect={() => {
                            onToggleTools(true)
                            onToggleAutoRead(true)
                          }}
                          className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
                        >
                          <span>自动放行只读工具</span>
                          {effectiveTools && autoReadEnabled && (
                            <RiCheckLine className="h-3.5 w-3.5 text-[var(--status-success)]" />
                          )}
                        </DropdownMenu.Item>
                      )}
                      <DropdownMenu.Item
                        onSelect={() => onToggleTools(false)}
                        className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
                      >
                        <span>仅对话（禁用工具）</span>
                        {!effectiveTools && (
                          <RiCheckLine className="h-3.5 w-3.5 text-[var(--primary-base)]" />
                        )}
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              )}

              {escArmed && (
                <span className="ml-1 text-[11px] text-[var(--status-warning)]">
                  再按一次 Esc 停止回复
                </span>
              )}
              {!escArmed && showCount && (
                <span
                  className={cn(
                    'ml-1 text-[11px] tabular-nums',
                    bytes > CHAT_MAX_BYTES
                      ? 'text-[var(--status-error)]'
                      : 'text-[var(--surface-muted-foreground)]'
                  )}
                >
                  {bytes} / {CHAT_MAX_BYTES} B
                </span>
              )}
            </div>

            {/* Right borderless inline engine/model + mode toggle + circular send */}
            <div className="flex min-w-0 items-center gap-1">
              <DropdownMenu.Root open={engineMenuOpen} onOpenChange={setEngineMenuOpen}>
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    aria-label="选择 CLI 引擎与模型"
                    className="inline-flex h-7 min-w-0 max-w-[260px] cursor-pointer items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-[var(--surface-foreground)] transition-colors hover:bg-[var(--interactive-hover)]"
                  >
                    <RiSparkling2Line
                      className="h-3.5 w-3.5 shrink-0"
                      style={{ color: availabilityDotColor(activeInfo) === 'var(--status-error)' ? 'var(--status-error)' : 'var(--surface-muted-foreground)' }}
                    />
                    <span className="truncate">{activeInfo?.label || PROVIDER_SHORT[activeProvider]}</span>
                    <span className="text-[var(--surface-muted-foreground)] opacity-50">/</span>
                    <span className="truncate font-mono text-[11.5px] text-[var(--primary-base)]">
                      {activeModel || '默认'}
                    </span>
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    side="top"
                    align="end"
                    sideOffset={8}
                    className="oc-glass-popover z-50 w-64 border border-[var(--oc-edge)] p-1.5"
                  >
                    <div className="flex items-center justify-between px-2 py-1">
                      <span className="text-[10.5px] font-medium text-[var(--surface-muted-foreground)]">
                        CLI 引擎
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          onRefreshProviders()
                        }}
                        className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-[var(--surface-muted-foreground)] hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)]"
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
                          className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-[var(--surface-foreground)] outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
                        >
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: availabilityDotColor(info) }}
                          />
                          <div className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate font-medium">
                              {info?.label || PROVIDER_LABELS[id]}
                            </span>
                            <span className="truncate text-[10px] text-[var(--surface-muted-foreground)]">
                              {info
                                ? info.available
                                  ? info.version || '可用'
                                  : '未安装 / 不可用'
                                : '检测中'}
                            </span>
                          </div>
                          {selected && (
                            <RiCheckLine className="h-3.5 w-3.5 shrink-0 text-[var(--primary-base)]" />
                          )}
                        </DropdownMenu.Item>
                      )
                    })}

                    <DropdownMenu.Separator className="my-1.5 h-px bg-[var(--oc-edge-muted)]" />
                    <div
                      className="px-2 pb-1 pt-0.5"
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                      <label className="mb-1 block text-[10.5px] font-medium text-[var(--surface-muted-foreground)]">
                        自定义模型 ID（可选）
                      </label>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={modelDraft}
                          disabled={!canChooseMode}
                          onChange={(e) => {
                            setModelDraft(e.target.value)
                            setModelError('')
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              applyModelDraft()
                            }
                          }}
                          placeholder="默认模型"
                          className="h-7 min-w-0 flex-1 rounded-md border border-[var(--interactive-border)] bg-[var(--surface-background)] px-2 font-mono text-[11px] text-[var(--surface-foreground)] outline-none focus:border-[var(--primary-base)]"
                        />
                        <button
                          type="button"
                          disabled={!canChooseMode}
                          onClick={applyModelDraft}
                          className="h-7 cursor-pointer rounded-md bg-[var(--primary-base)] px-2 text-[11px] font-medium text-[var(--primary-foreground)] disabled:opacity-45"
                        >
                          应用
                        </button>
                      </div>
                      {modelError && (
                        <p className="m-0 mt-1 text-[10px] text-[var(--status-error)]">{modelError}</p>
                      )}
                      {activeModel && (
                        <button
                          type="button"
                          onClick={() => {
                            setModelDraft('')
                            onChangeModel('')
                            setEngineMenuOpen(false)
                          }}
                          className="mt-1 cursor-pointer text-[10.5px] text-[var(--surface-muted-foreground)] hover:underline"
                        >
                          恢复默认模型
                        </button>
                      )}
                    </div>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>

              {supportsTools && (
                <button
                  type="button"
                  disabled={!canChooseMode}
                  aria-pressed={effectiveTools}
                  onClick={() => onToggleTools(!toolsEnabled)}
                  title={effectiveTools ? '当前为开发模式（可调用工具）' : '当前为纯对话模式'}
                  className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-[var(--surface-muted-foreground)] transition-colors hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)] disabled:opacity-45"
                >
                  {effectiveTools ? (
                    <RiHammerLine className="h-3.5 w-3.5" />
                  ) : (
                    <RiChat3Line className="h-3.5 w-3.5" />
                  )}
                  <span className="hidden sm:inline">{effectiveTools ? '开发' : '对话'}</span>
                </button>
              )}

              {turnActive && actionKind !== 'stop' && (
                <button
                  type="button"
                  disabled={cancelling}
                  onClick={onCancel}
                  className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-[var(--interactive-border)] px-2 text-[11px] font-medium text-[var(--surface-foreground)] transition-colors hover:bg-[var(--interactive-hover)] disabled:opacity-45"
                >
                  <RiStopFill className="h-3 w-3" />
                  <span>停止</span>
                </button>
              )}

              <button
                type="button"
                onClick={triggerPrimaryAction}
                disabled={!primaryEnabled}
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
                className={cn(
                  'ml-0.5 inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed',
                  actionKind === 'stop'
                    ? 'bg-[var(--status-error)] text-white hover:opacity-90'
                    : primaryEnabled
                      ? 'bg-[var(--primary-base)] text-[var(--primary-foreground)] hover:opacity-90'
                      : 'bg-[color-mix(in_srgb,var(--surface-foreground)_9%,transparent)] text-[var(--surface-muted-foreground)] opacity-60'
                )}
              >
                {actionKind === 'stop' ? (
                  <RiStopFill className="h-3.5 w-3.5" />
                ) : actionKind === 'queue' ? (
                  <RiTimeLine className="h-3.5 w-3.5" />
                ) : (
                  <RiArrowUpLine className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
        </div>

        {draftError && (
          <p className="m-0 px-2 text-[11px] text-[var(--status-error)]" role="alert">
            {draftError}
          </p>
        )}
      </div>
    </Tooltip.Provider>
  )
})

export default ChatComposer
