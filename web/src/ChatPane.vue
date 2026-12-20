<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useServer } from './store'
import { EXAMPLE_MARKDOWN } from './content/example'
import ConversationMenu from './ConversationMenu.vue'
import ToolEvent from './ToolEvent.vue'
import {
  decisionPayload, parseMenuCommand, parseServerEvent, parseToolDecision, sendPayload,
  type HistoryTool, type MenuCommand, type Role, type ServerEvent, type SessionItem, type ToolSnapshot
} from './chat-protocol'

defineOptions({ name: 'ChatPane' })

const MessageContent = defineAsyncComponent(() => import('./content/MessageContent.vue'))

type ConnState = 'connecting' | 'ready' | 'offline' | 'error' | 'unauthorized'
type ChatMode = 'chat' | 'tool'

interface MessageEntry {
  kind: 'message'
  key: string
  role: Role
  text: string
  historyTools?: HistoryTool[]
}
interface ToolEntry {
  kind: 'tool'
  key: string
  tool: ToolSnapshot
  live: boolean
  aborted: boolean
}
type TimelineEntry = MessageEntry | ToolEntry
interface HistoryItem {
  role: Role
  text: string
  tools?: HistoryTool[]
}

const MAX_BYTES = 16384
const MAX_FRAME = 64 * 1024
const COUNT_AT = 12288
const BOTTOM_GAP = 48
const STATE_LABELS: Record<ConnState, string> = {
  connecting: '连接中', ready: '已连接', offline: '已断开', error: '连接异常', unauthorized: '登录已失效'
}
const HISTORY_TOOL_LABELS: Record<HistoryTool['status'], string> = {
  success: '成功', failed: '失败', denied: '已拒绝'
}

const props = defineProps<{ name: string }>()
const server = useServer()
const encoder = new TextEncoder()

const scroller = ref<HTMLElement | null>(null)
const contentRef = ref<HTMLElement | null>(null)
const inputRef = ref<{ focus?: () => void; resizeTextarea?: () => void } | null>(null)
const showExample = ref(false)
const state = ref<ConnState>('connecting')
const note = ref(''), chatError = ref('')
const messages = ref<TimelineEntry[]>([])
const streamingKey = ref<string | null>(null), pendingEcho = ref<string | null>(null)
const turnActive = ref(false), remoteBusy = ref(false), cancelling = ref(false), toolTurn = ref(false)
const draft = ref(''), touch = ref(false), maxRows = ref(6), mode = ref<ChatMode>('chat')
const stick = ref(true), fresh = ref(false)
const confirmOpen = ref(false), resetting = ref(false), resetError = ref('')
const copy = ref<{ key: string; ok: boolean } | null>(null)
const decisions = ref<Record<string, boolean>>({})
const sessions = ref<SessionItem[]>([])
const activeSession = ref('')
const sessionLoading = ref(true)
const menuPending = ref(false), menuError = ref('')

let socket: WebSocket | null = null
let socketName = '', seq = 0, msgSeq = 0, copyTimer = 0
let composing = false, unmounted = false, gotReady = false
let history: HistoryItem[] = []
let resizeObserver: ResizeObserver | null = null
let expectedTop: number | null = null
let drafts = new Map<string, string>()
let activeAssistantKey: string | null = null
let awaitingInitialSessions = false, reloadingSession = false
let selectedGotReady = false, selectedGotSessions = false
let autoSelectPending = false, serverActive = ''
let pendingDeleteId: string | null = null
let lastPendingJumpId: string | null = null

const outgoing = computed(() => draft.value.trim())
const bytes = computed(() => encoder.encode(outgoing.value).byteLength)
const frameBytes = computed(() => encoder.encode(JSON.stringify(sendPayload(outgoing.value, mode.value === 'tool'))).byteLength)
const draftError = computed(() => {
  if (!outgoing.value) return ''
  if (bytes.value > MAX_BYTES) return `消息超过 16384 字节（当前 ${bytes.value} 字节），请缩短后发送。`
  if (frameBytes.value >= MAX_FRAME) return '消息编码后超过 64 KiB，请精简后发送。'
  return ''
})
const showCount = computed(() => bytes.value >= COUNT_AT)
const busy = computed(() => turnActive.value || remoteBusy.value)
const statusLabel = computed(() => {
  if (state.value !== 'ready') return STATE_LABELS[state.value]
  if (sessionLoading.value) return '加载会话中'
  if (remoteBusy.value) return '其他窗口占用中'
  if (!turnActive.value) return '已连接'
  if (cancelling.value) return '停止中'
  return pendingEcho.value !== null ? '发送中' : '回复中'
})
const showReconnect = computed(() => state.value === 'offline' || state.value === 'error' ||
  (state.value === 'ready' && (remoteBusy.value || (!turnActive.value && !cancelling.value && !sessionLoading.value && !menuPending.value && !resetting.value))))
const banner = computed(() => (state.value === 'ready' || state.value === 'connecting' ? '' : note.value || '连接暂不可用，请手动重连。'))
const bannerType = computed<'error' | 'warning'>(() => (state.value === 'error' || state.value === 'unauthorized' ? 'error' : 'warning'))
const canType = computed(() => state.value === 'ready' && !sessionLoading.value && !resetting.value && pendingEcho.value === null)
const canSend = computed(() => canType.value && !turnActive.value && !remoteBusy.value && !cancelling.value && outgoing.value.length > 0 &&
  bytes.value >= 1 && bytes.value <= MAX_BYTES && frameBytes.value < MAX_FRAME && !draftError.value)
