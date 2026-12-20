<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Terminal, type IDisposable } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { useServer } from './store'
import {
  clampTerminalSize,
  DEFAULT_COLS,
  DEFAULT_ROWS,
  encodeInputFrames,
  parseServerFrame,
  readStoredSlot,
  reconnectDelayMs,
  saveStoredSlot,
  TERMINAL_SLOTS,
  terminalSocketUrl,
  type ClientFrame,
  type TerminalSize,
  type TerminalSlot,
  type TerminalStatus,
  type TerminalStatusPayload
} from './terminal-protocol'
import { documentIsDark, observeDocumentTheme, TERMINAL_FONT_FAMILY, terminalTheme } from './terminal/palette'

const props = defineProps<{ name: string }>()
const emit = defineEmits<{ status: [payload: TerminalStatusPayload] }>()

const CONNECT_TIMEOUT_MS = 12_000
const COARSE = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches
const AUX_KEYS = [
  { label: 'Esc', seq: '\x1b' },
  { label: 'Tab', seq: '\t' },
  { label: 'Ctrl+C', seq: '\x03' },
  { label: 'Enter', seq: '\r' },
  { label: '←', seq: '\x1b[D' },
  { label: '↑', seq: '\x1b[A' },
  { label: '↓', seq: '\x1b[B' },
  { label: '→', seq: '\x1b[C' },
  { label: 'Ctrl+D', seq: '\x04' },
  { label: 'Ctrl+L', seq: '\x0c' }
] as const

interface Notice {
  tone: 'theme' | 'warning' | 'danger' | 'muted'
  title: string
  hint: string
  action?: { label: string; run: () => void }
}

const TONE_CLASS: Record<Notice['tone'], string> = {
  theme: 'bg-theme animate-pulse',
  warning: 'bg-warning',
  danger: 'bg-danger',
  muted: 'bg-g-500'
}

const server = useServer()
const slot = ref<TerminalSlot>(readStoredSlot(props.name))
const status = ref<TerminalStatus>('connecting')
const exitCode = ref<number | null>(null)
const errorText = ref('')
const reconnectAttempt = ref(0)
const isOnline = ref(typeof navigator === 'undefined' ? true : navigator.onLine)
const terminating = ref(false)
const confirmOpen = ref(false)
const hostEl = ref<HTMLDivElement | null>(null)

const statusLabel = computed(() => {
  if (terminating.value) return '正在结束终端…'
  switch (status.value) {
    case 'connecting':
      return '正在连接终端…'
    case 'ready':
      return '终端已连接'
    case 'reconnecting':
      return isOnline.value ? '连接已断开 · 正在重连' : '网络已断开 · 等待恢复'
    case 'exited':
      return exitCode.value === null ? '终端已退出' : `终端已退出（退出码 ${exitCode.value}）`
    case 'taken':
      return '已被其他窗口接管'
    case 'error':
      return '终端连接失败'
    case 'unauthorized':
      return '登录已过期'
  }
})

const notice = computed<Notice | null>(() => {
  switch (status.value) {
    case 'connecting':
      return { tone: 'theme', title: `正在连接槽位 ${slot.value}…`, hint: '' }
    case 'reconnecting':
      return {
        tone: 'warning',
        title: isOnline.value ? `连接已断开，正在重连（第 ${reconnectAttempt.value} 次）` : '网络已断开，等待恢复',
        hint: isOnline.value ? '输入已暂停，不会回放。' : '恢复后自动重连，输入已暂停。',
        action: { label: '立即重连', run: retryNow }
      }
    case 'exited':
      return {
        tone: 'muted',
        title: exitCode.value === null ? '终端进程已结束' : `终端进程已退出（退出码 ${exitCode.value}）`,
        hint: '进程已结束，输入已禁用。',
        action: { label: '重新打开终端', run: retryNow }
      }
    case 'taken':
      return {
        tone: 'warning',
        title: '终端已在其他窗口接管',
        hint: '已停止自动重连，输入已禁用。',
        action: { label: '重新在此处接管', run: retryNow }
      }
    case 'error':
      return {
        tone: 'danger',
        title: '终端连接失败',
        hint: errorText.value || '终端服务返回错误。',
        action: { label: '重试', run: retryNow }
      }
    case 'unauthorized':
      return { tone: 'danger', title: '登录已过期', hint: '请重新登录。' }
    default:
      return null
  }
})

const noticeDotClass = computed(() => (notice.value ? TONE_CLASS[notice.value.tone] : ''))

