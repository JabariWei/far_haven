import { useState } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import * as Tooltip from '@radix-ui/react-tooltip'
import {
  RiArrowLeftLine,
  RiDeleteBinLine,
  RiEditBoxLine,
  RiExternalLinkLine,
  RiFolder3Line,
  RiFolderOpenLine,
  RiLayoutLeftLine,
  RiLayoutRight2Line,
  RiLoader4Line,
  RiMoreLine,
  RiRefreshLine,
  RiSettings3Line
} from '@remixicon/react'
import { PROVIDER_IDS, PROVIDER_LABELS, type ProviderId, type ProviderInfo } from '@/chat-protocol'
import { ContextUsagePill } from '@/components/chat/ContextUsagePill'
import type { SessionTelemetry } from '@/chat/usageTelemetry'
import type { InstanceMountConfig } from '@/store/serverStore'
import type { SettingsTab } from '@/store/workbenchUiStore'
import { cn } from '@/lib/utils'

interface WorkbenchHeaderProps {
  instanceName: string
  activeSessionTitle?: string
  providerLabel: string
  providers?: readonly ProviderInfo[]
  hasTurns: boolean
  telemetry: SessionTelemetry
  statusLabel: string
  statusTone: 'ready' | 'busy' | 'error'
  desktopUrl: string
  sidebarOpen: boolean
  workStatusOpen: boolean
  showHeaderContextUsage: boolean
  showReconnect?: boolean
  canReset?: boolean
  mountConfig?: InstanceMountConfig
  remounting?: boolean
  onOpenMount?: () => void
  onGoBack: () => void
  onToggleSidebar: () => void
  onCreateSession: (provider?: ProviderId) => void
  onOpenContextDashboard: () => void
  onToggleWorkStatus: () => void
  onReconnect?: () => void
  onResetSession?: () => void
  onRefresh: () => void
  onOpenSettings: (tab?: SettingsTab) => void
}

