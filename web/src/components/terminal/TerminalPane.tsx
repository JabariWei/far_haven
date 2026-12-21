import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Terminal, type IDisposable, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import {
  RiStopCircleLine,
  RiTerminalBoxLine
} from '@remixicon/react'
import { useServerStore } from '@/store/serverStore'
import { useThemeStore } from '@/lib/theme/themeStore'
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
} from '@/terminal-protocol'
import { TERMINAL_FONT_FAMILY, terminalTheme } from '@/terminal/palette'
import { cn } from '@/lib/utils'

export interface TerminalPaneHandle {
  refit: () => void
  focus: () => void
  runCommand: (cmd: string) => void
}

interface TerminalPaneProps {
  name: string
  onStatus?: (payload: TerminalStatusPayload) => void
}

const CONNECT_TIMEOUT_MS = 12_000
const COARSE = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches)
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

function buildOpenChamberTerminalTheme(dark: boolean): ITheme {
  const base = terminalTheme(dark)
  if (typeof document === 'undefined') return base
  const cs = getComputedStyle(document.documentElement)
  const v = (name: string, fallback?: string) => cs.getPropertyValue(name).trim() || fallback
  return {
    ...base,
    background: v('--syntax-background', base.background),
    foreground: v('--surface-foreground', base.foreground),
    cursor: v('--primary-base', base.cursor),
    cursorAccent: v('--syntax-background', base.cursorAccent),
    selectionBackground: v('--interactive-selection', base.selectionBackground),
    red: v('--status-error', base.red),
    green: v('--status-success', base.green),
    yellow: v('--status-warning', base.yellow),
    blue: v('--status-info', base.blue)
  }
}

