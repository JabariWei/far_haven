import React from 'react'
import * as Tooltip from '@radix-ui/react-tooltip'
import { RiPulseLine } from '@remixicon/react'
import {
  formatDurationCompact,
  formatTokensCompact,
  formatUsd,
  type SessionTelemetry
} from '@/chat/usageTelemetry'
import { cn } from '@/lib/utils'

export interface ContextUsagePillProps {
  telemetry: SessionTelemetry
  variant?: 'header' | 'pill'
  onOpenWorkStatus?: () => void
}

const RING_SIZE = 16
const RING_STROKE = 2
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

function toneColor(tone: SessionTelemetry['contextTone']): string {
  if (tone === 'critical') return 'var(--status-error)'
  if (tone === 'warn') return 'var(--status-warning)'
  return 'var(--status-success)'
}

export const ContextUsagePill: React.FC<ContextUsagePillProps> = React.memo(
  function ContextUsagePill({ telemetry, variant = 'header', onOpenWorkStatus }) {
    const pct = telemetry.hasMeasuredContext ? Math.min(telemetry.contextPercent, 100) : 0
    const offset = RING_CIRCUMFERENCE * (1 - pct / 100)
    const color = toneColor(telemetry.contextTone)
    const pctLabel = telemetry.hasMeasuredContext
      ? `${Math.min(telemetry.contextPercent, 999).toFixed(1)}%`
      : '—'
    const costLabel = telemetry.hasCostData
      ? formatUsd(telemetry.displayCostUsd, telemetry.costIsEstimated)
      : ''

    return (
      <Tooltip.Root delayDuration={180}>
        <Tooltip.Trigger asChild>
          <button
            type="button"
            onClick={onOpenWorkStatus}
            aria-label="查看上下文占用与费用估算"
            className={cn(
              'inline-flex h-7 cursor-pointer items-center gap-1.5 text-[12px] font-medium tabular-nums transition-colors',
              variant === 'header'
                ? 'rounded-md px-2 text-[var(--surface-muted-foreground)] hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)]'
                : 'rounded-full border border-[var(--interactive-border)] bg-transparent px-2 text-[11px] text-[var(--surface-muted-foreground)] hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)]'
            )}
          >
            <svg
              viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
              className="h-3.5 w-3.5 shrink-0 -rotate-90"
              role="progressbar"
              aria-valuenow={telemetry.hasMeasuredContext ? Math.round(pct) : undefined}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <circle
                cx={RING_SIZE / 2}
                cy={RING_SIZE / 2}
                r={RING_RADIUS}
                fill="none"
                stroke="color-mix(in srgb, var(--surface-foreground) 16%, transparent)"
                strokeWidth={RING_STROKE}
              />
              {telemetry.hasMeasuredContext && (
                <circle
                  cx={RING_SIZE / 2}
                  cy={RING_SIZE / 2}
                  r={RING_RADIUS}
                  fill="none"
                  stroke={color}
                  strokeWidth={RING_STROKE}
                  strokeLinecap="round"
                  strokeDasharray={RING_CIRCUMFERENCE}
                  strokeDashoffset={offset}
                  className="transition-[stroke-dashoffset,stroke] duration-300"
                />
              )}
            </svg>
            <span className="text-[var(--surface-foreground)]">{pctLabel}</span>
            {variant === 'pill' && costLabel && (
              <span className="hidden text-[var(--surface-muted-foreground)] sm:inline">
                · {costLabel}
              </span>
            )}
          </button>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            side={variant === 'header' ? 'bottom' : 'top'}
            align="end"
            sideOffset={8}
            className="oc-glass-popover z-50 w-64 border border-[var(--oc-edge)] p-3 text-xs text-[var(--surface-foreground)]"
          >
            <div className="flex items-center justify-between gap-2 pb-1.5">
              <span className="font-semibold">上下文与费用</span>
              <span className="font-mono text-[11px] tabular-nums" style={{ color }}>
                {pctLabel}
              </span>
            </div>
            <div className="mb-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{ width: `${pct}%`, backgroundColor: color }}
              />
            </div>
            <div className="flex flex-col gap-1 text-[11px] tabular-nums">
              <div className="flex justify-between gap-2">
                <span className="text-[var(--surface-muted-foreground)]">最近上下文 / 窗口</span>
                <span>
                  {telemetry.hasMeasuredContext
                    ? `${formatTokensCompact(telemetry.latestContextTokens)} / ${formatTokensCompact(telemetry.contextLimit)}`
                    : `— / ${formatTokensCompact(telemetry.contextLimit)}`}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[var(--surface-muted-foreground)]">累计输入 / 输出</span>
                <span>
                  {formatTokensCompact(telemetry.totalInputTokens)} /{' '}
                  {formatTokensCompact(telemetry.totalOutputTokens)}
                </span>
              </div>
              {telemetry.cacheHitPercent !== null && (
                <div className="flex justify-between gap-2">
                  <span className="text-[var(--surface-muted-foreground)]">缓存命中率</span>
                  <span style={{ color: telemetry.cacheHitPercent >= 50 ? 'var(--status-success)' : undefined }}>
                    {telemetry.cacheHitPercent.toFixed(1)}%
                  </span>
                </div>
              )}
              {telemetry.hasCostData && (
                <div className="flex justify-between gap-2">
                  <span className="text-[var(--surface-muted-foreground)]">
                    {telemetry.costIsEstimated ? '估算费用（公开单价）' : '累计费用'}
                  </span>
                  <span className="font-medium">
                    {formatUsd(telemetry.displayCostUsd, telemetry.costIsEstimated)}
                  </span>
                </div>
              )}
              {telemetry.lastDurationMs !== null && (
                <div className="flex justify-between gap-2">
                  <span className="text-[var(--surface-muted-foreground)]">上轮耗时 / 速率</span>
                  <span>
                    {formatDurationCompact(telemetry.lastDurationMs)}
                    {telemetry.lastTokensPerSec !== null
                      ? ` · ${telemetry.lastTokensPerSec.toFixed(1)} tok/s`
                      : ''}
                  </span>
                </div>
              )}
            </div>
            {onOpenWorkStatus && (
              <div className="mt-2 flex items-center gap-1 border-t border-[var(--oc-edge-muted)] pt-1.5 text-[11px] text-[var(--primary-base)]">
                <RiPulseLine className="h-3 w-3" />
                <span>点击打开上下文面板</span>
              </div>
            )}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    )
  }
)

export default ContextUsagePill
