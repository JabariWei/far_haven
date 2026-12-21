import React from 'react'
import { RiFileTextLine, RiGitBranchLine } from '@remixicon/react'
import { PROVIDER_LABELS, type ProviderId, type ProviderInfo } from '@/chat-protocol'
import {
  formatDurationCompact,
  formatTokensCompact,
  formatUsd,
  type SessionTelemetry
} from '@/chat/usageTelemetry'

export interface WorkStatusPaneProps {
  instanceName: string
  activeSessionTitle?: string
  statusText: string
  turnActive: boolean
  activeProvider: ProviderId
  activeModel: string
  providers: readonly ProviderInfo[]
  telemetry: SessionTelemetry
  onSelectProvider: (id: ProviderId) => void
  onRefreshProviders: () => void
  onOpenFile: (path: string) => void
  onOpenGit: (path: string) => void
  onJumpToTurn?: (turnId: string) => void
}

function toneColor(tone: SessionTelemetry['contextTone']): string {
  if (tone === 'critical') return 'var(--status-error)'
  if (tone === 'warn') return 'var(--status-warning)'
  return 'var(--primary-base)'
}

function MetricCell({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="truncate text-[11px] text-[var(--surface-muted-foreground)]">{label}</div>
      <div className="mt-0.5 truncate text-[13px] font-semibold tabular-nums text-[var(--surface-foreground)]">
        {value}
      </div>
    </div>
  )
}

