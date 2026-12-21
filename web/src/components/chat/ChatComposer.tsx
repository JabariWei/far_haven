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
  RiBrainLine,
  RiChat3Line,
  RiCheckLine,
  RiCloseLine,
  RiContractUpDownLine,
  RiExpandUpDownLine,
  RiHammerLine,
  RiLoader4Line,
  RiRefreshLine,
  RiSearchLine,
  RiShieldCheckLine,
  RiShieldKeyholeLine,
  RiShieldLine,
  RiSlashCommands2,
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
  type CatalogCommand,
  type CatalogModel,
  type CatalogSkill,
  type CommandExecution,
  type ExecMode,
  type ProviderCatalog,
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
  openModelPicker: () => void
  openEffortPicker: () => void
  openModePicker: () => void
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
  { id: 'files', command: '/files', description: '打开文件面板' },
  { id: 'git', command: '/git', description: '打开 Git 面板' },
  { id: 'preview', command: '/preview', description: '打开预览面板' },
  { id: 'terminal', command: '/terminal', description: '打开终端面板' },
  { id: 'status', command: '/status', description: '打开上下文与状态栏' }
]

const WORKBENCH_EXACT_IDS = new Set([
  'claude',
  'codex',
  'antigravity',
  'opencode',
  'clear',
  'new',
  'files',
  'git',
  'preview',
  'terminal'
])

const WEB_FALLBACK_IDS = new Set(['model', 'effort', 'mode', 'mcp', 'plugin', 'status', 'usage'])

const EFFORT_LABELS: Record<string, string> = {
  none: '关闭',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最强'
}

const MODE_SHORT_LABELS: Record<ExecMode, string> = {
  default: '默认',
  plan: '规划',
  build: '构建',
  'accept-edits': '自动编辑',
  auto: '自动',
  'read-only': '只读',
  'workspace-write': '工作区写',
  'full-access': '完全权限'
}

const EXECUTION_BADGE_LABELS: Record<CommandExecution, string> = {
  native: '原生',
  web: '面板',
  terminal: '终端'
}

const PROVIDER_SHORT: Record<ProviderId, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  opencode: 'OpenCode'
}

const LARGE_PASTE_THRESHOLD = 1200
const ESC_ABORT_WINDOW_MS = 900

function effortLabel(effort: string): string {
  return EFFORT_LABELS[effort.toLowerCase()] || effort
}

function normalizeCmdName(name: string): string {
  return name.trim().replace(/^\/+/, '').toLowerCase()
}

function skillInsertToken(skill: CatalogSkill): string {
  const trigger = skill.trigger?.trim()
  if (trigger) return `${trigger} `
  return `$${skill.name} `
}

type SlashPopupEntry =
  | { kind: 'catalog-cmd'; key: string; cmd: CatalogCommand }
  | { kind: 'skill'; key: string; skill: CatalogSkill }
  | { kind: 'workbench'; key: string; item: SlashCommandItem }

