import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useChatStream } from '@/chat/useChatStream'
import { SessionSidebar } from '@/components/chat/SessionSidebar'
import { ChatPane, type ChatPaneHandle } from '@/components/chat/ChatPane'
import {
  WORK_STATUS_REQUIRED_WIDTH,
  WorkStatusSidebar
} from '@/components/chat/WorkStatusSidebar'
import { WorkbenchHeader } from '@/components/layout/WorkbenchHeader'
import { ContextPanelRail } from '@/components/layout/ContextPanelRail'
import { CommandPalette } from '@/components/ui/CommandPalette'
import { SettingsModal } from '@/components/ui/SettingsModal'
import { HostMountModal } from '@/components/workbench/HostMountModal'
import { WorkbenchDock, type DockOpenRequest, type WorkbenchDockHandle } from '@/components/workbench/WorkbenchDock'
import { useServerStore } from '@/store/serverStore'
import {
  useWorkbenchUiStore,
  type DockTab,
  type SettingsTab,
  type WorkStatusSectionId
} from '@/store/workbenchUiStore'
import type { TerminalStatusPayload } from '@/terminal-protocol'
import { PROVIDER_LABELS, type ProviderId } from '@/chat-protocol'
import { computeSessionTelemetry } from '@/chat/usageTelemetry'
import { cn } from '@/lib/utils'

interface WorkbenchPageProps {
  instanceName: string
  onGoBack: () => void
  onRequestLogout: () => void
}

type MobileView = 'chat' | DockTab

const DESKTOP_MIN = 1024
const MOBILE_TABS: readonly { id: MobileView; label: string }[] = [
  { id: 'chat', label: '对话' },
  { id: 'status', label: '上下文' },
  { id: 'git', label: 'Git' },
  { id: 'files', label: '文件' },
  { id: 'terminal', label: '终端' },
  { id: 'preview', label: '预览' }
]