let term: Terminal | null = null
let fitAddon: FitAddon | null = null
let dataSub: IDisposable | null = null
let resizeSub: IDisposable | null = null
let themeStop: (() => void) | null = null
let resizeObserver: ResizeObserver | null = null
let socket: WebSocket | null = null
let gen = 0
let ready = false
let mounted = false
let suspended = false
let resumeOnShow = false
let retryTimer: number | undefined
let readyTimer: number | undefined
let fitFrame: number | undefined
let lastSentSize: TerminalSize | null = null

function emitStatus() {
  emit('status', { state: status.value, label: statusLabel.value })
}

function setStatus(next: TerminalStatus) {
  status.value = next
  emitStatus()
}

function setStdin(enabled: boolean) {
  if (!term) return
  try {
    term.options.disableStdin = !enabled
  } catch {
    // Disposed terminal.
  }
}

function closeQuietly(ws: WebSocket | null) {
  if (!ws) return
  ws.onopen = null
  ws.onmessage = null
  ws.onclose = null
  try {
    ws.close(1000, 'client closed')
  } catch {
    // Already closing.
  }
}

function clearRetry() {
  if (retryTimer !== undefined) {
    window.clearTimeout(retryTimer)
    retryTimer = undefined
  }
}

function clearReady() {
  if (readyTimer !== undefined) {
    window.clearTimeout(readyTimer)
    readyTimer = undefined
  }
}

function destroyTerminal() {
  dataSub?.dispose()
  resizeSub?.dispose()
  dataSub = resizeSub = null
  term?.dispose()
  term = null
  fitAddon = null
  hostEl.value?.replaceChildren()
}

function createTerminal() {
  const host = hostEl.value
  if (!host) return
  destroyTerminal()
  const instance = new Terminal({
    allowProposedApi: false,
    convertEol: false,
    cursorBlink: true,
    cursorInactiveStyle: 'outline',
    cursorStyle: 'block',
    disableStdin: true,
    fontFamily: TERMINAL_FONT_FAMILY,
    fontSize: COARSE || window.innerWidth < 640 ? 13 : 14,
    lineHeight: 1.25,
    macOptionIsMeta: true,
    rightClickSelectsWord: true,
    scrollback: 5000,
    theme: terminalTheme(documentIsDark())
  })
  const fit = new FitAddon()
  instance.loadAddon(fit)
  instance.open(host)
  term = instance
  fitAddon = fit
  dataSub = instance.onData(sendInput)
  resizeSub = instance.onResize(({ cols, rows }) => sendResize(cols, rows))
  fitLayout()
}

function fitLayout(): TerminalSize | null {
  if (!term || !fitAddon || !hostEl.value) return null
  const rect = hostEl.value.getBoundingClientRect()
  if (rect.width < 1 || rect.height < 1) return null
  let size: TerminalSize
  try {
    fitAddon.fit()
    size = clampTerminalSize(term.cols, term.rows)
    if (size.cols !== term.cols || size.rows !== term.rows) term.resize(size.cols, size.rows)
  } catch {
    return null
  }
  return size
}

function currentSize(): TerminalSize {
  return fitLayout() ?? clampTerminalSize(term?.cols ?? DEFAULT_COLS, term?.rows ?? DEFAULT_ROWS)
}

function fitNow() {
  const size = fitLayout()
  if (size) sendResize(size.cols, size.rows)
}

function scheduleFit() {
  if (fitFrame !== undefined) return
  fitFrame = window.requestAnimationFrame(() => {
    fitFrame = undefined
    fitNow()
  })
}

function sendResize(cols: number, rows: number) {
  if (!ready || !socket || socket.readyState !== WebSocket.OPEN) return
  const size = clampTerminalSize(cols, rows)
  if (lastSentSize && lastSentSize.cols === size.cols && lastSentSize.rows === size.rows) return
  try {
    socket.send(JSON.stringify({ type: 'resize', cols: size.cols, rows: size.rows } satisfies ClientFrame))
    lastSentSize = size
  } catch {
    // The close handler owns reconnect.
  }
}

function sendInput(data: string) {
  if (!data || status.value !== 'ready' || !ready || terminating.value || !socket || socket.readyState !== WebSocket.OPEN) return
  let frames: string[]
  try {
    frames = encodeInputFrames(data)
  } catch {
    return
  }
  const ws = socket
  const socketGen = gen
  for (const frame of frames) {
    if (socketGen !== gen || socket !== ws || ws.readyState !== WebSocket.OPEN || status.value !== 'ready' || !ready || terminating.value) break
    try {
      ws.send(frame)
    } catch {
      ws.close()
      break
    }
  }
}

