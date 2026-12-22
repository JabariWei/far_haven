import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import {
  RiCloseLine,
  RiContractLeftRightLine,
  RiExpandLeftRightLine,
  RiLayoutBottomLine,
  RiLayoutRightLine,
  RiTerminalLine
} from '@remixicon/react'
import { FilesPane } from '@/components/project/FilesPane'
import { GitPane } from '@/components/project/GitPane'
import { PreviewPane } from '@/components/project/PreviewPane'
import { TerminalPane, type TerminalPaneHandle } from '@/components/terminal/TerminalPane'
import { WorkStatusPane, type WorkStatusPaneProps } from './WorkStatusPane'
import type { TerminalStatusPayload } from '@/terminal-protocol'
import type { DockPosition, DockTab } from '@/store/workbenchUiStore'
import { cn } from '@/lib/utils'

export interface DockOpenRequest {
  path: string
  seq: number
}

export interface WorkbenchDockHandle {
  refitTerminal: () => void
  focusTerminal: () => void
  runCommand: (cmd: string) => void
}

interface WorkbenchDockProps {
  name: string
  activeTab: DockTab
  position: DockPosition
  expanded?: boolean
  mountedTabs: Record<DockTab, boolean>
  filesOpenFile: DockOpenRequest | null
  gitOpenRoot: DockOpenRequest | null
  previewOpenFile: DockOpenRequest | null
  dirtyCount: number
  mountRevision?: number
  terminalStatus: TerminalStatusPayload
  standalone?: boolean
  onSelectTab: (tab: DockTab) => void
  onToggleExpanded?: () => void
  onTogglePosition: () => void
  onClose: () => void
  onOpenFiles: (path: string) => void
  onOpenGit: (path: string) => void
  onOpenPreview: (path: string) => void
  onTerminalStatus: (payload: TerminalStatusPayload) => void
  onDirtyCount: (count: number) => void
  workStatus?: WorkStatusPaneProps
}

const TAB_TITLES: Record<DockTab, string> = {
  status: '上下文',
  files: '文件',
  git: 'Git 变更',
  preview: '预览',
  terminal: 'Terminal'
}