const canChooseMode = computed(() => canType.value && !turnActive.value && !remoteBusy.value && !cancelling.value)
const canReset = computed(() => state.value === 'ready' && !sessionLoading.value && !menuPending.value && !turnActive.value && !cancelling.value && !resetting.value && pendingEcho.value === null)
const menuDisabled = computed(() => state.value !== 'ready' || sessionLoading.value || menuPending.value || turnActive.value || cancelling.value || resetting.value || confirmOpen.value)
const placeholder = computed(() => {
  if (state.value === 'connecting') return '正在连接…'
  if (state.value === 'offline') return '连接已断开，请先重连'
  if (state.value === 'unauthorized') return '登录已失效，请重新登录'
  if (state.value === 'error') return '连接异常，请重连后再试'
  if (resetting.value) return '正在重置…'
  if (sessionLoading.value) return '正在加载会话…'
  return '输入消息…'
})
const hint = computed(() => {
  if (!canType.value || touch.value) return ''
  if (remoteBusy.value) return '其他窗口正在回复，可先输入下一条'
  return turnActive.value ? '回复中，可先输入下一条' : 'Enter 发送 · Shift+Enter 换行'
})
const copyLive = computed(() => (copy.value ? (copy.value.ok ? '已复制到剪贴板' : '复制失败，请手动选取文本') : ''))
const pendingApprovalIds = computed(() => {
  const ids: string[] = []
  for (const item of messages.value) {
    if (item.kind === 'tool' && item.live && !item.aborted && item.tool.status === 'pending' && !decisions.value[item.tool.id]) ids.push(item.tool.id)
  }
  return ids
})
const awaitingModel = computed(() => turnActive.value && streamingKey.value === null &&
  !messages.value.some((item) => item.kind === 'tool' && item.live && !item.aborted && (item.tool.status === 'pending' || item.tool.status === 'running')))
const thinkingText = computed(() => {
  if (sessionLoading.value) return '正在加载会话…'
  if (remoteBusy.value) return '其他窗口正在回复，可切换会话或重连刷新。'
  if (cancelling.value) return '正在停止…'
  return pendingEcho.value !== null ? '正在发送…' : '正在回复…'
})
const jumpLabel = computed(() => (fresh.value ? '有新内容 · 回到底部' : '↓ 回到底部'))

function following() { return stick.value && !showExample.value }
function setScroll(top: number) {
  const el = scroller.value
  if (!el) return
  el.scrollTop = top
  expectedTop = el.scrollTop
}
function toBottom() { const el = scroller.value; if (el) setScroll(el.scrollHeight) }
function findToolEl(id: string) {
  const root = scroller.value
  return root ? Array.from(root.querySelectorAll<HTMLElement>('[data-tool-id]')).find((el) => el.dataset.toolId === id) ?? null : null
}
function cardFullyVisible(el: HTMLElement, root: HTMLElement) {
  const sr = root.getBoundingClientRect()
  const er = el.getBoundingClientRect()
  return er.height <= root.clientHeight - 32 && er.top >= sr.top + 16 && er.bottom <= sr.bottom - 16
}
function nextPendingTarget(ids: string[]) {
  const start = lastPendingJumpId ? (ids.indexOf(lastPendingJumpId) + 1) % ids.length : 0
  for (let step = 0; step < ids.length; step += 1) {
    const id = ids[(start + step) % ids.length]
    const el = findToolEl(id)
    if (el && !cardFullyVisible(el, scroller.value!)) return id
  }
  return ids[start]
}
function scrollToCard(id: string) {
  const root = scroller.value
  const el = findToolEl(id)
  if (!root || !el) { nextTick(toBottom); return }
  const sr = root.getBoundingClientRect()
  const er = el.getBoundingClientRect()
  const max = Math.max(0, root.scrollHeight - root.clientHeight)
  let top = root.scrollTop
  if (er.height > root.clientHeight - 32) {
    top += er.bottom - sr.bottom - 16
  } else if (er.top < sr.top + 16) {
    top -= sr.top + 16 - er.top
  } else if (er.bottom > sr.bottom - 16) {
    top += er.bottom - sr.bottom + 16
  }
  setScroll(Math.max(0, Math.min(max, top)))
}
function queueScroll() { if (!following()) return; nextTick(() => { if (following()) toBottom() }) }
function newContent() {
  if (!stick.value) fresh.value = true
  else { fresh.value = false; queueScroll() }
}
function onScroll() {
  const el = scroller.value
  if (!el) return
  if (expectedTop !== null && Math.abs(el.scrollTop - expectedTop) <= 1) {
    expectedTop = null
    return
  }
  expectedTop = null
  stick.value = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_GAP
  if (stick.value) fresh.value = false
}
function jump() {
  const ids = pendingApprovalIds.value
  if (ids.length) {
    const target = nextPendingTarget(ids)
    lastPendingJumpId = target
    stick.value = false
    fresh.value = false
    scrollToCard(target)
    return
  }
  stick.value = true; fresh.value = false; nextTick(toBottom)
}
function openExample() {
  if (messages.value.length || busy.value || sessionLoading.value) return
  showExample.value = true
  stick.value = true
  fresh.value = false
  nextTick(() => setScroll(0))
}
function closeExample() {
  showExample.value = false
  stick.value = true
  fresh.value = false
  nextTick(() => setScroll(0))
}
function syncCompact() {
  const height = window.visualViewport?.height ?? window.innerHeight
  const next = window.innerWidth <= 640 || height <= 560 ? 3 : 6
  if (next === maxRows.value) return
  maxRows.value = next
  nextTick(() => inputRef.value?.resizeTextarea?.())
}
function detectTouch() {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' &&
      (window.matchMedia('(pointer: coarse)').matches || window.matchMedia('(hover: none)').matches)
  } catch { return false }
}
function onFocus() { touch.value = detectTouch() }
function setMode(next: ChatMode) { if (canChooseMode.value) mode.value = next }

