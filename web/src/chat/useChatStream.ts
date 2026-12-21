import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useServerStore } from '@/store/serverStore'
import {
  PROVIDER_LABELS,
  catalogPayload,
  decisionPayload,
  extensionActionPayload,
  isAgentId,
  isEffort,
  isExecMode,
  isExtensionTarget,
  isModelId,
  isProviderId,
  parseServerEvent,
  parseToolDecision,
  sendPayload,
  type ExecMode,
  type ExtensionActionName,
  type ExtensionKind,
  type HistoryTool,
  type ProviderCatalog,
  type ProviderId,
  type ProviderInfo,
  type Role,
  type ServerEvent,
  type SessionItem,
  type ToolSnapshot,
  type UsageStats
} from '../chat-protocol'
import type { ChatTurn, TurnPart, TurnReasoningPart, TurnTextPart, TurnToolPart } from './activity-groups'

export type ConnState = 'connecting' | 'ready' | 'offline' | 'error' | 'unauthorized'
export type ChatMode = 'chat' | 'tool'

export interface ExtensionNotice {
  ok: boolean
  message: string
  target: string
  ts: number
}

export interface QueuedPrompt {
  id: string
  text: string
  mode: ChatMode
  provider: ProviderId
  model?: string
  effort?: string
  execMode?: ExecMode
  agent?: string
  nativeExtensions?: boolean
  createdAt: number
}

interface HistoryItem {
  role: Role
  text: string
  tools?: HistoryTool[]
  thinking?: string
  usage?: UsageStats
}

export const CHAT_MAX_BYTES = 16384
export const CHAT_MAX_FRAME = 64 * 1024
export const CHAT_COUNT_AT = 12288
const MAX_QUEUE_ITEMS = 20
const MAX_PROMPT_HISTORY = 50
const DELTA_FLUSH_MS = 50
const BACKOFF_VISIBLE_MS = [1000, 2000, 4000, 5000]
const BACKOFF_HIDDEN_MS = 30000

const STATE_LABELS: Record<ConnState, string> = {
  connecting: '连接中…',
  ready: '已连接',
  offline: '已断开',
  error: '连接异常',
  unauthorized: '登录已过期'
}

const DEFAULT_PROVIDER: ProviderId = 'claude'

function isTerminalTool(status: ToolSnapshot['status']): boolean {
  return status === 'success' || status === 'failed' || status === 'denied'
}

