import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import {
  RiCloseLine,
  RiEyeLine,
  RiFolder3Line,
  RiGitBranchLine,
  RiLayoutBottomLine,
  RiLayoutRightLine,
  RiPulseLine,
  RiTerminalBoxLine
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
}

interface WorkbenchDockProps {
  name: string
  activeTab: DockTab
  position: DockPosition
  mountedTabs: Record<DockTab, boolean>
  filesOpenFile: DockOpenRequest | null
  gitOpenRoot: DockOpenRequest | null
  previewOpenFile: DockOpenRequest | null
  dirtyCount: number
  terminalStatus: TerminalStatusPayload
  standalone?: boolean
  onSelectTab: (tab: DockTab) => void
  onTogglePosition: () => void
  onClose: () => void
  onOpenFiles: (path: string) => void
  onOpenGit: (path: string) => void
  onOpenPreview: (path: string) => void
  onTerminalStatus: (payload: TerminalStatusPayload) => void
  onDirtyCount: (count: number) => void
  workStatus?: WorkStatusPaneProps
}

const DOCK_TABS: readonly { id: DockTab; label: string; icon: typeof RiFolder3Line }[] = [
  { id: 'status', label: '状态', icon: RiPulseLine },
  { id: 'files', label: '文件', icon: RiFolder3Line },
  { id: 'git', label: 'Git', icon: RiGitBranchLine },
  { id: 'preview', label: '预览', icon: RiEyeLine },
  { id: 'terminal', label: '终端', icon: RiTerminalBoxLine }
]

export const WorkbenchDock = forwardRef<WorkbenchDockHandle, WorkbenchDockProps>(function WorkbenchDock(
  {
    name,
    activeTab,
    position,
    mountedTabs,
    filesOpenFile,
    gitOpenRoot,
    previewOpenFile,
    dirtyCount,
    terminalStatus,
    standalone = false,
    onSelectTab,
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

  useImperativeHandle(ref, () => ({
    refitTerminal: () => terminalRef.current?.refit(),
    focusTerminal: () => terminalRef.current?.focus()
  }))

  useEffect(() => {
    if (activeTab === 'terminal') {
      const id = window.requestAnimationFrame(() => terminalRef.current?.refit())
      return () => window.cancelAnimationFrame(id)
    }
  }, [activeTab, position])

  return (
    <section
      aria-label="辅助工作面板"
      className="flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden bg-transparent"
    >
      {!standalone && (
        <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--oc-edge-muted)] px-2.5">
          <div className="flex min-w-0 items-center gap-0.5 overflow-x-auto" role="tablist" aria-label="辅助面板视图">
            {DOCK_TABS.map(({ id, label, icon: Icon }) => {
              const active = activeTab === id
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onSelectTab(id)}
                  className={cn(
                    'inline-flex h-6.5 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs transition-all',
                    active
                      ? 'bg-[var(--interactive-active)] font-medium text-[var(--surface-foreground)]'
                      : 'text-[var(--surface-muted-foreground)] hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)]'
                  )}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{label}</span>
                  {id === 'files' && dirtyCount > 0 && (
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-[var(--status-warning)]"
                      title={`${dirtyCount} 个未保存文件`}
                    />
                  )}
                  {id === 'terminal' && mountedTabs.terminal && (
                    <span
                      className={cn(
                        'h-1.5 w-1.5 rounded-full',
                        terminalStatus.state === 'ready' && 'bg-[var(--status-success)]',
                        terminalStatus.state === 'connecting' && 'bg-[var(--primary-base)] animate-pulse',
                        (terminalStatus.state === 'reconnecting' || terminalStatus.state === 'taken') &&
                          'bg-[var(--status-warning)]',
                        (terminalStatus.state === 'error' || terminalStatus.state === 'unauthorized') &&
                          'bg-[var(--status-error)]',
                        terminalStatus.state === 'exited' && 'bg-[var(--surface-muted-foreground)]'
                      )}
                      title={terminalStatus.label}
                    />
                  )}
                </button>
              )
            })}
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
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
              aria-label="收起辅助面板"
              title="收起辅助面板"
              className="oc-quiet-icon inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md"
            >
              <RiCloseLine className="h-4 w-4" />
            </button>
          </div>
        </header>
      )}

      <div className="relative flex-1 min-w-0 min-h-0">
        {workStatus && (
          <div
            className={cn(
              'absolute inset-0 flex flex-col min-w-0 min-h-0',
              activeTab !== 'status' && 'invisible opacity-0 pointer-events-none'
            )}
            aria-hidden={activeTab !== 'status'}
          >
            <WorkStatusPane {...workStatus} />
          </div>
        )}

        {mountedTabs.files && (
          <div
            className={cn(
              'absolute inset-0 flex flex-col min-w-0 min-h-0',
              activeTab !== 'files' && 'invisible opacity-0 pointer-events-none'
            )}
            aria-hidden={activeTab !== 'files'}
          >
            <FilesPane
              key={name}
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
              'absolute inset-0 flex flex-col min-w-0 min-h-0',
              activeTab !== 'git' && 'invisible opacity-0 pointer-events-none'
            )}
            aria-hidden={activeTab !== 'git'}
          >
            <GitPane
              key={name}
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
              'absolute inset-0 flex flex-col min-w-0 min-h-0',
              activeTab !== 'preview' && 'invisible opacity-0 pointer-events-none'
            )}
            aria-hidden={activeTab !== 'preview'}
          >
            <PreviewPane
              key={name}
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
              'absolute inset-0 flex flex-col min-w-0 min-h-0',
              activeTab !== 'terminal' && 'invisible opacity-0 pointer-events-none'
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
