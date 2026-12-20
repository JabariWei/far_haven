import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { useServer } from '../store'
import {
  decisionPayload,
  parseMenuCommand,
  parseServerEvent,
  parseToolDecision,
  sendPayload,
  type HistoryTool,
  type MenuCommand,
  type Role,
  type ServerEvent,
  type SessionItem,
  type ToolSnapshot,
  type UsageStats
} from '../chat-protocol'
import type { ChatTurn, TurnPart, TurnReasoningPart, TurnTextPart, TurnToolPart } from './activity-groups'

export type ConnState = 'connecting' | 'ready' | 'offline' | 'error' | 'unauthorized'
export type ChatMode = 'chat' | 'tool'

export interface QueuedPrompt {
  id: string
  text: string
  mode: ChatMode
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
  connecting: '连接中',
  ready: '已连接',
  offline: '已断开',
  error: '连接异常',
  unauthorized: '登录已失效'
}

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

function readMode(instance: string): ChatMode {
  if (!instance) return 'chat'
  return readStorage(`chat-mode:${instance}`) === 'tool' ? 'tool' : 'chat'
}

function readAutoRead(instance: string): boolean {
  if (!instance) return false
  return readStorage(`chat-auto-read:${instance}`) === '1'
}

function readPromptHistory(instance: string): string[] {
  if (!instance) return []
  try {
    const raw = readStorage(`chat-history:${instance}`)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, MAX_PROMPT_HISTORY)
  } catch {
    return []
  }
}