function sendAuxKey(sequence: string) {
  if (status.value !== 'ready' || !ready || terminating.value) return
  sendInput(sequence)
  term?.focus()
}

function focusIfDesktop() {
  if (!COARSE) term?.focus()
}

function teardownSocket() {
  gen += 1
  clearRetry()
  clearReady()
  const previous = socket
  socket = null
  ready = false
  lastSentSize = null
  setStdin(false)
  closeQuietly(previous)
}

function failConnection(socketGen: number, ws: WebSocket) {
  if (socketGen !== gen || socket !== ws) return
  socket = null
  closeQuietly(ws)
  clearReady()
  ready = false
  scheduleReconnect()
}

function scheduleReconnect() {
  if (!mounted || suspended) return
  if (!server.session) {
    setStatus('unauthorized')
    return
  }
  clearRetry()
  clearReady()
  ready = false
  setStdin(false)
  reconnectAttempt.value += 1
  setStatus('reconnecting')
  retryTimer = window.setTimeout(() => {
    retryTimer = undefined
    if (mounted && !suspended && status.value === 'reconnecting') openConnection()
  }, reconnectDelayMs(reconnectAttempt.value))
}

function openConnection() {
  if (!mounted || suspended) return
  const session = server.session
  if (!session) {
    setStatus('unauthorized')
    return
  }
  teardownSocket()
  const socketGen = gen
  confirmOpen.value = false
  setStatus('connecting')

  let ws: WebSocket
  try {
    ws = new WebSocket(terminalSocketUrl(props.name, slot.value))
  } catch {
    scheduleReconnect()
    return
  }
  socket = ws

  ws.onopen = () => {
    if (socketGen !== gen || socket !== ws) return
    const size = currentSize()
    lastSentSize = size
    try {
      ws.send(JSON.stringify({ type: 'auth', session, cols: size.cols, rows: size.rows } satisfies ClientFrame))
    } catch {
      failConnection(socketGen, ws)
      return
    }
    clearReady()
    readyTimer = window.setTimeout(() => {
      if (socketGen === gen && socket === ws) failConnection(socketGen, ws)
    }, CONNECT_TIMEOUT_MS)
  }

  ws.onmessage = (event: MessageEvent) => {
    if (socketGen !== gen || socket !== ws || typeof event.data !== 'string') return
    const frame = parseServerFrame(event.data)
    if (!frame) return
    switch (frame.type) {
      case 'ready':
        handleReady()
        break
      case 'output':
        if (ready) term?.write(frame.data)
        break
      case 'exit':
        handleExit(frame.code)
        break
      case 'taken':
        handleTaken()
        break
      case 'error':
        handleError(frame.message, frame.reason)
        break
    }
  }

  ws.onclose = () => {
    if (socketGen !== gen || socket !== ws) return
    socket = null
    clearReady()
    ready = false
    setStdin(false)
    if (terminating.value) {
      terminating.value = false
      exitCode.value = null
      setStatus('exited')
      return
    }
    if (status.value === 'ready' || status.value === 'connecting') scheduleReconnect()
  }
}

function handleReady() {
  clearReady()
  reconnectAttempt.value = 0
  exitCode.value = null
  errorText.value = ''
  terminating.value = false
  ready = false
  try {
    createTerminal()
  } catch (e) {
    errorText.value = (e as Error).message || '终端初始化失败'
    stopConnection('error')
    return
  }
  if (!term) {
    stopConnection('error')
    return
  }
  // The server replays the full slot history after ready, so a fresh emulator
  // guarantees those bytes render once and never mix with an older connection.
  ready = true
  setStdin(true)
  fitNow()
  setStatus('ready')
  if (!document.hidden) focusIfDesktop()
}

function stopConnection(next: 'exited' | 'taken' | 'error' | 'unauthorized') {
  teardownSocket()
  setStatus(next)
}

function handleExit(code: number) {
  terminating.value = false
  exitCode.value = code
  stopConnection('exited')
}

function handleTaken() {
  terminating.value = false
  stopConnection('taken')
}

function handleError(message: string, reason?: 'unauthorized') {
  terminating.value = false
  if (reason === 'unauthorized') {
    stopConnection('unauthorized')
    server.clear()
    return
  }
  errorText.value = message || '终端服务返回错误'
  stopConnection('error')
}

