import React, { useState } from 'react'
import * as Collapsible from '@radix-ui/react-collapsible'
import {
  RiArrowDownSLine,
  RiBarChart2Line,
  RiCpuLine,
  RiFileTextLine,
  RiFolder3Line,
  RiGitBranchLine,
  RiRefreshLine,
  RiSettings3Line,
  RiSparklingLine
} from '@remixicon/react'
import { PROVIDER_IDS, PROVIDER_LABELS, type ProviderId, type ProviderInfo } from '@/chat-protocol'
import {
  formatDurationCompact,
  formatTokensCompact,
  formatUsd,
  type SessionTelemetry
} from '@/chat/usageTelemetry'
import { useWorkbenchUiStore } from '@/store/workbenchUiStore'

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
}

interface SectionProps {
  title: string
  icon: React.ReactNode
  summary?: string
  defaultOpen?: boolean
  children: React.ReactNode
}

function StatusSection({ title, icon, summary, defaultOpen = true, children }: SectionProps) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <Collapsible.Root
      open={open}
      onOpenChange={setOpen}
      className="border-b border-[var(--oc-edge-muted)] py-2.5 first:pt-1 last:border-b-0"
    >
      <Collapsible.Trigger asChild>
        <button
          type="button"
          className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-1 py-1 text-left transition-colors hover:bg-[color-mix(in_srgb,var(--surface-foreground)_4%,transparent)]"
        >
          <span className="shrink-0 text-[var(--surface-muted-foreground)]">{icon}</span>
          <span className="text-xs font-semibold text-[var(--surface-foreground)]">{title}</span>
          {summary && (
            <span className="ml-auto truncate text-[11px] tabular-nums text-[var(--surface-muted-foreground)]">
              {summary}
            </span>
          )}
          <RiArrowDownSLine
            className={`h-3.5 w-3.5 shrink-0 text-[var(--surface-muted-foreground)] transition-transform duration-150 ${
              summary ? '' : 'ml-auto'
            } ${open ? 'rotate-0' : '-rotate-90'}`}
          />
        </button>
      </Collapsible.Trigger>
      <Collapsible.Content className="flex flex-col gap-1.5 px-1 pt-2">
        {children}
      </Collapsible.Content>
    </Collapsible.Root>
  )
}

function StatusRow({
  label,
  value,
  tone
}: {
  label: string
  value: React.ReactNode
  tone?: 'success' | 'warning' | 'error' | 'muted'
}) {
  const color =
    tone === 'success'
      ? 'var(--status-success)'
      : tone === 'warning'
        ? 'var(--status-warning)'
        : tone === 'error'
          ? 'var(--status-error)'
          : tone === 'muted'
            ? 'var(--surface-muted-foreground)'
            : 'var(--surface-foreground)'
  return (
    <div className="flex items-center justify-between gap-2 text-xs">
      <span className="truncate text-[var(--surface-muted-foreground)]">{label}</span>
      <span className="shrink-0 font-medium tabular-nums" style={{ color }}>
        {value}
      </span>
    </div>
  )
}

function toneColor(tone: SessionTelemetry['contextTone']): string {
  if (tone === 'critical') return 'var(--status-error)'
  if (tone === 'warn') return 'var(--status-warning)'
  return 'var(--status-success)'
}