export const TerminalPane = forwardRef<TerminalPaneHandle, TerminalPaneProps>(function TerminalPane(
  { name, onStatus },
  ref
) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const session = useServerStore((s) => s.session)
  const clearSession = useServerStore((s) => s.clear)
  const themeId = useThemeStore((s) => s.theme.metadata.id)
  const themeMode = useThemeStore((s) => s.mode)

  const [slot, setSlot] = useState<TerminalSlot>(() => readStoredSlot(name))
  const [status, setStatus] = useState<TerminalStatus>('connecting')
  const [exitCode, setExitCode] = useState<number | null>(null)
  const [errorText, setErrorText] = useState('')
  const [reconnectAttempt, setReconnectAttempt] = useState(0)
  const [isOnline, setIsOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine)
  const [terminating, setTerminating] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)

  const termRef = useRef<Terminal | null>(null)
  const fitAddonRef = useRef<FitAddon | null>(null)
  const dataSubRef = useRef<IDisposable | null>(null)
  const resizeSubRef = useRef<IDisposable | null>(null)
  const socketRef = useRef<WebSocket | null>(null)
  const genRef = useRef(0)
  const readyRef = useRef(false)
  const mountedRef = useRef(false)
  const statusRef = useRef<TerminalStatus>('connecting')
  const terminatingRef = useRef(false)
  const slotRef = useRef<TerminalSlot>(slot)
  const nameRef = useRef(name)
  const retryTimerRef = useRef<number | undefined>(undefined)
  const readyTimerRef = useRef<number | undefined>(undefined)
  const fitFrameRef = useRef<number | undefined>(undefined)
  const lastSentSizeRef = useRef<TerminalSize | null>(null)
  const pendingCommandRef = useRef<string | null>(null)
  const onStatusRef = useRef(onStatus)

  onStatusRef.current = onStatus
  nameRef.current = name
  slotRef.current = slot
  statusRef.current = status
  terminatingRef.current = terminating

  const statusLabelFor = useCallback((st: TerminalStatus, online: boolean, code: number | null, terming: boolean) => {
    if (terming) return '正在结束终端…'
    switch (st) {
      case 'connecting':
        return '正在连接终端…'
      case 'ready':
        return '终端已连接'
      case 'reconnecting':
        return online ? '连接已断开 · 正在重连' : '网络已断开 · 等待恢复'
      case 'exited':
        return code === null ? '终端已退出' : `终端已退出（退出码 ${code}）`
      case 'taken':
        return '已被其他窗口接管'
      case 'error':
        return '终端连接失败'
      case 'unauthorized':
        return '登录已过期'
    }
  }, [])

  const updateStatus = useCallback(
    (next: TerminalStatus, codeOverride?: number | null, termingOverride?: boolean) => {
      statusRef.current = next
      setStatus(next)
      const label = statusLabelFor(
        next,
        typeof navigator === 'undefined' ? true : navigator.onLine,
        codeOverride !== undefined ? codeOverride : exitCode,
        termingOverride !== undefined ? termingOverride : terminatingRef.current
      )
      onStatusRef.current?.({ state: next, label })
    },
    [exitCode, statusLabelFor]
  )

  const setStdin = (enabled: boolean) => {
    if (!termRef.current) return
    try {
      termRef.current.options.disableStdin = !enabled
    } catch {
      // disposed
    }
  }

  const closeQuietly = (ws: WebSocket | null) => {
    if (!ws) return
    ws.onopen = null
    ws.onmessage = null
    ws.onclose = null
    try {
      ws.close(1000, 'client closed')
    } catch {
      // ignore
    }
  }

  const teardownSocket = useCallback(() => {
    genRef.current += 1
    if (retryTimerRef.current !== undefined) {
      window.clearTimeout(retryTimerRef.current)
      retryTimerRef.current = undefined
    }
    if (readyTimerRef.current !== undefined) {
      window.clearTimeout(readyTimerRef.current)
      readyTimerRef.current = undefined
    }
    const prev = socketRef.current
    socketRef.current = null
    readyRef.current = false
    lastSentSizeRef.current = null
    setStdin(false)
    closeQuietly(prev)
  }, [])

  const sendResize = useCallback((cols: number, rows: number) => {
    const ws = socketRef.current
    if (!readyRef.current || !ws || ws.readyState !== WebSocket.OPEN) return
    const size = clampTerminalSize(cols, rows)
    const last = lastSentSizeRef.current
    if (last && last.cols === size.cols && last.rows === size.rows) return
    try {
      ws.send(JSON.stringify({ type: 'resize', cols: size.cols, rows: size.rows } satisfies ClientFrame))
      lastSentSizeRef.current = size
    } catch {
      // reconnect handles close
    }
  }, [])

  const sendInput = useCallback((data: string) => {
    const ws = socketRef.current
    if (!data || statusRef.current !== 'ready' || !readyRef.current || terminatingRef.current || !ws || ws.readyState !== WebSocket.OPEN) {
      return
    }
    let frames: string[]
    try {
      frames = encodeInputFrames(data)
    } catch {
      return
    }
    const gen = genRef.current
    for (const frame of frames) {
      if (genRef.current !== gen || socketRef.current !== ws || ws.readyState !== WebSocket.OPEN) break
      try {
        ws.send(frame)
      } catch {
        ws.close()
        break
      }
    }
  }, [])

  const fitLayout = useCallback((): TerminalSize | null => {
    const term = termRef.current
    const fit = fitAddonRef.current
    const host = hostRef.current
    if (!term || !fit || !host) return null
    const rect = host.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) return null
    try {
      fit.fit()
      const size = clampTerminalSize(term.cols, term.rows)
      if (size.cols !== term.cols || size.rows !== term.rows) term.resize(size.cols, size.rows)
      return size
    } catch {
      return null
    }
  }, [])

  const fitNow = useCallback(() => {
    const size = fitLayout()
    if (size) sendResize(size.cols, size.rows)
  }, [fitLayout, sendResize])

  const focusIfDesktop = useCallback(() => {
    if (!COARSE) termRef.current?.focus()
  }, [])

  const destroyTerminal = useCallback(() => {
    dataSubRef.current?.dispose()
    resizeSubRef.current?.dispose()
    dataSubRef.current = null
    resizeSubRef.current = null
    termRef.current?.dispose()
    termRef.current = null
    fitAddonRef.current = null
    hostRef.current?.replaceChildren()
  }, [])

  const createTerminal = useCallback(() => {
    const host = hostRef.current
    if (!host) return
    destroyTerminal()
    const dark = useThemeStore.getState().mode === 'dark'
    const instance = new Terminal({
      allowProposedApi: false,
      convertEol: false,
      cursorBlink: true,
      cursorInactiveStyle: 'outline',
      cursorStyle: 'block',
      disableStdin: true,
      fontFamily: TERMINAL_FONT_FAMILY,
      fontSize: COARSE || window.innerWidth < 640 ? 13 : 13.5,
      lineHeight: 1.28,
      macOptionIsMeta: true,
      rightClickSelectsWord: true,
      scrollback: 5000,
      theme: buildOpenChamberTerminalTheme(dark)
    })
    const fit = new FitAddon()
    instance.loadAddon(fit)
    instance.open(host)
    termRef.current = instance
    fitAddonRef.current = fit
    dataSubRef.current = instance.onData(sendInput)
    resizeSubRef.current = instance.onResize(({ cols, rows }) => sendResize(cols, rows))
    fitLayout()
  }, [destroyTerminal, fitLayout, sendInput, sendResize])

  const openConnectionRef = useRef<() => void>(() => {})

  const scheduleReconnect = useCallback(() => {
    if (!mountedRef.current) return
    if (!useServerStore.getState().session) {
      updateStatus('unauthorized')
      return
    }
    if (retryTimerRef.current !== undefined) window.clearTimeout(retryTimerRef.current)
    if (readyTimerRef.current !== undefined) window.clearTimeout(readyTimerRef.current)
    readyRef.current = false
    setStdin(false)
    setReconnectAttempt((prev) => {
      const next = prev + 1
      retryTimerRef.current = window.setTimeout(() => {
        retryTimerRef.current = undefined
        if (mountedRef.current && statusRef.current === 'reconnecting') {
          openConnectionRef.current()
        }
      }, reconnectDelayMs(next))
      return next
    })
    updateStatus('reconnecting')
  }, [updateStatus])

  const openConnection = useCallback(() => {
    if (!mountedRef.current) return
    const tok = useServerStore.getState().session
    if (!tok) {
      updateStatus('unauthorized')
      return
    }
    teardownSocket()
    const gen = genRef.current
    setConfirmOpen(false)
    updateStatus('connecting')

    let ws: WebSocket
    try {
      ws = new WebSocket(terminalSocketUrl(nameRef.current, slotRef.current))
    } catch {
      scheduleReconnect()
      return
    }
    socketRef.current = ws

    ws.onopen = () => {
      if (genRef.current !== gen || socketRef.current !== ws) return
      const size = fitLayout() ?? clampTerminalSize(termRef.current?.cols ?? DEFAULT_COLS, termRef.current?.rows ?? DEFAULT_ROWS)
      lastSentSizeRef.current = size
      try {
        ws.send(JSON.stringify({ type: 'auth', session: tok, cols: size.cols, rows: size.rows } satisfies ClientFrame))
      } catch {
        socketRef.current = null
        closeQuietly(ws)
        scheduleReconnect()
        return
      }
      if (readyTimerRef.current !== undefined) window.clearTimeout(readyTimerRef.current)
      readyTimerRef.current = window.setTimeout(() => {
        if (genRef.current === gen && socketRef.current === ws) {
          socketRef.current = null
          closeQuietly(ws)
          scheduleReconnect()
        }
      }, CONNECT_TIMEOUT_MS)
    }

    ws.onmessage = (event: MessageEvent) => {
      if (genRef.current !== gen || socketRef.current !== ws || typeof event.data !== 'string') return
      const frame = parseServerFrame(event.data)
      if (!frame) return
      switch (frame.type) {
        case 'ready':
          if (readyTimerRef.current !== undefined) {
            window.clearTimeout(readyTimerRef.current)
            readyTimerRef.current = undefined
          }
          setReconnectAttempt(0)
          setExitCode(null)
          setErrorText('')
          setTerminating(false)
          terminatingRef.current = false
          readyRef.current = false
          try {
            createTerminal()
          } catch (e) {
            setErrorText((e as Error).message || '终端初始化失败')
            teardownSocket()
            updateStatus('error')
            return
          }
          readyRef.current = true
          setStdin(true)
          fitNow()
          updateStatus('ready', null, false)
          if (pendingCommandRef.current) {
            const pending = pendingCommandRef.current
            pendingCommandRef.current = null
            sendInput(pending)
          }
          if (!document.hidden) focusIfDesktop()
          break
        case 'output':
          if (readyRef.current) termRef.current?.write(frame.data)
          break
        case 'exit':
          setTerminating(false)
          terminatingRef.current = false
          setExitCode(frame.code)
          teardownSocket()
          updateStatus('exited', frame.code, false)
          break
        case 'taken':
          setTerminating(false)
          terminatingRef.current = false
          teardownSocket()
          updateStatus('taken', null, false)
          break
        case 'error':
          setTerminating(false)
          terminatingRef.current = false
          if (frame.reason === 'unauthorized') {
            teardownSocket()
            updateStatus('unauthorized', null, false)
            clearSession()
            return
          }
          setErrorText(frame.message || '终端服务返回错误')
          teardownSocket()
          updateStatus('error', null, false)
          break
      }
    }

    ws.onclose = () => {
      if (genRef.current !== gen || socketRef.current !== ws) return
      socketRef.current = null
      if (readyTimerRef.current !== undefined) {
        window.clearTimeout(readyTimerRef.current)
        readyTimerRef.current = undefined
      }
      readyRef.current = false
      setStdin(false)
      if (terminatingRef.current) {
        setTerminating(false)
        terminatingRef.current = false
        setExitCode(null)
        updateStatus('exited', null, false)
        return
      }
      if (statusRef.current === 'ready' || statusRef.current === 'connecting') {
        scheduleReconnect()
      }
    }
  }, [clearSession, createTerminal, fitLayout, fitNow, focusIfDesktop, scheduleReconnect, teardownSocket, updateStatus])

  openConnectionRef.current = openConnection

  const runCommand = useCallback(
    (cmd: string) => {
      const line = cmd.replace(/[\r\n]+$/, '')
      if (!line) return
      const payload = `${line}\r`
      const ws = socketRef.current
      if (
        statusRef.current === 'ready' &&
        readyRef.current &&
        !terminatingRef.current &&
        ws &&
        ws.readyState === WebSocket.OPEN
      ) {
        sendInput(payload)
        focusIfDesktop()
        return
      }
      pendingCommandRef.current = payload
    },
    [focusIfDesktop, sendInput]
  )

  useImperativeHandle(ref, () => ({
    refit: fitNow,
    focus: focusIfDesktop,
    runCommand
  }))

  // Update xterm colors live whenever OpenChamber theme preset or mode changes
  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = buildOpenChamberTerminalTheme(themeMode === 'dark')
    }
  }, [themeId, themeMode])

  useEffect(() => {
    mountedRef.current = true
    createTerminal()

    const scheduleFit = () => {
      if (fitFrameRef.current !== undefined) return
      fitFrameRef.current = window.requestAnimationFrame(() => {
        fitFrameRef.current = undefined
        fitNow()
      })
    }

    const onOnline = () => {
      setIsOnline(true)
      if (statusRef.current === 'reconnecting') openConnection()
    }
    const onOffline = () => setIsOnline(false)

    window.addEventListener('resize', scheduleFit)
    window.visualViewport?.addEventListener('resize', scheduleFit)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)

    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined' && hostRef.current) {
      ro = new ResizeObserver(scheduleFit)
      ro.observe(hostRef.current)
    }

    openConnection()

    return () => {
      mountedRef.current = false
      pendingCommandRef.current = null
      teardownSocket()
      if (fitFrameRef.current !== undefined) window.cancelAnimationFrame(fitFrameRef.current)
      ro?.disconnect()
      window.removeEventListener('resize', scheduleFit)
      window.visualViewport?.removeEventListener('resize', scheduleFit)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      destroyTerminal()
    }
  }, [name])

  useEffect(() => {
    if (!session && mountedRef.current) {
      teardownSocket()
      updateStatus('unauthorized')
    }
  }, [session, teardownSocket, updateStatus])

  const selectSlot = (next: TerminalSlot) => {
    if (next === slotRef.current) return
    setSlot(next)
    slotRef.current = next
    saveStoredSlot(name, next)
    setConfirmOpen(false)
    setTerminating(false)
    setExitCode(null)
    setErrorText('')
    setReconnectAttempt(0)
    teardownSocket()
    createTerminal()
    openConnection()
  }

  const retryNow = () => {
    setConfirmOpen(false)
    setTerminating(false)
    setExitCode(null)
    setErrorText('')
    setReconnectAttempt(0)
    openConnection()
  }

  const confirmTerminate = () => {
    setConfirmOpen(false)
    pendingCommandRef.current = null
    const ws = socketRef.current
    if (statusRef.current !== 'ready' || terminatingRef.current || !readyRef.current || !ws || ws.readyState !== WebSocket.OPEN) {
      return
    }
    setTerminating(true)
    terminatingRef.current = true
    setStdin(false)
    try {
      ws.send(JSON.stringify({ type: 'terminate' } satisfies ClientFrame))
    } catch {
      setTerminating(false)
      terminatingRef.current = false
      setStdin(true)
      ws.close()
    }
  }

  const sendAuxKey = (seq: string) => {
    if (statusRef.current !== 'ready' || !readyRef.current || terminatingRef.current) return
    sendInput(seq)
    termRef.current?.focus()
  }

  return (
    <section className="flex flex-col flex-1 w-full h-full min-h-0 bg-[var(--syntax-background)]">
      {/* Slot Toolbar */}
      <div className="flex items-center justify-between gap-2 shrink-0 h-9 px-3 border-b border-[var(--oc-edge-muted)] bg-[var(--surface-muted)]/60">
        <div className="flex items-center gap-2 min-w-0">
          <RiTerminalBoxLine className="w-3.5 h-3.5 text-[var(--surface-muted-foreground)] shrink-0" />
          <span className="text-[11px] text-[var(--surface-muted-foreground)] shrink-0">槽位</span>
          <div className="inline-flex items-center gap-0.5 p-0.5 rounded-[calc(0.4375rem*var(--oc-corners,1))] bg-[var(--surface-elevated)] border border-[var(--oc-edge-muted)]">
            {TERMINAL_SLOTS.map((n) => (
              <button
                key={n}
                type="button"
                aria-pressed={slot === n}
                onClick={() => selectSlot(n)}
                className={cn(
                  'w-6 h-5 rounded-[calc(0.3125rem*var(--oc-corners,1))] text-[11px] font-mono cursor-pointer transition-colors',
                  slot === n
                    ? 'bg-[var(--surface-background)] text-[var(--surface-foreground)] font-semibold shadow-[var(--oc-elevation-button)]'
                    : 'text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)]'
                )}
              >
                {n}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          disabled={status !== 'ready' || terminating}
          onClick={() => setConfirmOpen(true)}
          className="oc-button oc-button-danger h-6 px-2 text-[11px]"
        >
          <RiStopCircleLine className="w-3.5 h-3.5" />
          <span>结束</span>
        </button>
      </div>

      {/* Status Notice Banner */}
      {status !== 'ready' && (
        <div
          className="flex flex-wrap items-center gap-2.5 shrink-0 px-3 py-2 border-b border-[var(--oc-edge-muted)] bg-[var(--surface-elevated)]/70"
          role={status === 'error' || status === 'unauthorized' ? 'alert' : 'status'}
        >
          <span
            className={cn(
              'w-2 h-2 rounded-full shrink-0',
              status === 'connecting' && 'bg-[var(--primary-base)] animate-pulse',
              (status === 'reconnecting' || status === 'taken') && 'bg-[var(--status-warning)]',
              (status === 'error' || status === 'unauthorized') && 'bg-[var(--status-error)]',
              status === 'exited' && 'bg-[var(--surface-muted-foreground)]'
            )}
          />
          <div className="flex-1 min-w-0 text-xs">
            <p className="m-0 font-medium text-[var(--surface-foreground)]">
              {status === 'connecting' && `正在连接槽位 ${slot}…`}
              {status === 'reconnecting' &&
                (isOnline ? `连接已断开，正在重连（第 ${reconnectAttempt} 次）` : '网络已断开，等待恢复')}
              {status === 'exited' && (exitCode === null ? '终端进程已结束' : `终端进程已退出（退出码 ${exitCode}）`)}
              {status === 'taken' && '终端已在其他窗口接管'}
              {status === 'error' && `终端连接失败：${errorText || '服务返回错误'}`}
              {status === 'unauthorized' && '登录已过期，请重新登录'}
            </p>
          </div>
          {status !== 'connecting' && status !== 'unauthorized' && (
            <button type="button" onClick={retryNow} className="oc-button h-6 text-[11px] shrink-0">
              {status === 'exited' ? '重新打开' : status === 'taken' ? '在此接管' : '重试'}
            </button>
          )}
        </div>
      )}

      {/* Terminal Stage */}
      <div className="relative flex-1 min-h-0">
        <div className="absolute inset-0 p-2.5">
          <div ref={hostRef} className="w-full h-full overflow-hidden" />
        </div>
      </div>

      {/* Aux Keys for Touch / Narrow */}
      <div className="flex lg:hidden gap-1 px-2 py-1.5 overflow-x-auto border-t border-[var(--oc-edge-muted)] bg-[var(--surface-muted)] shrink-0">
        {AUX_KEYS.map((key) => (
          <button
            key={key.label}
            type="button"
            disabled={status !== 'ready' || terminating}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => sendAuxKey(key.seq)}
            className="h-7 px-2 rounded border border-[var(--oc-edge)] bg-[var(--surface-background)] text-[11px] font-mono text-[var(--surface-foreground)] disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {key.label}
          </button>
        ))}
      </div>

      {/* Terminate Confirm */}
      <Dialog.Root open={confirmOpen} onOpenChange={setConfirmOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]" />
          <Dialog.Content className="oc-glass-popover fixed left-1/2 top-1/2 z-50 w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 p-5 border border-[var(--oc-edge)]">
            <Dialog.Title className="text-sm font-semibold text-[var(--surface-foreground)] m-0">
              结束终端
            </Dialog.Title>
            <Dialog.Description className="mt-2 text-xs text-[var(--surface-muted-foreground)] leading-relaxed">
              确定结束槽位 {slot} 的终端进程吗？正在运行的任务会被中断，未保存的工作可能丢失。
            </Dialog.Description>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setConfirmOpen(false)} className="oc-button">
                取消
              </button>
              <button type="button" onClick={confirmTerminate} className="oc-button oc-button-danger">
                确认结束
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  )
})
