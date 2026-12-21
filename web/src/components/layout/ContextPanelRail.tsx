import * as Tooltip from '@radix-ui/react-tooltip'
import {
  RiCommandLine,
  RiDonutChartLine,
  RiFolder3Line,
  RiGitBranchLine,
  RiGlobalLine,
  RiLayoutBottomLine,
  RiLayoutRightLine,
  RiSettings3Line,
  RiTerminalBoxLine
} from '@remixicon/react'
import type { TerminalStatusPayload } from '@/terminal-protocol'
import type { DockPosition, DockTab } from '@/store/workbenchUiStore'
import { cn } from '@/lib/utils'

export interface ContextPanelRailProps {
  dockOpen: boolean
  activeTab: DockTab
  dockPosition: DockPosition
  dirtyCount: number
  turnActive?: boolean
  terminalMounted: boolean
  terminalStatus: TerminalStatusPayload
  onSelectTab: (tab: DockTab) => void
  onTogglePosition: () => void
  onOpenCommandPalette: () => void
  onOpenSettings?: () => void
}

interface RailItem {
  id: DockTab
  label: string
  description: string
  icon: typeof RiFolder3Line
}

const GROUP_CONTEXT: readonly RailItem[] = [
  { id: 'status', label: '上下文', description: 'Token 占用、费用、会话统计与消息明细', icon: RiDonutChartLine }
]

const GROUP_SOURCE: readonly RailItem[] = [
  { id: 'git', label: 'Git', description: '查看代码变更、暂存与提交', icon: RiGitBranchLine }
]

const GROUP_TOOLS: readonly RailItem[] = [
  { id: 'files', label: '文件', description: '浏览与编辑工作区文件', icon: RiFolder3Line },
  { id: 'terminal', label: '终端', description: '打开远程交互式终端', icon: RiTerminalBoxLine },
  { id: 'preview', label: '预览', description: '预览网页、图片与 Markdown', icon: RiGlobalLine }
]

function RailIconButton({
  label,
  description,
  shortcut,
  active = false,
  onClick,
  children
}: {
  label: string
  description?: string
  shortcut?: string
  active?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <Tooltip.Root delayDuration={180}>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          onClick={onClick}
          aria-label={label}
          aria-pressed={active}
          data-active={active ? 'true' : 'false'}
          className="oc-quiet-icon relative inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md"
        >
          {children}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side="left"
          sideOffset={8}
          className="oc-glass-popover z-50 max-w-60 border border-[var(--oc-edge)] px-2.5 py-1.5 text-[var(--surface-foreground)]"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-medium">{label}</span>
            {shortcut && (
              <kbd className="rounded bg-[var(--surface-muted)] px-1 py-0.5 font-mono text-[10px] text-[var(--surface-muted-foreground)]">
                {shortcut}
              </kbd>
            )}
          </div>
          {description && (
            <p className="m-0 mt-0.5 text-[11px] text-[var(--surface-muted-foreground)]">
              {description}
            </p>
          )}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

export function ContextPanelRail({
  dockOpen,
  activeTab,
  dockPosition,
  dirtyCount,
  turnActive = false,
  terminalMounted,
  terminalStatus,
  onSelectTab,
  onTogglePosition,
  onOpenCommandPalette,
  onOpenSettings
}: ContextPanelRailProps) {
  const terminalDotClass =
    terminalStatus.state === 'ready'
      ? 'bg-[var(--status-success)]'
      : terminalStatus.state === 'connecting'
        ? 'bg-[var(--primary-base)] animate-pulse'
        : terminalStatus.state === 'reconnecting' || terminalStatus.state === 'taken'
          ? 'bg-[var(--status-warning)]'
          : terminalStatus.state === 'error' || terminalStatus.state === 'unauthorized'
            ? 'bg-[var(--status-error)]'
            : 'bg-[var(--surface-muted-foreground)]'

  const renderGroup = (items: readonly RailItem[]) => (
    <div className="flex flex-col items-center gap-1">
      {items.map(({ id, label, description, icon: Icon }) => {
        const active = dockOpen && activeTab === id
        return (
          <RailIconButton
            key={id}
            label={label}
            description={description}
            active={active}
            onClick={() => onSelectTab(id)}
          >
            <Icon className="h-[17px] w-[17px]" />
            {id === 'status' && turnActive && (
              <span
                className="absolute right-1 top-1 h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--primary-base)]"
                aria-hidden="true"
              />
            )}
            {id === 'files' && dirtyCount > 0 && (
              <span
                className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[var(--status-warning)]"
                title={`${dirtyCount} 个未保存文件`}
                aria-hidden="true"
              />
            )}
            {id === 'terminal' && terminalMounted && (
              <span
                className={cn('absolute right-1 top-1 h-1.5 w-1.5 rounded-full', terminalDotClass)}
                title={terminalStatus.label}
                aria-hidden="true"
              />
            )}
          </RailIconButton>
        )
      })}
    </div>
  )

  return (
    <Tooltip.Provider delayDuration={180}>
      <nav
        aria-label="面板界面"
        className="flex w-10 shrink-0 select-none flex-col items-center justify-between pb-2 pt-0.5"
      >
        <div className="flex flex-col items-center gap-2">
          {renderGroup(GROUP_CONTEXT)}
          <span className="h-px w-4 bg-[var(--oc-edge-muted)]" aria-hidden="true" />
          {renderGroup(GROUP_SOURCE)}
          <span className="h-px w-4 bg-[var(--oc-edge-muted)]" aria-hidden="true" />
          {renderGroup(GROUP_TOOLS)}
        </div>

        <div className="flex flex-col items-center gap-1">
          <RailIconButton
            label={dockPosition === 'right' ? '停靠到底部' : '停靠到右侧'}
            description="切换辅助面板停靠位置"
            onClick={onTogglePosition}
          >
            {dockPosition === 'right' ? (
              <RiLayoutBottomLine className="h-[16px] w-[16px]" />
            ) : (
              <RiLayoutRightLine className="h-[16px] w-[16px]" />
            )}
          </RailIconButton>

          <RailIconButton
            label="命令面板"
            description="快速切换引擎、会话与面板"
            shortcut="⌘K"
            onClick={onOpenCommandPalette}
          >
            <RiCommandLine className="h-[16px] w-[16px]" />
          </RailIconButton>

          {onOpenSettings && (
            <RailIconButton
              label="设置"
              description="外观、聊天与实例设置"
              onClick={onOpenSettings}
            >
              <RiSettings3Line className="h-[16px] w-[16px]" />
            </RailIconButton>
          )}
        </div>
      </nav>
    </Tooltip.Provider>
  )
}

export default ContextPanelRail
