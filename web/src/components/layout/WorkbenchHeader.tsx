import { useState } from 'react'
import * as Tooltip from '@radix-ui/react-tooltip'
import {
  RiArrowLeftLine,
  RiDeleteBinLine,
  RiExternalLinkLine,
  RiLayoutLeftLine,
  RiLogoutBoxRLine,
  RiRefreshLine
} from '@remixicon/react'
import brandIcon from '../../../../docs/assets/farhaven.png'
import { ThemePicker } from '@/components/ui/ThemePicker'
import { cn } from '@/lib/utils'

interface WorkbenchHeaderProps {
  instanceName: string
  activeSessionTitle?: string
  statusLabel: string
  statusTone: 'ready' | 'busy' | 'error'
  desktopUrl: string
  desktopTitle: string
  refreshing: boolean
  sidebarOpen: boolean
  showReconnect?: boolean
  canReset?: boolean
  onGoBack: () => void
  onToggleSidebar: () => void
  onReconnect?: () => void
  onResetSession?: () => void
  onRefresh: () => void
  onLogout: () => void
}

function HeaderTooltip({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Tooltip.Root delayDuration={200}>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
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
  statusLabel,
  statusTone,
  desktopUrl,
  desktopTitle,
  refreshing,
  sidebarOpen,
  showReconnect = false,
  canReset = false,
  onGoBack,
  onToggleSidebar,
  onReconnect,
  onResetSession,
  onRefresh,
  onLogout
}: WorkbenchHeaderProps) {
  const [confirmReset, setConfirmReset] = useState(false)

  const dotClass =
    statusTone === 'ready'
      ? 'bg-[var(--status-success)]'
      : statusTone === 'busy'
        ? 'bg-[var(--primary-base)] animate-pulse'
        : 'bg-[var(--status-error)]'

  return (
    <header className="flex h-11 shrink-0 select-none items-center justify-between gap-2 px-2.5">
      {/* Left: back/brand + sidebar toggle + instance pill + session breadcrumb + usage */}
      <div className="flex min-w-0 items-center gap-1.5">
        <HeaderTooltip label="返回实例列表">
          <button
            type="button"
            onClick={onGoBack}
            aria-label="返回实例列表"
            className="oc-quiet-icon inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5"
          >
            <RiArrowLeftLine className="h-4 w-4" />
            <img
              src={brandIcon}
              alt=""
              width={17}
              height={17}
              className="hidden h-[17px] w-[17px] rounded-[4px] object-cover sm:block"
              draggable={false}
            />
          </button>
        </HeaderTooltip>

        <HeaderTooltip label={sidebarOpen ? '收起会话栏' : '展开会话栏'}>
          <button
            type="button"
            onClick={onToggleSidebar}
            aria-label={sidebarOpen ? '收起会话栏' : '展开会话栏'}
            data-active={sidebarOpen ? 'true' : 'false'}
            className="oc-quiet-icon inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md"
          >
            <RiLayoutLeftLine className="h-4 w-4" />
          </button>
        </HeaderTooltip>

        <span className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--oc-edge-muted)]" aria-hidden="true" />

        <div
          className="inline-flex h-6 min-w-0 shrink items-center gap-1.5 rounded-full bg-[color-mix(in_srgb,var(--surface-foreground)_5%,transparent)] px-2.5"
          title={`${instanceName || '工作台'} · ${statusLabel}`}
        >
          <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', dotClass)} aria-hidden="true" />
          <span className="truncate text-xs font-semibold text-[var(--surface-foreground)]">
            {instanceName || '工作台'}
          </span>
        </div>

        {activeSessionTitle && (
          <div className="hidden min-w-0 items-center gap-1.5 md:flex">
            <span className="text-xs text-[var(--surface-muted-foreground)] opacity-50" aria-hidden="true">
              /
            </span>
            <span
              className="truncate text-xs font-medium text-[var(--surface-muted-foreground)]"
              title={activeSessionTitle}
            >
              {activeSessionTitle}
            </span>
          </div>
        )}
      </div>

      {/* Right: subtle reconnect/clear + refresh + desktop + theme + logout */}
      <div className="flex shrink-0 items-center gap-1">
        {showReconnect && onReconnect && (
          <button
            type="button"
            onClick={onReconnect}
            className="inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-full border border-[color-mix(in_srgb,var(--status-error)_30%,transparent)] bg-[color-mix(in_srgb,var(--status-error)_10%,transparent)] px-2.5 text-[11px] font-medium text-[var(--status-error)] transition-colors hover:bg-[color-mix(in_srgb,var(--status-error)_16%,transparent)]"
            title={statusLabel}
          >
            <RiRefreshLine className="h-3 w-3" />
            <span className="hidden sm:inline">重连</span>
          </button>
        )}

        {onResetSession &&
          (confirmReset ? (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  onResetSession()
                  setConfirmReset(false)
                }}
                className="h-6 cursor-pointer rounded-full bg-[var(--status-error)] px-2 text-[11px] font-medium text-white"
              >
                确认清空
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="oc-quiet-icon h-6 cursor-pointer rounded-full px-2 text-[11px]"
              >
                取消
              </button>
            </div>
          ) : (
            <HeaderTooltip label="清空当前会话">
              <button
                type="button"
                disabled={!canReset}
                onClick={() => setConfirmReset(true)}
                aria-label="清空当前会话"
                className="oc-quiet-icon inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md disabled:cursor-not-allowed disabled:opacity-35"
              >
                <RiDeleteBinLine className="h-4 w-4" />
              </button>
            </HeaderTooltip>
          ))}

        <HeaderTooltip label="刷新实例信息">
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            aria-label={refreshing ? '正在刷新实例信息' : '刷新实例信息'}
            className="oc-quiet-icon inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md disabled:opacity-45"
          >
            <RiRefreshLine className={cn('h-4 w-4', refreshing && 'animate-spin')} />
          </button>
        </HeaderTooltip>

        {desktopUrl ? (
          <HeaderTooltip label={desktopTitle}>
            <a
              href={desktopUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="oc-quiet-icon hidden h-7 items-center gap-1 whitespace-nowrap rounded-md px-2 text-xs no-underline sm:inline-flex"
            >
              <RiExternalLinkLine className="h-3.5 w-3.5" />
              <span>打开桌面</span>
            </a>
          </HeaderTooltip>
        ) : (
          <span
            aria-disabled="true"
            title={desktopTitle}
            className="hidden h-7 cursor-not-allowed items-center gap-1 whitespace-nowrap px-2 text-xs text-[var(--surface-muted-foreground)] opacity-45 sm:inline-flex"
          >
            <RiExternalLinkLine className="h-3.5 w-3.5" />
            <span>打开桌面</span>
          </span>
        )}

        <ThemePicker compact />

        <HeaderTooltip label="退出登录">
          <button
            type="button"
            onClick={onLogout}
            aria-label="退出登录"
            className="oc-quiet-icon inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md hover:!text-[var(--status-error)]"
          >
            <RiLogoutBoxRLine className="h-4 w-4" />
          </button>
        </HeaderTooltip>
      </div>
    </header>
  )
}