export function WorkbenchPage({ instanceName, onGoBack, onRequestLogout }: WorkbenchPageProps) {
  const instances = useServerStore((s) => s.instances)
  const refreshing = useServerStore((s) => s.refreshing)
  const refresh = useServerStore((s) => s.refresh)

  const sidebarOpen = useWorkbenchUiStore((s) => s.sidebarOpen)
  const sidebarWidth = useWorkbenchUiStore((s) => s.sidebarWidth)
  const dockOpen = useWorkbenchUiStore((s) => s.dockOpen)
  const dockExpanded = useWorkbenchUiStore((s) => s.dockExpanded)
  const dockPosition = useWorkbenchUiStore((s) => s.dockPosition)
  const dockTab = useWorkbenchUiStore((s) => s.dockTab)
  const dockRightWidth = useWorkbenchUiStore((s) => s.dockRightWidth)
  const dockBottomHeight = useWorkbenchUiStore((s) => s.dockBottomHeight)
  const settingsOpen = useWorkbenchUiStore((s) => s.settingsOpen)
  const settingsTab = useWorkbenchUiStore((s) => s.settingsTab)
  const workStatusOpen = useWorkbenchUiStore((s) => s.workStatusOpen)
  const workStatusOverlayOpen = useWorkbenchUiStore((s) => s.workStatusOverlayOpen)
  const workStatusHiddenSections = useWorkbenchUiStore((s) => s.workStatusHiddenSections)

  const setSidebarOpen = useWorkbenchUiStore((s) => s.setSidebarOpen)
  const setSidebarWidth = useWorkbenchUiStore((s) => s.setSidebarWidth)
  const setDockOpen = useWorkbenchUiStore((s) => s.setDockOpen)
  const toggleDockExpanded = useWorkbenchUiStore((s) => s.toggleDockExpanded)
  const toggleDockPosition = useWorkbenchUiStore((s) => s.toggleDockPosition)
  const setDockTab = useWorkbenchUiStore((s) => s.setDockTab)
  const setDockRightWidth = useWorkbenchUiStore((s) => s.setDockRightWidth)
  const setDockBottomHeight = useWorkbenchUiStore((s) => s.setDockBottomHeight)
  const setCommandPaletteOpen = useWorkbenchUiStore((s) => s.setCommandPaletteOpen)
  const setSettingsOpen = useWorkbenchUiStore((s) => s.setSettingsOpen)
  const setWorkStatusOpen = useWorkbenchUiStore((s) => s.setWorkStatusOpen)
  const setWorkStatusOverlayOpen = useWorkbenchUiStore((s) => s.setWorkStatusOverlayOpen)
  const setWorkStatusSectionExpanded = useWorkbenchUiStore((s) => s.setWorkStatusSectionExpanded)
  const setWorkStatusSectionVisible = useWorkbenchUiStore((s) => s.setWorkStatusSectionVisible)

  const chat = useChatStream(instanceName)

  const dockRef = useRef<WorkbenchDockHandle | null>(null)
  const chatPaneRef = useRef<ChatPaneHandle | null>(null)
  const chatFrameRef = useRef<HTMLDivElement | null>(null)
  const openSeqRef = useRef(0)

  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280
  )
  const [viewportHeight, setViewportHeight] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight : 800
  )
  const [chatFrameWidth, setChatFrameWidth] = useState(() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
    const initialRight = dockOpen && dockPosition === 'right' ? dockRightWidth : 0
    return Math.max(320, vw - (sidebarOpen ? sidebarWidth : 0) - initialRight - 48)
  })
  const [mountedTabs, setMountedTabs] = useState<Record<DockTab, boolean>>(() => ({
    status: true,
    files: dockOpen && dockTab === 'files',
    git: dockOpen && dockTab === 'git',
    preview: dockOpen && dockTab === 'preview',
    terminal: false
  }))
  const [mobileView, setMobileView] = useState<MobileView>('chat')
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false)
  const [filesOpenFile, setFilesOpenFile] = useState<DockOpenRequest | null>(null)
  const [gitOpenRoot, setGitOpenRoot] = useState<DockOpenRequest | null>(null)
  const [previewOpenFile, setPreviewOpenFile] = useState<DockOpenRequest | null>(null)
  const [dirtyCount, setDirtyCount] = useState(0)
  const [mountModalOpen, setMountModalOpen] = useState(false)
  const [mountRevision, setMountRevision] = useState(0)
  const [terminalStatus, setTerminalStatus] = useState<TerminalStatusPayload>({
    state: 'connecting',
    label: '终端未启动'
  })
  const [dragging, setDragging] = useState<'sidebar' | 'right' | 'bottom' | null>(null)

  const isDesktop = viewportWidth >= DESKTOP_MIN
  const workStatusFits = isDesktop && chatFrameWidth >= WORK_STATUS_REQUIRED_WIDTH
  const workStatusDockedVisible = isDesktop && workStatusFits && workStatusOpen
  const workStatusOverlayVisible = isDesktop && !workStatusFits && workStatusOverlayOpen
  const workStatusActive = isDesktop
    ? workStatusDockedVisible || workStatusOverlayVisible
    : mobileView === 'status'
  const showHeaderContextUsage =
    !workStatusActive || workStatusHiddenSections.includes('session')

  const instance = useMemo(
    () => instances.find((item) => item.name === instanceName),
    [instances, instanceName]
  )
  const desktopUrl = instance && instance.status === 'ready' ? `http://127.0.0.1:${instance.port}/` : ''

  const telemetry = useMemo(
    () => computeSessionTelemetry(chat.turns, chat.activeProvider, chat.activeModel),
    [chat.activeModel, chat.activeProvider, chat.turns]
  )

  const globalStatusLabel = useMemo(() => {
    if (dockOpen && dockTab === 'terminal' && mountedTabs.terminal) {
      return terminalStatus.label
    }
    return chat?.statusText || '正在连接…'
  }, [dockOpen, dockTab, mountedTabs.terminal, terminalStatus.label, chat?.statusText])

  const globalStatusTone = useMemo<'ready' | 'busy' | 'error'>(() => {
    if (dockOpen && dockTab === 'terminal' && mountedTabs.terminal) {
      if (terminalStatus.state === 'ready') return 'ready'
      if (terminalStatus.state === 'connecting' || terminalStatus.state === 'reconnecting') return 'busy'
      return 'error'
    }
    if (chat?.connState === 'ready') return chat?.turnActive || chat?.streaming ? 'busy' : 'ready'
    if (chat?.connState === 'connecting' || chat?.connecting) return 'busy'
    return 'error'
  }, [dockOpen, dockTab, mountedTabs.terminal, terminalStatus.state, chat?.connState, chat?.turnActive, chat?.streaming, chat?.connecting])

  useEffect(() => {
    const prevTitle = document.title
    document.title = `${instanceName || '工作台'} | FarHaven`
    void refresh()
    return () => {
      document.title = prevTitle
    }
  }, [instanceName, refresh])

  useEffect(() => {
    const sync = () => {
      setViewportWidth(Math.round(window.visualViewport?.width ?? window.innerWidth))
      setViewportHeight(Math.round(window.visualViewport?.height ?? window.innerHeight))
    }
    window.addEventListener('resize', sync)
    window.visualViewport?.addEventListener('resize', sync)
    return () => {
      window.removeEventListener('resize', sync)
      window.visualViewport?.removeEventListener('resize', sync)
    }
  }, [])

  useEffect(() => {
    if (!isDesktop) return
    const el = chatFrameRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const measure = (w: number) => {
      if (w > 0) setChatFrameWidth(Math.round(w))
    }
    measure(el.getBoundingClientRect().width)
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) measure(entry.contentRect.width)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [isDesktop])

  useEffect(() => {
    if (workStatusFits && workStatusOverlayOpen) {
      setWorkStatusOverlayOpen(false)
    }
  }, [workStatusFits, workStatusOverlayOpen, setWorkStatusOverlayOpen])

  useEffect(() => {
    setFilesOpenFile(null)
    setGitOpenRoot(null)
    setPreviewOpenFile(null)
    setDirtyCount(0)
    setTerminalStatus({ state: 'connecting', label: '终端未启动' })
    setMountedTabs((prev) => ({ ...prev, terminal: false }))
  }, [instanceName])

  const ensureMounted = useCallback((tab: DockTab) => {
    setMountedTabs((prev) => (prev[tab] ? prev : { ...prev, [tab]: true }))
  }, [])

  const openDockTab = useCallback(
    (tab: DockTab, toggleIfActive = false) => {
      if (!isDesktop) {
        ensureMounted(tab)
        setMobileView(tab)
        if (tab === 'terminal') {
          window.requestAnimationFrame(() => dockRef.current?.refitTerminal())
        }
        return
      }
      ensureMounted(tab)
      setDockTab(tab, toggleIfActive)
      if (tab === 'terminal') {
        window.requestAnimationFrame(() => {
          dockRef.current?.refitTerminal()
          dockRef.current?.focusTerminal()
        })
      }
    },
    [ensureMounted, isDesktop, setDockTab]
  )

  const handleToggleSidebar = useCallback(() => {
    if (!isDesktop) {
      setMobileDrawerOpen((v) => !v)
      return
    }
    setSidebarOpen(!sidebarOpen)
  }, [isDesktop, setSidebarOpen, sidebarOpen])

  const handleToggleWorkStatus = useCallback(() => {
    if (!isDesktop) {
      setMobileView((prev) => (prev === 'status' ? 'chat' : 'status'))
      return
    }
    if (workStatusFits) {
      setWorkStatusOpen(!workStatusOpen)
      return
    }
    setWorkStatusOverlayOpen(!workStatusOverlayOpen)
  }, [
    isDesktop,
    setWorkStatusOpen,
    setWorkStatusOverlayOpen,
    workStatusFits,
    workStatusOpen,
    workStatusOverlayOpen
  ])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === '.') {
        event.preventDefault()
        handleToggleWorkStatus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleToggleWorkStatus])

  const handleCreateSession = useCallback(
    (provider?: ProviderId) => {
      const used = new Set(chat.sessions.map((item) => item.title.trim()))
      let title = `会话 ${chat.sessions.length + 1}`
      for (let i = 2; i <= chat.sessions.length + 3; i += 1) {
        const candidate = `会话 ${i}`
        if (!used.has(candidate)) {
          title = candidate
          break
        }
      }
      chat.createSession(title, provider ?? chat.activeProvider)
    },
    [chat]
  )

  const handleSwitchOrCreateProvider = useCallback(
    (target: ProviderId) => {
      if (target === chat.activeProvider) return
      if (chat.turns.length === 0 && !chat.turnActive) {
        chat.selectProvider(target)
      } else {
        handleCreateSession(target)
      }
    },
    [chat, handleCreateSession]
  )

  const handleOpenSettings = useCallback(
    (tab: SettingsTab = 'general') => {
      setSettingsOpen(true, tab)
    },
    [setSettingsOpen]
  )

  const handleOpenWorkStatusSection = useCallback(
    (section: WorkStatusSectionId) => {
      setWorkStatusSectionVisible(section, true)
      setWorkStatusSectionExpanded(section, true)
      if (!isDesktop) {
        ensureMounted('status')
        setMobileView('status')
        return
      }
      if (workStatusFits) setWorkStatusOpen(true)
      else setWorkStatusOverlayOpen(true)
    },
    [
      ensureMounted,
      isDesktop,
      setWorkStatusOpen,
      setWorkStatusOverlayOpen,
      setWorkStatusSectionExpanded,
      setWorkStatusSectionVisible,
      workStatusFits
    ]
  )

  const handleRunTerminalCommand = useCallback(
    (cmd: string) => {
      if (!isDesktop) {
        ensureMounted('terminal')
        setMobileView('terminal')
        window.requestAnimationFrame(() => {
          dockRef.current?.refitTerminal()
          dockRef.current?.runCommand(cmd)
        })
        return
      }
      ensureMounted('terminal')
      setDockTab('terminal', false)
      window.requestAnimationFrame(() => {
        dockRef.current?.refitTerminal()
        dockRef.current?.focusTerminal()
        dockRef.current?.runCommand(cmd)
      })
    },
    [ensureMounted, isDesktop, setDockTab]
  )

  const handleInsertComposerText = useCallback(
    (snippet: string) => {
      const current = chat.draft
      const needsSpace = current.length > 0 && !/\s$/.test(current)
      chat.setDraft(`${current}${needsSpace ? ' ' : ''}${snippet}`)
      if (!isDesktop) setMobileView('chat')
      window.requestAnimationFrame(() => chatPaneRef.current?.focusComposer())
    },
    [chat, isDesktop]
  )

  const handleJumpToTurn = useCallback((turnId: string) => {
    const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(turnId) : turnId
    const el = document.querySelector(`[data-turn-id="${escaped}"]`)
    if (el && 'scrollIntoView' in el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [])

  const nextReq = (path: string): DockOpenRequest => {
    openSeqRef.current += 1
    return { path, seq: openSeqRef.current }
  }

  const openFiles = useCallback(
    (path: string) => {
      setFilesOpenFile(nextReq(path))
      openDockTab('files', false)
    },
    [openDockTab]
  )

  const openGit = useCallback(
    (path: string) => {
      setGitOpenRoot(nextReq(path))
      openDockTab('git', false)
    },
    [openDockTab]
  )

  const openPreview = useCallback(
    (path: string) => {
      setPreviewOpenFile(nextReq(path))
      openDockTab('preview', false)
    },
    [openDockTab]
  )

  const startResize = (kind: 'sidebar' | 'right' | 'bottom', e: React.PointerEvent) => {
    e.preventDefault()
    setDragging(kind)
    const startX = e.clientX
    const startY = e.clientY
    const initialSidebar = sidebarWidth
    const initialRight = dockRightWidth
    const initialBottom = dockBottomHeight

    const onMove = (ev: PointerEvent) => {
      if (kind === 'sidebar') {
        setSidebarWidth(initialSidebar + (ev.clientX - startX))
      } else if (kind === 'right') {
        const maxRight = Math.max(
          340,
          Math.min(Math.round(viewportWidth * 0.65), viewportWidth - 360 - (sidebarOpen ? sidebarWidth : 0))
        )
        setDockRightWidth(Math.min(maxRight, initialRight - (ev.clientX - startX)))
      } else {
        const maxBottom = Math.max(200, Math.round(viewportHeight * 0.6))
        setDockBottomHeight(Math.min(maxBottom, initialBottom - (ev.clientY - startY)))
      }
    }

    const onUp = () => {
      setDragging(null)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      if (dockTab === 'terminal') {
        window.requestAnimationFrame(() => dockRef.current?.refitTerminal())
      }
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const maxRightWidth = Math.max(340, Math.round(viewportWidth * 0.62))
  const effectiveRightWidth = dockExpanded
    ? Math.min(maxRightWidth, Math.max(540, Math.round(viewportWidth * 0.52)))
    : Math.min(maxRightWidth, dockRightWidth)
  const effectiveBottomHeight = Math.min(
    Math.max(200, Math.round(viewportHeight * 0.6)),
    dockBottomHeight
  )

  const paletteProviders = useMemo(
    () => (chat?.providers ?? []).map((p) => ({ id: p.id, label: p.label })),
    [chat?.providers]
  )

  const workStatusProps = useMemo(
    () => ({
      instanceName,
      activeSessionTitle: chat?.activeSessionTitle,
      statusText: chat?.statusText || '正在连接…',
      turnActive: Boolean(chat?.turnActive),
      activeProvider: chat.activeProvider,
      activeModel: chat.activeModel,
      providers: chat.providers,
      telemetry,
      onSelectProvider: handleSwitchOrCreateProvider,
      onRefreshProviders: chat.refreshProviders,
      onOpenFile: openFiles,
      onOpenGit: openGit,
      onJumpToTurn: handleJumpToTurn
    }),
    [
      chat.activeModel,
      chat.activeProvider,
      chat?.activeSessionTitle,
      chat.providers,
      chat.refreshProviders,
      chat?.statusText,
      chat?.turnActive,
      handleJumpToTurn,
      handleSwitchOrCreateProvider,
      instanceName,
      openFiles,
      openGit,
      telemetry
    ]
  )

  const headerElement = (
    <WorkbenchHeader
      instanceName={instanceName}
      activeSessionTitle={chat?.activeSessionTitle}
      providerLabel={PROVIDER_LABELS[chat.activeProvider]}
      providers={chat.providers}
      hasTurns={chat.turns.length > 0}
      telemetry={telemetry}
      statusLabel={globalStatusLabel}
      statusTone={globalStatusTone}
      desktopUrl={desktopUrl}
      sidebarOpen={isDesktop ? sidebarOpen : mobileDrawerOpen}
      workStatusOpen={workStatusActive}
      showHeaderContextUsage={showHeaderContextUsage}
      showReconnect={chat?.connState === 'offline' || chat?.connState === 'error' || Boolean(chat?.remoteBusy)}
      canReset={Boolean(chat?.canReset)}
      mountConfig={instance?.mount}
      remounting={instance?.job === 'remounting'}
      onOpenMount={() => setMountModalOpen(true)}
      onGoBack={onGoBack}
      onToggleSidebar={handleToggleSidebar}
      onCreateSession={handleCreateSession}
      onOpenContextDashboard={() => openDockTab('status', true)}
      onToggleWorkStatus={handleToggleWorkStatus}
      onReconnect={chat?.reconnect}
      onResetSession={chat?.resetSession}
      onRefresh={() => void refresh()}
      onOpenSettings={handleOpenSettings}
    />
  )

  return (
    <div
      className={cn(
        'oc-workspace flex h-dvh w-full overflow-hidden text-[var(--surface-foreground)]',
        isDesktop ? 'flex-row' : 'flex-col',
        dragging && 'select-none'
      )}
    >
      {isDesktop ? (
        <>
          {/* Full-Height Left Sidebar */}
          {sidebarOpen && (
            <>
              <div
                className="h-full min-h-0 shrink-0 overflow-hidden"
                style={{ width: sidebarWidth }}
              >
                <SessionSidebar
                  chat={chat}
                  onToggleSidebar={handleToggleSidebar}
                  onOpenSettings={handleOpenSettings}
                />
              </div>
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="调整会话栏宽度"
                onPointerDown={(e) => startResize('sidebar', e)}
                className="group relative flex w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-transparent"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'h-10 w-[2px] rounded-full transition-colors',
                    dragging === 'sidebar'
                      ? 'bg-[var(--primary-base)]'
                      : 'bg-transparent group-hover:bg-[color-mix(in_srgb,var(--surface-foreground)_18%,transparent)]'
                  )}
                />
              </div>
            </>
          )}

          {/* Right Column: 40px Header + [Main Chat Card | Optional Dock Card | 40px Rail] */}
          <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden', !sidebarOpen && 'pl-2')}>
            {headerElement}

            <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden pb-2">
              {/* Center Chat + optional Bottom Dock */}
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                <div
                  ref={chatFrameRef}
                  className="oc-chat-frame oc-workspace-panel relative flex min-h-0 min-w-0 flex-1 flex-row"
                >
                  <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                    <ChatPane
                      ref={chatPaneRef}
                      chat={chat}
                      instanceName={instanceName}
                      onOpenFile={openFiles}
                      onOpenDockTab={(tab) => openDockTab(tab, false)}
                      onOpenWorkStatusSection={handleOpenWorkStatusSection}
                      onSwitchOrCreateProvider={handleSwitchOrCreateProvider}
                      onRunTerminalCommand={handleRunTerminalCommand}
                      onJumpToTurn={handleJumpToTurn}
                    />
                  </div>
                  <WorkStatusSidebar
                    instanceName={instanceName}
                    visible={workStatusFits ? workStatusDockedVisible : workStatusOverlayVisible}
                    overlay={!workStatusFits}
                    turnActive={Boolean(chat?.turnActive)}
                    activeProvider={chat.activeProvider}
                    activeModel={chat.activeModel}
                    providers={chat.providers}
                    catalog={chat.catalogs[chat.activeProvider]}
                    catalogLoading={chat.catalogLoading}
                    extensionPendingKey={chat.extensionPendingKey}
                    extensionNotice={chat.extensionNotice}
                    telemetry={telemetry}
                    hasTurns={chat.turns.length > 0}
                    onSelectProvider={handleSwitchOrCreateProvider}
                    onRefreshProviders={chat.refreshProviders}
                    onRefreshCatalog={chat.refreshCatalog}
                    onExtensionAction={chat.runExtensionAction}
                    onClearExtensionNotice={chat.clearExtensionNotice}
                    onInsertText={handleInsertComposerText}
                    onOpenDockTab={(tab) => openDockTab(tab, false)}
                    onOpenFile={openFiles}
                    onOpenGit={openGit}
                    onJumpToTurn={handleJumpToTurn}
                    onRequestCloseOverlay={() => setWorkStatusOverlayOpen(false)}
                  />
                </div>

                {dockOpen && dockPosition === 'bottom' && (
                  <>
                    <div
                      role="separator"
                      aria-orientation="horizontal"
                      aria-label="调整底部面板高度"
                      onPointerDown={(e) => startResize('bottom', e)}
                      className="group relative flex h-2 shrink-0 cursor-row-resize items-center justify-center bg-transparent"
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          'h-[2px] w-10 rounded-full transition-colors',
                          dragging === 'bottom'
                            ? 'bg-[var(--primary-base)]'
                            : 'bg-transparent group-hover:bg-[color-mix(in_srgb,var(--surface-foreground)_18%,transparent)]'
                        )}
                      />
                    </div>
                    <div
                      className="oc-panel-edge oc-workspace-panel flex min-h-0 w-full shrink-0 flex-col"
                      style={{ height: effectiveBottomHeight }}
                    >
                      <WorkbenchDock
                        ref={dockRef}
                        name={instanceName}
                        activeTab={dockTab}
                        position="bottom"
                        expanded={dockExpanded}
                        mountedTabs={mountedTabs}
                        filesOpenFile={filesOpenFile}
                        gitOpenRoot={gitOpenRoot}
                        previewOpenFile={previewOpenFile}
                        dirtyCount={dirtyCount}
                        mountRevision={mountRevision}
                        terminalStatus={terminalStatus}
                        onSelectTab={(tab) => openDockTab(tab, false)}
                        onToggleExpanded={toggleDockExpanded}
                        onTogglePosition={toggleDockPosition}
                        onClose={() => setDockOpen(false)}
                        onOpenFiles={openFiles}
                        onOpenGit={openGit}
                        onOpenPreview={openPreview}
                        onTerminalStatus={setTerminalStatus}
                        onDirtyCount={setDirtyCount}
                        workStatus={workStatusProps}
                      />
                    </div>
                  </>
                )}
              </div>

              {/* Optional Right Dock Card */}
              {dockOpen && dockPosition === 'right' && (
                <>
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="调整右侧面板宽度"
                    onPointerDown={(e) => startResize('right', e)}
                    className="group relative flex w-2 shrink-0 cursor-col-resize items-center justify-center bg-transparent"
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'h-10 w-[2px] rounded-full transition-colors',
                        dragging === 'right'
                          ? 'bg-[var(--primary-base)]'
                          : 'bg-transparent group-hover:bg-[color-mix(in_srgb,var(--surface-foreground)_18%,transparent)]'
                      )}
                    />
                  </div>
                  <div
                    className="oc-panel-edge oc-workspace-panel flex h-full min-h-0 shrink-0 flex-col"
                    style={{ width: effectiveRightWidth }}
                  >
                    <WorkbenchDock
                      ref={dockRef}
                      name={instanceName}
                      activeTab={dockTab}
                      position="right"
                      expanded={dockExpanded}
                      mountedTabs={mountedTabs}
                      filesOpenFile={filesOpenFile}
                      gitOpenRoot={gitOpenRoot}
                      previewOpenFile={previewOpenFile}
                      dirtyCount={dirtyCount}
                      mountRevision={mountRevision}
                      terminalStatus={terminalStatus}
                      onSelectTab={(tab) => openDockTab(tab, false)}
                      onToggleExpanded={toggleDockExpanded}
                      onTogglePosition={toggleDockPosition}
                      onClose={() => setDockOpen(false)}
                      onOpenFiles={openFiles}
                      onOpenGit={openGit}
                      onOpenPreview={openPreview}
                      onTerminalStatus={setTerminalStatus}
                      onDirtyCount={setDirtyCount}
                      workStatus={workStatusProps}
                    />
                  </div>
                </>
              )}

              {/* Slim 40px Right Edge Icon Rail */}
              <ContextPanelRail
                dockOpen={dockOpen}
                activeTab={dockTab}
                dockPosition={dockPosition}
                dirtyCount={dirtyCount}
                turnActive={Boolean(chat?.turnActive)}
                terminalMounted={mountedTabs.terminal}
                terminalStatus={terminalStatus}
                onSelectTab={(tab) => openDockTab(tab, true)}
                onTogglePosition={toggleDockPosition}
                onOpenCommandPalette={() => setCommandPaletteOpen(true)}
                onOpenSettings={() => handleOpenSettings('general')}
              />
            </div>
          </div>
        </>
      ) : (
        /* Mobile Layout */
        <>
          {headerElement}
          <div
            className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto px-2.5 pb-1"
            role="tablist"
            aria-label="工作台视图"
          >
            {MOBILE_TABS.map((tab) => {
              const active = mobileView === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setMobileView(tab.id)
                    if (tab.id !== 'chat') {
                      ensureMounted(tab.id)
                      if (tab.id === 'terminal') {
                        window.requestAnimationFrame(() => dockRef.current?.refitTerminal())
                      }
                    }
                  }}
                  className={cn(
                    'h-6.5 cursor-pointer whitespace-nowrap rounded-md px-2.5 text-xs transition-all',
                    active
                      ? 'bg-[var(--surface-background)] font-medium text-[var(--surface-foreground)] shadow-[var(--oc-elevation-button)]'
                      : 'text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)]'
                  )}
                >
                  {tab.label}
                </button>
              )
            })}
          </div>

          <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden px-2 pb-2">
            <div
              className={cn(
                'oc-chat-frame oc-workspace-panel absolute inset-x-2 bottom-2 top-0 flex flex-col',
                mobileView !== 'chat' && 'pointer-events-none invisible opacity-0'
              )}
            >
              <ChatPane
                ref={chatPaneRef}
                chat={chat}
                instanceName={instanceName}
                onOpenFile={openFiles}
                onOpenDockTab={(tab) => openDockTab(tab, false)}
                onOpenWorkStatusSection={handleOpenWorkStatusSection}
                onSwitchOrCreateProvider={handleSwitchOrCreateProvider}
                onRunTerminalCommand={handleRunTerminalCommand}
                onJumpToTurn={handleJumpToTurn}
              />
            </div>

            {mobileView !== 'chat' && (
              <div className="oc-panel-edge oc-workspace-panel absolute inset-x-2 bottom-2 top-0 flex flex-col">
                <WorkbenchDock
                  ref={dockRef}
                  name={instanceName}
                  activeTab={mobileView}
                  position="right"
                  standalone
                  mountedTabs={mountedTabs}
                  filesOpenFile={filesOpenFile}
                  gitOpenRoot={gitOpenRoot}
                  previewOpenFile={previewOpenFile}
                  dirtyCount={dirtyCount}
                  mountRevision={mountRevision}
                  terminalStatus={terminalStatus}
                  onSelectTab={(tab) => openDockTab(tab, false)}
                  onTogglePosition={toggleDockPosition}
                  onClose={() => setMobileView('chat')}
                  onOpenFiles={openFiles}
                  onOpenGit={openGit}
                  onOpenPreview={openPreview}
                  onTerminalStatus={setTerminalStatus}
                  onDirtyCount={setDirtyCount}
                  workStatus={workStatusProps}
                />
              </div>
            )}

            {mobileDrawerOpen && (
              <div
                className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[1px]"
                onClick={() => setMobileDrawerOpen(false)}
              >
                <div
                  className="oc-workspace h-full w-[min(300px,84vw)] border-r border-[var(--oc-edge)] shadow-[var(--oc-elevation-floating)]"
                  onClick={(e) => e.stopPropagation()}
                >
                  <SessionSidebar
                    chat={chat}
                    onOpenSettings={handleOpenSettings}
                    onCloseMobile={() => setMobileDrawerOpen(false)}
                  />
                </div>
              </div>
            )}
          </div>
        </>
      )}

      <CommandPalette
        providers={paletteProviders}
        activeProvider={chat?.activeProvider}
        onSelectProvider={(id) => handleSwitchOrCreateProvider(id as ProviderId)}
        onCreateSession={() => handleCreateSession()}
        onOpenDockTab={(tab) => openDockTab(tab, false)}
        onToggleSidebar={handleToggleSidebar}
        onToggleDock={() => setDockOpen(!dockOpen)}
        onToggleWorkStatus={handleToggleWorkStatus}
        onGoBack={onGoBack}
      />

      <SettingsModal
        open={settingsOpen}
        activeTab={settingsTab}
        onOpenChange={(open) => setSettingsOpen(open)}
        onSelectTab={(tab) => setSettingsOpen(true, tab)}
        instanceName={instanceName}
        instanceStatusLabel={globalStatusLabel}
        desktopUrl={desktopUrl}
        mountConfig={instance?.mount}
        onOpenMount={() => {
          setSettingsOpen(false)
          setMountModalOpen(true)
        }}
        refreshing={refreshing}
        providers={chat.providers}
        catalogs={chat.catalogs}
        catalogLoading={chat.catalogLoading}
        nativeExtensions={chat.nativeExtensions}
        activeProvider={chat.activeProvider}
        activeModel={chat.activeModel}
        toolsEnabled={chat.toolsEnabled}
        autoReadEnabled={chat.autoReadEnabled}
        canChooseMode={chat.canChooseMode}
        onSelectProvider={handleSwitchOrCreateProvider}
        onChangeModel={chat.setModel}
        onRefreshProviders={chat.refreshProviders}
        onRefreshCatalog={chat.refreshCatalog}
        onToggleNativeExtensions={chat.setNativeExtensions}
        onToggleTools={chat.setToolsEnabled}
        onToggleAutoRead={chat.setAutoReadEnabled}
        onRefreshInstance={() => void refresh()}
        onGoBack={onGoBack}
        onLogout={onRequestLogout}
      />

      <HostMountModal
        open={mountModalOpen}
        onOpenChange={setMountModalOpen}
        instanceName={instanceName}
        onApplied={({ applied }) => {
          void refresh()
          setMountRevision((n) => n + 1)
          if (applied) {
            chat?.reconnect?.()
          }
        }}
      />
    </div>
  )
}