export interface ChatComposerProps {
  value: string
  onChange: (value: string) => void
  providers: ProviderInfo[]
  activeProvider: ProviderId
  activeModel: string
  catalog?: ProviderCatalog
  catalogLoading?: boolean
  activeEffort?: string
  activeMode?: ExecMode | ''
  activeAgent?: string
  nativeExtensions?: boolean
  onSelectProvider: (id: ProviderId) => void
  onChangeModel: (model: string) => void
  onSelectEffort?: (effort: string) => void
  onSelectMode?: (mode: ExecMode | '') => void
  onSelectAgent?: (agent: string) => void
  onToggleNativeExtensions?: (enabled: boolean) => void
  onRefreshProviders: () => void
  onRefreshCatalog?: (provider?: ProviderId, refresh?: boolean) => void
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

export const ChatComposer = forwardRef<ChatComposerHandle, ChatComposerProps>(function ChatComposer(
  {
    value,
    onChange,
    providers,
    activeProvider,
    activeModel,
    catalog,
    catalogLoading = false,
    activeEffort = '',
    activeMode = '',
    activeAgent = '',
    nativeExtensions = true,
    onSelectProvider,
    onChangeModel,
    onSelectEffort,
    onSelectMode,
    onSelectAgent,
    onToggleNativeExtensions,
    onRefreshProviders,
    onRefreshCatalog,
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
  const modelSearchRef = useRef<HTMLInputElement | null>(null)
  const encoderRef = useRef<TextEncoder | null>(null)
  if (!encoderRef.current) encoderRef.current = new TextEncoder()

  const [composing, setComposing] = useState(false)
  const [snippets, setSnippets] = useState<PastedSnippet[]>([])
  const snippetSeqRef = useRef(0)

  const [popupMode, setPopupMode] = useState<'none' | 'file' | 'slash' | 'skill'>('none')
  const [popupQuery, setPopupQuery] = useState('')
  const [popupIndex, setPopupIndex] = useState(0)
  const [mentionRange, setMentionRange] = useState<{ start: number; end: number } | null>(null)

  const [engineMenuOpen, setEngineMenuOpen] = useState(false)
  const [effortMenuOpen, setEffortMenuOpen] = useState(false)
  const [modeMenuOpen, setModeMenuOpen] = useState(false)
  const [modelSearch, setModelSearch] = useState('')
  const [modelDraft, setModelDraft] = useState(activeModel)
  const [modelError, setModelError] = useState('')

  const [historyIndex, setHistoryIndex] = useState(-1)
  const historySavedDraftRef = useRef('')

  const [escArmed, setEscArmed] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const escTimerRef = useRef<number | null>(null)

  useImperativeHandle(ref, () => ({
    focus: () => textareaRef.current?.focus(),
    openModelPicker: () => {
      setEffortMenuOpen(false)
      setModeMenuOpen(false)
      setEngineMenuOpen(true)
      window.setTimeout(() => modelSearchRef.current?.focus(), 40)
    },
    openEffortPicker: () => {
      setEngineMenuOpen(false)
      setModeMenuOpen(false)
      setEffortMenuOpen(true)
    },
    openModePicker: () => {
      setEngineMenuOpen(false)
      setEffortMenuOpen(false)
      setModeMenuOpen(true)
    }
  }))

  useEffect(() => {
    setModelDraft(activeModel)
  }, [activeModel])

  useEffect(() => {
    if (!engineMenuOpen) setModelSearch('')
  }, [engineMenuOpen])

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

  const activeModelMeta = useMemo(
    () => catalog?.models.find((m) => m.id === activeModel),
    [activeModel, catalog?.models]
  )

  const availableEfforts = useMemo(() => {
    if (activeModelMeta?.efforts && activeModelMeta.efforts.length > 0) {
      return activeModelMeta.efforts
    }
    return catalog?.efforts ?? []
  }, [activeModelMeta, catalog?.efforts])

  const hasCatalogModesOrAgents =
    (catalog?.modes?.length ?? 0) > 0 || (catalog?.agents?.length ?? 0) > 0

  const filteredModels = useMemo(() => {
    const list = catalog?.models ?? []
    const q = modelSearch.trim().toLowerCase()
    if (!q) return list
    return list.filter(
      (m) =>
        m.id.toLowerCase().includes(q) ||
        m.label.toLowerCase().includes(q) ||
        (m.group || '').toLowerCase().includes(q)
    )
  }, [catalog?.models, modelSearch])

  const groupedModels = useMemo(() => {
    const groups: { name: string; items: CatalogModel[] }[] = []
    const idxMap = new Map<string, number>()
    for (const m of filteredModels) {
      const groupName = m.group?.trim() || ''
      const existing = idxMap.get(groupName)
      if (existing === undefined) {
        idxMap.set(groupName, groups.length)
        groups.push({ name: groupName, items: [m] })
      } else {
        groups[existing].items.push(m)
      }
    }
    return groups
  }, [filteredModels])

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
            activeModel || undefined,
            {
              ...(activeEffort ? { effort: activeEffort } : {}),
              ...(activeMode ? { mode: activeMode } : {}),
              ...(activeAgent ? { agent: activeAgent } : {}),
              nativeExtensions
            }
          )
        )
      ).byteLength,
    [
      activeAgent,
      activeEffort,
      activeMode,
      activeModel,
      activeProvider,
      autoReadEnabled,
      combinedOutgoing,
      effectiveTools,
      nativeExtensions
    ]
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
                  : '规划、构建或提问。@ 文件，$ 技能，/ 命令'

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

