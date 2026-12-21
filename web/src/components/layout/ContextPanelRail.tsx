import * as Tooltip from '@radix-ui/react-tooltip'
import {
  RiCommandLine,
  RiEyeLine,
  RiFolder3Line,
  RiGitBranchLine,
  RiLayoutBottomLine,
  RiLayoutRightLine,
  RiPulseLine,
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
}

const RAIL_TABS: readonly {
  id: DockTab
  label: string
  description: string
  icon: typeof RiFolder3Line
}[] = [
  { id: 'status', label: '工作状态', description: '上下文占用、费用、遥测与引擎状态', icon: RiPulseLine },
  { id: 'files', label: '文件', description: '浏览与编辑工作区文件', icon: RiFolder3Line },
  { id: 'git', label: 'Git', description: '查看改动、暂存与提交', icon: RiGitBranchLine },
  { id: 'preview', label: '预览', description: '实时预览网页、图片与 Markdown', icon: RiEyeLine },
  { id: 'terminal', label: '终端', description: '打开远程交互式终端', icon: RiTerminalBoxLine }
]

interface RailIconButtonProps {
  label: string
  description?: string
  shortcut?: string
  active?: boolean
  onClick: () => void
  children: React.ReactNode
}

function RailIconButton({
  label,
  description,
  shortcut,
  active = false,
  onClick,
  children
}: RailIconButtonProps) {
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
  onOpenCommandPalette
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

  return (
    <aside
      aria-label="辅助面板工具栏"
      className="flex w-10 shrink-0 select-none flex-col items-center justify-between py-1.5"
    >
      <div className="flex flex-col items-center gap-1">
        {RAIL_TABS.map(({ id, label, description, icon: Icon }) => {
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
                  title="模型正在工作"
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

        <span
          className="my-1.5 h-px w-5 bg-[var(--oc-edge-muted)]"
          aria-hidden="true"
        />

        <RailIconButton
          label={dockPosition === 'right' ? '停靠到底部' : '停靠到右侧'}
          description="切换辅助面板停靠位置"
          onClick={onTogglePosition}
        >
          {dockPosition === 'right' ? (
            <RiLayoutBottomLine className="h-[17px] w-[17px]" />
          ) : (
            <RiLayoutRightLine className="h-[17px] w-[17px]" />
          )}
        </RailIconButton>
      </div>

      <div className="flex flex-col items-center gap-1 pb-0.5">
        <RailIconButton
          label="命令面板"
          description="快速切换引擎、会话与面板"
          shortcut="⌘K"
          onClick={onOpenCommandPalette}
        >
          <RiCommandLine className="h-[17px] w-[17px]" />
        </RailIconButton>
      </div>
    </aside>
  )
}

export default ContextPanelRail