function retryNow() {
  if (!mounted || suspended) return
  if (!server.session) {
    setStatus('unauthorized')
    return
  }
  confirmOpen.value = false
  terminating.value = false
  exitCode.value = null
  errorText.value = ''
  reconnectAttempt.value = 0
  openConnection()
}

function selectSlot(next: TerminalSlot) {
  if (next === slot.value) return
  slot.value = next
  saveStoredSlot(props.name, next)
  confirmOpen.value = false
  terminating.value = false
  exitCode.value = null
  errorText.value = ''
  reconnectAttempt.value = 0
  teardownSocket()
  createTerminal()
  openConnection()
}

function askTerminate() {
  if (status.value === 'ready' && !terminating.value) confirmOpen.value = true
}

function confirmTerminate() {
  confirmOpen.value = false
  if (status.value !== 'ready' || terminating.value || !ready || !socket || socket.readyState !== WebSocket.OPEN) return
  const ws = socket
  terminating.value = true
  setStdin(false)
  emitStatus()
  try {
    ws.send(JSON.stringify({ type: 'terminate' } satisfies ClientFrame))
  } catch {
    terminating.value = false
    setStdin(true)
    emitStatus()
    ws.close()
  }
}

function runNoticeAction() {
  notice.value?.action?.run()
}

function handleWindowResize() {
  scheduleFit()
}

function handleOnline() {
  isOnline.value = true
  emitStatus()
  if (status.value === 'reconnecting') retryNow()
}

function handleOffline() {
  isOnline.value = false
  emitStatus()
}

function handlePageHide() {
  if (!mounted) return
  resumeOnShow = ['connecting', 'ready', 'reconnecting'].includes(status.value) && !terminating.value
  suspended = true
  confirmOpen.value = false
  teardownSocket()
}

function handlePageShow() {
  if (!mounted || !suspended) return
  suspended = false
  const shouldResume = resumeOnShow
  resumeOnShow = false
  if (!shouldResume) return
  reconnectAttempt.value = 0
  openConnection()
}

function disposeAll() {
  mounted = false
  suspended = false
  confirmOpen.value = false
  teardownSocket()
  if (fitFrame !== undefined) window.cancelAnimationFrame(fitFrame)
  fitFrame = undefined
  themeStop?.()
  themeStop = null
  resizeObserver?.disconnect()
  resizeObserver = null
  window.removeEventListener('resize', handleWindowResize)
  window.visualViewport?.removeEventListener('resize', handleWindowResize)
  window.removeEventListener('online', handleOnline)
  window.removeEventListener('offline', handleOffline)
  window.removeEventListener('pagehide', handlePageHide)
  window.removeEventListener('pageshow', handlePageShow)
  destroyTerminal()
}

onMounted(() => {
  mounted = true
  isOnline.value = typeof navigator === 'undefined' ? true : navigator.onLine
  createTerminal()
  themeStop = observeDocumentTheme((dark) => {
    if (term) term.options.theme = terminalTheme(dark)
  })
  window.addEventListener('resize', handleWindowResize)
  window.visualViewport?.addEventListener('resize', handleWindowResize)
  window.addEventListener('online', handleOnline)
  window.addEventListener('offline', handleOffline)
  window.addEventListener('pagehide', handlePageHide)
  window.addEventListener('pageshow', handlePageShow)
  if (typeof ResizeObserver !== 'undefined' && hostEl.value) {
    resizeObserver = new ResizeObserver(() => scheduleFit())
    resizeObserver.observe(hostEl.value)
  }
  emitStatus()
  openConnection()
})

watch(
  () => server.session,
  (next) => {
    if (!mounted || next) return
    confirmOpen.value = false
    terminating.value = false
    teardownSocket()
    if (status.value !== 'unauthorized') setStatus('unauthorized')
  }
)

onBeforeUnmount(disposeAll)
defineExpose({ refit: fitNow, focus: focusIfDesktop })
</script>