export const WorkStatusPane: React.FC<WorkStatusPaneProps> = ({
  instanceName,
  activeProvider,
  activeModel,
  statusText,
  turnActive,
  telemetry,
  onOpenFile,
  onOpenGit,
  onJumpToTurn
}) => {
  const pct = telemetry.hasMeasuredContext ? Math.min(telemetry.contextPercent, 100) : 0
  const pctLabel = telemetry.hasMeasuredContext
    ? `${Math.min(telemetry.contextPercent, 999).toFixed(1)}%`
    : '0.0%'
  const barColor = toneColor(telemetry.contextTone)
  const costText = telemetry.hasCostData
    ? formatUsd(telemetry.displayCostUsd, telemetry.costIsEstimated)
    : '$0.00'

  const comp = telemetry.composition
  const hasComp = comp.userPct + comp.assistantPct + comp.toolsPct + comp.reasoningPct > 0

  return (
    <div className="oc-scroll flex h-full min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3 text-[var(--surface-foreground)]">
      {/* Top Engine / Status Subtitle */}
      <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--surface-muted-foreground)]">
        <span className="truncate">
          {PROVIDER_LABELS[activeProvider]} / {activeModel || '默认模型'}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1.5">
          <span
            className={`h-1.5 w-1.5 rounded-full ${turnActive ? 'animate-pulse' : ''}`}
            style={{
              backgroundColor: turnActive ? 'var(--primary-base)' : 'var(--status-success)'
            }}
          />
          <span>{turnActive ? '运行中' : statusText || '就绪'}</span>
        </span>
      </div>

      {/* Context Window Card */}
      <section className="rounded-xl bg-[var(--surface-muted)] p-3.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[12px] font-medium text-[var(--surface-foreground)]">上下文</span>
          <span className="text-[11.5px] tabular-nums text-[var(--surface-muted-foreground)]">
            {telemetry.latestContextTokens.toLocaleString()} / {telemetry.contextLimit.toLocaleString()}
          </span>
        </div>
        <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--surface-foreground)_9%,transparent)]">
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{ width: `${pct}%`, backgroundColor: barColor }}
          />
        </div>
        <div className="mt-2 text-[11.5px] tabular-nums text-[var(--surface-muted-foreground)]">
          已使用 {pctLabel}
        </div>
      </section>

      {/* 2x2 KPI Grid */}
      <section className="grid grid-cols-2 gap-2">
        <div className="rounded-xl bg-[var(--surface-muted)] px-3.5 py-2.5">
          <div className="text-[11px] text-[var(--surface-muted-foreground)]">消息</div>
          <div className="mt-0.5 text-[14px] font-semibold tabular-nums">{telemetry.totalMessages}</div>
        </div>
        <div className="rounded-xl bg-[var(--surface-muted)] px-3.5 py-2.5">
          <div className="text-[11px] text-[var(--surface-muted-foreground)]">用户</div>
          <div className="mt-0.5 text-[14px] font-semibold tabular-nums">{telemetry.userTurns}</div>
        </div>
        <div className="rounded-xl bg-[var(--surface-muted)] px-3.5 py-2.5">
          <div className="text-[11px] text-[var(--surface-muted-foreground)]">助手</div>
          <div className="mt-0.5 text-[14px] font-semibold tabular-nums">{telemetry.assistantTurns}</div>
        </div>
        <div className="rounded-xl bg-[var(--surface-muted)] px-3.5 py-2.5">
          <div className="text-[11px] text-[var(--surface-muted-foreground)]">
            {telemetry.costIsEstimated ? '估算费用' : '成本'}
          </div>
          <div className="mt-0.5 text-[14px] font-semibold tabular-nums">{costText}</div>
        </div>
      </section>

      {/* Session Totals Card */}
      <section className="rounded-xl bg-[var(--surface-muted)] p-3.5">
        <div className="mb-2.5 text-[11.5px] font-medium text-[var(--surface-muted-foreground)]">
          会话总计
        </div>
        <div className="grid grid-cols-3 gap-x-3 gap-y-3">
          <MetricCell label="输入" value={telemetry.totalInputTokens.toLocaleString()} />
          <MetricCell label="输出" value={telemetry.totalOutputTokens.toLocaleString()} />
          <MetricCell label="工具调用" value={telemetry.toolsTotal} />
          <MetricCell label="缓存读取" value={telemetry.totalCacheReadTokens.toLocaleString()} />
          <MetricCell
            label="累计耗时"
            value={telemetry.totalDurationMs > 0 ? formatDurationCompact(telemetry.totalDurationMs) : '—'}
          />
          <MetricCell
            label="缓存命中"
            value={telemetry.cacheHitPercent !== null ? `${telemetry.cacheHitPercent.toFixed(1)}%` : '—'}
          />
        </div>
      </section>

      {/* Latest Assistant Turn Card */}
      {telemetry.latestTurn && (
        <section className="rounded-xl bg-[var(--surface-muted)] p-3.5">
          <div className="mb-2.5 text-[11.5px] font-medium text-[var(--surface-muted-foreground)]">
            最近一条助手消息
          </div>
          <div className="grid grid-cols-3 gap-x-3 gap-y-3">
            <MetricCell label="输入" value={telemetry.latestTurn.inputTokens.toLocaleString()} />
            <MetricCell label="输出" value={telemetry.latestTurn.outputTokens.toLocaleString()} />
            <MetricCell
              label="输出速率"
              value={
                telemetry.latestTurn.tokensPerSec !== null
                  ? `${telemetry.latestTurn.tokensPerSec.toFixed(1)}/s`
                  : '—'
              }
            />
            <MetricCell label="缓存读取" value={telemetry.latestTurn.cacheReadTokens.toLocaleString()} />
            <MetricCell
              label="耗时"
              value={
                telemetry.latestTurn.durationMs !== null
                  ? formatDurationCompact(telemetry.latestTurn.durationMs)
                  : '—'
              }
            />
            <MetricCell
              label="缓存命中"
              value={
                telemetry.latestTurn.cacheHitPercent !== null
                  ? `${telemetry.latestTurn.cacheHitPercent.toFixed(1)}%`
                  : '—'
              }
            />
          </div>
        </section>
      )}

      {/* Segmented Composition Bar */}
      {hasComp && (
        <div className="px-0.5">
          <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
            {comp.userPct > 0 && (
              <div style={{ width: `${comp.userPct}%`, backgroundColor: 'var(--primary-base)' }} />
            )}
            {comp.assistantPct > 0 && (
              <div style={{ width: `${comp.assistantPct}%`, backgroundColor: 'var(--status-warning)' }} />
            )}
            {comp.toolsPct > 0 && (
              <div style={{ width: `${comp.toolsPct}%`, backgroundColor: 'var(--status-info)' }} />
            )}
            {comp.reasoningPct > 0 && (
              <div style={{ width: `${comp.reasoningPct}%`, backgroundColor: 'var(--status-success)' }} />
            )}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] tabular-nums text-[var(--surface-muted-foreground)]">
            <span className="inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: 'var(--primary-base)' }} />
              用户 {comp.userPct}%
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: 'var(--status-warning)' }} />
              助手 {comp.assistantPct}%
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: 'var(--status-info)' }} />
              工具 {comp.toolsPct}%
            </span>
            {comp.reasoningPct > 0 && (
              <span className="inline-flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: 'var(--status-success)' }} />
                思考 {comp.reasoningPct}%
              </span>
            )}
          </div>
        </div>
      )}

      {/* Raw Messages / Turns Timeline */}
      {telemetry.turnRows.length > 0 && (
        <section className="pt-1">
          <div className="mb-2 text-[11.5px] font-medium text-[var(--surface-muted-foreground)]">
            原始消息
          </div>
          <div className="flex flex-col gap-1.5">
            {telemetry.turnRows.map((row) => (
              <button
                key={row.turnId}
                type="button"
                onClick={() => onJumpToTurn?.(row.turnId)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg bg-[var(--surface-muted)] px-3 py-1.5 text-left text-[11.5px] transition-colors hover:bg-[var(--interactive-hover)]"
              >
                <span className="min-w-0 truncate font-mono text-[var(--surface-foreground)]">
                  {row.summary}
                </span>
                <span className="shrink-0 tabular-nums text-[var(--surface-muted-foreground)]">
                  {row.inputTokens > 0 || row.outputTokens > 0
                    ? `${formatTokensCompact(row.inputTokens)} / ${formatTokensCompact(row.outputTokens)}`
                    : ''}
                  {row.durationMs !== null
                    ? `${row.inputTokens > 0 || row.outputTokens > 0 ? ' · ' : ''}${formatDurationCompact(row.durationMs)}`
                    : ''}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Touched Files & Quick Git Link */}
      {telemetry.touchedFiles.length > 0 && (
        <section className="pt-1">
          <div className="mb-2 flex items-center justify-between text-[11.5px] font-medium text-[var(--surface-muted-foreground)]">
            <span>涉及文件 ({telemetry.touchedFiles.length})</span>
            <button
              type="button"
              onClick={() => onOpenGit('')}
              className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)]"
            >
              <RiGitBranchLine className="h-3 w-3" />
              <span>Git ({instanceName})</span>
            </button>
          </div>
          <div className="flex flex-col gap-1">
            {telemetry.touchedFiles.slice(0, 15).map((file) => (
              <button
                key={file}
                type="button"
                onClick={() => onOpenFile(file)}
                className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-muted)] px-2.5 py-1.5 text-left font-mono text-[11px] text-[var(--surface-muted-foreground)] transition-colors hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)]"
                title={file}
              >
                <RiFileTextLine className="h-3 w-3 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{file}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {telemetry.totalMessages === 0 && (
        <div className="rounded-xl bg-[var(--surface-muted)] px-3.5 py-5 text-center text-xs text-[var(--surface-muted-foreground)]">
          发送消息后，这里将实时显示上下文占用、Token 用量与消息明细。
        </div>
      )}
    </div>
  )
}

export default WorkStatusPane