function copyLabel(m: MessageEntry) { return copy.value?.key !== m.key ? '复制' : copy.value.ok ? '已复制' : '复制失败，请手动选取' }
function copyAria(m: MessageEntry) {
  const base = m.role === 'user' ? '复制你的消息' : '复制 Claude 的消息（Markdown 原文）'
  return copy.value?.key !== m.key ? base : `${base}，${copy.value.ok ? '已复制' : '复制失败'}`
}
function clearCopy() { copy.value = null; if (copyTimer) window.clearTimeout(copyTimer); copyTimer = 0 }
async function copyMessage(m: MessageEntry) {
  let ok = false
  try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(m.text); ok = true } } catch { ok = false }
  copy.value = { key: m.key, ok }
  if (copyTimer) window.clearTimeout(copyTimer)
  copyTimer = window.setTimeout(() => { copy.value = null; copyTimer = 0 }, 2400)
}
function historyToolLabel(status: HistoryTool['status']) { return HISTORY_TOOL_LABELS[status] }

function abortTools() {
  for (const item of messages.value) {
    if (item.kind === 'tool' && item.live && !item.aborted && (item.tool.status === 'pending' || item.tool.status === 'running')) item.aborted = true
  }
}
function stopTurn(abort = true) {
  turnActive.value = false
  cancelling.value = false
  toolTurn.value = false
  streamingKey.value = null
  activeAssistantKey = null
  pendingEcho.value = null
  if (abort) abortTools()
}
function clearConversation() {
  messages.value = []
  history = []
  showExample.value = false
  chatError.value = ''
  fresh.value = false
  stick.value = true
  expectedTop = null
  mode.value = 'chat'
  decisions.value = {}
  remoteBusy.value = false
  lastPendingJumpId = null
  clearCopy()
  stopTurn()
}
function closeSocket() {
  seq += 1
  const old = socket
  socket = null; socketName = ''
  if (old) { try { old.close() } catch { /* already closed */ } }
}
function stale(id: number, ws: WebSocket) { return unmounted || id !== seq || socket !== ws || socketName !== props.name }
function detach(message: string, next: 'offline' | 'error' = 'offline') {
  closeSocket(); stopTurn(); remoteBusy.value = false
  reloadingSession = false; awaitingInitialSessions = false; autoSelectPending = false; pendingDeleteId = null
  if (resetting.value) { resetting.value = false; resetError.value = '连接已断开，请先关闭并重连。' }
  if (menuPending.value) { menuError.value = message; menuPending.value = false }
  sessionLoading.value = false
  if (state.value === 'unauthorized' || state.value === 'error') return
  state.value = next; note.value = message
}
function wsUrl(name: string) {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${window.location.host}/api/instances/${encodeURIComponent(name)}/chat`
}

function connect() {
  closeSocket(); history = []; gotReady = false; note.value = ''; chatError.value = ''; stopTurn(); remoteBusy.value = false
  awaitingInitialSessions = true; reloadingSession = false; autoSelectPending = false; pendingDeleteId = null
  selectedGotReady = false; selectedGotSessions = false
  sessionLoading.value = true; menuPending.value = false; menuError.value = ''; mode.value = 'chat'; decisions.value = {}
  if (confirmOpen.value) { confirmOpen.value = false; resetting.value = false; resetError.value = '' }
  state.value = 'connecting'
  if (!props.name) { state.value = 'offline'; sessionLoading.value = false; awaitingInitialSessions = false; note.value = '未选择实例，无法连接对话服务。'; return }
  let ws: WebSocket
  try { ws = new WebSocket(wsUrl(props.name)) } catch { state.value = 'offline'; sessionLoading.value = false; awaitingInitialSessions = false; note.value = '无法创建对话连接，请稍后重试。'; return }
  const id = ++seq
  socket = ws; socketName = props.name
  ws.onopen = () => {
    if (stale(id, ws)) return
    try {
      ws.send(JSON.stringify({ type: 'auth', session: server.session }))
      ws.send(JSON.stringify({ type: 'sessions' }))
    } catch { detach('登录验证发送失败，请手动重连。') }
  }
  ws.onmessage = (event: MessageEvent) => {
    if (stale(id, ws)) return
    const parsed = parseServerEvent(event.data)
    if (parsed) handleEvent(parsed)
  }
  ws.onerror = () => {
    if (!stale(id, ws) && state.value !== 'unauthorized') detach('连接出错，请检查实例状态后重连。')
  }
  ws.onclose = () => {
    if (stale(id, ws)) return
    detach(state.value === 'connecting' ? '无法连接对话服务，请确认实例正在运行后重试。' : '连接已断开，请手动重连。')
  }
}

function resetInstance() {
  closeSocket(); clearConversation(); gotReady = false; draft.value = ''; composing = false
  note.value = ''; resetting.value = false; resetError.value = ''; confirmOpen.value = false
  sessionLoading.value = true; menuPending.value = false; menuError.value = ''
  sessions.value = []; activeSession.value = ''; serverActive = ''
  awaitingInitialSessions = false; reloadingSession = false; autoSelectPending = false; pendingDeleteId = null
  selectedGotReady = false; selectedGotSessions = false; drafts.clear()
}
function unauthorized() {
  closeSocket(); clearConversation(); gotReady = false; draft.value = ''
  resetting.value = false; resetError.value = ''; confirmOpen.value = false
  sessionLoading.value = false; menuPending.value = false; menuError.value = ''
  sessions.value = []; activeSession.value = ''; serverActive = ''
  awaitingInitialSessions = false; reloadingSession = false; autoSelectPending = false; pendingDeleteId = null; drafts.clear()
  state.value = 'unauthorized'; note.value = '登录已失效，请重新登录。'
  server.clear()
}
function applyReset() {
  clearConversation(); resetting.value = false; resetError.value = ''; confirmOpen.value = false; menuError.value = ''
  nextTick(toBottom)
}

function storageKey() { return `chat-active-session:${props.name}` }
function rememberedSession() { try { return sessionStorage.getItem(storageKey()) || '' } catch { return '' } }
function rememberSession(id: string) { if (!id) return; try { sessionStorage.setItem(storageKey(), id) } catch { /* ignore */ } }
function switchActive(id: string, saveOld = true) {
  if (!id || id === activeSession.value) return
  if (saveOld && activeSession.value) drafts.set(activeSession.value, draft.value)
  activeSession.value = id
  draft.value = drafts.get(id) ?? ''
  composing = false
  expectedTop = null
  nextTick(() => inputRef.value?.resizeTextarea?.())
}
function finishSessionLoad() {
  reloadingSession = false; autoSelectPending = false
  sessionLoading.value = false; menuPending.value = false; menuError.value = ''
  rememberSession(activeSession.value)
  queueScroll()
}
function handleSelected(id: string) {
  const old = activeSession.value
  const deletingCurrent = pendingDeleteId !== null && pendingDeleteId === old
  switchActive(id, !deletingCurrent)
  if (pendingDeleteId) { drafts.delete(pendingDeleteId); pendingDeleteId = null }
  clearConversation()
  gotReady = false; selectedGotReady = false; selectedGotSessions = false
  reloadingSession = true; sessionLoading.value = true; menuPending.value = true; menuError.value = ''
  rememberSession(id)
}
function handleSessions(active: string, items: SessionItem[]) {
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
        autoSelectPending = false; sessionLoading.value = false
        switchActive(active); rememberSession(active)
      }
      return
    }
    switchActive(active); rememberSession(active)
    sessionLoading.value = false; menuPending.value = false
    queueScroll()
    return
  }
  if (reloadingSession) {
    selectedGotSessions = true
    if (!activeSession.value) switchActive(active)
    if (selectedGotReady) finishSessionLoad()
    return
  }
  if (pendingDeleteId) { drafts.delete(pendingDeleteId); pendingDeleteId = null }
  sessionLoading.value = false; menuPending.value = false; menuError.value = ''
  if (!activeSession.value) { switchActive(active); rememberSession(active) }
}
function handleManagementError(message: string) {
  menuError.value = message
  menuPending.value = false
  sessionLoading.value = false
  pendingDeleteId = null
  if (turnActive.value || pendingEcho.value !== null) {
    stopTurn()
    chatError.value = message
    newContent()
  }
  if (resetting.value) { resetting.value = false; resetError.value = message }
  const fallback = autoSelectPending
  autoSelectPending = false; reloadingSession = false
  if (fallback && serverActive) {
    switchActive(serverActive); rememberSession(serverActive); queueScroll()
  }
}

function terminalTool(status: ToolSnapshot['status']) { return status === 'success' || status === 'failed' || status === 'denied' }
function handleToolEvent(tool: ToolSnapshot) {
  if (!turnActive.value || !toolTurn.value || cancelling.value || remoteBusy.value || state.value !== 'ready' || !gotReady || sessionLoading.value) return
  const incomingPending = tool.status === 'pending' || tool.status === 'running'
  const index = messages.value.findIndex((item) => item.kind === 'tool' && item.live && item.tool.id === tool.id)
  if (index >= 0) {
    const entry = messages.value[index] as ToolEntry
    const current = entry.tool.status
    if (current !== tool.status) {
      if (incomingPending) {
        if (terminalTool(current) || current === 'running' || entry.aborted) return
      } else if (terminalTool(current)) {
        return
      }
    } else if (entry.aborted && incomingPending) {
      return
    }
    entry.tool = tool
    entry.aborted = false
  } else {
    messages.value.push({ kind: 'tool', key: `t${++msgSeq}`, tool, live: true, aborted: false })
  }
  showExample.value = false
  streamingKey.value = null
  activeAssistantKey = null
  newContent()
}

function toolDisabled(entry: ToolEntry) {
  if (!entry.live || entry.aborted || decisions.value[entry.tool.id]) return true
  if (entry.tool.status !== 'pending') return true
  if (!turnActive.value || !toolTurn.value || cancelling.value || remoteBusy.value || sessionLoading.value || resetting.value) return true
  if (state.value !== 'ready') return true
  return false
}
function onToolDecision(raw: unknown) {
  const decision = parseToolDecision(raw)
  if (!decision) return
  const entry = messages.value.find((item) => item.kind === 'tool' && item.live && item.tool.id === decision.id) as ToolEntry | undefined
  if (!entry || toolDisabled(entry) || decisions.value[decision.id]) return
  const ws = socket
  if (!ws || state.value !== 'ready' || socketName !== props.name) return
  decisions.value = { ...decisions.value, [decision.id]: true }
  try {
    ws.send(JSON.stringify(decisionPayload(decision.id, decision.allow)))
  } catch {
    entry.aborted = true
    chatError.value = '审批结果发送失败，请检查连接后重试。'
  }
}

function rejectMenu(message: string) {
  menuError.value = ''
  nextTick(() => { menuError.value = message })
}
function onMenuCommand(raw: unknown) {
  const command: MenuCommand | null = parseMenuCommand(raw)
  if (!command) { rejectMenu('无效的会话管理命令。'); return }
  if (command.type === 'reset') { openReset(); return }
  if (menuDisabled.value) { rejectMenu('当前暂时无法管理会话，请稍后再试。'); return }
  menuError.value = ''
  const ws = socket
  if (!ws || state.value !== 'ready' || socketName !== props.name) { rejectMenu('当前未连接对话服务，请先重连。'); return }
  const exists = (id: string) => sessions.value.some((item) => item.id === id)
  let frame: Record<string, unknown>
  let lockSession = false
  switch (command.type) {
    case 'sessions':
      frame = { type: 'sessions' }
      break
    case 'create':
      frame = { type: 'create', title: command.title }; lockSession = true
      break
    case 'select':
      if (!exists(command.id)) { rejectMenu('未找到要切换的会话。'); return }
      frame = { type: 'select', id: command.id }; lockSession = true
      break
    case 'rename':
      if (!exists(command.id)) { rejectMenu('未找到要重命名的会话。'); return }
      frame = { type: 'rename', id: command.id, title: command.title }
      break
    case 'delete':
      if (!exists(command.id)) { rejectMenu('未找到要删除的会话。'); return }
      if (command.id === 'main') { rejectMenu('主会话不可删除。'); return }
      frame = { type: 'delete', id: command.id }; lockSession = true; pendingDeleteId = command.id
      break
  }
  menuPending.value = true
  if (lockSession) sessionLoading.value = true
  try {
    ws.send(JSON.stringify(frame))
  } catch {
    menuPending.value = false
    if (lockSession) sessionLoading.value = false
    pendingDeleteId = null
    rejectMenu('发送会话管理请求失败，请检查连接后重试。')
  }
}

function handleEvent(event: ServerEvent) {
  switch (event.type) {
    case 'history':
      showExample.value = false
      if (!gotReady) history.push({ role: event.role, text: event.text, ...(event.tools ? { tools: event.tools } : {}) })
      return
    case 'ready': {
      if (!gotReady) {
        gotReady = true
        messages.value = history.map((item) => ({
          kind: 'message' as const, key: `m${++msgSeq}`, role: item.role, text: item.text,
          ...(item.tools ? { historyTools: item.tools } : {})
        }))
        history = []; streamingKey.value = null; activeAssistantKey = null
      }
      stopTurn(); decisions.value = {}
      remoteBusy.value = event.busy
      state.value = 'ready'; note.value = ''
      if (reloadingSession) {
        selectedGotReady = true
        if (selectedGotSessions) finishSessionLoad()
      }
      queueScroll()
      return
    }
    case 'user':
      if (remoteBusy.value) return
      showExample.value = false
      if (pendingEcho.value !== null) {
        pendingEcho.value = null; draft.value = ''
        nextTick(() => { inputRef.value?.resizeTextarea?.(); if (!touch.value) inputRef.value?.focus?.() })
      }
      turnActive.value = true; cancelling.value = false; streamingKey.value = null; activeAssistantKey = null; decisions.value = {}
      messages.value.push({ kind: 'message', key: `m${++msgSeq}`, role: 'user', text: event.text })
      newContent()
      return
    case 'delta': {
      if (!event.text || remoteBusy.value) return
      showExample.value = false; turnActive.value = true
      let target = activeAssistantKey
        ? messages.value.find((item): item is MessageEntry => item.kind === 'message' && item.key === activeAssistantKey)
        : undefined
      if (!target) {
        target = { kind: 'message', key: `m${++msgSeq}`, role: 'assistant', text: '' }
        messages.value.push(target)
        activeAssistantKey = target.key
      }
      target.text += event.text
      streamingKey.value = target.key
      newContent()
      return
    }
    case 'tool':
      handleToolEvent(event.tool)
      return
    case 'done':
      stopTurn(); remoteBusy.value = false
      queueScroll()
      return
    case 'error':
      stopTurn()
      if (event.reason === 'unauthorized') { unauthorized(); return }
      if (!gotReady) { detach(event.message, 'error'); return }
      if (resetting.value) { resetting.value = false; resetError.value = event.message; return }
      chatError.value = event.message
      newContent()
      return
    case 'reset':
      applyReset()
      return
    case 'busy':
      stopTurn(); remoteBusy.value = true
      if (resetting.value) { resetting.value = false; resetError.value = '当前会话正在其他窗口使用，请稍后重试。' }
      newContent()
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

function submit() {
  if (!canSend.value) return
  const ws = socket
  if (!ws || state.value !== 'ready' || socketName !== props.name) return
  const text = outgoing.value
  const tools = mode.value === 'tool'
  const payload = JSON.stringify(sendPayload(text, tools))
  if (bytes.value < 1 || bytes.value > MAX_BYTES || encoder.encode(payload).byteLength >= MAX_FRAME) return
  pendingEcho.value = text; chatError.value = ''; turnActive.value = true; toolTurn.value = tools; cancelling.value = false; decisions.value = {}; lastPendingJumpId = null
  stick.value = true; fresh.value = false
  try { ws.send(payload) } catch { stopTurn(); chatError.value = '消息发送失败，请检查连接后重试。'; return }
  queueScroll()
}
function cancel() {
  if (!turnActive.value || cancelling.value) return
  const ws = socket
  if (!ws || state.value !== 'ready') return
  cancelling.value = true
  abortTools()
  try {
    ws.send(JSON.stringify({ type: 'cancel' }))
  } catch {
    cancelling.value = false
    chatError.value = '停止请求发送失败，请稍后重试。'
  }
}
function openReset() {
  if (!canReset.value) return
  resetError.value = ''; confirmOpen.value = true
}
function onDialogClosed() { if (!resetting.value) resetError.value = '' }
function confirmReset() {
  if (resetting.value) return
  if (!canReset.value || !socket || state.value !== 'ready') { resetError.value = '当前有操作进行中，请稍后再试。'; return }
  if (remoteBusy.value) { resetError.value = '其他窗口正在回复当前会话，请等待结束或切换会话后再重置。'; return }
  resetting.value = true; resetError.value = ''
  try { socket.send(JSON.stringify({ type: 'reset' })) } catch { resetting.value = false; resetError.value = '发送重置请求失败，请检查连接后重试。' }
}
function onKeydown(event: Event) {
  const e = event as KeyboardEvent
  if (e.key !== 'Enter' || e.shiftKey) return
  if (composing || e.isComposing || e.keyCode === 229) return
  if (touch.value || detectTouch()) return
  e.preventDefault()
  if (canSend.value) submit()
}
function onCompositionStart() { composing = true }
function onCompositionEnd() { composing = false }
function onBlur() { composing = false }

onMounted(() => {
  touch.value = detectTouch(); syncCompact()
  if (typeof ResizeObserver !== 'undefined' && scroller.value) {
    resizeObserver = new ResizeObserver(() => { if (following()) toBottom() })
    resizeObserver.observe(scroller.value)
    if (contentRef.value) resizeObserver.observe(contentRef.value)
  }
  window.addEventListener('resize', syncCompact)
  window.visualViewport?.addEventListener('resize', syncCompact)
  connect()
})
watch(() => props.name, (next, prev) => {
  if (next === prev) return
  resetInstance(); connect()
})
onUnmounted(() => {
  unmounted = true
  resizeObserver?.disconnect(); resizeObserver = null
  window.removeEventListener('resize', syncCompact)
  window.visualViewport?.removeEventListener('resize', syncCompact)
  closeSocket(); clearCopy()
})
</script>

<template>
  <section class="chat-pane flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-box" :aria-label="`Claude Code 对话 · ${name}`">
    <header class="flex shrink-0 items-center gap-2 border-b border-card-border bg-box px-3 py-2 sm:px-4 md:px-5">
      <ConversationMenu :items="sessions" :active="activeSession" :disabled="menuDisabled" :status="statusLabel" :error="menuError" :pending="menuPending" @command="onMenuCommand" />
      <ElButton v-if="showReconnect" type="primary" plain class="shrink-0" @click="connect">重连</ElButton>
    </header>

    <div class="relative flex min-h-0 flex-1 flex-col">
      <div ref="scroller" class="chat-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain bg-page" role="log" aria-label="对话记录" @scroll.passive="onScroll">
        <div ref="contentRef" class="mx-auto flex min-h-full w-full max-w-3xl flex-col gap-4 px-3 py-4 sm:px-5 md:py-6">
          <ElAlert v-if="banner" :type="bannerType" :title="banner" :closable="false" show-icon />

          <template v-if="!messages.length && !busy && !sessionLoading">
            <div v-if="!showExample" class="flex flex-1 flex-col items-center justify-center px-2 py-6 text-center">
              <p class="text-base font-medium text-g-900">开始与 Claude Code 对话</p>
              <p class="mt-2 text-sm text-g-700">当前项目 <code class="inline-code">/workspace/code</code></p>
              <p class="mt-4 max-w-xl text-sm leading-6 text-g-700">这里可以讨论问题。切换到「工具」后，命令与文件操作须逐次审批；登录 Claude Code 请在终端运行 <code class="inline-code">claude</code>。</p>
              <button type="button" class="example-toggle mt-5 inline-flex h-9 cursor-pointer items-center justify-center rounded-custom-xs border border-border bg-box px-4 text-xs text-g-800 transition-colors hover:border-theme hover:bg-hover hover:text-theme" @click="openExample">查看渲染示例</button>
            </div>
            <section v-else class="example-panel flex flex-col gap-3 pb-2" aria-label="本地渲染示例">
              <div class="flex flex-wrap items-center justify-between gap-2 border-b border-card-border pb-3">
                <span class="text-xs text-g-600">本地示例 · 不会发送给 Claude</span>
                <button type="button" class="inline-flex h-8 cursor-pointer items-center rounded-custom-xs px-3 text-xs text-theme transition-colors hover:bg-hover" @click="closeExample">收起示例</button>
              </div>
              <div class="is-assistant">
                <div class="message-text assistant-text w-full min-w-0">
                  <MessageContent :source="EXAMPLE_MARKDOWN" :streaming="false" />
                </div>
              </div>
            </section>
          </template>

          <template v-else>
            <ol v-if="messages.length" class="chat-messages m-0 flex list-none flex-col gap-5 p-0">
              <li v-for="item in messages" :key="item.key" class="flex flex-col gap-1" :class="item.kind === 'tool' ? 'is-tool items-stretch' : item.role === 'user' ? 'is-user items-end' : 'is-assistant items-stretch'">
                <template v-if="item.kind === 'message' && item.role === 'user'">
                  <div class="bubble chat-bubble max-w-full rounded-art-card rounded-br-custom-xs bg-theme px-4 py-3 text-sm leading-6 text-white">
                    <div class="msg-text message-text whitespace-pre-wrap break-words">{{ item.text }}</div>
                  </div>
                  <div class="flex items-center pr-1">
                    <button type="button" class="copy-btn inline-flex h-8 cursor-pointer items-center rounded-custom-xs px-2 text-xs text-g-600 transition-colors hover:bg-hover hover:text-g-900" :aria-label="copyAria(item)" @click="copyMessage(item)">{{ copyLabel(item) }}</button>
                  </div>
                </template>
                <template v-else-if="item.kind === 'message'">
                  <div class="message-text assistant-text w-full min-w-0">
                    <MessageContent :source="item.text" :streaming="item.key === streamingKey" />
                    <span v-if="item.key === streamingKey" class="mt-1 inline-block h-4 w-1 animate-pulse rounded-full bg-theme align-middle" aria-hidden="true"></span>
                    <ul v-if="item.historyTools?.length" class="history-tools m-0 mt-2 flex list-none flex-wrap gap-2 p-0" aria-label="历史工具摘要">
                      <li v-for="(tool, index) in item.historyTools" :key="index" class="rounded-custom-xs border border-card-border bg-g-100 px-2 py-1 text-xs text-g-700">{{ tool.name }} · {{ historyToolLabel(tool.status) }}</li>
                    </ul>
                  </div>
                  <div class="flex items-center">
                    <button type="button" class="copy-btn inline-flex h-8 cursor-pointer items-center rounded-custom-xs px-2 text-xs text-g-600 transition-colors hover:bg-hover hover:text-g-900" :aria-label="copyAria(item)" @click="copyMessage(item)">{{ copyLabel(item) }}</button>
                  </div>
                </template>
                <template v-else-if="item.kind === 'tool'">
                  <div class="w-full min-w-0" :data-tool-id="item.tool.id">
                    <ToolEvent v-if="!item.aborted" :tool="item.tool" :disabled="toolDisabled(item)" @decision="onToolDecision" />
                    <p v-else role="status" class="rounded-art-card border border-card-border bg-g-100 px-4 py-3 text-sm text-g-600">{{ item.tool.name }} · {{ item.tool.status === 'running' ? '执行已中断，已完成的操作不会撤销' : '审批已失效' }}</p>
                  </div>
                </template>
              </li>
            </ol>
            <div v-if="sessionLoading || remoteBusy || awaitingModel" class="flex items-center gap-2" role="status" aria-live="polite">
              <span class="flex-cc h-7 w-7 shrink-0 rounded-full bg-g-200 text-xs font-medium text-theme" aria-hidden="true">C</span>
              <div class="rounded-art-card rounded-bl-custom-xs border border-card-border bg-box px-4 py-3 text-sm text-g-600">{{ thinkingText }}</div>
            </div>
          </template>

          <ElAlert v-if="chatError" type="error" :title="chatError" :closable="false" show-icon />
          <span class="sr-only" aria-live="polite">{{ copyLive }}</span>
        </div>
      </div>

      <button v-if="!stick && !pendingApprovalIds.length" type="button" class="jump-bottom absolute bottom-4 left-1/2 flex h-9 -translate-x-1/2 cursor-pointer items-center gap-2 rounded-full border border-card-border bg-box px-4 text-xs whitespace-nowrap text-g-800 shadow-sm transition-colors hover:bg-hover" @click="jump">
        <span v-if="fresh" class="h-2 w-2 rounded-full bg-theme" aria-hidden="true"></span>{{ jumpLabel }}
      </button>
    </div>

    <footer class="shrink-0 border-t border-card-border bg-box p-3 md:px-5 md:py-4">
      <form class="chat-composer mx-auto w-full max-w-3xl" @submit.prevent="submit">
        <div class="composer rounded-custom-xs" :class="{ 'is-disabled': !canType }">
          <ElInput ref="inputRef" v-model="draft" class="chat-input" type="textarea" :autosize="{ minRows: 1, maxRows }" resize="none" :disabled="!canType" :placeholder="placeholder" autocomplete="off" aria-label="消息输入框" @keydown="onKeydown" @compositionstart="onCompositionStart" @compositionend="onCompositionEnd" @focus="onFocus" @blur="onBlur" />
          <div class="flex items-center gap-2 px-3 pt-1 pb-3">
            <div class="flex min-w-0 flex-1 items-center gap-2">
              <div class="inline-flex shrink-0 items-center gap-1 rounded-custom-xs border border-border bg-g-100 p-1" role="group" aria-label="对话模式">
                <button type="button" class="inline-flex h-7 cursor-pointer items-center rounded-custom-xs px-2 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-60" :class="mode === 'chat' ? 'bg-box font-medium text-g-900 shadow-sm' : 'text-g-600 hover:text-g-900'" :aria-pressed="mode === 'chat'" :disabled="!canChooseMode" @click="setMode('chat')">问答</button>
                <button type="button" class="inline-flex h-7 cursor-pointer items-center rounded-custom-xs px-2 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-60" :class="mode === 'tool' ? 'bg-box font-medium text-g-900 shadow-sm' : 'text-g-600 hover:text-g-900'" :aria-pressed="mode === 'tool'" :disabled="!canChooseMode" @click="setMode('tool')">工具</button>
              </div>
              <button v-if="pendingApprovalIds.length" type="button" class="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-custom-xs bg-g-100 px-2 text-xs font-medium text-warning transition-colors hover:bg-hover" :aria-label="`待审批 ${pendingApprovalIds.length} 项，点击定位`" @click="jump">待审批 {{ pendingApprovalIds.length }}</button>
              <span v-else-if="mode === 'tool'" class="shrink-0 whitespace-nowrap text-xs text-warning" :class="showCount ? 'hidden sm:inline' : ''">逐次审批</span>
              <span v-else-if="hint" class="hidden min-w-0 truncate text-xs text-g-600 sm:block">{{ hint }}</span>
            </div>
            <div class="flex shrink-0 items-center gap-2">
              <span v-if="showCount" class="text-xs tabular-nums" :class="[draftError ? 'text-danger' : 'text-g-600', pendingApprovalIds.length ? 'hidden sm:inline' : '']">{{ bytes }}/16384</span>
              <ElButton v-if="turnActive" type="danger" native-type="button" :loading="cancelling" :disabled="cancelling" @click="cancel">停止</ElButton>
              <ElButton v-else type="primary" native-type="submit" :disabled="!canSend">发送</ElButton>
            </div>
          </div>
        </div>
        <p v-if="draftError" role="alert" class="mt-2 text-xs text-danger">{{ draftError }}</p>
      </form>
    </footer>

    <ElDialog v-model="confirmOpen" title="重置当前会话" width="420px" align-center append-to-body class="chat-reset-dialog" :close-on-click-modal="false" :close-on-press-escape="!resetting" :show-close="!resetting" @closed="onDialogClosed">
      <p class="font-medium text-g-900">清空当前会话的对话？</p>
      <p class="mt-2 text-sm leading-6 text-g-700">仅清空当前会话的对话消息并重置其 Claude Code 上下文，其他会话不受影响，此操作无法撤销。</p>
      <p v-if="resetError" role="alert" class="mt-3 text-sm text-danger">{{ resetError }}</p>
      <template #footer>
        <ElButton :disabled="resetting" @click="confirmOpen = false">取消</ElButton>
        <ElButton type="danger" :loading="resetting" :disabled="resetting" @click="confirmReset">确认清空</ElButton>
      </template>
    </ElDialog>
  </section>
</template>

<style scoped>
.chat-scroll { overflow-anchor: none; }
.bubble { max-width: min(85%, 38rem); }
.msg-text { white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; tab-size: 2; }
.inline-code { padding: 2px 8px; border-radius: 6px; background: var(--art-gray-200); color: var(--art-gray-900); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.92em; overflow-wrap: anywhere; }
.chat-pane button:focus-visible { outline: 2px solid var(--theme-color); outline-offset: 2px; }
.composer { border: 1px solid var(--default-border); background: var(--default-box-color); transition: border-color 0.2s ease, box-shadow 0.2s ease; }
.composer:focus-within { border-color: var(--theme-color); box-shadow: 0 0 0 3px color-mix(in srgb, var(--theme-color) 14%, transparent); }
.composer.is-disabled:focus-within { border-color: var(--default-border); box-shadow: none; }
.composer :deep(.el-textarea__inner) { padding: 12px 16px 4px; border: none; border-radius: 0; background: transparent; box-shadow: none; color: var(--art-gray-900); font-size: 14px; line-height: 24px; resize: none; }
.composer :deep(.el-textarea__inner:focus) { box-shadow: none; }
.composer :deep(.el-textarea__inner::placeholder) { color: var(--art-gray-500); }
.composer :deep(.el-textarea.is-disabled .el-textarea__inner) { background: transparent; color: var(--art-gray-500); -webkit-text-fill-color: var(--art-gray-500); cursor: not-allowed; }
@media (max-width: 768px) { .composer :deep(.el-textarea__inner) { font-size: 16px; } }
</style>

<style>
.chat-reset-dialog { max-width: calc(100vw - 32px); }
</style>