function wsUrl(name: string): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${window.location.host}/api/instances/${encodeURIComponent(name)}/chat`
}

function readStorage(key: string): string {
  try {
    return sessionStorage.getItem(key) || ''
  } catch {
    return ''
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (value) sessionStorage.setItem(key, value)
    else sessionStorage.removeItem(key)
  } catch {
    // ignore quota/sandbox errors
  }
}

function readToolsEnabled(instance: string): boolean {
  if (!instance) return false
  return readStorage(`chat-mode:${instance}`) === 'tool'
}

function readAutoRead(instance: string): boolean {
  if (!instance) return false
  return readStorage(`chat-auto-read:${instance}`) === '1'
}

function readSavedProvider(instance: string): ProviderId {
  if (!instance) return DEFAULT_PROVIDER
  const raw = readStorage(`chat-provider:${instance}`)
  return isProviderId(raw) ? raw : DEFAULT_PROVIDER
}

function readLocalStorage(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeLocalStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // ignore quota/sandbox errors
  }
}

function readNativeExtensions(instance: string): boolean {
  if (!instance) return true
  const raw = readLocalStorage(`chat-native-ext:${instance}`)
  if (raw === null) return true
  return raw !== '0'
}

function readSavedModel(instance: string, provider?: ProviderId): string {
  if (!instance) return ''
  const target = provider ?? readSavedProvider(instance)
  const raw = readStorage(`chat-model:${instance}:${target}`)
  return isModelId(raw) ? raw : ''
}

function readSavedEffort(instance: string, provider: ProviderId): string {
  if (!instance) return ''
  const raw = readStorage(`chat-effort:${instance}:${provider}`)
  return isEffort(raw) ? raw : ''
}

function readSavedExecMode(instance: string, provider: ProviderId): ExecMode | '' {
  if (!instance) return ''
  const raw = readStorage(`chat-exec-mode:${instance}:${provider}`)
  return isExecMode(raw) ? raw : ''
}

function readSavedAgent(instance: string, provider: ProviderId): string {
  if (!instance) return ''
  const raw = readStorage(`chat-agent:${instance}:${provider}`)
  return isAgentId(raw) ? raw : ''
}

function readProviderPrefs(instance: string, provider: ProviderId): {
  model: string
  effort: string
  mode: ExecMode | ''
  agent: string
} {
  return {
    model: readSavedModel(instance, provider),
    effort: readSavedEffort(instance, provider),
    mode: readSavedExecMode(instance, provider),
    agent: readSavedAgent(instance, provider)
  }
}

function readPromptHistory(instance: string): string[] {
  if (!instance) return []
  try {
    const raw = readStorage(`chat-history:${instance}`)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .slice(0, MAX_PROMPT_HISTORY)
  } catch {
    return []
  }
}

function sumUsage(turns: readonly ChatTurn[]): UsageStats {
  let duration_ms = 0
  let input_tokens = 0
  let output_tokens = 0
  let cache_read_tokens = 0
  let cost_usd = 0
  let hasDuration = false
  let hasIn = false
  let hasOut = false
  let hasCache = false
  let hasCost = false

  for (const turn of turns) {
    const u = turn.usage
    if (!u) continue
    if (typeof u.duration_ms === 'number') {
      duration_ms += u.duration_ms
      hasDuration = true
    }
    if (typeof u.input_tokens === 'number') {
      input_tokens += u.input_tokens
      hasIn = true
    }
    if (typeof u.output_tokens === 'number') {
      output_tokens += u.output_tokens
      hasOut = true
    }
    if (typeof u.cache_read_tokens === 'number') {
      cache_read_tokens += u.cache_read_tokens
      hasCache = true
    }
    if (typeof u.cost_usd === 'number') {
      cost_usd += u.cost_usd
      hasCost = true
    }
  }

  return {
    ...(hasDuration ? { duration_ms } : {}),
    ...(hasIn ? { input_tokens } : {}),
    ...(hasOut ? { output_tokens } : {}),
    ...(hasCache ? { cache_read_tokens } : {}),
    ...(hasCost ? { cost_usd } : {})
  }
}

export function useChatStream(instanceName: string) {
  const sessionToken = useServerStore((s) => s.session)
  const encoderRef = useRef<TextEncoder | null>(null)
  if (!encoderRef.current) encoderRef.current = new TextEncoder()

  const [connState, setConnState] = useState<ConnState>('connecting')
  const [note, setNote] = useState('')
  const [chatError, setChatError] = useState('')
  const [turns, setTurns] = useState<ChatTurn[]>([])
  const [streamingKey, setStreamingKey] = useState<string | null>(null)
  const [pendingEcho, setPendingEcho] = useState<string | null>(null)
  const [turnActive, setTurnActive] = useState(false)
  const [remoteBusy, setRemoteBusy] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [toolTurn, setToolTurn] = useState(false)

  const [providers, setProviders] = useState<ProviderInfo[]>([])
  const [catalogs, setCatalogs] = useState<Partial<Record<ProviderId, ProviderCatalog>>>({})
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [activeProvider, setActiveProvider] = useState<ProviderId>(() => readSavedProvider(instanceName))
  const [activeModel, setActiveModel] = useState<string>(() => readSavedModel(instanceName))
  const [activeEffort, setActiveEffort] = useState<string>(() =>
    readSavedEffort(instanceName, readSavedProvider(instanceName))
  )
  const [activeMode, setActiveMode] = useState<ExecMode | ''>(() =>
    readSavedExecMode(instanceName, readSavedProvider(instanceName))
  )
  const [activeAgent, setActiveAgent] = useState<string>(() =>
    readSavedAgent(instanceName, readSavedProvider(instanceName))
  )
  const [nativeExtensions, setNativeExtensionsState] = useState<boolean>(() =>
    readNativeExtensions(instanceName)
  )
  const [extensionPendingKey, setExtensionPendingKey] = useState<string | null>(null)
  const [extensionNotice, setExtensionNotice] = useState<ExtensionNotice | null>(null)

  const [toolsEnabled, setToolsEnabledState] = useState<boolean>(() => readToolsEnabled(instanceName))
  const [autoReadEnabled, setAutoReadEnabledState] = useState<boolean>(() => readAutoRead(instanceName))
  const [draft, setDraft] = useState('')
  const [decisions, setDecisions] = useState<Record<string, boolean>>({})
  const [sessions, setSessions] = useState<SessionItem[]>([])
  const [activeSessionId, setActiveSessionId] = useState('')
  const [sessionLoading, setSessionLoading] = useState(true)
  const [menuPending, setMenuPending] = useState(false)
  const [menuError, setMenuError] = useState('')
  const [resetting, setResetting] = useState(false)
  const [resetError, setResetError] = useState('')
  const [queuedMessages, setQueuedMessages] = useState<QueuedPrompt[]>([])
  const [promptHistory, setPromptHistory] = useState<string[]>(() => readPromptHistory(instanceName))
  const [contentTick, setContentTick] = useState(0)
  const [contentInstant, setContentInstant] = useState(false)
  const [resetTick, setResetTick] = useState(0)

  // Mutable refs for socket callbacks (avoid stale closures)
  const instanceRef = useRef(instanceName)
  const connStateRef = useRef(connState)
  const turnActiveRef = useRef(turnActive)
  const remoteBusyRef = useRef(remoteBusy)
  const cancellingRef = useRef(cancelling)
  const toolTurnRef = useRef(toolTurn)
  const sessionLoadingRef = useRef(sessionLoading)
  const menuPendingRef = useRef(menuPending)
  const resettingRef = useRef(resetting)
  const pendingEchoRef = useRef(pendingEcho)
  const decisionsRef = useRef(decisions)
  const sessionsRef = useRef(sessions)
  const activeSessionRef = useRef(activeSessionId)
  const activeProviderRef = useRef(activeProvider)
  const activeModelRef = useRef(activeModel)
  const activeEffortRef = useRef(activeEffort)
  const activeModeRef = useRef(activeMode)
  const activeAgentRef = useRef(activeAgent)
  const nativeExtensionsRef = useRef(nativeExtensions)
  const catalogsRef = useRef(catalogs)
  const extensionPendingKeyRef = useRef(extensionPendingKey)
  const providersRef = useRef(providers)
  const toolsEnabledRef = useRef(toolsEnabled)
  const autoReadRef = useRef(autoReadEnabled)
  const draftRef = useRef(draft)
  const queueRef = useRef(queuedMessages)
  const turnsRef = useRef(turns)
  const promptHistoryRef = useRef(promptHistory)

  instanceRef.current = instanceName
  connStateRef.current = connState
  turnActiveRef.current = turnActive
  remoteBusyRef.current = remoteBusy
  cancellingRef.current = cancelling
  toolTurnRef.current = toolTurn
  sessionLoadingRef.current = sessionLoading
  menuPendingRef.current = menuPending
  resettingRef.current = resetting
  pendingEchoRef.current = pendingEcho
  decisionsRef.current = decisions
  sessionsRef.current = sessions
  activeSessionRef.current = activeSessionId
  activeProviderRef.current = activeProvider
  activeModelRef.current = activeModel
  activeEffortRef.current = activeEffort
  activeModeRef.current = activeMode
  activeAgentRef.current = activeAgent
  nativeExtensionsRef.current = nativeExtensions
  catalogsRef.current = catalogs
  extensionPendingKeyRef.current = extensionPendingKey
  providersRef.current = providers
  toolsEnabledRef.current = toolsEnabled
  autoReadRef.current = autoReadEnabled
  draftRef.current = draft
  queueRef.current = queuedMessages
  turnsRef.current = turns
  promptHistoryRef.current = promptHistory

  const socketRef = useRef<WebSocket | null>(null)
  const socketNameRef = useRef('')
  const seqRef = useRef(0)
  const itemSeqRef = useRef(0)
  const unmountedRef = useRef(false)
  const gotReadyRef = useRef(false)
  const historyRef = useRef<HistoryItem[]>([])
  const activeTurnIdRef = useRef<string | null>(null)
  const activeTextKeyRef = useRef<string | null>(null)
  const activeThinkingKeyRef = useRef<string | null>(null)
  const draftsMapRef = useRef<Map<string, string>>(new Map())
  const serverActiveRef = useRef('')
  const awaitingInitialSessionsRef = useRef(false)
  const reloadingSessionRef = useRef(false)
  const selectedGotReadyRef = useRef(false)
  const selectedGotSessionsRef = useRef(false)
  const autoSelectPendingRef = useRef(false)
  const pendingDeleteIdRef = useRef<string | null>(null)
  const deltaBufferRef = useRef('')
  const deltaTimerRef = useRef<number | null>(null)
  const lastDeltaFlushAtRef = useRef(0)
  const thinkingBufferRef = useRef('')
  const thinkingTimerRef = useRef<number | null>(null)
  const lastThinkingFlushAtRef = useRef(0)
  const reconnectAttemptRef = useRef(0)
  const reconnectTimerRef = useRef<number | null>(null)
  const resetSuccessCbRef = useRef<(() => void) | null>(null)
  const connectFnRef = useRef<(manual?: boolean) => void>(() => {})
  const maybeDrainQueueRef = useRef<() => void>(() => {})

  const bumpContent = useCallback((instant = false) => {
    setContentInstant(instant)
    setContentTick((t) => t + 1)
  }, [])

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current)
      reconnectTimerRef.current = null
    }
  }, [])

  const clearDeltaTimer = useCallback(() => {
    if (deltaTimerRef.current !== null) {
      window.clearTimeout(deltaTimerRef.current)
      deltaTimerRef.current = null
    }
  }, [])

  const clearThinkingTimer = useCallback(() => {
    if (thinkingTimerRef.current !== null) {
      window.clearTimeout(thinkingTimerRef.current)
      thinkingTimerRef.current = null
    }
  }, [])

  const storageKey = useCallback(() => `chat-active-session:${instanceRef.current}`, [])
  const rememberSession = useCallback(
    (id: string) => {
      if (id && instanceRef.current) writeStorage(storageKey(), id)
    },
    [storageKey]
  )

  const pushPromptHistory = useCallback((text: string) => {
    const trimmed = text.trim()
    if (!trimmed) return
    const next = [trimmed, ...promptHistoryRef.current.filter((item) => item !== trimmed)].slice(
      0,
      MAX_PROMPT_HISTORY
    )
    promptHistoryRef.current = next
    setPromptHistory(next)
    if (instanceRef.current) {
      writeStorage(`chat-history:${instanceRef.current}`, JSON.stringify(next))
    }
  }, [])

  const updateTurns = useCallback((updater: (prev: ChatTurn[]) => ChatTurn[]) => {
    setTurns((prev) => {
      const next = updater(prev)
      turnsRef.current = next
      return next
    })
  }, [])

  const flushDeltaBuffer = useCallback(() => {
    clearDeltaTimer()
    const chunk = deltaBufferRef.current
    deltaBufferRef.current = ''
    if (!chunk || remoteBusyRef.current) return
    lastDeltaFlushAtRef.current = Date.now()
    turnActiveRef.current = true
    setTurnActive(true)

    updateTurns((prev) => {
      const next = prev.slice()
      let turnIndex = -1
      const targetId = activeTurnIdRef.current
      if (targetId) {
        for (let i = next.length - 1; i >= 0; i -= 1) {
          if (next[i].id === targetId) {
            turnIndex = i
            break
          }
        }
      }
      let turn: ChatTurn
      if (turnIndex < 0) {
        turn = {
          id: `turn-${++itemSeqRef.current}`,
          userText: '',
          parts: [],
          live: true
        }
        next.push(turn)
        activeTurnIdRef.current = turn.id
      } else {
        turn = { ...next[turnIndex], parts: next[turnIndex].parts.slice() }
        next[turnIndex] = turn
      }

      const textKey = activeTextKeyRef.current
      let partIndex = textKey
        ? turn.parts.findIndex((p) => p.kind === 'text' && p.key === textKey)
        : -1
      let textPart: TurnTextPart
      if (partIndex < 0) {
        textPart = {
          kind: 'text',
          key: `txt-${++itemSeqRef.current}`,
          text: chunk,
          streaming: true
        }
        turn.parts.push(textPart)
        activeTextKeyRef.current = textPart.key
      } else {
        const existing = turn.parts[partIndex] as TurnTextPart
        textPart = { ...existing, text: existing.text + chunk, streaming: true }
        turn.parts[partIndex] = textPart
      }
      setStreamingKey(textPart.key)
      return next
    })
    bumpContent(false)
  }, [bumpContent, clearDeltaTimer, updateTurns])

  const enqueueDelta = useCallback(
    (text: string) => {
      if (!text || remoteBusyRef.current) return
      deltaBufferRef.current += text
      const elapsed = Date.now() - lastDeltaFlushAtRef.current
      if (deltaTimerRef.current === null && elapsed >= DELTA_FLUSH_MS) {
        flushDeltaBuffer()
        return
      }
      if (deltaTimerRef.current !== null) return
      deltaTimerRef.current = window.setTimeout(
        flushDeltaBuffer,
        Math.max(8, DELTA_FLUSH_MS - elapsed)
      )
    },
    [flushDeltaBuffer]
  )

  const flushThinkingBuffer = useCallback(() => {
    clearThinkingTimer()
    const chunk = thinkingBufferRef.current
    thinkingBufferRef.current = ''
    if (!chunk || remoteBusyRef.current) return
    lastThinkingFlushAtRef.current = Date.now()
    turnActiveRef.current = true
    setTurnActive(true)

    updateTurns((prev) => {
      const next = prev.slice()
      let turnIndex = -1
      const targetId = activeTurnIdRef.current
      if (targetId) {
        for (let i = next.length - 1; i >= 0; i -= 1) {
          if (next[i].id === targetId) {
            turnIndex = i
            break
          }
        }
      }
      let turn: ChatTurn
      if (turnIndex < 0) {
        turn = {
          id: `turn-${++itemSeqRef.current}`,
          userText: '',
          parts: [],
          live: true
        }
        next.push(turn)
        activeTurnIdRef.current = turn.id
      } else {
        turn = { ...next[turnIndex], parts: next[turnIndex].parts.slice() }
        next[turnIndex] = turn
      }

      const thinkKey = activeThinkingKeyRef.current
      const partIndex = thinkKey
        ? turn.parts.findIndex((p) => p.kind === 'reasoning' && p.key === thinkKey)
        : -1
      if (partIndex < 0) {
        const part: TurnReasoningPart = {
          kind: 'reasoning',
          key: `rsn-${++itemSeqRef.current}`,
          text: chunk,
          streaming: true
        }
        turn.parts.push(part)
        activeThinkingKeyRef.current = part.key
      } else {
        const existing = turn.parts[partIndex] as TurnReasoningPart
        turn.parts[partIndex] = { ...existing, text: existing.text + chunk, streaming: true }
      }
      return next
    })
    bumpContent(false)
  }, [bumpContent, clearThinkingTimer, updateTurns])

  const enqueueThinking = useCallback(
    (text: string) => {
      if (!text || remoteBusyRef.current) return
      thinkingBufferRef.current += text
      const elapsed = Date.now() - lastThinkingFlushAtRef.current
      if (thinkingTimerRef.current === null && elapsed >= DELTA_FLUSH_MS) {
        flushThinkingBuffer()
        return
      }
      if (thinkingTimerRef.current !== null) return
      thinkingTimerRef.current = window.setTimeout(
        flushThinkingBuffer,
        Math.max(8, DELTA_FLUSH_MS - elapsed)
      )
    },
    [flushThinkingBuffer]
  )

  const finalizeStreamingFlags = useCallback(
    (abortTools = false) => {
      updateTurns((prev) => {
        let changed = false
        const next = prev.map((turn) => {
          let turnChanged = false
          const parts = turn.parts.map((part): TurnPart => {
            if ((part.kind === 'text' || part.kind === 'reasoning') && part.streaming) {
              turnChanged = true
              return { ...part, streaming: false }
            }
            if (
              abortTools &&
              part.kind === 'tool' &&
              part.live &&
              !part.aborted &&
              (part.tool.status === 'pending' || part.tool.status === 'running')
            ) {
              turnChanged = true
              return { ...part, aborted: true }
            }
            return part
          })
          if (turnChanged) {
            changed = true
            return { ...turn, parts }
          }
          return turn
        })
        return changed ? next : prev
      })
    },
    [updateTurns]
  )

  const stopTurn = useCallback(
    (abort = true) => {
      flushThinkingBuffer()
      flushDeltaBuffer()
      finalizeStreamingFlags(abort)
      turnActiveRef.current = false
      cancellingRef.current = false
      toolTurnRef.current = false
      pendingEchoRef.current = null
      setTurnActive(false)
      setCancelling(false)
      setToolTurn(false)
      setStreamingKey(null)
      activeTextKeyRef.current = null
      activeThinkingKeyRef.current = null
      setPendingEcho(null)
    },
    [finalizeStreamingFlags, flushDeltaBuffer, flushThinkingBuffer]
  )

  const clearConversation = useCallback(() => {
    clearThinkingTimer()
    thinkingBufferRef.current = ''
    clearDeltaTimer()
    deltaBufferRef.current = ''
    turnsRef.current = []
    setTurns([])
    historyRef.current = []
    setChatError('')
    decisionsRef.current = {}
    setDecisions({})
    remoteBusyRef.current = false
    setRemoteBusy(false)
    activeTurnIdRef.current = null
    activeTextKeyRef.current = null
    activeThinkingKeyRef.current = null
    stopTurn()
    setResetTick((t) => t + 1)
  }, [clearDeltaTimer, clearThinkingTimer, stopTurn])

  const rebuildTurnsFromHistory = useCallback((items: HistoryItem[]) => {
    const built: ChatTurn[] = []
    let current: ChatTurn | null = null

    for (const item of items) {
      if (item.role === 'user') {
        current = {
          id: `hist-${++itemSeqRef.current}`,
          userText: item.text,
          parts: [],
          live: false
        }
        built.push(current)
      } else {
        if (!current) {
          current = {
            id: `hist-${++itemSeqRef.current}`,
            userText: '',
            parts: [],
            live: false
          }
          built.push(current)
        }
        if (item.thinking) {
          current.parts.push({
            kind: 'reasoning',
            key: `rsn-${++itemSeqRef.current}`,
            text: item.thinking,
            streaming: false
          })
        }
        if (item.tools && item.tools.length > 0) {
          const hasRich = item.tools.some((t) => t.input !== undefined || t.output !== undefined)
          if (hasRich) {
            for (const t of item.tools) {
              const id = `hist-tool-${++itemSeqRef.current}`
              current.parts.push({
                kind: 'tool',
                key: id,
                tool: {
                  id,
                  name: t.name,
                  status: t.status,
                  input: t.input ?? '{}',
                  output: t.output ?? ''
                },
                live: false,
                aborted: false,
                receivedAt: 0
              })
            }
          } else {
            current.parts.push({
              kind: 'history-tools',
              key: `ht-${++itemSeqRef.current}`,
              tools: item.tools
            })
          }
        }
        if (item.text) {
          current.parts.push({
            kind: 'text',
            key: `txt-${++itemSeqRef.current}`,
            text: item.text,
            streaming: false
          })
        }
        if (item.usage) {
          current.usage = item.usage
        }
      }
    }

    turnsRef.current = built
    setTurns(built)
    activeTurnIdRef.current = built.length > 0 ? built[built.length - 1].id : null
    activeTextKeyRef.current = null
    activeThinkingKeyRef.current = null
    setStreamingKey(null)
  }, [])

  const closeSocket = useCallback(() => {
    seqRef.current += 1
    clearThinkingTimer()
    thinkingBufferRef.current = ''
    clearDeltaTimer()
    deltaBufferRef.current = ''
    const old = socketRef.current
    socketRef.current = null
    socketNameRef.current = ''
    if (old) {
      try {
        old.close()
      } catch {
        // already closed
      }
    }
  }, [clearDeltaTimer, clearThinkingTimer])

  const scheduleReconnect = useCallback(() => {
    clearReconnectTimer()
    if (unmountedRef.current || !instanceRef.current || !useServerStore.getState().session) return
    if (connStateRef.current === 'unauthorized') return
    const attempt = reconnectAttemptRef.current
    const delay = document.hidden
      ? BACKOFF_HIDDEN_MS
      : BACKOFF_VISIBLE_MS[Math.min(attempt, BACKOFF_VISIBLE_MS.length - 1)]
    reconnectAttemptRef.current = attempt + 1
    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null
      if (
        !unmountedRef.current &&
        instanceRef.current &&
        useServerStore.getState().session &&
        connStateRef.current !== 'ready' &&
        connStateRef.current !== 'connecting' &&
        connStateRef.current !== 'unauthorized'
      ) {
        connectFnRef.current(false)
      }
    }, delay)
  }, [clearReconnectTimer])

  const detach = useCallback(
    (message: string, next: 'offline' | 'error' = 'offline', retry = true) => {
      closeSocket()
      stopTurn()
      remoteBusyRef.current = false
      setRemoteBusy(false)
      reloadingSessionRef.current = false
      awaitingInitialSessionsRef.current = false
      autoSelectPendingRef.current = false
      pendingDeleteIdRef.current = null
      if (resettingRef.current) {
        resettingRef.current = false
        setResetting(false)
        setResetError('连接已断开，请重连后重试。')
      }
      if (menuPendingRef.current) {
        setMenuError(message)
        menuPendingRef.current = false
        setMenuPending(false)
      }
      sessionLoadingRef.current = false
      setSessionLoading(false)
      setCatalogLoading(false)
      extensionPendingKeyRef.current = null
      setExtensionPendingKey(null)
      if (connStateRef.current === 'unauthorized') return
      connStateRef.current = next
      setConnState(next)
      setNote(message)
      if (retry) scheduleReconnect()
    },
    [closeSocket, scheduleReconnect, stopTurn]
  )

  const handleUnauthorized = useCallback(() => {
    clearReconnectTimer()
    closeSocket()
    clearConversation()
    gotReadyRef.current = false
    setDraft('')
    resettingRef.current = false
    setResetting(false)
    setResetError('')
    sessionLoadingRef.current = false
    setSessionLoading(false)
    menuPendingRef.current = false
    setMenuPending(false)
    setMenuError('')
    sessionsRef.current = []
    setSessions([])
    activeSessionRef.current = ''
    setActiveSessionId('')
    serverActiveRef.current = ''
    awaitingInitialSessionsRef.current = false
    reloadingSessionRef.current = false
    autoSelectPendingRef.current = false
    pendingDeleteIdRef.current = null
    draftsMapRef.current.clear()
    queueRef.current = []
    setQueuedMessages([])
    catalogsRef.current = {}
    setCatalogs({})
    setCatalogLoading(false)
    extensionPendingKeyRef.current = null
    setExtensionPendingKey(null)
    setExtensionNotice(null)
    connStateRef.current = 'unauthorized'
    setConnState('unauthorized')
    setNote('登录已过期，请重新登录。')
    const store = useServerStore.getState() as { clear?: () => void }
    if (typeof store.clear === 'function') store.clear()
  }, [clearConversation, clearReconnectTimer, closeSocket])

  const switchActive = useCallback((id: string, saveOld = true) => {
    if (!id || id === activeSessionRef.current) return
    if (saveOld && activeSessionRef.current) {
      draftsMapRef.current.set(activeSessionRef.current, draftRef.current)
    }
    activeSessionRef.current = id
    setActiveSessionId(id)
    setDraft(draftsMapRef.current.get(id) ?? '')
    const match = sessionsRef.current.find((s) => s.id === id)
    if (match?.provider && match.provider !== activeProviderRef.current) {
      const prefs = readProviderPrefs(instanceRef.current, match.provider)
      activeProviderRef.current = match.provider
      setActiveProvider(match.provider)
      activeModelRef.current = prefs.model
      setActiveModel(prefs.model)
      activeEffortRef.current = prefs.effort
      setActiveEffort(prefs.effort)
      activeModeRef.current = prefs.mode
      setActiveMode(prefs.mode)
      activeAgentRef.current = prefs.agent
      setActiveAgent(prefs.agent)
    }
    if (match?.model !== undefined) {
      activeModelRef.current = match.model
      setActiveModel(match.model)
    }
  }, [])

  const finishSessionLoad = useCallback(() => {
    reloadingSessionRef.current = false
    autoSelectPendingRef.current = false
    sessionLoadingRef.current = false
    setSessionLoading(false)
    menuPendingRef.current = false
    setMenuPending(false)
    setMenuError('')
    rememberSession(activeSessionRef.current)
    bumpContent(true)
  }, [bumpContent, rememberSession])

  const handleSelected = useCallback(
    (id: string) => {
      const old = activeSessionRef.current
      const deletingCurrent = pendingDeleteIdRef.current !== null && pendingDeleteIdRef.current === old
      switchActive(id, !deletingCurrent)
      if (pendingDeleteIdRef.current) {
        draftsMapRef.current.delete(pendingDeleteIdRef.current)
        pendingDeleteIdRef.current = null
      }
      clearConversation()
      gotReadyRef.current = false
      selectedGotReadyRef.current = false
      selectedGotSessionsRef.current = false
      reloadingSessionRef.current = true
      sessionLoadingRef.current = true
      setSessionLoading(true)
      menuPendingRef.current = true
      setMenuPending(true)
      setMenuError('')
      rememberSession(id)
    },
    [clearConversation, rememberSession, switchActive]
  )

  const handleSessions = useCallback(
    (active: string, items: SessionItem[]) => {
      sessionsRef.current = items
      setSessions(items)
      serverActiveRef.current = active
      if (awaitingInitialSessionsRef.current) {
        awaitingInitialSessionsRef.current = false
        const remembered = readStorage(storageKey()) || activeSessionRef.current
        if (remembered && remembered !== active && items.some((item) => item.id === remembered)) {
          autoSelectPendingRef.current = true
          sessionLoadingRef.current = true
          setSessionLoading(true)
          menuPendingRef.current = false
          setMenuPending(false)
          setMenuError('')
          try {
            if (!socketRef.current) throw new Error('no socket')
            socketRef.current.send(JSON.stringify({ type: 'select', id: remembered }))
          } catch {
            autoSelectPendingRef.current = false
            sessionLoadingRef.current = false
            setSessionLoading(false)
            switchActive(active)
            rememberSession(active)
          }
          return
        }
        switchActive(active)
        rememberSession(active)
        sessionLoadingRef.current = false
        setSessionLoading(false)
        menuPendingRef.current = false
        setMenuPending(false)
        bumpContent(true)
        return
      }
      if (reloadingSessionRef.current) {
        selectedGotSessionsRef.current = true
        if (!activeSessionRef.current) switchActive(active)
        if (selectedGotReadyRef.current) finishSessionLoad()
        return
      }
      if (pendingDeleteIdRef.current) {
        draftsMapRef.current.delete(pendingDeleteIdRef.current)
        pendingDeleteIdRef.current = null
      }
      sessionLoadingRef.current = false
      setSessionLoading(false)
      menuPendingRef.current = false
      setMenuPending(false)
      setMenuError('')
      if (!activeSessionRef.current) {
        switchActive(active)
        rememberSession(active)
      }
    },
    [bumpContent, finishSessionLoad, rememberSession, storageKey, switchActive]
  )

  const handleManagementError = useCallback(
    (message: string) => {
      setMenuError(message)
      menuPendingRef.current = false
      setMenuPending(false)
      sessionLoadingRef.current = false
      setSessionLoading(false)
      pendingDeleteIdRef.current = null
      if (turnActiveRef.current || pendingEchoRef.current !== null) {
        stopTurn()
        setChatError(message)
        bumpContent(false)
      }
      if (resettingRef.current) {
        resettingRef.current = false
        setResetting(false)
        setResetError(message)
      }
      const fallback = autoSelectPendingRef.current
      autoSelectPendingRef.current = false
      reloadingSessionRef.current = false
      if (fallback && serverActiveRef.current) {
        switchActive(serverActiveRef.current)
        rememberSession(serverActiveRef.current)
        bumpContent(true)
      }
    },
    [bumpContent, rememberSession, stopTurn, switchActive]
  )

  const handleToolEvent = useCallback(
    (tool: ToolSnapshot) => {
      if (
        !turnActiveRef.current ||
        !toolTurnRef.current ||
        cancellingRef.current ||
        remoteBusyRef.current ||
        connStateRef.current !== 'ready' ||
        !gotReadyRef.current ||
        sessionLoadingRef.current
      ) {
        return
      }
      const incomingPending = tool.status === 'pending' || tool.status === 'running'
      let accepted = false

      updateTurns((prev) => {
        const next = prev.slice()
        let foundTurn = -1
        let foundPart = -1
        for (let ti = next.length - 1; ti >= 0 && foundTurn < 0; ti -= 1) {
          const pi = next[ti].parts.findIndex(
            (part) => part.kind === 'tool' && part.live && part.tool.id === tool.id
          )
          if (pi >= 0) {
            foundTurn = ti
            foundPart = pi
          }
        }

        if (foundTurn >= 0) {
          const turn = { ...next[foundTurn], parts: next[foundTurn].parts.slice() }
          const existing = turn.parts[foundPart] as TurnToolPart
          const current = existing.tool.status
          if (current !== tool.status) {
            if (incomingPending) {
              if (isTerminalTool(current) || current === 'running' || existing.aborted) return prev
            } else if (isTerminalTool(current)) {
              return prev
            }
          } else if (existing.aborted && incomingPending) {
            return prev
          }
          turn.parts[foundPart] = { ...existing, tool, aborted: false }
          next[foundTurn] = turn
        } else {
          let turnIdx = -1
          const targetId = activeTurnIdRef.current
          if (targetId) {
            for (let i = next.length - 1; i >= 0; i -= 1) {
              if (next[i].id === targetId) {
                turnIdx = i
                break
              }
            }
          }
          let turn: ChatTurn
          if (turnIdx < 0) {
            turn = {
              id: `turn-${++itemSeqRef.current}`,
              userText: '',
              parts: [],
              live: true
            }
            next.push(turn)
            activeTurnIdRef.current = turn.id
          } else {
            turn = { ...next[turnIdx], parts: next[turnIdx].parts.slice() }
            next[turnIdx] = turn
          }
          turn.parts.push({
            kind: 'tool',
            key: `tool-${++itemSeqRef.current}`,
            tool,
            live: true,
            aborted: false,
            receivedAt: Date.now()
          })
        }
        accepted = true
        return next
      })

      if (accepted) {
        finalizeStreamingFlags(false)
        setStreamingKey(null)
        activeTextKeyRef.current = null
        activeThinkingKeyRef.current = null
        bumpContent(false)
      }
    },
    [bumpContent, finalizeStreamingFlags, updateTurns]
  )

  const sendRawPrompt = useCallback(
    (
      text: string,
      useTools: boolean,
      useAutoRead: boolean,
      provider?: ProviderId,
      model?: string,
      opts?: { effort?: string; mode?: ExecMode; agent?: string; nativeExtensions?: boolean }
    ): boolean => {
      const ws = socketRef.current
      if (!ws || connStateRef.current !== 'ready' || socketNameRef.current !== instanceRef.current) {
        return false
      }
      const trimmed = text.trim()
      const chosenProvider = provider ?? activeProviderRef.current
      const chosenModel = model !== undefined ? model : activeModelRef.current
      const chosenEffort = opts?.effort !== undefined ? opts.effort : activeEffortRef.current || undefined
      const chosenMode = opts?.mode !== undefined ? opts.mode : activeModeRef.current || undefined
      const chosenAgent = opts?.agent !== undefined ? opts.agent : activeAgentRef.current || undefined
      const chosenNativeExt =
        typeof opts?.nativeExtensions === 'boolean' ? opts.nativeExtensions : nativeExtensionsRef.current
      const payloadObj = sendPayload(
        trimmed,
        useTools,
        useTools && useAutoRead,
        chosenProvider,
        chosenModel || undefined,
        {
          ...(chosenEffort ? { effort: chosenEffort } : {}),
          ...(chosenMode ? { mode: chosenMode } : {}),
          ...(chosenAgent ? { agent: chosenAgent } : {}),
          nativeExtensions: chosenNativeExt
        }
      )
      const byteLen = encoderRef.current!.encode(trimmed).byteLength
      const payload = JSON.stringify(payloadObj)
      if (
        byteLen < 1 ||
        byteLen > CHAT_MAX_BYTES ||
        encoderRef.current!.encode(payload).byteLength >= CHAT_MAX_FRAME
      ) {
        return false
      }
      pendingEchoRef.current = trimmed
      setPendingEcho(trimmed)
      setChatError('')
      turnActiveRef.current = true
      setTurnActive(true)
      toolTurnRef.current = useTools
      setToolTurn(useTools)
      cancellingRef.current = false
      setCancelling(false)
      decisionsRef.current = {}
      setDecisions({})
      try {
        ws.send(payload)
        pushPromptHistory(trimmed)
        bumpContent(true)
        return true
      } catch {
        stopTurn()
        setChatError('消息发送失败，请检查网络后重试。')
        return false
      }
    },
    [bumpContent, pushPromptHistory, stopTurn]
  )

  const maybeDrainQueue = useCallback(() => {
    if (
      queueRef.current.length === 0 ||
      connStateRef.current !== 'ready' ||
      turnActiveRef.current ||
      remoteBusyRef.current ||
      cancellingRef.current ||
      sessionLoadingRef.current
    ) {
      return
    }
    const [next, ...rest] = queueRef.current
    queueRef.current = rest
    setQueuedMessages(rest)
    sendRawPrompt(
      next.text,
      next.mode === 'tool',
      autoReadRef.current,
      next.provider,
      next.model,
      {
        ...(next.effort ? { effort: next.effort } : {}),
        ...(next.execMode ? { mode: next.execMode } : {}),
        ...(next.agent ? { agent: next.agent } : {}),
        nativeExtensions: next.nativeExtensions ?? nativeExtensionsRef.current
      }
    )
  }, [sendRawPrompt])

  maybeDrainQueueRef.current = maybeDrainQueue

  const handleEvent = useCallback(
    (event: ServerEvent) => {
      if (event.type !== 'delta' && event.type !== 'thinking') {
        flushThinkingBuffer()
        flushDeltaBuffer()
      } else if (event.type === 'delta') {
        flushThinkingBuffer()
      } else if (event.type === 'thinking') {
        flushDeltaBuffer()
      }

      switch (event.type) {
        case 'history':
          if (!gotReadyRef.current) {
            historyRef.current.push({
              role: event.role,
              text: event.text,
              ...(event.tools ? { tools: event.tools } : {}),
              ...(event.thinking !== undefined ? { thinking: event.thinking } : {}),
              ...(event.usage ? { usage: event.usage } : {})
            })
          }
          return
        case 'ready': {
          if (!gotReadyRef.current) {
            gotReadyRef.current = true
            rebuildTurnsFromHistory(historyRef.current)
            historyRef.current = []
          }
          stopTurn()
          decisionsRef.current = {}
          setDecisions({})
          remoteBusyRef.current = event.busy
          setRemoteBusy(event.busy)
          if (event.provider) {
            const changed = event.provider !== activeProviderRef.current
            activeProviderRef.current = event.provider
            setActiveProvider(event.provider)
            if (instanceRef.current) {
              writeStorage(`chat-provider:${instanceRef.current}`, event.provider)
            }
            if (changed) {
              const prefs = readProviderPrefs(instanceRef.current, event.provider)
              activeModelRef.current = prefs.model
              setActiveModel(prefs.model)
              activeEffortRef.current = prefs.effort
              setActiveEffort(prefs.effort)
              activeModeRef.current = prefs.mode
              setActiveMode(prefs.mode)
              activeAgentRef.current = prefs.agent
              setActiveAgent(prefs.agent)
            }
          }
          if (event.model !== undefined && isModelId(event.model)) {
            activeModelRef.current = event.model
            setActiveModel(event.model)
          }
          if (event.effort !== undefined && isEffort(event.effort)) {
            activeEffortRef.current = event.effort
            setActiveEffort(event.effort)
          }
          if (event.mode !== undefined && isExecMode(event.mode)) {
            activeModeRef.current = event.mode
            setActiveMode(event.mode)
          }
          if (event.agent !== undefined && isAgentId(event.agent)) {
            activeAgentRef.current = event.agent
            setActiveAgent(event.agent)
          }
          if (typeof event.native_extensions === 'boolean') {
            nativeExtensionsRef.current = event.native_extensions
            setNativeExtensionsState(event.native_extensions)
          }
          connStateRef.current = 'ready'
          setConnState('ready')
          setNote('')
          reconnectAttemptRef.current = 0
          clearReconnectTimer()

          // Auto-request available CLI providers and active provider catalog right after ready
          try {
            socketRef.current?.send(JSON.stringify({ type: 'providers' }))
            setCatalogLoading(true)
            socketRef.current?.send(JSON.stringify(catalogPayload(activeProviderRef.current)))
          } catch {
            setCatalogLoading(false)
          }

          if (reloadingSessionRef.current) {
            selectedGotReadyRef.current = true
            if (selectedGotSessionsRef.current) finishSessionLoad()
          }
          bumpContent(true)
          return
        }
        case 'providers': {
          providersRef.current = event.items
          setProviders(event.items)
          const current = activeProviderRef.current
          const match = event.items.find((p) => p.id === current)
          if ((!match || !match.available) && event.items.some((p) => p.available)) {
            const firstAvailable = event.items.find((p) => p.available)
            if (firstAvailable) {
              const prefs = readProviderPrefs(instanceRef.current, firstAvailable.id)
              activeProviderRef.current = firstAvailable.id
              setActiveProvider(firstAvailable.id)
              activeModelRef.current = prefs.model
              setActiveModel(prefs.model)
              activeEffortRef.current = prefs.effort
              setActiveEffort(prefs.effort)
              activeModeRef.current = prefs.mode
              setActiveMode(prefs.mode)
              activeAgentRef.current = prefs.agent
              setActiveAgent(prefs.agent)
              if (instanceRef.current) {
                writeStorage(`chat-provider:${instanceRef.current}`, firstAvailable.id)
              }
              if (!catalogsRef.current[firstAvailable.id]) {
                try {
                  setCatalogLoading(true)
                  socketRef.current?.send(JSON.stringify(catalogPayload(firstAvailable.id)))
                } catch {
                  setCatalogLoading(false)
                }
              }
            }
          }
          return
        }
        case 'catalog': {
          const { type: _type, ...catalog } = event
          void _type
          const nextCatalogs = { ...catalogsRef.current, [catalog.provider]: catalog }
          catalogsRef.current = nextCatalogs
          setCatalogs(nextCatalogs)
          setCatalogLoading(false)
          return
        }
        case 'extension_result': {
          extensionPendingKeyRef.current = null
          setExtensionPendingKey(null)
          setExtensionNotice({
            ok: event.ok,
            message: event.message,
            target: event.target,
            ts: Date.now()
          })
          if (event.ok) {
            try {
              setCatalogLoading(true)
              socketRef.current?.send(JSON.stringify(catalogPayload(event.provider, true)))
            } catch {
              setCatalogLoading(false)
            }
          }
          return
        }
        case 'user':
          if (remoteBusyRef.current) return
          if (pendingEchoRef.current !== null) {
            pendingEchoRef.current = null
            setPendingEcho(null)
            setDraft('')
          }
          turnActiveRef.current = true
          setTurnActive(true)
          cancellingRef.current = false
          setCancelling(false)
          setStreamingKey(null)
          activeTextKeyRef.current = null
          activeThinkingKeyRef.current = null
          decisionsRef.current = {}
          setDecisions({})
          {
            const turn: ChatTurn = {
              id: `turn-${++itemSeqRef.current}`,
              userText: event.text,
              parts: [],
              live: true
            }
            activeTurnIdRef.current = turn.id
            updateTurns((prev) => [...prev, turn])
          }
          bumpContent(true)
          return
        case 'delta':
          enqueueDelta(event.text)
          return
        case 'thinking':
          enqueueThinking(event.text)
          return
        case 'tool':
          handleToolEvent(event.tool)
          return
        case 'done': {
          const wasCancelled = cancellingRef.current
          stopTurn()
          remoteBusyRef.current = false
          setRemoteBusy(false)
          const targetId = activeTurnIdRef.current
          if (targetId) {
            updateTurns((prev) => {
              const idx = prev.findIndex((t) => t.id === targetId)
              if (idx < 0) return prev
              const next = prev.slice()
              next[idx] = {
                ...next[idx],
                live: false,
                ...(event.usage ? { usage: event.usage } : {})
              }
              return next
            })
          }
          bumpContent(false)
          if (!wasCancelled) {
            window.setTimeout(() => maybeDrainQueueRef.current(), 60)
          }
          return
        }
        case 'error':
          stopTurn()
          if (event.reason === 'unauthorized') {
            handleUnauthorized()
            return
          }
          if (!gotReadyRef.current) {
            detach(event.message, 'error', true)
            return
          }
          if (resettingRef.current) {
            resettingRef.current = false
            setResetting(false)
            setResetError(event.message)
            return
          }
          setChatError(event.message)
          {
            const targetId = activeTurnIdRef.current
            if (targetId) {
              updateTurns((prev) => {
                const idx = prev.findIndex((t) => t.id === targetId)
                if (idx < 0) return prev
                const next = prev.slice()
                next[idx] = { ...next[idx], error: event.message, live: false }
                return next
              })
            }
          }
          bumpContent(false)
          return
        case 'reset':
          clearConversation()
          resettingRef.current = false
          setResetting(false)
          setResetError('')
          setMenuError('')
          resetSuccessCbRef.current?.()
          resetSuccessCbRef.current = null
          bumpContent(true)
          return
        case 'busy':
          stopTurn()
          remoteBusyRef.current = true
          setRemoteBusy(true)
          if (resettingRef.current) {
            resettingRef.current = false
            setResetting(false)
            setResetError('当前会话正在其他窗口中回复。')
          }
          bumpContent(false)
          return
        case 'sessions':
          handleSessions(event.active, event.items)
          return
        case 'selected':
          handleSelected(event.id)
          return
        case 'management_error':
          handleManagementError(event.message)
          return
      }
    },
    [
      bumpContent,
      clearConversation,
      clearReconnectTimer,
      detach,
      enqueueDelta,
      enqueueThinking,
      finishSessionLoad,
      flushDeltaBuffer,
      flushThinkingBuffer,
      handleManagementError,
      handleSelected,
      handleSessions,
      handleToolEvent,
      handleUnauthorized,
      rebuildTurnsFromHistory,
      stopTurn,
      updateTurns
    ]
  )

  const connect = useCallback(
    (manual = true) => {
      clearReconnectTimer()
      if (manual) reconnectAttemptRef.current = 0
      closeSocket()
      historyRef.current = []
      gotReadyRef.current = false
      setNote('')
      setChatError('')
      stopTurn()
      remoteBusyRef.current = false
      setRemoteBusy(false)
      awaitingInitialSessionsRef.current = true
      reloadingSessionRef.current = false
      autoSelectPendingRef.current = false
      pendingDeleteIdRef.current = null
      selectedGotReadyRef.current = false
      selectedGotSessionsRef.current = false
      sessionLoadingRef.current = true
      setSessionLoading(true)
      menuPendingRef.current = false
      setMenuPending(false)
      setMenuError('')
      decisionsRef.current = {}
      setDecisions({})
      resettingRef.current = false
      setResetting(false)
      setResetError('')
      connStateRef.current = 'connecting'
      setConnState('connecting')

      const name = instanceRef.current
      if (!name) {
        connStateRef.current = 'offline'
        setConnState('offline')
        sessionLoadingRef.current = false
        setSessionLoading(false)
        awaitingInitialSessionsRef.current = false
        setNote('未选择实例。')
        return
      }

      const token = useServerStore.getState().session
      if (!token) {
        connStateRef.current = 'unauthorized'
        setConnState('unauthorized')
        sessionLoadingRef.current = false
        setSessionLoading(false)
        awaitingInitialSessionsRef.current = false
        setNote('请先登录。')
        return
      }

      let ws: WebSocket
      try {
        ws = new WebSocket(wsUrl(name))
      } catch {
        connStateRef.current = 'offline'
        setConnState('offline')
        sessionLoadingRef.current = false
        setSessionLoading(false)
        awaitingInitialSessionsRef.current = false
        setNote('无法建立对话连接，正在重试…')
        scheduleReconnect()
        return
      }

      const id = ++seqRef.current
      socketRef.current = ws
      socketNameRef.current = name
      const isStale = () =>
        unmountedRef.current ||
        id !== seqRef.current ||
        socketRef.current !== ws ||
        socketNameRef.current !== instanceRef.current

      ws.onopen = () => {
        if (isStale()) return
        try {
          ws.send(JSON.stringify({ type: 'auth', session: useServerStore.getState().session }))
          ws.send(JSON.stringify({ type: 'sessions' }))
        } catch {
          detach('对话连接鉴权失败。', 'offline', true)
        }
      }
      ws.onmessage = (event: MessageEvent) => {
        if (isStale()) return
        const parsed = parseServerEvent(event.data)
        if (parsed) handleEvent(parsed)
      }
      ws.onerror = () => {
        if (!isStale() && connStateRef.current !== 'unauthorized') {
          detach('连接异常，正在重连…', 'error', true)
        }
      }
      ws.onclose = () => {
        if (isStale()) return
        detach(
          connStateRef.current === 'connecting'
            ? '无法连接到对话服务，正在重连…'
            : '连接已断开，正在重连…',
          'offline',
          true
        )
      }
    },
    [clearReconnectTimer, closeSocket, detach, handleEvent, scheduleReconnect, stopTurn]
  )

  connectFnRef.current = connect

  // Lifecycle: reconnect on instanceName or sessionToken change
  useEffect(() => {
    unmountedRef.current = false
    clearReconnectTimer()
    closeSocket()
    clearConversation()
    gotReadyRef.current = false
    setDraft('')
    setNote('')
    setResetting(false)
    setResetError('')
    setSessionLoading(true)
    setMenuPending(false)
    setMenuError('')
    setSessions([])
    setActiveSessionId('')
    serverActiveRef.current = ''
    draftsMapRef.current.clear()
    setQueuedMessages([])
    reconnectAttemptRef.current = 0
    const savedProvider = readSavedProvider(instanceName)
    const prefs = readProviderPrefs(instanceName, savedProvider)
    setToolsEnabledState(readToolsEnabled(instanceName))
    setAutoReadEnabledState(readAutoRead(instanceName))
    setActiveProvider(savedProvider)
    setActiveModel(prefs.model)
    setActiveEffort(prefs.effort)
    setActiveMode(prefs.mode)
    setActiveAgent(prefs.agent)
    setNativeExtensionsState(readNativeExtensions(instanceName))
    catalogsRef.current = {}
    setCatalogs({})
    setCatalogLoading(false)
    extensionPendingKeyRef.current = null
    setExtensionPendingKey(null)
    setExtensionNotice(null)
    setPromptHistory(readPromptHistory(instanceName))

    if (instanceName && sessionToken) {
      connect(true)
    }

    const onOnline = () => {
      if (connStateRef.current === 'offline' || connStateRef.current === 'error') {
        connect(true)
      }
    }
    const onVisibility = () => {
      if (!document.hidden && (connStateRef.current === 'offline' || connStateRef.current === 'error')) {
        connect(true)
      }
    }

    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      unmountedRef.current = true
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisibility)
      clearReconnectTimer()
      clearDeltaTimer()
      clearThinkingTimer()
      closeSocket()
    }
  }, [clearConversation, clearDeltaTimer, clearReconnectTimer, clearThinkingTimer, closeSocket, connect, instanceName, sessionToken])

  const setToolsEnabled = useCallback((enabled: boolean) => {
    toolsEnabledRef.current = enabled
    setToolsEnabledState(enabled)
    if (instanceRef.current) {
      writeStorage(`chat-mode:${instanceRef.current}`, enabled ? 'tool' : '')
    }
  }, [])

  const setAutoReadEnabled = useCallback((enabled: boolean) => {
    autoReadRef.current = enabled
    setAutoReadEnabledState(enabled)
    if (instanceRef.current) {
      writeStorage(`chat-auto-read:${instanceRef.current}`, enabled ? '1' : '')
    }
  }, [])

  const refreshCatalog = useCallback((provider?: ProviderId, refresh = false) => {
    const ws = socketRef.current
    if (!ws || connStateRef.current !== 'ready') return
    const target = provider ?? activeProviderRef.current
    setCatalogLoading(true)
    try {
      ws.send(JSON.stringify(catalogPayload(target, refresh)))
    } catch {
      setCatalogLoading(false)
    }
  }, [])

  const selectProvider = useCallback(
    (id: ProviderId) => {
      if (!isProviderId(id)) return
      const prefs = readProviderPrefs(instanceRef.current, id)
      activeProviderRef.current = id
      setActiveProvider(id)
      activeModelRef.current = prefs.model
      setActiveModel(prefs.model)
      activeEffortRef.current = prefs.effort
      setActiveEffort(prefs.effort)
      activeModeRef.current = prefs.mode
      setActiveMode(prefs.mode)
      activeAgentRef.current = prefs.agent
      setActiveAgent(prefs.agent)
      if (instanceRef.current) {
        writeStorage(`chat-provider:${instanceRef.current}`, id)
      }
      if (!catalogsRef.current[id]) {
        refreshCatalog(id, false)
      }
    },
    [refreshCatalog]
  )

  const setProvider = selectProvider

  const setModel = useCallback((model: string) => {
    const trimmed = model.trim()
    if (trimmed && !isModelId(trimmed)) return
    activeModelRef.current = trimmed
    setActiveModel(trimmed)
    if (instanceRef.current) {
      writeStorage(`chat-model:${instanceRef.current}:${activeProviderRef.current}`, trimmed)
    }
  }, [])

  const selectEffort = useCallback((effort: string) => {
    const trimmed = effort.trim()
    if (trimmed && !isEffort(trimmed)) return
    activeEffortRef.current = trimmed
    setActiveEffort(trimmed)
    if (instanceRef.current) {
      writeStorage(`chat-effort:${instanceRef.current}:${activeProviderRef.current}`, trimmed)
    }
  }, [])

  const selectMode = useCallback(
    (mode: ExecMode | '') => {
      if (mode && !isExecMode(mode)) return
      activeModeRef.current = mode
      setActiveMode(mode)
      if (instanceRef.current) {
        writeStorage(`chat-exec-mode:${instanceRef.current}:${activeProviderRef.current}`, mode)
      }
      if (mode === 'plan' || mode === 'read-only') {
        setToolsEnabled(true)
        setAutoReadEnabled(true)
      } else if (
        mode === 'build' ||
        mode === 'accept-edits' ||
        mode === 'auto' ||
        mode === 'workspace-write' ||
        mode === 'full-access'
      ) {
        setToolsEnabled(true)
      }
    },
    [setAutoReadEnabled, setToolsEnabled]
  )

  const selectAgent = useCallback((agent: string) => {
    const trimmed = agent.trim()
    if (trimmed && !isAgentId(trimmed)) return
    activeAgentRef.current = trimmed
    setActiveAgent(trimmed)
    if (instanceRef.current) {
      writeStorage(`chat-agent:${instanceRef.current}:${activeProviderRef.current}`, trimmed)
    }
  }, [])

  const setNativeExtensions = useCallback((enabled: boolean) => {
    nativeExtensionsRef.current = enabled
    setNativeExtensionsState(enabled)
    if (instanceRef.current) {
      writeLocalStorage(`chat-native-ext:${instanceRef.current}`, enabled ? '1' : '0')
    }
  }, [])

  const runExtensionAction = useCallback(
    (provider: ProviderId, kind: ExtensionKind, action: ExtensionActionName, target: string) => {
      const cleanTarget = target.trim()
      if (!isProviderId(provider) || !isExtensionTarget(cleanTarget)) {
        setExtensionNotice({
          ok: false,
          message: '扩展名称包含无效字符或为空',
          target: cleanTarget,
          ts: Date.now()
        })
        return
      }
      const ws = socketRef.current
      if (!ws || connStateRef.current !== 'ready') {
        setExtensionNotice({
          ok: false,
          message: '对话服务尚未连接，无法执行扩展操作',
          target: cleanTarget,
          ts: Date.now()
        })
        return
      }
      const key = `${provider}:${kind}:${action}:${cleanTarget}`
      extensionPendingKeyRef.current = key
      setExtensionPendingKey(key)
      setExtensionNotice(null)
      try {
        ws.send(JSON.stringify(extensionActionPayload(provider, kind, action, cleanTarget)))
      } catch {
        extensionPendingKeyRef.current = null
        setExtensionPendingKey(null)
        setExtensionNotice({
          ok: false,
          message: '发送扩展操作请求失败',
          target: cleanTarget,
          ts: Date.now()
        })
      }
    },
    []
  )

  const clearExtensionNotice = useCallback(() => {
    setExtensionNotice(null)
  }, [])

  const refreshProviders = useCallback(() => {
    const ws = socketRef.current
    if (!ws || connStateRef.current !== 'ready') return
    try {
      ws.send(JSON.stringify({ type: 'providers' }))
    } catch {
      // ignore
    }
  }, [])

  const sendMessage = useCallback(
    (
      text: string,
      opts?: { tools?: boolean; autoRead?: boolean; provider?: ProviderId; model?: string }
    ): boolean => {
      const trimmed = text.trim()
      if (!trimmed) return false
      if (
        connStateRef.current !== 'ready' ||
        sessionLoadingRef.current ||
        resettingRef.current ||
        turnActiveRef.current ||
        remoteBusyRef.current ||
        cancellingRef.current ||
        pendingEchoRef.current !== null
      ) {
        return false
      }
      const chosenProvider = opts?.provider ?? activeProviderRef.current
      const info = providersRef.current.find((p) => p.id === chosenProvider)
      const capTools = info ? info.capabilities.tools : true
      const useTools = capTools && (opts?.tools ?? toolsEnabledRef.current)
      const useAutoRead = useTools && (opts?.autoRead ?? autoReadRef.current)
      return sendRawPrompt(trimmed, useTools, useAutoRead, chosenProvider, opts?.model)
    },
    [sendRawPrompt]
  )

  const queueMessage = useCallback((text: string): boolean => {
    const trimmed = text.trim()
    if (!trimmed || queueRef.current.length >= MAX_QUEUE_ITEMS) return false
    const byteLen = encoderRef.current!.encode(trimmed).byteLength
    if (byteLen > CHAT_MAX_BYTES) return false
    const next: QueuedPrompt[] = [
      ...queueRef.current,
      {
        id: `q-${++itemSeqRef.current}`,
        text: trimmed,
        mode: toolsEnabledRef.current ? 'tool' : 'chat',
        provider: activeProviderRef.current,
        ...(activeModelRef.current ? { model: activeModelRef.current } : {}),
        ...(activeEffortRef.current ? { effort: activeEffortRef.current } : {}),
        ...(activeModeRef.current ? { execMode: activeModeRef.current } : {}),
        ...(activeAgentRef.current ? { agent: activeAgentRef.current } : {}),
        nativeExtensions: nativeExtensionsRef.current,
        createdAt: Date.now()
      }
    ]
    queueRef.current = next
    setQueuedMessages(next)
    return true
  }, [])

  const removeQueued = useCallback((id: string) => {
    const next = queueRef.current.filter((item) => item.id !== id)
    queueRef.current = next
    setQueuedMessages(next)
  }, [])

  const moveQueued = useCallback((id: string, dir: -1 | 1) => {
    const list = queueRef.current
    const index = list.findIndex((item) => item.id === id)
    if (index < 0) return
    const target = index + dir
    if (target < 0 || target >= list.length) return
    const copy = list.slice()
    const [moved] = copy.splice(index, 1)
    copy.splice(target, 0, moved)
    queueRef.current = copy
    setQueuedMessages(copy)
  }, [])

  const editQueued = useCallback(
    (id: string, nextText?: string) => {
      const list = queueRef.current
      const item = list.find((entry) => entry.id === id)
      if (!item) return
      if (nextText !== undefined) {
        const trimmed = nextText.trim()
        if (!trimmed) {
          removeQueued(id)
          return
        }
        const next = list.map((entry) => (entry.id === id ? { ...entry, text: trimmed } : entry))
        queueRef.current = next
        setQueuedMessages(next)
        return
      }
      const next = list.filter((entry) => entry.id !== id)
      queueRef.current = next
      setQueuedMessages(next)
      setDraft((prev) => (prev.trim() ? `${prev.trim()}\n${item.text}` : item.text))
      setToolsEnabled(item.mode === 'tool')
    },
    [removeQueued, setToolsEnabled]
  )

  const sendQueuedNow = useCallback(
    (id: string): boolean => {
      const item = queueRef.current.find((entry) => entry.id === id)
      if (!item) return false
      if (turnActiveRef.current || remoteBusyRef.current) return false
      const next = queueRef.current.filter((entry) => entry.id !== id)
      queueRef.current = next
      setQueuedMessages(next)
      return sendRawPrompt(
        item.text,
        item.mode === 'tool',
        autoReadRef.current,
        item.provider,
        item.model,
        {
          ...(item.effort ? { effort: item.effort } : {}),
          ...(item.execMode ? { mode: item.execMode } : {}),
          ...(item.agent ? { agent: item.agent } : {}),
          nativeExtensions: item.nativeExtensions ?? nativeExtensionsRef.current
        }
      )
    },
    [sendRawPrompt]
  )

  const cancelTurn = useCallback(() => {
    if (!turnActiveRef.current || cancellingRef.current) return
    const ws = socketRef.current
    if (!ws || connStateRef.current !== 'ready' || socketNameRef.current !== instanceRef.current) {
      return
    }
    cancellingRef.current = true
    setCancelling(true)
    try {
      ws.send(JSON.stringify({ type: 'cancel' }))
    } catch {
      cancellingRef.current = false
      setCancelling(false)
      setChatError('发送停止请求失败。')
    }
  }, [])

  const isToolPartDisabled = useCallback(
    (part: TurnToolPart): boolean => {
      if (!part.live || part.aborted || decisions[part.tool.id]) return true
      if (part.tool.status !== 'pending') return true
      if (
        !turnActive ||
        !toolTurn ||
        cancelling ||
        remoteBusy ||
        sessionLoading ||
        resetting
      ) {
        return true
      }
      return connState !== 'ready'
    },
    [cancelling, connState, decisions, remoteBusy, resetting, sessionLoading, toolTurn, turnActive]
  )

  const decideTool = useCallback(
    (id: string, allow: boolean) => {
      const decision = parseToolDecision({ id, allow })
      if (!decision) return
      let target: TurnToolPart | undefined
      for (let i = turnsRef.current.length - 1; i >= 0 && !target; i -= 1) {
        for (const part of turnsRef.current[i].parts) {
          if (part.kind === 'tool' && part.live && part.tool.id === decision.id) {
            target = part
            break
          }
        }
      }
      if (!target || decisionsRef.current[decision.id]) return
      if (
        !target.live ||
        target.aborted ||
        target.tool.status !== 'pending' ||
        !turnActiveRef.current ||
        !toolTurnRef.current ||
        cancellingRef.current ||
        remoteBusyRef.current ||
        sessionLoadingRef.current ||
        resettingRef.current ||
        connStateRef.current !== 'ready'
      ) {
        return
      }
      const ws = socketRef.current
      if (!ws || socketNameRef.current !== instanceRef.current) return
      const nextDecisions = { ...decisionsRef.current, [decision.id]: true }
      decisionsRef.current = nextDecisions
      setDecisions(nextDecisions)
      try {
        ws.send(JSON.stringify(decisionPayload(decision.id, decision.allow)))
      } catch {
        setChatError('发送工具审批结果失败。')
      }
    },
    []
  )

  const sendMenuFrame = useCallback(
    (frame: Record<string, unknown>, lockSession = false, deleteId: string | null = null): boolean => {
      if (
        connStateRef.current !== 'ready' ||
        sessionLoadingRef.current ||
        menuPendingRef.current ||
        turnActiveRef.current ||
        cancellingRef.current ||
        resettingRef.current
      ) {
        setMenuError('当前暂时无法修改会话。')
        return false
      }
      const ws = socketRef.current
      if (!ws || socketNameRef.current !== instanceRef.current) {
        setMenuError('尚未连接到对话服务。')
        return false
      }
      setMenuError('')
      menuPendingRef.current = true
      setMenuPending(true)
      if (lockSession) {
        sessionLoadingRef.current = true
        setSessionLoading(true)
      }
      if (deleteId) pendingDeleteIdRef.current = deleteId
      try {
        ws.send(JSON.stringify(frame))
        return true
      } catch {
        menuPendingRef.current = false
        setMenuPending(false)
        if (lockSession) {
          sessionLoadingRef.current = false
          setSessionLoading(false)
        }
        pendingDeleteIdRef.current = null
        setMenuError('发送会话操作请求失败。')
        return false
      }
    },
    []
  )

  const selectSession = useCallback(
    (id: string): boolean => {
      if (!sessionsRef.current.some((item) => item.id === id)) {
        setMenuError('未找到该会话。')
        return false
      }
      if (id === activeSessionRef.current) return true
      return sendMenuFrame({ type: 'select', id }, true)
    },
    [sendMenuFrame]
  )

  const createSession = useCallback(
    (title: string, provider?: ProviderId, model?: string): boolean => {
      const cleanTitle = title.trim()
      if (!cleanTitle || Array.from(cleanTitle).length > 60) {
        setMenuError('会话标题需为 1–60 个字符。')
        return false
      }
      const frame: Record<string, unknown> = { type: 'create', title: cleanTitle }
      const chosenProvider = provider ?? activeProviderRef.current
      if (chosenProvider && isProviderId(chosenProvider)) frame.provider = chosenProvider
      const fallbackModel =
        chosenProvider === activeProviderRef.current
          ? activeModelRef.current
          : readProviderPrefs(instanceRef.current, chosenProvider).model
      const chosenModel = (model ?? fallbackModel).trim()
      if (chosenModel && isModelId(chosenModel)) frame.model = chosenModel
      return sendMenuFrame(frame, true)
    },
    [sendMenuFrame]
  )

  const renameSession = useCallback(
    (id: string, title: string): boolean => {
      if (!sessionsRef.current.some((item) => item.id === id)) {
        setMenuError('未找到该会话。')
        return false
      }
      const cleanTitle = title.trim()
      if (!cleanTitle || Array.from(cleanTitle).length > 60) {
        setMenuError('会话标题需为 1–60 个字符。')
        return false
      }
      return sendMenuFrame({ type: 'rename', id, title: cleanTitle }, false)
    },
    [sendMenuFrame]
  )

  const deleteSession = useCallback(
    (id: string): boolean => {
      if (id === 'main') {
        setMenuError('不能删除主会话。')
        return false
      }
      if (!sessionsRef.current.some((item) => item.id === id)) {
        setMenuError('未找到该会话。')
        return false
      }
      return sendMenuFrame({ type: 'delete', id }, true, id)
    },
    [sendMenuFrame]
  )

  const resetSession = useCallback((): boolean => {
    if (
      connStateRef.current !== 'ready' ||
      sessionLoadingRef.current ||
      menuPendingRef.current ||
      turnActiveRef.current ||
      cancellingRef.current ||
      resettingRef.current ||
      pendingEchoRef.current !== null
    ) {
      return false
    }
    const ws = socketRef.current
    if (!ws || socketNameRef.current !== instanceRef.current) return false
    resettingRef.current = true
    setResetting(true)
    setResetError('')
    try {
      ws.send(JSON.stringify({ type: 'reset' }))
      return true
    } catch {
      resettingRef.current = false
      setResetting(false)
      setResetError('发送清空请求失败。')
      return false
    }
  }, [])

  const clearError = useCallback(() => {
    setChatError('')
    setMenuError('')
    setResetError('')
  }, [])

  const connected = connState === 'ready'
  const connecting = connState === 'connecting'
  const busy = turnActive || remoteBusy
  const streaming = streamingKey !== null || turnActive

  const statusText = useMemo(() => {
    if (connState !== 'ready') return STATE_LABELS[connState]
    if (sessionLoading) return '正在加载会话…'
    if (remoteBusy) return '其他窗口正在回复'
    if (!turnActive) {
      const label =
        providers.find((p) => p.id === activeProvider)?.label || PROVIDER_LABELS[activeProvider]
      return `${label} · 就绪`
    }
    if (cancelling) return '正在停止…'
    return pendingEcho !== null ? '发送中…' : '回复中…'
  }, [activeProvider, cancelling, connState, pendingEcho, providers, remoteBusy, sessionLoading, turnActive])

  const error = useMemo(
    () => chatError || menuError || resetError || (connState !== 'ready' && connState !== 'connecting' ? note : '') || null,
    [chatError, connState, menuError, note, resetError]
  )

  const activeSessionTitle = useMemo(() => {
    const found = sessions.find((item) => item.id === activeSessionId)
    return found?.title || (activeSessionId === 'main' ? '主会话' : activeSessionId || '对话')
  }, [activeSessionId, sessions])

  const pendingApprovals = useMemo<TurnToolPart[]>(() => {
    const list: TurnToolPart[] = []
    for (const turn of turns) {
      for (const part of turn.parts) {
        if (
          part.kind === 'tool' &&
          part.live &&
          !part.aborted &&
          part.tool.status === 'pending' &&
          !decisions[part.tool.id]
        ) {
          list.push(part)
        }
      }
    }
    return list
  }, [decisions, turns])

  const disabledToolIds = useMemo<Record<string, boolean>>(() => {
    const map: Record<string, boolean> = {}
    for (const turn of turns) {
      for (const part of turn.parts) {
        if (part.kind === 'tool' && isToolPartDisabled(part)) {
          map[part.tool.id] = true
        }
      }
    }
    return map
  }, [isToolPartDisabled, turns])

  const totalUsage = useMemo(() => sumUsage(turns), [turns])

  const canType = connState === 'ready' && !sessionLoading && !resetting && pendingEcho === null
  const canChooseMode = canType && !turnActive && !remoteBusy && !cancelling
  const canReset =
    connState === 'ready' &&
    !sessionLoading &&
    !menuPending &&
    !turnActive &&
    !cancelling &&
    !resetting &&
    pendingEcho === null
  const menuDisabled =
    connState !== 'ready' ||
    sessionLoading ||
    menuPending ||
    turnActive ||
    cancelling ||
    resetting

  return {
    // Contract API
    connected,
    connecting,
    statusText,
    error,
    busy,
    streaming,
    providers,
    catalogs,
    catalogLoading,
    activeProvider,
    activeModel,
    activeEffort,
    activeMode,
    activeAgent,
    nativeExtensions,
    extensionPendingKey,
    extensionNotice,
    sessions,
    activeSessionId,
    turns,
    pendingApprovals,
    queuedMessages,
    totalUsage,
    sendMessage,
    cancelTurn,
    decideTool,
    selectSession,
    createSession,
    renameSession,
    deleteSession,
    resetSession,
    setProvider,
    selectProvider,
    setModel,
    selectEffort,
    selectMode,
    selectAgent,
    setNativeExtensions,
    refreshProviders,
    refreshCatalog,
    runExtensionAction,
    clearExtensionNotice,
    toolsEnabled,
    setToolsEnabled,
    autoReadEnabled,
    setAutoReadEnabled,
    queueMessage,
    removeQueued,
    editQueued,
    clearError,

    // Extended UI state/actions
    connState,
    note,
    chatError,
    menuError,
    resetError,
    sessionLoading,
    menuPending,
    resetting,
    turnActive,
    remoteBusy,
    cancelling,
    pendingEcho,
    streamingKey,
    disabledToolIds,
    promptHistory,
    draft,
    setDraft,
    moveQueued,
    sendQueuedNow,
    reconnect: () => connect(true),
    contentTick,
    contentInstant,
    resetTick,
    canType,
    canChooseMode,
    canReset,
    menuDisabled,
    activeSessionTitle
  }
}

export type ChatStreamController = ReturnType<typeof useChatStream>
export type { TurnPart }