  const skillMatches = useMemo(() => {
    if (popupMode !== 'skill') return []
    const q = popupQuery.trim().toLowerCase()
    const list = catalog?.skills ?? []
    if (!q) return list
    return list.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.description || '').toLowerCase().includes(q) ||
        (s.trigger || '').toLowerCase().includes(q)
    )
  }, [catalog?.skills, popupMode, popupQuery])

  const slashSections = useMemo(() => {
    if (popupMode !== 'slash') {
      return {
        engineCmds: [] as SlashPopupEntry[],
        skills: [] as SlashPopupEntry[],
        workbench: [] as SlashPopupEntry[],
        flat: [] as SlashPopupEntry[]
      }
    }
    const q = popupQuery.trim().toLowerCase()
    const seenCmds = new Set<string>()
    const engineCmds: SlashPopupEntry[] = []
    for (const cmd of catalog?.commands ?? []) {
      const norm = normalizeCmdName(cmd.name)
      if (
        !q ||
        norm.includes(q) ||
        (cmd.description || '').toLowerCase().includes(q)
      ) {
        seenCmds.add(norm)
        engineCmds.push({ kind: 'catalog-cmd', key: `cmd:${cmd.source}:${norm}`, cmd })
      }
    }
    const skills: SlashPopupEntry[] = []
    for (const skill of catalog?.skills ?? []) {
      const norm = skill.name.toLowerCase()
      if (
        !q ||
        norm.includes(q) ||
        (skill.description || '').toLowerCase().includes(q)
      ) {
        skills.push({ kind: 'skill', key: `skill:${skill.source}:${norm}`, skill })
      }
    }
    const workbench: SlashPopupEntry[] = []
    for (const item of SLASH_COMMANDS) {
      if (seenCmds.has(item.id)) continue
      if (
        !q ||
        item.command.slice(1).includes(q) ||
        item.description.toLowerCase().includes(q)
      ) {
        workbench.push({ kind: 'workbench', key: `wb:${item.id}`, item })
      }
    }
    return {
      engineCmds,
      skills,
      workbench,
      flat: [...engineCmds, ...skills, ...workbench]
    }
  }, [catalog?.commands, catalog?.skills, popupMode, popupQuery])

  const popupCount =
    popupMode === 'file'
      ? fileMatches.length
      : popupMode === 'skill'
        ? skillMatches.length
        : popupMode === 'slash'
          ? slashSections.flat.length
          : 0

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

    const skillMatch = /(?:^|[\s(])\$([^\s$]*)$/.exec(before)
    if (skillMatch) {
      const query = skillMatch[1]
      const start = caret - query.length - 1
      setPopupMode('skill')
      setPopupQuery(query)
      setPopupIndex(0)
      setMentionRange({ start, end: caret })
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

  const triggerSlashMenu = () => {
    const el = textareaRef.current
    const nextVal = value.startsWith('/') ? value : '/'
    onChange(nextVal)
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

  const applySkillInsert = (skill: CatalogSkill) => {
    const inserted = skillInsertToken(skill)
    const start = mentionRange ? mentionRange.start : 0
    const end = mentionRange ? mentionRange.end : value.length
    const before = value.slice(0, start)
    const after = value.slice(end)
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

  const applySlashEntry = (entry: SlashPopupEntry) => {
    if (entry.kind === 'skill') {
      applySkillInsert(entry.skill)
      return
    }
    if (entry.kind === 'workbench') {
      onChange('')
      closePopup()
      onSlashCommand(`/${entry.item.id}`)
      window.requestAnimationFrame(() => {
        resize()
        textareaRef.current?.focus()
      })
      return
    }
    const cmd = entry.cmd
    const norm = normalizeCmdName(cmd.name)
    if (cmd.execution === 'native' && cmd.args_hint) {
      const next = `/${norm} `
      onChange(next)
      closePopup()
      window.requestAnimationFrame(() => {
        const el = textareaRef.current
        if (!el) return
        el.focus()
        el.setSelectionRange(next.length, next.length)
        resize()
      })
      return
    }
    onChange('')
    closePopup()
    onSlashCommand(`/${norm}`)
    window.requestAnimationFrame(() => {
      resize()
      textareaRef.current?.focus()
    })
  }

  const acceptPopupItem = () => {
    if (popupMode === 'file') {
      const target = fileMatches[popupIndex]
      if (target) applyFileMention(target)
    } else if (popupMode === 'skill') {
      const target = skillMatches[popupIndex]
      if (target) applySkillInsert(target)
    } else if (popupMode === 'slash') {
      const target = slashSections.flat[popupIndex]
      if (target) applySlashEntry(target)
    }
  }

  const clearEscArm = () => {
    setEscArmed(false)
    if (escTimerRef.current !== null) {
      window.clearTimeout(escTimerRef.current)
      escTimerRef.current = null
    }
  }

  const isLocalSlashCommand = (trimmed: string): boolean => {
    if (!trimmed.startsWith('/') || trimmed.includes('\n')) return false
    const token = trimmed.split(/\s+/)[0].slice(1).toLowerCase()
    if (!token) return false
    if (WORKBENCH_EXACT_IDS.has(token)) return true
    const catCmd = catalog?.commands.find((c) => normalizeCmdName(c.name) === token)
    if (catCmd) {
      return catCmd.execution === 'web' || catCmd.execution === 'terminal'
    }
    return WEB_FALLBACK_IDS.has(token)
  }

  const triggerPrimaryAction = () => {
    if (actionKind === 'stop') {
      onCancel()
      return
    }
    const trimmed = value.trim()
    if (snippets.length === 0 && isLocalSlashCommand(trimmed)) {
      onChange('')
      closePopup()
      setHistoryIndex(-1)
      onSlashCommand(trimmed)
      window.requestAnimationFrame(() => {
        resize()
        textareaRef.current?.focus()
      })
      return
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

  const modeTriggerLabel = useMemo(() => {
    if (!effectiveTools) return '对话'
    if (activeMode) {
      const matched = catalog?.modes.find((m) => m.id === activeMode)
      if (matched) return matched.label
      return MODE_SHORT_LABELS[activeMode] || activeMode
    }
    if (activeAgent) {
      const matched = catalog?.agents.find((a) => a.id === activeAgent)
      return matched?.label || activeAgent
    }
    return '开发'
  }, [activeAgent, activeMode, catalog?.agents, catalog?.modes, effectiveTools])

  const displayModelLabel = useMemo(() => {
    if (!activeModel) return catalog?.default_model ? `默认 (${catalog.default_model})` : '默认'
    return activeModelMeta?.label || activeModel
  }, [activeModel, activeModelMeta?.label, catalog?.default_model])

  const primaryEnabled =
    actionKind === 'send' ? canSendNow : actionKind === 'queue' ? canQueueNow : !cancelling

  const renderSlashFlatItem = (entry: SlashPopupEntry, flatIdx: number) => {
    const selected = flatIdx === popupIndex
    if (entry.kind === 'catalog-cmd') {
      const { cmd } = entry
      const norm = normalizeCmdName(cmd.name)
      return (
        <button
          key={entry.key}
          type="button"
          role="option"
          aria-selected={selected}
          onMouseDown={(e) => {
            e.preventDefault()
            applySlashEntry(entry)
          }}
          className={cn(
            'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
            selected ? 'bg-[var(--interactive-hover)]' : 'bg-transparent'
          )}
        >
          <span className="shrink-0 font-mono font-semibold text-[var(--primary-base)]">
            /{norm}
          </span>
          {cmd.args_hint && (
            <span className="shrink-0 font-mono text-[10.5px] text-[var(--surface-muted-foreground)] opacity-75">
              {cmd.args_hint}
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-[var(--surface-muted-foreground)]">
            {cmd.description || ''}
          </span>
          <span
            className={cn(
              'shrink-0 rounded px-1.5 py-px text-[10px] font-medium',
              cmd.execution === 'native'
                ? 'bg-[color-mix(in_srgb,var(--primary-base)_12%,transparent)] text-[var(--primary-base)]'
                : cmd.execution === 'terminal'
                  ? 'bg-[color-mix(in_srgb,var(--status-warning)_14%,transparent)] text-[var(--status-warning)]'
                  : 'bg-[color-mix(in_srgb,var(--surface-foreground)_8%,transparent)] text-[var(--surface-muted-foreground)]'
            )}
          >
            {EXECUTION_BADGE_LABELS[cmd.execution]}
          </span>
        </button>
      )
    }
    if (entry.kind === 'skill') {
      const { skill } = entry
      return (
        <button
          key={entry.key}
          type="button"
          role="option"
          aria-selected={selected}
          onMouseDown={(e) => {
            e.preventDefault()
            applySlashEntry(entry)
          }}
          className={cn(
            'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
            selected ? 'bg-[var(--interactive-hover)]' : 'bg-transparent'
          )}
        >
          <span className="shrink-0 font-mono font-semibold text-[var(--status-info)]">
            {skill.trigger || `$${skill.name}`}
          </span>
          <span className="min-w-0 flex-1 truncate text-[var(--surface-muted-foreground)]">
            {skill.description || ''}
          </span>
          <span className="shrink-0 rounded bg-[color-mix(in_srgb,var(--surface-foreground)_7%,transparent)] px-1.5 py-px text-[10px] text-[var(--surface-muted-foreground)]">
            技能
          </span>
        </button>
      )
    }
    return (
      <button
        key={entry.key}
        type="button"
        role="option"
        aria-selected={selected}
        onMouseDown={(e) => {
          e.preventDefault()
          applySlashEntry(entry)
        }}
        className={cn(
          'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
          selected ? 'bg-[var(--interactive-hover)]' : 'bg-transparent'
        )}
      >
        <span className="shrink-0 font-mono font-semibold text-[var(--primary-base)]">
          {entry.item.command}
        </span>
        <span className="min-w-0 flex-1 truncate text-[var(--surface-muted-foreground)]">
          {entry.item.description}
        </span>
      </button>
    )
  }

  return (
    <Tooltip.Provider delayDuration={250}>
      <div className="relative flex flex-col gap-1.5">
        {popupMode !== 'none' && (
          <div
            className="oc-glass-popover oc-scroll absolute bottom-[calc(100%+8px)] left-0 right-0 z-30 max-h-64 overflow-y-auto border border-[var(--oc-edge)] p-1"
            role="listbox"
            aria-label={
              popupMode === 'file'
                ? '工作区文件建议'
                : popupMode === 'skill'
                  ? 'Skills 技能'
                  : '命令与技能'
            }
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
            ) : popupMode === 'skill' ? (
              skillMatches.length === 0 ? (
                <div className="px-3 py-2 text-xs text-[var(--surface-muted-foreground)]">
                  {catalogLoading ? '正在加载技能目录…' : '没有匹配的技能'}
                </div>
              ) : (
                <>
                  <div className="px-2.5 pb-0.5 pt-1 text-[10.5px] font-medium text-[var(--surface-muted-foreground)]">
                    Skills 技能
                  </div>
                  {skillMatches.map((skill, idx) => (
                    <button
                      key={`${skill.source}:${skill.name}`}
                      type="button"
                      role="option"
                      aria-selected={idx === popupIndex}
                      onMouseDown={(e) => {
                        e.preventDefault()
                        applySkillInsert(skill)
                      }}
                      className={cn(
                        'flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
                        idx === popupIndex ? 'bg-[var(--interactive-hover)]' : 'bg-transparent'
                      )}
                    >
                      <span className="shrink-0 font-mono font-semibold text-[var(--status-info)]">
                        {skill.trigger || `$${skill.name}`}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[var(--surface-muted-foreground)]">
                        {skill.description || ''}
                      </span>
                      <span className="shrink-0 text-[10px] text-[var(--surface-muted-foreground)] opacity-70">
                        {skill.source}
                      </span>
                    </button>
                  ))}
                </>
              )
            ) : slashSections.flat.length === 0 ? (
              <div className="px-3 py-2 text-xs text-[var(--surface-muted-foreground)]">
                没有匹配的命令或技能（按 Enter 可直接发送给 CLI）
              </div>
            ) : (
              <>
                {slashSections.engineCmds.length > 0 && (
                  <div className="mb-1">
                    <div className="px-2.5 pb-0.5 pt-1 text-[10.5px] font-medium text-[var(--surface-muted-foreground)]">
                      当前引擎命令
                    </div>
                    {slashSections.engineCmds.map((entry, idx) => renderSlashFlatItem(entry, idx))}
                  </div>
                )}
                {slashSections.skills.length > 0 && (
                  <div className="mb-1">
                    <div className="px-2.5 pb-0.5 pt-1 text-[10.5px] font-medium text-[var(--surface-muted-foreground)]">
                      Skills 技能
                    </div>
                    {slashSections.skills.map((entry, idx) =>
                      renderSlashFlatItem(entry, slashSections.engineCmds.length + idx)
                    )}
                  </div>
                )}
                {slashSections.workbench.length > 0 && (
                  <div>
                    <div className="px-2.5 pb-0.5 pt-1 text-[10.5px] font-medium text-[var(--surface-muted-foreground)]">
                      工作台命令
                    </div>
                    {slashSections.workbench.map((entry, idx) =>
                      renderSlashFlatItem(
                        entry,
                        slashSections.engineCmds.length + slashSections.skills.length + idx
                      )
                    )}
                  </div>
                )}
              </>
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

          {/* Bottom Toolbar — OpenChamber single-row left icons / right borderless inline controls */}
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

              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <button
                    type="button"
                    disabled={!canType && !turnActive}
                    onClick={triggerSlashMenu}
                    aria-label="打开命令与技能列表"
                    className="oc-quiet-icon inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full disabled:opacity-40"
                  >
                    <RiSlashCommands2 className="h-[16px] w-[16px]" />
                  </button>
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content
                    side="top"
                    sideOffset={6}
                    className="oc-glass-popover z-50 border border-[var(--oc-edge)] px-2 py-1 text-xs"
                  >
                    命令与技能 (/)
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
                      className="oc-glass-popover z-50 min-w-56 border border-[var(--oc-edge)] p-1 text-xs"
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
                      {onToggleNativeExtensions && (
                        <>
                          <DropdownMenu.Separator className="my-1 h-px bg-[var(--oc-edge-muted)]" />
                          <DropdownMenu.CheckboxItem
                            checked={nativeExtensions}
                            onCheckedChange={(checked) => onToggleNativeExtensions(Boolean(checked))}
                            onSelect={(e) => e.preventDefault()}
                            className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
                          >
                            <span>启用原生命令 / MCP / 插件</span>
                            <span
                              className="oc-switch scale-[0.78] origin-right"
                              data-checked={nativeExtensions ? 'true' : 'false'}
                              aria-hidden="true"
                            >
                              <span className="oc-switch-thumb" />
                            </span>
                          </DropdownMenu.CheckboxItem>
                        </>
                      )}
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

            {/* Right borderless inline engine/model + effort + mode/agent + circular send */}
            <div className="flex min-w-0 items-center gap-0.5">
              {/* Engine + Model picker */}
              <DropdownMenu.Root open={engineMenuOpen} onOpenChange={setEngineMenuOpen}>
                <DropdownMenu.Trigger asChild>
                  <button
                    type="button"
                    aria-label="选择 CLI 引擎与模型"
                    className="inline-flex h-7 min-w-0 max-w-[240px] cursor-pointer items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-[var(--surface-foreground)] transition-colors hover:bg-[var(--interactive-hover)]"
                  >
                    <RiSparkling2Line
                      className="h-3.5 w-3.5 shrink-0"
                      style={{
                        color:
                          availabilityDotColor(activeInfo) === 'var(--status-error)'
                            ? 'var(--status-error)'
                            : 'var(--surface-muted-foreground)'
                      }}
                    />
                    <span className="shrink-0 truncate">
                      {activeInfo?.label || PROVIDER_SHORT[activeProvider]}
                    </span>
                    <span className="shrink-0 text-[var(--surface-muted-foreground)] opacity-50">
                      /
                    </span>
                    <span className="min-w-0 truncate font-mono text-[11.5px] text-[var(--primary-base)]">
                      {displayModelLabel}
                    </span>
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    side="top"
                    align="end"
                    sideOffset={8}
                    className="oc-glass-popover z-50 w-80 max-w-[calc(100vw-24px)] border border-[var(--oc-edge)] p-2"
                  >
                    {/* Top compact 4-provider pill switcher + refresh */}
                    <div className="flex items-center justify-between gap-1 pb-1.5">
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                        {PROVIDER_IDS.map((id) => {
                          const info = providerMap.get(id)
                          const selected = id === activeProvider
                          const transport = info?.transport
                          return (
                            <button
                              key={id}
                              type="button"
                              onClick={() => onSelectProvider(id)}
                              title={
                                info
                                  ? `${info.label || PROVIDER_LABELS[id]}${info.version ? ` · ${info.version}` : ''}${transport ? ` (${transport})` : ''}`
                                  : PROVIDER_LABELS[id]
                              }
                              className={cn(
                                'inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors',
                                selected
                                  ? 'bg-[color-mix(in_srgb,var(--primary-base)_14%,transparent)] text-[var(--primary-base)]'
                                  : 'text-[var(--surface-muted-foreground)] hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)]'
                              )}
                            >
                              <span
                                className="h-1.5 w-1.5 shrink-0 rounded-full"
                                style={{ backgroundColor: availabilityDotColor(info) }}
                              />
                              <span>{PROVIDER_SHORT[id]}</span>
                              {transport && transport !== 'cli' && (
                                <span className="rounded bg-[color-mix(in_srgb,var(--surface-foreground)_8%,transparent)] px-1 text-[9px] font-normal opacity-80">
                                  {transport === 'app-server' ? 'rpc' : transport}
                                </span>
                              )}
                            </button>
                          )
                        })}
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          onRefreshProviders()
                          onRefreshCatalog?.(activeProvider, true)
                        }}
                        className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--surface-muted-foreground)] hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)]"
                        title="刷新引擎与模型目录"
                        aria-label="刷新引擎与模型目录"
                      >
                        {catalogLoading ? (
                          <RiLoader4Line className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RiRefreshLine className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>

                    {/* Search filter */}
                    <div
                      className="mb-1.5 flex h-7 items-center gap-1.5 rounded-lg bg-[color-mix(in_srgb,var(--surface-foreground)_5%,transparent)] px-2"
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                      <RiSearchLine className="h-3.5 w-3.5 shrink-0 text-[var(--surface-muted-foreground)]" />
                      <input
                        ref={modelSearchRef}
                        type="text"
                        value={modelSearch}
                        onChange={(e) => setModelSearch(e.target.value)}
                        placeholder="搜索模型…"
                        aria-label="搜索模型"
                        className="min-w-0 flex-1 border-0 bg-transparent text-[11.5px] text-[var(--surface-foreground)] outline-none placeholder:text-[var(--surface-muted-foreground)]"
                      />
                      {modelSearch && (
                        <button
                          type="button"
                          onClick={() => setModelSearch('')}
                          className="cursor-pointer text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)]"
                          aria-label="清空搜索"
                        >
                          <RiCloseLine className="h-3 w-3" />
                        </button>
                      )}
                    </div>

                    {/* Model list */}
                    <div className="oc-scroll max-h-56 overflow-y-auto pr-0.5">
                      {!modelSearch.trim() && (
                        <DropdownMenu.Item
                          onSelect={() => {
                            setModelDraft('')
                            onChangeModel('')
                          }}
                          className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs text-[var(--surface-foreground)] outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
                        >
                          <div className="flex min-w-0 flex-col">
                            <span className="font-medium">默认模型</span>
                            {catalog?.default_model && (
                              <span className="truncate font-mono text-[10px] text-[var(--surface-muted-foreground)]">
                                {catalog.default_model}
                              </span>
                            )}
                          </div>
                          {!activeModel && (
                            <RiCheckLine className="h-3.5 w-3.5 shrink-0 text-[var(--primary-base)]" />
                          )}
                        </DropdownMenu.Item>
                      )}

                      {groupedModels.length === 0 ? (
                        <div className="px-2 py-2.5 text-center text-[11px] text-[var(--surface-muted-foreground)]">
                          {catalogLoading
                            ? '正在获取模型目录…'
                            : modelSearch.trim()
                              ? '没有匹配的模型'
                              : '当前引擎未提供模型列表，可在下方自定义输入'}
                        </div>
                      ) : (
                        groupedModels.map((group) => (
                          <div key={group.name || '__default'} className="mt-1">
                            {group.name && (
                              <div className="px-2 py-0.5 text-[10px] font-medium text-[var(--surface-muted-foreground)]">
                                {group.name}
                              </div>
                            )}
                            {group.items.map((m) => {
                              const selected = activeModel === m.id
                              return (
                                <DropdownMenu.Item
                                  key={m.id}
                                  onSelect={() => {
                                    setModelDraft(m.id)
                                    onChangeModel(m.id)
                                  }}
                                  className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs text-[var(--surface-foreground)] outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
                                >
                                  <div className="flex min-w-0 flex-1 flex-col">
                                    <span className="flex items-center gap-1 truncate font-medium">
                                      <span className="truncate">{m.label}</span>
                                      {m.supports_thinking && (
                                        <span
                                          className="inline-flex shrink-0"
                                          title="支持深度思考"
                                          aria-label="支持深度思考"
                                        >
                                          <RiBrainLine className="h-3 w-3 text-[var(--primary-base)] opacity-75" />
                                        </span>
                                      )}
                                    </span>
                                    {m.label !== m.id && (
                                      <span className="truncate font-mono text-[10px] text-[var(--surface-muted-foreground)]">
                                        {m.id}
                                      </span>
                                    )}
                                  </div>
                                  {selected && (
                                    <RiCheckLine className="h-3.5 w-3.5 shrink-0 text-[var(--primary-base)]" />
                                  )}
                                </DropdownMenu.Item>
                              )
                            })}
                          </div>
                        ))
                      )}
                    </div>

                    <DropdownMenu.Separator className="my-1.5 h-px bg-[var(--oc-edge-muted)]" />
                    <div className="px-1 pb-0.5" onKeyDown={(e) => e.stopPropagation()}>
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
                          placeholder="例如 sonnet / gpt-5"
                          className="h-7 min-w-0 flex-1 rounded-md border border-[var(--interactive-border)] bg-[var(--surface-background)] px-2 font-mono text-[11px] text-[var(--surface-foreground)] outline-none focus:border-[var(--primary-base)]"
                        />
                        <button
                          type="button"
                          disabled={!canChooseMode}
                          onClick={applyModelDraft}
                          className="h-7 cursor-pointer rounded-md bg-[var(--primary-base)] px-2.5 text-[11px] font-medium text-[var(--primary-foreground)] disabled:opacity-45"
                        >
                          应用
                        </button>
                      </div>
                      {modelError && (
                        <p className="m-0 mt-1 text-[10px] text-[var(--status-error)]">{modelError}</p>
                      )}
                    </div>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>

              {/* Effort / Thinking selector */}
              {availableEfforts.length > 0 && onSelectEffort && (
                <DropdownMenu.Root open={effortMenuOpen} onOpenChange={setEffortMenuOpen}>
                  <DropdownMenu.Trigger asChild>
                    <button
                      type="button"
                      disabled={!canChooseMode}
                      aria-label="选择推理强度"
                      title="推理 / 思考强度"
                      className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-0.5 rounded-lg px-1.5 text-[12px] font-medium text-[var(--surface-muted-foreground)] transition-colors hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)] disabled:opacity-45"
                    >
                      <span className="opacity-45">/</span>
                      <span>{activeEffort ? effortLabel(activeEffort) : '默认'}</span>
                    </button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content
                      side="top"
                      align="end"
                      sideOffset={8}
                      className="oc-glass-popover z-50 min-w-44 border border-[var(--oc-edge)] p-1 text-xs"
                    >
                      <DropdownMenu.Label className="px-2 py-1 text-[10.5px] font-medium text-[var(--surface-muted-foreground)]">
                        推理 / 思考强度
                      </DropdownMenu.Label>
                      <DropdownMenu.Item
                        onSelect={() => onSelectEffort('')}
                        className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
                      >
                        <span>默认</span>
                        {!activeEffort && (
                          <RiCheckLine className="h-3.5 w-3.5 text-[var(--primary-base)]" />
                        )}
                      </DropdownMenu.Item>
                      {availableEfforts.map((effort) => (
                        <DropdownMenu.Item
                          key={effort}
                          onSelect={() => onSelectEffort(effort)}
                          className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
                        >
                          <span className="flex items-center gap-1.5">
                            <span>{effortLabel(effort)}</span>
                            <span className="font-mono text-[10px] text-[var(--surface-muted-foreground)]">
                              {effort}
                            </span>
                          </span>
                          {activeEffort === effort && (
                            <RiCheckLine className="h-3.5 w-3.5 text-[var(--primary-base)]" />
                          )}
                        </DropdownMenu.Item>
                      ))}
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              )}

              {/* Mode & Agent selector (or fallback toggle) */}
              {supportsTools && hasCatalogModesOrAgents && (onSelectMode || onSelectAgent) ? (
                <DropdownMenu.Root open={modeMenuOpen} onOpenChange={setModeMenuOpen}>
                  <DropdownMenu.Trigger asChild>
                    <button
                      type="button"
                      disabled={!canChooseMode}
                      aria-label={`执行模式：${modeTriggerLabel}`}
                      title={`执行模式：${modeTriggerLabel}`}
                      className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-[var(--surface-muted-foreground)] transition-colors hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)] disabled:opacity-45"
                    >
                      {effectiveTools ? (
                        <RiHammerLine className="h-3.5 w-3.5" />
                      ) : (
                        <RiChat3Line className="h-3.5 w-3.5" />
                      )}
                      <span className="hidden sm:inline">{modeTriggerLabel}</span>
                    </button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content
                      side="top"
                      align="end"
                      sideOffset={8}
                      className="oc-glass-popover z-50 min-w-56 border border-[var(--oc-edge)] p-1 text-xs"
                    >
                      {catalog?.modes && catalog.modes.length > 0 && onSelectMode && (
                        <>
                          <DropdownMenu.Label className="px-2 py-1 text-[10.5px] font-medium text-[var(--surface-muted-foreground)]">
                            执行模式
                          </DropdownMenu.Label>
                          {catalog.modes.map((m) => (
                            <DropdownMenu.Item
                              key={m.id}
                              onSelect={() => onSelectMode(m.id)}
                              className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
                            >
                              <div className="flex min-w-0 flex-col">
                                <span className="font-medium text-[var(--surface-foreground)]">
                                  {m.label}
                                </span>
                                {m.description && (
                                  <span className="truncate text-[10px] text-[var(--surface-muted-foreground)]">
                                    {m.description}
                                  </span>
                                )}
                              </div>
                              {effectiveTools && activeMode === m.id && (
                                <RiCheckLine className="h-3.5 w-3.5 shrink-0 text-[var(--primary-base)]" />
                              )}
                            </DropdownMenu.Item>
                          ))}
                          <DropdownMenu.Item
                            onSelect={() => {
                              onSelectMode('')
                              onToggleTools(false)
                            }}
                            className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
                          >
                            <span>仅对话（禁用工具）</span>
                            {!effectiveTools && (
                              <RiCheckLine className="h-3.5 w-3.5 shrink-0 text-[var(--primary-base)]" />
                            )}
                          </DropdownMenu.Item>
                        </>
                      )}

                      {catalog?.agents && catalog.agents.length > 0 && onSelectAgent && (
                        <>
                          {catalog?.modes && catalog.modes.length > 0 && (
                            <DropdownMenu.Separator className="my-1 h-px bg-[var(--oc-edge-muted)]" />
                          )}
                          <DropdownMenu.Label className="px-2 py-1 text-[10.5px] font-medium text-[var(--surface-muted-foreground)]">
                            Agent 角色
                          </DropdownMenu.Label>
                          <DropdownMenu.Item
                            onSelect={() => onSelectAgent('')}
                            className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
                          >
                            <span>默认 Agent</span>
                            {!activeAgent && (
                              <RiCheckLine className="h-3.5 w-3.5 shrink-0 text-[var(--primary-base)]" />
                            )}
                          </DropdownMenu.Item>
                          {catalog.agents.map((ag) => (
                            <DropdownMenu.Item
                              key={ag.id}
                              onSelect={() => onSelectAgent(ag.id)}
                              className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
                            >
                              <div className="flex min-w-0 flex-col">
                                <span className="font-medium text-[var(--surface-foreground)]">
                                  {ag.label}
                                </span>
                                {ag.description && (
                                  <span className="truncate text-[10px] text-[var(--surface-muted-foreground)]">
                                    {ag.description}
                                  </span>
                                )}
                              </div>
                              {activeAgent === ag.id && (
                                <RiCheckLine className="h-3.5 w-3.5 shrink-0 text-[var(--primary-base)]" />
                              )}
                            </DropdownMenu.Item>
                          ))}
                        </>
                      )}
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              ) : (
                supportsTools && (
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
                )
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