function HeaderTip({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Tooltip.Root delayDuration={200}>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side="bottom"
          sideOffset={6}
          className="oc-glass-popover z-50 border border-[var(--oc-edge)] px-2 py-1 text-xs text-[var(--surface-foreground)]"
        >
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

export function WorkbenchHeader({
  instanceName,
  activeSessionTitle,
  providerLabel,
  providers = [],
  hasTurns,
  telemetry,
  statusLabel,
  statusTone,
  desktopUrl,
  sidebarOpen,
  workStatusOpen,
  showHeaderContextUsage,
  showReconnect = false,
  canReset = false,
  mountConfig,
  remounting = false,
  onOpenMount,
  onGoBack,
  onToggleSidebar,
  onCreateSession,
  onOpenContextDashboard,
  onToggleWorkStatus,
  onReconnect,
  onResetSession,
  onRefresh,
  onOpenSettings
}: WorkbenchHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false)

  const dotClass =
    statusTone === 'ready'
      ? 'bg-[var(--status-success)]'
      : statusTone === 'busy'
        ? 'bg-[var(--primary-base)] animate-pulse'
        : 'bg-[var(--status-error)]'

  const actionsMenuContent = (
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        align="start"
        sideOffset={6}
        className="oc-glass-popover z-50 min-w-48 border border-[var(--oc-edge)] p-1 text-xs text-[var(--surface-foreground)]"
      >
        <DropdownMenu.Item
          onSelect={onGoBack}
          className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
        >
          <RiArrowLeftLine className="h-3.5 w-3.5 text-[var(--surface-muted-foreground)]" />
          <span>返回实例列表</span>
        </DropdownMenu.Item>
        {desktopUrl && (
          <DropdownMenu.Item asChild>
            <a
              href={desktopUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[var(--surface-foreground)] no-underline outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
            >
              <RiExternalLinkLine className="h-3.5 w-3.5 text-[var(--surface-muted-foreground)]" />
              <span>打开远程桌面</span>
            </a>
          </DropdownMenu.Item>
        )}
        <DropdownMenu.Item
          onSelect={onRefresh}
          className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
        >
          <RiRefreshLine className="h-3.5 w-3.5 text-[var(--surface-muted-foreground)]" />
          <span>刷新实例状态</span>
        </DropdownMenu.Item>
        <DropdownMenu.Item
          onSelect={() => onOpenSettings('general')}
          className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
        >
          <RiSettings3Line className="h-3.5 w-3.5 text-[var(--surface-muted-foreground)]" />
          <span>工作台设置</span>
        </DropdownMenu.Item>
        {onResetSession && (
          <>
            <DropdownMenu.Separator className="my-1 h-px bg-[var(--oc-edge-muted)]" />
            <DropdownMenu.Item
              disabled={!canReset}
              onSelect={() => onResetSession()}
              className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[var(--status-error)] outline-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-40 data-[highlighted]:bg-[color-mix(in_srgb,var(--status-error)_10%,transparent)]"
            >
              <RiDeleteBinLine className="h-3.5 w-3.5" />
              <span>清空当前会话</span>
            </DropdownMenu.Item>
          </>
        )}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  )

  return (
    <Tooltip.Provider delayDuration={200}>
      <header className="flex h-10 shrink-0 select-none items-center justify-between gap-2 pl-2 pr-2 lg:pr-0">
        {/* Left: collapsed sidebar toggles + minimal title stack */}
        <div className="flex min-w-0 items-center gap-1">
          {!sidebarOpen && (
            <div className="mr-1 flex shrink-0 items-center gap-0.5">
              <HeaderTip label="展开会话栏">
                <button
                  type="button"
                  onClick={onToggleSidebar}
                  aria-label="展开会话栏"
                  className="oc-quiet-icon inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md"
                >
                  <RiLayoutLeftLine className="h-[17px] w-[17px]" />
                </button>
              </HeaderTip>
              <DropdownMenu.Root>
                <HeaderTip label="新建对话（选择编程工具）">
                  <DropdownMenu.Trigger asChild>
                    <button
                      type="button"
                      aria-label="新建会话"
                      className="oc-quiet-icon inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md"
                    >
                      <RiEditBoxLine className="h-[17px] w-[17px]" />
                    </button>
                  </DropdownMenu.Trigger>
                </HeaderTip>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    align="start"
                    sideOffset={6}
                    className="oc-glass-popover z-50 min-w-52 border border-[var(--oc-edge)] p-1 text-xs text-[var(--surface-foreground)]"
                  >
                    <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--surface-muted-foreground)]">
                      选择编程工具新建对话
                    </div>
                    {PROVIDER_IDS.map((id) => {
                      const info = providers.find((item) => item.id === id)
                      return (
                        <DropdownMenu.Item
                          key={id}
                          onSelect={() => onCreateSession(id)}
                          className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 outline-none data-[highlighted]:bg-[var(--interactive-hover)]"
                        >
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{
                              backgroundColor: info
                                ? info.available
                                  ? 'var(--status-success)'
                                  : 'var(--status-error)'
                                : 'var(--surface-muted-foreground)'
                            }}
                          />
                          <span className="flex-1 truncate">
                            {info?.label || PROVIDER_LABELS[id]}
                          </span>
                        </DropdownMenu.Item>
                      )
                    })}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </div>
          )}

          {hasTurns ? (
            <div className="flex min-w-0 flex-col justify-center leading-tight">
              <div className="flex min-w-0 items-center gap-1">
                <span
                  className="truncate text-[13px] font-semibold text-[var(--surface-foreground)]"
                  title={activeSessionTitle}
                >
                  {activeSessionTitle || '当前会话'}
                </span>
                <DropdownMenu.Root open={menuOpen} onOpenChange={setMenuOpen}>
                  <DropdownMenu.Trigger asChild>
                    <button
                      type="button"
                      aria-label="会话与实例操作"
                      className="oc-quiet-icon inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded"
                    >
                      <RiMoreLine className="h-3.5 w-3.5" />
                    </button>
                  </DropdownMenu.Trigger>
                  {actionsMenuContent}
                </DropdownMenu.Root>
              </div>
              <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-[var(--surface-muted-foreground)]">
                <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', dotClass)} aria-hidden="true" />
                <span className="truncate">
                  {instanceName || '工作台'} · {providerLabel}
                </span>
              </div>
            </div>
          ) : (
            <DropdownMenu.Root open={menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[12px] text-[var(--surface-muted-foreground)] transition-colors hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)]"
                  title={`${instanceName || '工作台'} · ${statusLabel}`}
                >
                  <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', dotClass)} aria-hidden="true" />
                  <span className="truncate font-medium text-[var(--surface-foreground)]">
                    {instanceName || '工作台'}
                  </span>
                </button>
              </DropdownMenu.Trigger>
              {actionsMenuContent}
            </DropdownMenu.Root>
          )}
        </div>

        {/* Right: mount badge + reconnect (only on error) + context ring % + rail-aligned toggle icon */}
        <div className="flex shrink-0 items-center">
          <div className="flex shrink-0 items-center gap-1 pr-1">
            {onOpenMount && (() => {
              const mounted = Boolean(mountConfig?.enabled && mountConfig.hostPath)
              const baseName = mounted
                ? mountConfig!.hostPath.replace(/\/+$/, '').split('/').pop() || mountConfig!.hostPath
                : ''
              const tipLabel = remounting
                ? '正在重新挂载本机目录…'
                : mounted
                  ? `已挂载：${mountConfig!.hostPath}（${mountConfig!.readOnly ? '只读' : '读写'}）· 点击管理`
                  : '挂载本机文件夹到 /workspace/code'
              return (
                <HeaderTip label={tipLabel}>
                  <button
                    type="button"
                    onClick={onOpenMount}
                    className={cn(
                      'inline-flex h-6 max-w-[168px] cursor-pointer items-center gap-1.5 rounded-full border px-2 text-[11px] transition-colors',
                      remounting
                        ? 'border-[color-mix(in_srgb,var(--primary-base)_35%,transparent)] bg-[color-mix(in_srgb,var(--primary-base)_10%,transparent)] text-[var(--primary-base)]'
                        : mounted
                          ? 'border-[var(--oc-edge-muted)] bg-[var(--surface-muted)] text-[var(--surface-foreground)] hover:border-[var(--interactive-border-hover)]'
                          : 'border-transparent text-[var(--surface-muted-foreground)] hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)]'
                    )}
                  >
                    {remounting ? (
                      <RiLoader4Line className="h-3 w-3 shrink-0 animate-spin" />
                    ) : mounted ? (
                      <>
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-success)]" aria-hidden="true" />
                        <RiFolderOpenLine className="h-3 w-3 shrink-0 text-[var(--surface-muted-foreground)]" />
                      </>
                    ) : (
                      <RiFolder3Line className="h-3 w-3 shrink-0" />
                    )}
                    <span className="truncate font-mono">
                      {remounting ? '挂载中…' : mounted ? baseName : '挂载本机'}
                    </span>
                    {!remounting && mounted && mountConfig?.readOnly && (
                      <span className="shrink-0 rounded bg-[color-mix(in_srgb,var(--surface-foreground)_8%,transparent)] px-1 text-[10px] font-sans text-[var(--surface-muted-foreground)]">
                        只读
                      </span>
                    )}
                  </button>
                </HeaderTip>
              )
            })()}

            {showReconnect && onReconnect && (
              <button
                type="button"
                onClick={onReconnect}
                className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--status-error)_12%,transparent)] px-2.5 text-[11px] font-medium text-[var(--status-error)] transition-colors hover:bg-[color-mix(in_srgb,var(--status-error)_20%,transparent)]"
                title={statusLabel}
              >
                <RiRefreshLine className="h-3 w-3" />
                <span>重连</span>
              </button>
            )}

            {hasTurns && showHeaderContextUsage && (
              <ContextUsagePill
                telemetry={telemetry}
                variant="header"
                onOpenWorkStatus={onOpenContextDashboard}
              />
            )}
          </div>

          <div className="flex shrink-0 items-center justify-center lg:w-10">
            <HeaderTip label={workStatusOpen ? '隐藏工作状态栏' : '显示工作状态栏'}>
              <button
                type="button"
                data-work-status-toggle="true"
                onClick={onToggleWorkStatus}
                aria-label={workStatusOpen ? '隐藏工作状态栏' : '显示工作状态栏'}
                aria-pressed={workStatusOpen}
                data-active={workStatusOpen ? 'true' : 'false'}
                className="oc-quiet-icon inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md"
              >
                <RiLayoutRight2Line className="h-[17px] w-[17px]" />
              </button>
            </HeaderTip>
          </div>
        </div>
      </header>
    </Tooltip.Provider>
  )
}