<template>
  <section class="terminal-pane flex flex-1 flex-col min-h-0">
    <div class="flex-cb shrink-0 gap-3 border-b border-card-border px-3 py-2 sm:px-4">
      <div class="flex-c min-w-0 gap-2">
        <span class="shrink-0 text-xs text-g-600">槽位</span>
        <div class="slot-group flex-c gap-1 rounded-custom-sm bg-g-100 p-1" role="group" aria-label="终端槽位">
          <button
            v-for="n in TERMINAL_SLOTS"
            :key="n"
            type="button"
            class="slot-btn"
            :class="{ 'is-active': slot === n }"
            :aria-pressed="slot === n"
            :aria-label="`切换到终端槽位 ${n}`"
            @click="selectSlot(n)"
          >
            {{ n }}
          </button>
        </div>
      </div>
      <ElButton type="danger" plain :disabled="status !== 'ready' || terminating" @click="askTerminate">结束终端</ElButton>
    </div>

    <div
      v-if="notice"
      class="flex shrink-0 flex-wrap items-center gap-3 border-b border-card-border bg-g-100 p-3 sm:p-4"
      :role="notice.tone === 'danger' ? 'alert' : 'status'"
      aria-live="polite"
    >
      <span class="h-2 w-2 shrink-0 rounded-full" :class="noticeDotClass" aria-hidden="true"></span>
      <div class="min-w-0 flex-1">
        <p class="text-sm font-medium text-g-900">{{ notice.title }}</p>
        <p v-if="notice.hint" class="mt-1 break-words text-xs text-g-600">{{ notice.hint }}</p>
      </div>
      <ElButton v-if="notice.action" class="shrink-0" @click="runNoticeAction">{{ notice.action.label }}</ElButton>
    </div>

    <div class="terminal-stage">
      <div class="terminal-frame">
        <div ref="hostEl" class="terminal-host"></div>
      </div>
    </div>

    <div class="aux-keys shrink-0" role="toolbar" aria-label="终端辅助按键">
      <button
        v-for="key in AUX_KEYS"
        :key="key.label"
        type="button"
        class="aux-key"
        :disabled="status !== 'ready' || terminating"
        :aria-label="`发送 ${key.label}`"
        @mousedown.prevent
        @click="sendAuxKey(key.seq)"
      >
        {{ key.label }}
      </button>
    </div>

    <ElDialog
      v-model="confirmOpen"
      width="520px"
      align-center
      append-to-body
      title="结束终端"
      :close-on-click-modal="false"
      :show-close="!terminating"
      :close-on-press-escape="!terminating"
    >
      <p>确定结束槽位 {{ slot }} 的终端进程吗？</p>
      <p class="mt-2 text-xs text-g-600">正在运行的任务会被中断，未保存的工作可能丢失。此操作不可撤销。</p>
      <template #footer>
        <ElButton :disabled="terminating" @click="confirmOpen = false">取消</ElButton>
        <ElButton type="danger" @click="confirmTerminate">确认结束</ElButton>
      </template>
    </ElDialog>
  </section>
</template>

<style scoped>
.terminal-pane {
  background: var(--default-box-color);
}

.slot-group {
  flex-shrink: 0;
}

.slot-btn,
.aux-key {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: calc(var(--custom-radius) / 2);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  transition: all 0.2s;
}

.slot-btn {
  width: 32px;
  height: 32px;
  padding: 0;
  background: transparent;
  color: var(--art-gray-700);
}

.slot-btn:hover:not(.is-active) {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.slot-btn.is-active {
  border-color: var(--art-card-border);
  background: var(--default-box-color);
  color: var(--art-gray-900);
  font-weight: 500;
}

.slot-btn:focus-visible,
.aux-key:focus-visible {
  outline: 2px solid var(--theme-color);
  outline-offset: 2px;
}

.terminal-stage {
  position: relative;
  flex: 1 1 0%;
  min-height: 0;
  background: var(--default-box-color);
}

.terminal-frame {
  position: absolute;
  inset: 0;
  padding: 12px;
}

.terminal-host {
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.terminal-host :deep(.xterm-helper-textarea) {
  /* Prevents iOS Safari from zooming the page when the terminal captures input. */
  font-size: 16px;
}

.aux-keys {
  display: none;
  gap: 4px;
  padding: 8px 12px;
  overflow-x: auto;
  border-top: 1px solid var(--art-card-border);
  background: var(--default-box-color);
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
}

.aux-keys::-webkit-scrollbar {
  display: none;
}

@media (max-width: 900px), (pointer: coarse) {
  .aux-keys {
    display: flex;
  }
}

.aux-key {
  flex: 0 0 auto;
  min-width: 36px;
  height: 36px;
  padding: 0 8px;
  border-color: var(--default-border);
  background: var(--art-gray-100);
  color: var(--art-gray-800);
  white-space: nowrap;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  touch-action: manipulation;
}

.aux-key:active:not(:disabled) {
  background: var(--art-active-color);
}

.aux-key:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

@media (max-width: 640px) {
  .terminal-frame {
    padding: 8px;
  }
}
</style>