export const WorkbenchDock = forwardRef<WorkbenchDockHandle, WorkbenchDockProps>(function WorkbenchDock(
  {
    name,
    activeTab,
    position,
    expanded = false,
    mountedTabs,
    filesOpenFile,
    gitOpenRoot,
    previewOpenFile,
    dirtyCount,
    mountRevision = 0,
    terminalStatus,
    standalone = false,
    onToggleExpanded,
    onTogglePosition,
    onClose,
    onOpenFiles,
    onOpenGit,
    onOpenPreview,
    onTerminalStatus,
    onDirtyCount,
    workStatus
  },
  ref
) {
  const terminalRef = useRef<TerminalPaneHandle | null>(null)
  const pendingCommandRef = useRef<string | null>(null)

  useImperativeHandle(ref, () => ({
    refitTerminal: () => terminalRef.current?.refit(),
    focusTerminal: () => terminalRef.current?.focus(),
    runCommand: (cmd: string) => {
      if (terminalRef.current) {
        terminalRef.current.runCommand(cmd)
      } else {
        pendingCommandRef.current = cmd
      }
    }
  }))

  useEffect(() => {
    if (mountedTabs.terminal && pendingCommandRef.current && terminalRef.current) {
      const cmd = pendingCommandRef.current
      pendingCommandRef.current = null
      terminalRef.current.runCommand(cmd)
    }
  }, [activeTab, mountedTabs.terminal])

  useEffect(() => {
    if (activeTab === 'terminal') {
      const id = window.requestAnimationFrame(() => terminalRef.current?.refit())
      return () => window.cancelAnimationFrame(id)
    }
  }, [activeTab, position, expanded])

  const headerTitle =
    activeTab === 'status' && workStatus?.activeSessionTitle
      ? workStatus.activeSessionTitle
      : TAB_TITLES[activeTab]

  return (
    <section
      aria-label="辅助工作面板"
      className="flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden bg-transparent"
    >
      {!standalone && (
        <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--oc-edge-muted)] px-3.5">
          <div className="flex min-w-0 items-center gap-2">
            {activeTab === 'terminal' && (
              <RiTerminalLine className="h-3.5 w-3.5 shrink-0 text-[var(--surface-muted-foreground)]" />
            )}
            <span className="truncate text-[13px] font-semibold text-[var(--surface-foreground)]">
              {headerTitle}
            </span>
            {activeTab === 'files' && dirtyCount > 0 && (
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-warning)]"
                title={`${dirtyCount} 个未保存文件`}
              />
            )}
            {activeTab === 'terminal' && mountedTabs.terminal && (
              <span
                className={cn(
                  'h-1.5 w-1.5 shrink-0 rounded-full',
                  terminalStatus.state === 'ready' && 'bg-[var(--status-success)]',
                  terminalStatus.state === 'connecting' && 'animate-pulse bg-[var(--primary-base)]',
                  (terminalStatus.state === 'reconnecting' || terminalStatus.state === 'taken') &&
                    'bg-[var(--status-warning)]',
                  (terminalStatus.state === 'error' || terminalStatus.state === 'unauthorized') &&
                    'bg-[var(--status-error)]',
                  terminalStatus.state === 'exited' && 'bg-[var(--surface-muted-foreground)]'
                )}
                title={terminalStatus.label}
              />
            )}
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            {position === 'right' && onToggleExpanded && (
              <button
                type="button"
                onClick={onToggleExpanded}
                aria-label={expanded ? '还原面板宽度' : '加宽面板'}
                title={expanded ? '还原面板宽度' : '加宽面板'}
                className="oc-quiet-icon inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md"
              >
                {expanded ? (
                  <RiContractLeftRightLine className="h-3.5 w-3.5" />
                ) : (
                  <RiExpandLeftRightLine className="h-3.5 w-3.5" />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={onTogglePosition}
              aria-label={position === 'right' ? '停靠到底部' : '停靠到右侧'}
              title={position === 'right' ? '停靠到底部' : '停靠到右侧'}
              className="oc-quiet-icon inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md"
            >
              {position === 'right' ? (
                <RiLayoutBottomLine className="h-3.5 w-3.5" />
              ) : (
                <RiLayoutRightLine className="h-3.5 w-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭面板"
              title="关闭面板"
              className="oc-quiet-icon inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md"
            >
              <RiCloseLine className="h-4 w-4" />
            </button>
          </div>
        </header>
      )}

      <div className="relative min-h-0 min-w-0 flex-1">
        {workStatus && (
          <div
            className={cn(
              'absolute inset-0 flex min-h-0 min-w-0 flex-col',
              activeTab !== 'status' && 'pointer-events-none invisible opacity-0'
            )}
            aria-hidden={activeTab !== 'status'}
          >
            <WorkStatusPane {...workStatus} />
          </div>
        )}

        {mountedTabs.files && (
          <div
            className={cn(
              'absolute inset-0 flex min-h-0 min-w-0 flex-col',
              activeTab !== 'files' && 'pointer-events-none invisible opacity-0'
            )}
            aria-hidden={activeTab !== 'files'}
          >
            <FilesPane
              key={`${name}-${mountRevision}`}
              name={name}
              active={activeTab === 'files'}
              openFile={filesOpenFile}
              onGit={onOpenGit}
              onPreview={onOpenPreview}
              onDirtyCount={onDirtyCount}
            />
          </div>
        )}

        {mountedTabs.git && (
          <div
            className={cn(
              'absolute inset-0 flex min-h-0 min-w-0 flex-col',
              activeTab !== 'git' && 'pointer-events-none invisible opacity-0'
            )}
            aria-hidden={activeTab !== 'git'}
          >
            <GitPane
              key={`${name}-${mountRevision}`}
              name={name}
              active={activeTab === 'git'}
              openRoot={gitOpenRoot}
              onOpen={onOpenFiles}
            />
          </div>
        )}

        {mountedTabs.preview && (
          <div
            className={cn(
              'absolute inset-0 flex min-h-0 min-w-0 flex-col',
              activeTab !== 'preview' && 'pointer-events-none invisible opacity-0'
            )}
            aria-hidden={activeTab !== 'preview'}
          >
            <PreviewPane
              key={`${name}-${mountRevision}`}
              name={name}
              active={activeTab === 'preview'}
              openFile={previewOpenFile}
              onOpen={onOpenFiles}
            />
          </div>
        )}

        {mountedTabs.terminal && (
          <div
            className={cn(
              'absolute inset-0 flex min-h-0 min-w-0 flex-col',
              activeTab !== 'terminal' && 'pointer-events-none invisible opacity-0'
            )}
            aria-hidden={activeTab !== 'terminal'}
          >
            <TerminalPane key={name} ref={terminalRef} name={name} onStatus={onTerminalStatus} />
          </div>
        )}
      </div>
    </section>
  )
})