export const WorkStatusPane: React.FC<WorkStatusPaneProps> = ({
  instanceName,
  activeSessionTitle,
  statusText,
  turnActive,
  activeProvider,
  activeModel,
  providers,
  telemetry,
  onSelectProvider,
  onRefreshProviders,
  onOpenFile,
  onOpenGit
}) => {
  const expandReasoningWhileStreaming = useWorkbenchUiStore((s) => s.expandReasoningWhileStreaming)
  const setExpandReasoningWhileStreaming = useWorkbenchUiStore(
    (s) => s.setExpandReasoningWhileStreaming
  )
  const codeBlockLineWrap = useWorkbenchUiStore((s) => s.codeBlockLineWrap)
  const setCodeBlockLineWrap = useWorkbenchUiStore((s) => s.setCodeBlockLineWrap)

  const pct = telemetry.hasMeasuredContext ? Math.min(telemetry.contextPercent, 100) : 0
  const pctColor = toneColor(telemetry.contextTone)
  const pctLabel = telemetry.hasMeasuredContext
    ? `${Math.min(telemetry.contextPercent, 999).toFixed(1)}%`
    : '—'
  const costLabel = telemetry.hasCostData
    ? formatUsd(telemetry.displayCostUsd, telemetry.costIsEstimated)
    : '—'

  const providerMap = new Map<ProviderId, ProviderInfo>()
  for (const p of providers) providerMap.set(p.id, p)

  return (
    <div className="oc-scroll flex h-full min-h-0 flex-1 flex-col overflow-y-auto px-3.5 py-2.5 text-[var(--surface-foreground)]">
      {/* Section 1: Session & Context */}
      <StatusSection
        title="会话与上下文"
        icon={<RiSparklingLine className="h-3.5 w-3.5" />}
        summary={
          telemetry.hasCostData
            ? `${pctLabel} · ${costLabel}`
            : pctLabel !== '—'
              ? pctLabel
              : undefined
        }
      >
        {activeSessionTitle && (
          <StatusRow label="当前会话" value={activeSessionTitle} />
        )}
        <StatusRow
          label="上下文窗口占用"
          value={
            <span style={{ color: telemetry.hasMeasuredContext ? pctColor : 'var(--surface-muted-foreground)' }}>
              {pctLabel}
            </span>
          }
        />
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{ width: `${pct}%`, backgroundColor: pctColor }}
          />
        </div>
        <div className="flex justify-between text-[11px] tabular-nums text-[var(--surface-muted-foreground)]">
          <span>
            已用 {telemetry.hasMeasuredContext ? formatTokensCompact(telemetry.latestContextTokens) : '—'}
          </span>
          <span>上限 {formatTokensCompact(telemetry.contextLimit)}</span>
        </div>
        {telemetry.cacheHitPercent !== null && (
          <StatusRow
            label="缓存命中率"
            value={`${telemetry.cacheHitPercent.toFixed(1)}%`}
            tone={telemetry.cacheHitPercent >= 50 ? 'success' : undefined}
          />
        )}
        <StatusRow
          label={telemetry.costIsEstimated ? '估算费用（公开单价）' : '累计费用'}
          value={costLabel}
          tone={telemetry.hasCostData ? undefined : 'muted'}
        />
        {telemetry.costIsEstimated && (
          <p className="m-0 text-[10.5px] leading-snug text-[var(--surface-muted-foreground)]">
            当前引擎未返回计费金额，以上费用按公开每百万 Token 单价估算，仅供参考。
          </p>
        )}
      </StatusSection>

      {/* Section 2: Working Status & Telemetry */}
      <StatusSection
        title="工作状态与遥测"
        icon={<RiBarChart2Line className="h-3.5 w-3.5" />}
        summary={
          telemetry.lastDurationMs !== null
            ? formatDurationCompact(telemetry.lastDurationMs)
            : undefined
        }
      >
        <StatusRow
          label="运行状态"
          value={
            <span className="inline-flex items-center gap-1.5">
              <span
                className={`h-1.5 w-1.5 rounded-full ${turnActive ? 'animate-pulse' : ''}`}
                style={{
                  backgroundColor: turnActive ? 'var(--primary-base)' : 'var(--status-success)'
                }}
              />
              <span>{statusText}</span>
            </span>
          }
        />
        <StatusRow label="对话轮数" value={`${telemetry.userTurns} 轮`} />
        <StatusRow
          label="累计输入 / 输出"
          value={`${formatTokensCompact(telemetry.totalInputTokens)} / ${formatTokensCompact(telemetry.totalOutputTokens)}`}
        />
        {telemetry.totalCacheReadTokens > 0 && (
          <StatusRow
            label="累计缓存读取"
            value={formatTokensCompact(telemetry.totalCacheReadTokens)}
          />
        )}
        {telemetry.lastDurationMs !== null && (
          <StatusRow
            label="上轮耗时"
            value={formatDurationCompact(telemetry.lastDurationMs)}
          />
        )}
        {telemetry.lastTokensPerSec !== null && (
          <StatusRow
            label="上轮输出速率"
            value={`${telemetry.lastTokensPerSec.toFixed(1)} tok/s`}
          />
        )}
        {telemetry.toolsTotal > 0 && (
          <StatusRow
            label="工具调用"
            value={`共 ${telemetry.toolsTotal}（改 ${telemetry.toolsEdit} / 读 ${telemetry.toolsExplore} / 命 ${telemetry.toolsRun}）`}
          />
        )}
        {telemetry.toolsFailed > 0 && (
          <StatusRow label="失败调用" value={telemetry.toolsFailed} tone="error" />
        )}
        {telemetry.toolsDenied > 0 && (
          <StatusRow label="已拒绝调用" value={telemetry.toolsDenied} tone="warning" />
        )}
      </StatusSection>

      {/* Section 3: CLI Engines */}
      <StatusSection
        title="CLI 引擎"
        icon={<RiCpuLine className="h-3.5 w-3.5" />}
        summary={PROVIDER_LABELS[activeProvider]}
      >
        <div className="flex flex-col gap-1">
          {PROVIDER_IDS.map((id) => {
            const info = providerMap.get(id)
            const selected = id === activeProvider
            const dotColor = info
              ? info.available
                ? 'var(--status-success)'
                : 'var(--status-error)'
              : 'var(--surface-muted-foreground)'
            return (
              <button
                key={id}
                type="button"
                onClick={() => onSelectProvider(id)}
                className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--interactive-hover)] ${
                  selected
                    ? 'bg-[color-mix(in_srgb,var(--primary-base)_10%,transparent)] text-[var(--surface-foreground)]'
                    : 'text-[var(--surface-muted-foreground)]'
                }`}
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: dotColor }}
                />
                <span className="min-w-0 flex-1 truncate font-medium text-[var(--surface-foreground)]">
                  {info?.label || PROVIDER_LABELS[id]}
                </span>
                <span className="shrink-0 font-mono text-[10px] text-[var(--surface-muted-foreground)]">
                  {info?.available ? info.version || '可用' : info ? '不可用' : '检测中'}
                </span>
              </button>
            )
          })}
        </div>
        <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[var(--surface-muted-foreground)]">
          <span className="truncate font-mono">
            模型：{activeModel || '默认'}
          </span>
          <button
            type="button"
            onClick={onRefreshProviders}
            className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--surface-muted-foreground)] transition-colors hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)]"
          >
            <RiRefreshLine className="h-3 w-3" />
            <span>刷新</span>
          </button>
        </div>
      </StatusSection>

      {/* Section 4: Workspace & Touched Files */}
      <StatusSection
        title="工作区与涉及文件"
        icon={<RiFolder3Line className="h-3.5 w-3.5" />}
        summary={telemetry.touchedFiles.length > 0 ? `${telemetry.touchedFiles.length} 个` : undefined}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-[var(--surface-muted-foreground)]">实例</span>
          <span className="font-mono text-xs font-medium">{instanceName}</span>
        </div>
        <button
          type="button"
          onClick={() => onOpenGit('')}
          className="mt-0.5 flex w-full cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--interactive-border)] bg-[var(--surface-muted)] px-2.5 py-1.5 text-left text-xs text-[var(--surface-foreground)] transition-colors hover:bg-[var(--interactive-hover)]"
        >
          <RiGitBranchLine className="h-3.5 w-3.5 text-[var(--surface-muted-foreground)]" />
          <span className="flex-1">查看 Git 变更</span>
        </button>
        {telemetry.touchedFiles.length > 0 && (
          <div className="mt-1 flex flex-col gap-0.5">
            {telemetry.touchedFiles.slice(0, 20).map((file) => (
              <button
                key={file}
                type="button"
                onClick={() => onOpenFile(file)}
                className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-left font-mono text-[11px] text-[var(--surface-muted-foreground)] transition-colors hover:bg-[var(--interactive-hover)] hover:text-[var(--primary-base)]"
                title={file}
              >
                <RiFileTextLine className="h-3 w-3 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{file}</span>
              </button>
            ))}
          </div>
        )}
      </StatusSection>

      {/* Section 5: Display Preferences */}
      <StatusSection
        title="显示偏好"
        icon={<RiSettings3Line className="h-3.5 w-3.5" />}
        defaultOpen={false}
      >
        <label className="flex cursor-pointer items-center justify-between gap-2 py-0.5 text-xs">
          <span className="text-[var(--surface-foreground)]">流式回复时自动展开思考过程</span>
          <input
            type="checkbox"
            checked={expandReasoningWhileStreaming}
            onChange={(e) => setExpandReasoningWhileStreaming(e.target.checked)}
            className="h-3.5 w-3.5 accent-[var(--primary-base)]"
          />
        </label>
        <label className="flex cursor-pointer items-center justify-between gap-2 py-0.5 text-xs">
          <span className="text-[var(--surface-foreground)]">代码块自动换行</span>
          <input
            type="checkbox"
            checked={codeBlockLineWrap}
            onChange={(e) => setCodeBlockLineWrap(e.target.checked)}
            className="h-3.5 w-3.5 accent-[var(--primary-base)]"
          />
        </label>
      </StatusSection>
    </div>
  )
}

export default WorkStatusPane