export function useChatStream(instanceName: Ref<string>) {
  const server = useServer()
  const encoder = new TextEncoder()

  const state = ref<ConnState>('connecting')
  const note = ref('')
  const chatError = ref('')
  const turns = ref<ChatTurn[]>([])
  const streamingKey = ref<string | null>(null)
  const pendingEcho = ref<string | null>(null)
  const turnActive = ref(false)
  const remoteBusy = ref(false)
  const cancelling = ref(false)
  const toolTurn = ref(false)
  const mode = ref<ChatMode>(readMode(instanceName.value))
  const autoRead = ref<boolean>(readAutoRead(instanceName.value))
  const draft = ref('')
  const decisions = ref<Record<string, boolean>>({})
  const sessions = ref<SessionItem[]>([])
  const activeSession = ref('')
  const sessionLoading = ref(true)
  const menuPending = ref(false)
  const menuError = ref('')
  const resetting = ref(false)
  const resetError = ref('')
  const queue = ref<QueuedPrompt[]>([])
  const promptHistory = ref<string[]>(readPromptHistory(instanceName.value))
  const reconnectAttempt = ref(0)
  const contentTick = ref(0)
  const contentInstant = ref(false)
  const resetTick = ref(0)

  let socket: WebSocket | null = null
  let socketName = ''
  let seq = 0
  let itemSeq = 0
  let unmounted = false
  let gotReady = false
  let history: HistoryItem[] = []
  let activeTurnId: string | null = null
  let activeTextKey: string | null = null
  let activeThinkingKey: string | null = null
  let drafts = new Map<string, string>()
  let serverActive = ''
  let awaitingInitialSessions = false
  let reloadingSession = false
  let selectedGotReady = false
  let selectedGotSessions = false
  let autoSelectPending = false
  let pendingDeleteId: string | null = null
  let deltaBuffer = ''
  let deltaTimer: number | null = null
  let lastDeltaFlushAt = 0
  let thinkingBuffer = ''
  let thinkingTimer: number | null = null
  let lastThinkingFlushAt = 0
  let reconnectTimer: number | null = null
  let resetSuccessCallback: (() => void) | null = null

  const bumpContent = (instant = false) => {
    contentInstant.value = instant
    contentTick.value += 1
  }

  const clearReconnectTimer = () => {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }

  const clearDeltaTimer = () => {
    if (deltaTimer !== null) {
      window.clearTimeout(deltaTimer)
      deltaTimer = null
    }
  }

  const clearThinkingTimer = () => {
    if (thinkingTimer !== null) {
      window.clearTimeout(thinkingTimer)
      thinkingTimer = null
    }
  }

  const ensureActiveTurn = (): ChatTurn => {
    let turn = findTurn(activeTurnId)
    if (!turn) {
      turn = {
        id: `turn-${++itemSeq}`,
        userText: '',
        parts: [],
        live: true
      }
      turns.value.push(turn)
      activeTurnId = turn.id
    }
    return turn
  }

  const findTurn = (id: string | null): ChatTurn | undefined => {
    if (!id) return undefined
    for (let i = turns.value.length - 1; i >= 0; i -= 1) {
      if (turns.value[i].id === id) return turns.value[i]
    }
    return undefined
  }

  const flushDeltaBuffer = () => {
    clearDeltaTimer()
    const chunk = deltaBuffer
    deltaBuffer = ''
    if (!chunk || remoteBusy.value) return
    lastDeltaFlushAt = Date.now()
    turnActive.value = true

    let turn = findTurn(activeTurnId)
    if (!turn) {
      turn = {
        id: `turn-${++itemSeq}`,
        userText: '',
        parts: [],
        live: true
      }
      turns.value.push(turn)
      activeTurnId = turn.id
    }

    let textPart = activeTextKey
      ? turn.parts.find((p): p is TurnTextPart => p.kind === 'text' && p.key === activeTextKey)
      : undefined
    if (!textPart) {
      textPart = {
        kind: 'text',
        key: `txt-${++itemSeq}`,
        text: '',
        streaming: true
      }
      turn.parts.push(textPart)
      activeTextKey = textPart.key
    }
    textPart.text += chunk
    textPart.streaming = true
    streamingKey.value = textPart.key
    bumpContent(false)
  }

  const enqueueDelta = (text: string) => {
    if (!text || remoteBusy.value) return
    deltaBuffer += text
    const elapsed = Date.now() - lastDeltaFlushAt
    if (deltaTimer === null && elapsed >= DELTA_FLUSH_MS) {
      flushDeltaBuffer()
      return
    }
    if (deltaTimer !== null) return
    deltaTimer = window.setTimeout(flushDeltaBuffer, Math.max(8, DELTA_FLUSH_MS - elapsed))
  }

  const flushThinkingBuffer = () => {
    clearThinkingTimer()
    const chunk = thinkingBuffer
    thinkingBuffer = ''
    if (!chunk || remoteBusy.value) return
    lastThinkingFlushAt = Date.now()
    turnActive.value = true
    const turn = ensureActiveTurn()
    let reasoningPart = activeThinkingKey
      ? turn.parts.find((p): p is TurnReasoningPart => p.kind === 'reasoning' && p.key === activeThinkingKey)
      : undefined
    if (!reasoningPart) {
      reasoningPart = {
        kind: 'reasoning',
        key: `rsn-${++itemSeq}`,
        text: '',
        streaming: true
      }
      turn.parts.push(reasoningPart)
      activeThinkingKey = reasoningPart.key
    }
    reasoningPart.text += chunk
    reasoningPart.streaming = true
    bumpContent(false)
  }

  const enqueueThinking = (text: string) => {
    if (!text || remoteBusy.value) return
    thinkingBuffer += text
    const elapsed = Date.now() - lastThinkingFlushAt
    if (thinkingTimer === null && elapsed >= DELTA_FLUSH_MS) {
      flushThinkingBuffer()
      return
    }
    if (thinkingTimer !== null) return
    thinkingTimer = window.setTimeout(flushThinkingBuffer, Math.max(8, DELTA_FLUSH_MS - elapsed))
  }

  const finalizeStreamingFlags = () => {
    for (const turn of turns.value) {
      for (const part of turn.parts) {
        if ((part.kind === 'text' || part.kind === 'reasoning') && part.streaming) {
          part.streaming = false
        }
      }
    }
  }

  const abortLiveTools = () => {
    for (const turn of turns.value) {
      for (const part of turn.parts) {
        if (
          part.kind === 'tool' &&
          part.live &&
          !part.aborted &&
          (part.tool.status === 'pending' || part.tool.status === 'running')
        ) {
          part.aborted = true
        }
      }
    }
  }

  const stopTurn = (abort = true) => {
    flushThinkingBuffer()
    flushDeltaBuffer()
    finalizeStreamingFlags()
    turnActive.value = false
    cancelling.value = false
    toolTurn.value = false
    streamingKey.value = null
    activeTextKey = null
    activeThinkingKey = null
    pendingEcho.value = null
    if (abort) abortLiveTools()
  }

  const clearConversation = () => {
    clearThinkingTimer()
    thinkingBuffer = ''
    clearDeltaTimer()
    deltaBuffer = ''
    turns.value = []
    history = []
    chatError.value = ''
    decisions.value = {}
    remoteBusy.value = false
    activeTurnId = null
    activeTextKey = null
    activeThinkingKey = null
    stopTurn()
    resetTick.value += 1
  }

  const rebuildTurnsFromHistory = (items: HistoryItem[]) => {
    const built: ChatTurn[] = []
    let current: ChatTurn | null = null

    for (const item of items) {
      if (item.role === 'user') {
        current = {
          id: `hist-${++itemSeq}`,
          userText: item.text,
          parts: [],
          live: false
        }
        built.push(current)
      } else {
        if (!current) {
          current = {
            id: `hist-${++itemSeq}`,
            userText: '',
            parts: [],
            live: false
          }
          built.push(current)
        }
        if (item.thinking) {
          current.parts.push({
            kind: 'reasoning',
            key: `rsn-${++itemSeq}`,
            text: item.thinking,
            streaming: false
          })
        }
        if (item.tools && item.tools.length > 0) {
          const hasRich = item.tools.some((t) => t.input !== undefined || t.output !== undefined)
          if (hasRich) {
            for (const t of item.tools) {
              const id = `hist-tool-${++itemSeq}`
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
              key: `ht-${++itemSeq}`,
              tools: item.tools
            })
          }
        }
        if (item.text) {
          current.parts.push({
            kind: 'text',
            key: `txt-${++itemSeq}`,
            text: item.text,
            streaming: false
          })
        }
        if (item.usage) {
          current.usage = item.usage
        }
      }
    }
    turns.value = built
    activeTurnId = built.length > 0 ? built[built.length - 1].id : null
    activeTextKey = null
    activeThinkingKey = null
    streamingKey.value = null
  }

  const closeSocket = () => {
    seq += 1
    clearThinkingTimer()
    thinkingBuffer = ''
    clearDeltaTimer()
    deltaBuffer = ''
    const old = socket
    socket = null
    socketName = ''
    if (old) {
      try {
        old.close()
      } catch {
        // already closed
      }
    }
  }

  const isStale = (id: number, ws: WebSocket) =>
    unmounted || id !== seq || socket !== ws || socketName !== instanceName.value

  const scheduleReconnect = () => {
    clearReconnectTimer()
    if (unmounted || !instanceName.value || !server.session) return
    if (state.value === 'unauthorized') return
    const attempt = reconnectAttempt.value
    const delay = document.hidden
      ? BACKOFF_HIDDEN_MS
      : BACKOFF_VISIBLE_MS[Math.min(attempt, BACKOFF_VISIBLE_MS.length - 1)]
    reconnectAttempt.value = attempt + 1
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null
      if (!unmounted && instanceName.value && server.session && state.value !== 'ready' && state.value !== 'connecting' && state.value !== 'unauthorized') {
        connect(false)
      }
    }, delay)
  }

  const detach = (message: string, next: 'offline' | 'error' = 'offline', retry = true) => {
    closeSocket()
    stopTurn()
    remoteBusy.value = false
    reloadingSession = false
    awaitingInitialSessions = false
    autoSelectPending = false
    pendingDeleteId = null
    if (resetting.value) {
      resetting.value = false
      resetError.value = '连接已断开，请重连后重试。'
    }
    if (menuPending.value) {
      menuError.value = message
      menuPending.value = false
    }
    sessionLoading.value = false
    if (state.value === 'unauthorized') return
    state.value = next
    note.value = message
    if (retry) scheduleReconnect()
  }

  const storageKey = () => `chat-active-session:${instanceName.value}`
  const rememberedSession = () => readStorage(storageKey())
  const rememberSession = (id: string) => {
    if (id && instanceName.value) writeStorage(storageKey(), id)
  }

  const switchActive = (id: string, saveOld = true) => {
    if (!id || id === activeSession.value) return
    if (saveOld && activeSession.value) {
      drafts.set(activeSession.value, draft.value)
    }
    activeSession.value = id
    draft.value = drafts.get(id) ?? ''
  }

  const finishSessionLoad = () => {
    reloadingSession = false
    autoSelectPending = false
    sessionLoading.value = false
    menuPending.value = false
    menuError.value = ''
    rememberSession(activeSession.value)
    bumpContent(true)
  }

  const handleSelected = (id: string) => {
    const old = activeSession.value
    const deletingCurrent = pendingDeleteId !== null && pendingDeleteId === old
    switchActive(id, !deletingCurrent)
    if (pendingDeleteId) {
      drafts.delete(pendingDeleteId)
      pendingDeleteId = null
    }
    clearConversation()
    gotReady = false
    selectedGotReady = false
    selectedGotSessions = false
    reloadingSession = true
    sessionLoading.value = true
    menuPending.value = true
    menuError.value = ''
    rememberSession(id)
  }

  const handleSessions = (active: string, items: SessionItem[]) => {
    sessions.value = items
    serverActive = active
    if (awaitingInitialSessions) {
      awaitingInitialSessions = false
      const remembered = rememberedSession() || activeSession.value
      if (remembered && remembered !== active && items.some((item) => item.id === remembered)) {
        autoSelectPending = true
        sessionLoading.value = true
        menuPending.value = false
        menuError.value = ''
        try {
          if (!socket) throw new Error('no socket')
          socket.send(JSON.stringify({ type: 'select', id: remembered }))
        } catch {
          autoSelectPending = false
          sessionLoading.value = false
          switchActive(active)
          rememberSession(active)
        }
        return
      }
      switchActive(active)
      rememberSession(active)
      sessionLoading.value = false
      menuPending.value = false
      bumpContent(true)
      return
    }
    if (reloadingSession) {
      selectedGotSessions = true
      if (!activeSession.value) switchActive(active)
      if (selectedGotReady) finishSessionLoad()
      return
    }
    if (pendingDeleteId) {
      drafts.delete(pendingDeleteId)
      pendingDeleteId = null
    }
    sessionLoading.value = false
    menuPending.value = false
    menuError.value = ''
    if (!activeSession.value) {
      switchActive(active)
      rememberSession(active)
    }
  }

  const handleManagementError = (message: string) => {
    menuError.value = message
    menuPending.value = false
    sessionLoading.value = false
    pendingDeleteId = null
    if (turnActive.value || pendingEcho.value !== null) {
      stopTurn()
      chatError.value = message
      bumpContent(false)
    }
    if (resetting.value) {
      resetting.value = false
      resetError.value = message
    }
    const fallback = autoSelectPending
    autoSelectPending = false
    reloadingSession = false
    if (fallback && serverActive) {
      switchActive(serverActive)
      rememberSession(serverActive)
      bumpContent(true)
    }
  }

  const handleToolEvent = (tool: ToolSnapshot) => {
    if (
      !turnActive.value ||
      !toolTurn.value ||
      cancelling.value ||
      remoteBusy.value ||
      state.value !== 'ready' ||
      !gotReady ||
      sessionLoading.value
    ) {
      return
    }
    const incomingPending = tool.status === 'pending' || tool.status === 'running'
    let found: TurnToolPart | undefined
    for (let ti = turns.value.length - 1; ti >= 0 && !found; ti -= 1) {
      const turn = turns.value[ti]
      for (const part of turn.parts) {
        if (part.kind === 'tool' && part.live && part.tool.id === tool.id) {
          found = part
          break
        }
      }
    }

    if (found) {
      const current = found.tool.status
      if (current !== tool.status) {
        if (incomingPending) {
          if (isTerminalTool(current) || current === 'running' || found.aborted) return
        } else if (isTerminalTool(current)) {
          return
        }
      } else if (found.aborted && incomingPending) {
        return
      }
      found.tool = tool
      found.aborted = false
    } else {
      let turn = findTurn(activeTurnId)
      if (!turn) {
        turn = {
          id: `turn-${++itemSeq}`,
          userText: '',
          parts: [],
          live: true
        }
        turns.value.push(turn)
        activeTurnId = turn.id
      }
      turn.parts.push({
        kind: 'tool',
        key: `tool-${++itemSeq}`,
        tool,
        live: true,
        aborted: false,
        receivedAt: Date.now()
      })
    }

    // End current streaming text/thinking segment so post-tool text opens a new part below the tool.
    finalizeStreamingFlags()
    streamingKey.value = null
    activeTextKey = null
    activeThinkingKey = null
    bumpContent(false)
  }

  const sendRawPrompt = (text: string, useTools: boolean): boolean => {
    const ws = socket
    if (!ws || state.value !== 'ready' || socketName !== instanceName.value) return false
    const trimmed = text.trim()
    const payloadObj = sendPayload(trimmed, useTools, useTools && autoRead.value)
    const byteLen = encoder.encode(trimmed).byteLength
    const payload = JSON.stringify(payloadObj)
    if (byteLen < 1 || byteLen > CHAT_MAX_BYTES || encoder.encode(payload).byteLength >= CHAT_MAX_FRAME) {
      return false
    }
    pendingEcho.value = trimmed
    chatError.value = ''
    turnActive.value = true
    toolTurn.value = useTools
    cancelling.value = false
    decisions.value = {}
    try {
      ws.send(payload)
      pushPromptHistory(trimmed)
      bumpContent(true)
      return true
    } catch {
      stopTurn()
      chatError.value = '消息发送失败，请检查连接后重试。'
      return false
    }
  }

  const maybeDrainQueue = () => {
    if (
      queue.value.length === 0 ||
      state.value !== 'ready' ||
      turnActive.value ||
      remoteBusy.value ||
      cancelling.value ||
      sessionLoading.value
    ) {
      return
    }
    const [next, ...rest] = queue.value
    queue.value = rest
    sendRawPrompt(next.text, next.mode === 'tool')
  }

  const handleEvent = (event: ServerEvent) => {
    // Strict barrier rule: flush any buffered deltas/thinking before non-streaming events.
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
        if (!gotReady) {
          history.push({
            role: event.role,
            text: event.text,
            ...(event.tools ? { tools: event.tools } : {}),
            ...(event.thinking !== undefined ? { thinking: event.thinking } : {}),
            ...(event.usage ? { usage: event.usage } : {})
          })
        }
        return
      case 'ready': {
        if (!gotReady) {
          gotReady = true
          rebuildTurnsFromHistory(history)
          history = []
        }
        stopTurn()
        decisions.value = {}
        remoteBusy.value = event.busy
        state.value = 'ready'
        note.value = ''
        reconnectAttempt.value = 0
        clearReconnectTimer()
        if (reloadingSession) {
          selectedGotReady = true
          if (selectedGotSessions) finishSessionLoad()
        }
        bumpContent(true)
        return
      }
      case 'user':
        if (remoteBusy.value) return
        if (pendingEcho.value !== null) {
          pendingEcho.value = null
          draft.value = ''
        }
        turnActive.value = true
        cancelling.value = false
        streamingKey.value = null
        activeTextKey = null
        decisions.value = {}
        {
          const turn: ChatTurn = {
            id: `turn-${++itemSeq}`,
            userText: event.text,
            parts: [],
            live: true
          }
          turns.value.push(turn)
          activeTurnId = turn.id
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
        const wasCancelled = cancelling.value
        stopTurn()
        remoteBusy.value = false
        const activeTurn = findTurn(activeTurnId)
        if (activeTurn) {
          activeTurn.live = false
          if (event.usage) activeTurn.usage = event.usage
        }
        bumpContent(false)
        if (!wasCancelled) {
          window.setTimeout(maybeDrainQueue, 60)
        }
        return
      }
      case 'error':
        stopTurn()
        if (event.reason === 'unauthorized') {
          handleUnauthorized()
          return
        }
        if (!gotReady) {
          detach(event.message, 'error', true)
          return
        }
        if (resetting.value) {
          resetting.value = false
          resetError.value = event.message
          return
        }
        chatError.value = event.message
        {
          const activeTurn = findTurn(activeTurnId)
          if (activeTurn) {
            activeTurn.error = event.message
            activeTurn.live = false
          }
        }
        bumpContent(false)
        return
      case 'reset':
        clearConversation()
        resetting.value = false
        resetError.value = ''
        menuError.value = ''
        resetSuccessCallback?.()
        resetSuccessCallback = null
        bumpContent(true)
        return
      case 'busy':
        stopTurn()
        remoteBusy.value = true
        if (resetting.value) {
          resetting.value = false
          resetError.value = '当前会话正在其他窗口使用，请稍后重试。'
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
  }

  const handleUnauthorized = () => {
    clearReconnectTimer()
    closeSocket()
    clearConversation()
    gotReady = false
    draft.value = ''
    resetting.value = false
    resetError.value = ''
    sessionLoading.value = false
    menuPending.value = false
    menuError.value = ''
    sessions.value = []
    activeSession.value = ''
    serverActive = ''
    awaitingInitialSessions = false
    reloadingSession = false
    autoSelectPending = false
    pendingDeleteId = null
    drafts.clear()
    queue.value = []
    state.value = 'unauthorized'
    note.value = '登录已失效，请重新登录。'
    server.clear()
  }

  const connect = (manual = true) => {
    clearReconnectTimer()
    if (manual) reconnectAttempt.value = 0
    closeSocket()
    history = []
    gotReady = false
    note.value = ''
    chatError.value = ''
    stopTurn()
    remoteBusy.value = false
    awaitingInitialSessions = true
    reloadingSession = false
    autoSelectPending = false
    pendingDeleteId = null
    selectedGotReady = false
    selectedGotSessions = false
    sessionLoading.value = true
    menuPending.value = false
    menuError.value = ''
    decisions.value = {}
    resetting.value = false
    resetError.value = ''
    state.value = 'connecting'

    const name = instanceName.value
    if (!name) {
      state.value = 'offline'
      sessionLoading.value = false
      awaitingInitialSessions = false
      note.value = '未选择实例，无法连接对话服务。'
      return
    }
    let ws: WebSocket
    try {
      ws = new WebSocket(wsUrl(name))
    } catch {
      state.value = 'offline'
      sessionLoading.value = false
      awaitingInitialSessions = false
      note.value = '无法创建对话连接，请稍后重试。'
      scheduleReconnect()
      return
    }
    const id = ++seq
    socket = ws
    socketName = name
    ws.onopen = () => {
      if (isStale(id, ws)) return
      try {
        ws.send(JSON.stringify({ type: 'auth', session: server.session }))
        ws.send(JSON.stringify({ type: 'sessions' }))
      } catch {
        detach('登录验证发送失败，请重连。', 'offline', true)
      }
    }
    ws.onmessage = (event: MessageEvent) => {
      if (isStale(id, ws)) return
      const parsed = parseServerEvent(event.data)
      if (parsed) handleEvent(parsed)
    }
    ws.onerror = () => {
      if (!isStale(id, ws) && state.value !== 'unauthorized') {
        detach('连接出错，正在尝试重连…', 'error', true)
      }
    }
    ws.onclose = () => {
      if (isStale(id, ws)) return
      detach(
        state.value === 'connecting'
          ? '无法连接对话服务，正在自动重连…'
          : '连接已断开，正在自动重连…',
        'offline',
        true
      )
    }
  }

  const resetForInstance = () => {
    clearReconnectTimer()
    closeSocket()
    clearConversation()
    gotReady = false
    draft.value = ''
    note.value = ''
    resetting.value = false
    resetError.value = ''
    sessionLoading.value = true
    menuPending.value = false
    menuError.value = ''
    sessions.value = []
    activeSession.value = ''
    serverActive = ''
    awaitingInitialSessions = false
    reloadingSession = false
    autoSelectPending = false
    pendingDeleteId = null
    selectedGotReady = false
    selectedGotSessions = false
    drafts.clear()
    queue.value = []
    reconnectAttempt.value = 0
    mode.value = readMode(instanceName.value)
    autoRead.value = readAutoRead(instanceName.value)
    promptHistory.value = readPromptHistory(instanceName.value)
  }

  const pushPromptHistory = (text: string) => {
    const trimmed = text.trim()
    if (!trimmed) return
    const next = [trimmed, ...promptHistory.value.filter((item) => item !== trimmed)].slice(
      0,
      MAX_PROMPT_HISTORY
    )
    promptHistory.value = next
    if (instanceName.value) {
      writeStorage(`chat-history:${instanceName.value}`, JSON.stringify(next))
    }
  }

  const setMode = (next: ChatMode) => {
    mode.value = next
    if (instanceName.value) {
      writeStorage(`chat-mode:${instanceName.value}`, next === 'tool' ? 'tool' : '')
    }
  }

  const setAutoRead = (next: boolean) => {
    autoRead.value = next
    if (instanceName.value) {
      writeStorage(`chat-auto-read:${instanceName.value}`, next ? '1' : '')
    }
  }

  const submit = (overrideText?: string): boolean => {
    const text = (overrideText ?? draft.value).trim()
    if (!text) return false
    if (!canType.value || turnActive.value || remoteBusy.value || cancelling.value) return false
    return sendRawPrompt(text, mode.value === 'tool')
  }

  const enqueuePrompt = (overrideText?: string): boolean => {
    const text = (overrideText ?? draft.value).trim()
    if (!text || queue.value.length >= MAX_QUEUE_ITEMS) return false
    const byteLen = encoder.encode(text).byteLength
    if (byteLen > CHAT_MAX_BYTES) return false
    queue.value = [
      ...queue.value,
      {
        id: `q-${++itemSeq}`,
        text,
        mode: mode.value,
        createdAt: Date.now()
      }
    ]
    if (overrideText === undefined) draft.value = ''
    return true
  }

  const removeQueued = (id: string) => {
    queue.value = queue.value.filter((item) => item.id !== id)
  }

  const moveQueued = (id: string, dir: -1 | 1) => {
    const index = queue.value.findIndex((item) => item.id === id)
    if (index < 0) return
    const target = index + dir
    if (target < 0 || target >= queue.value.length) return
    const copy = [...queue.value]
    const [moved] = copy.splice(index, 1)
    copy.splice(target, 0, moved)
    queue.value = copy
  }

  const editQueued = (id: string) => {
    const item = queue.value.find((entry) => entry.id === id)
    if (!item) return
    queue.value = queue.value.filter((entry) => entry.id !== id)
    draft.value = draft.value.trim() ? `${draft.value.trim()}\n${item.text}` : item.text
    setMode(item.mode)
  }

  const cancel = () => {
    if (!turnActive.value || cancelling.value) return
    const ws = socket
    if (!ws || state.value !== 'ready' || socketName !== instanceName.value) return
    cancelling.value = true
    try {
      ws.send(JSON.stringify({ type: 'cancel' }))
    } catch {
      cancelling.value = false
      chatError.value = '停止请求发送失败，请检查连接后重试。'
    }
  }

  const isToolDisabled = (part: TurnToolPart): boolean => {
    if (!part.live || part.aborted || decisions.value[part.tool.id]) return true
    if (part.tool.status !== 'pending') return true
    if (
      !turnActive.value ||
      !toolTurn.value ||
      cancelling.value ||
      remoteBusy.value ||
      sessionLoading.value ||
      resetting.value
    ) {
      return true
    }
    return state.value !== 'ready'
  }

  const decideTool = (raw: unknown) => {
    const decision = parseToolDecision(raw)
    if (!decision) return
    let target: TurnToolPart | undefined
    for (let i = turns.value.length - 1; i >= 0 && !target; i -= 1) {
      for (const part of turns.value[i].parts) {
        if (part.kind === 'tool' && part.live && part.tool.id === decision.id) {
          target = part
          break
        }
      }
    }
    if (!target || isToolDisabled(target) || decisions.value[decision.id]) return
    const ws = socket
    if (!ws || state.value !== 'ready' || socketName !== instanceName.value) return
    decisions.value = { ...decisions.value, [decision.id]: true }
    try {
      ws.send(JSON.stringify(decisionPayload(decision.id, decision.allow)))
    } catch {
      target.aborted = true
      chatError.value = '审批结果发送失败，请检查连接后重试。'
    }
  }

  const sendMenuCommand = (raw: unknown): boolean => {
    const command: MenuCommand | null = parseMenuCommand(raw)
    if (!command) {
      menuError.value = '无效的会话管理命令。'
      return false
    }
    if (command.type === 'reset') {
      return requestReset()
    }
    if (menuDisabled.value) {
      menuError.value = '当前暂时无法管理会话，请稍后再试。'
      return false
    }
    menuError.value = ''
    const ws = socket
    if (!ws || state.value !== 'ready' || socketName !== instanceName.value) {
      menuError.value = '当前未连接对话服务，请先重连。'
      return false
    }
    const exists = (id: string) => sessions.value.some((item) => item.id === id)
    let frame: Record<string, unknown>
    let lockSession = false
    switch (command.type) {
      case 'sessions':
        frame = { type: 'sessions' }
        break
      case 'create':
        frame = { type: 'create', title: command.title }
        lockSession = true
        break
      case 'select':
        if (!exists(command.id)) {
          menuError.value = '未找到要切换的会话。'
          return false
        }
        frame = { type: 'select', id: command.id }
        lockSession = true
        break
      case 'rename':
        if (!exists(command.id)) {
          menuError.value = '未找到要重命名的会话。'
          return false
        }
        frame = { type: 'rename', id: command.id, title: command.title }
        break
      case 'delete':
        if (!exists(command.id)) {
          menuError.value = '未找到要删除的会话。'
          return false
        }
        if (command.id === 'main') {
          menuError.value = '主会话不可删除。'
          return false
        }
        frame = { type: 'delete', id: command.id }
        lockSession = true
        pendingDeleteId = command.id
        break
    }
    menuPending.value = true
    if (lockSession) sessionLoading.value = true
    try {
      ws.send(JSON.stringify(frame))
      return true
    } catch {
      menuPending.value = false
      if (lockSession) sessionLoading.value = false
      pendingDeleteId = null
      menuError.value = '发送会话管理请求失败，请检查连接后重试。'
      return false
    }
  }

  const requestReset = (onSuccess?: () => void): boolean => {
    if (!canReset.value || resetting.value) return false
    const ws = socket
    if (!ws || state.value !== 'ready' || socketName !== instanceName.value) return false
    resetting.value = true
    resetError.value = ''
    resetSuccessCallback = onSuccess ?? null
    try {
      ws.send(JSON.stringify({ type: 'reset' }))
      return true
    } catch {
      resetting.value = false
      resetSuccessCallback = null
      resetError.value = '清空请求发送失败，请稍后重试。'
      return false
    }
  }

  const activeSessionTitle = computed(() => {
    const found = sessions.value.find((item) => item.id === activeSession.value)
    return found?.title || (activeSession.value === 'main' ? '主会话' : activeSession.value || '对话')
  })

  const statusLabel = computed(() => {
    if (state.value !== 'ready') return STATE_LABELS[state.value]
    if (sessionLoading.value) return '加载会话中'
    if (remoteBusy.value) return '其他窗口占用中'
    if (!turnActive.value) return '已连接'
    if (cancelling.value) return '停止中'
    return pendingEcho.value !== null ? '发送中' : '回复中'
  })

  const busy = computed(() => turnActive.value || remoteBusy.value)
  const canType = computed(
    () => state.value === 'ready' && !sessionLoading.value && !resetting.value && pendingEcho.value === null
  )
  const canChooseMode = computed(
    () => canType.value && !turnActive.value && !remoteBusy.value && !cancelling.value
  )
  const canReset = computed(
    () =>
      state.value === 'ready' &&
      !sessionLoading.value &&
      !menuPending.value &&
      !turnActive.value &&
      !cancelling.value &&
      !resetting.value &&
      pendingEcho.value === null
  )
  const menuDisabled = computed(
    () =>
      state.value !== 'ready' ||
      sessionLoading.value ||
      menuPending.value ||
      turnActive.value ||
      cancelling.value ||
      resetting.value
  )

  const pendingTools = computed<TurnToolPart[]>(() => {
    const list: TurnToolPart[] = []
    for (const turn of turns.value) {
      for (const part of turn.parts) {
        if (
          part.kind === 'tool' &&
          part.live &&
          !part.aborted &&
          part.tool.status === 'pending' &&
          !decisions.value[part.tool.id]
        ) {
          list.push(part)
        }
      }
    }
    return list
  })

  const disabledToolIds = computed<Record<string, boolean>>(() => {
    const map: Record<string, boolean> = {}
    for (const turn of turns.value) {
      for (const part of turn.parts) {
        if (part.kind === 'tool' && isToolDisabled(part)) {
          map[part.tool.id] = true
        }
      }
    }
    return map
  })

  const hasAnyMessages = computed(() => turns.value.length > 0)

  const onOnline = () => {
    if (state.value === 'offline' || state.value === 'error') {
      connect(true)
    }
  }

  const onVisibility = () => {
    if (!document.hidden && (state.value === 'offline' || state.value === 'error')) {
      connect(true)
    }
  }

  watch(instanceName, () => {
    resetForInstance()
    connect(true)
  })

  onMounted(() => {
    unmounted = false
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisibility)
    connect(true)
  })

  onBeforeUnmount(() => {
    unmounted = true
    window.removeEventListener('online', onOnline)
    document.removeEventListener('visibilitychange', onVisibility)
    clearReconnectTimer()
    clearDeltaTimer()
    closeSocket()
  })

  return {
    state,
    note,
    chatError,
    turns,
    streamingKey,
    pendingEcho,
    turnActive,
    remoteBusy,
    cancelling,
    toolTurn,
    mode,
    autoRead,
    draft,
    decisions,
    sessions,
    activeSession,
    activeSessionTitle,
    sessionLoading,
    menuPending,
    menuError,
    resetting,
    resetError,
    queue,
    promptHistory,
    statusLabel,
    busy,
    canType,
    canChooseMode,
    canReset,
    menuDisabled,
    pendingTools,
    disabledToolIds,
    hasAnyMessages,
    contentTick,
    contentInstant,
    resetTick,
    connect,
    setMode,
    setAutoRead,
    submit,
    enqueuePrompt,
    removeQueued,
    moveQueued,
    editQueued,
    cancel,
    decideTool,
    sendMenuCommand,
    requestReset,
    clearChatError: () => {
      chatError.value = ''
    },
    clearMenuError: () => {
      menuError.value = ''
    },
    clearResetError: () => {
      resetError.value = ''
    },
    reusePrompt: (text: string) => {
      draft.value = text
    }
  }
}

export type ChatStreamController = ReturnType<typeof useChatStream>
export type { TurnPart }
