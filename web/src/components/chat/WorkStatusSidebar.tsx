import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  RiArrowDownSLine,
  RiArrowRightSLine,
  RiBarChart2Line,
  RiBookOpenLine,
  RiChat4Line,
  RiCheckboxCircleLine,
  RiCloseCircleLine,
  RiCloseLine,
  RiDashboard3Line,
  RiDatabase2Line,
  RiDeleteBinLine,
  RiDonutChartLine,
  RiErrorWarningLine,
  RiExternalLinkLine,
  RiFileEditLine,
  RiFileTextLine,
  RiFolder3Line,
  RiGitBranchLine,
  RiListSettingsLine,
  RiLoader4Line,
  RiPlugLine,
  RiPulseLine,
  RiPuzzleLine,
  RiRefreshLine,
  RiSparkling2Line,
  RiToolsLine
} from '@remixicon/react'
import {
  PROVIDER_IDS,
  PROVIDER_LABELS,
  isExtensionTarget,
  type CommandExecution,
  type ExtensionActionName,
  type ExtensionKind,
  type McpServerStatus,
  type ProviderCatalog,
  type ProviderId,
  type ProviderInfo
} from '@/chat-protocol'
import type { ExtensionNotice } from '@/chat/useChatStream'
import {
  formatDurationCompact,
  formatTokensCompact,
  formatUsd,
  type SessionTelemetry
} from '@/chat/usageTelemetry'
import { project } from '@/project/api'
import { buildGitRequest, type GitStatusResponse } from '@/project/git'
import { WORKSPACE_ROOT } from '@/project/paths'
import {
  useWorkbenchUiStore,
  type DockTab,
  type WorkStatusSectionId
} from '@/store/workbenchUiStore'
import { WorkStatusSectionsDialog } from './WorkStatusSectionsDialog'
import { cn } from '@/lib/utils'

export const WORK_STATUS_PANEL_WIDTH = 300
export const WORK_STATUS_MIN_CHAT_WIDTH = 560
export const WORK_STATUS_REQUIRED_WIDTH = WORK_STATUS_PANEL_WIDTH + WORK_STATUS_MIN_CHAT_WIDTH

export interface WorkStatusSidebarProps {
  instanceName: string
  visible: boolean
  overlay?: boolean
  turnActive: boolean
  activeProvider: ProviderId
  activeModel: string
  providers: readonly ProviderInfo[]
  catalog?: ProviderCatalog
  catalogLoading?: boolean
  extensionPendingKey?: string | null
  extensionNotice?: ExtensionNotice | null
  telemetry: SessionTelemetry
  hasTurns?: boolean
  onSelectProvider: (id: ProviderId) => void
  onRefreshProviders: () => void
  onRefreshCatalog?: (provider?: ProviderId, refresh?: boolean) => void
  onExtensionAction?: (
    provider: ProviderId,
    kind: ExtensionKind,
    action: ExtensionActionName,
    target: string
  ) => void
  onClearExtensionNotice?: () => void
  onInsertText?: (text: string) => void
  onOpenDockTab: (tab: DockTab) => void
  onOpenFile: (path: string) => void
  onOpenGit: (path: string) => void
  onJumpToTurn?: (turnId: string) => void
  onRequestCloseOverlay?: () => void
}

const EXECUTION_BADGES: Record<CommandExecution, string> = {
  native: '原生',
  web: '面板',
  terminal: '终端'
}

const MCP_STATUS_LABELS: Record<McpServerStatus, string> = {
  connected: '已连接',
  enabled: '已启用',
  disabled: '已禁用',
  error: '异常',
  unknown: '未知'
}

function mcpDotColor(status: McpServerStatus): string {
  switch (status) {
    case 'connected':
    case 'enabled':
      return 'var(--status-success)'
    case 'error':
      return 'var(--status-error)'
    case 'unknown':
      return 'var(--status-warning)'
    default:
      return 'color-mix(in srgb, var(--surface-foreground) 25%, transparent)'
  }
}

type ValueTone = 'default' | 'muted' | 'success' | 'warning' | 'error'

const TONE_COLORS: Record<Exclude<ValueTone, 'default' | 'muted'>, string> = {
  success: 'var(--status-success)',
  warning: 'var(--status-warning)',
  error: 'var(--status-error)'
}

function StatusValue({ children, tone = 'default' }: { children: React.ReactNode; tone?: ValueTone }) {
  return (
    <span
      className={cn(tone === 'muted' && 'text-[var(--surface-muted-foreground)]')}
      style={tone === 'default' || tone === 'muted' ? undefined : { color: TONE_COLORS[tone] }}
    >
      {children}
    </span>
  )
}

function StatusSection({
  title,
  icon: Icon,
  subject,
  children
}: {
  title: string
  icon: typeof RiChat4Line
  subject?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className="flex flex-col [&:not(:first-child)]:mt-5">
      <div
        data-work-status-heading=""
        className="mb-0.5 flex h-6 items-center gap-2 px-1"
      >
        <Icon className="h-[13px] w-[13px] shrink-0 text-[var(--surface-muted-foreground)]" />
        <h3 className="m-0 min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--surface-foreground)]">
          {title}
        </h3>
        {subject !== undefined && subject !== null && (
          <span className="min-w-0 max-w-[58%] truncate text-right text-[13px] tabular-nums text-[var(--surface-foreground)]">
            {subject}
          </span>
        )}
      </div>
      {children}
    </section>
  )
}

function CollapsibleSection({
  id,
  title,
  icon: Icon,
  summary,
  defaultExpanded = false,
  titleAction,
  children
}: {
  id: string
  title: string
  icon: typeof RiChat4Line
  summary?: React.ReactNode
  defaultExpanded?: boolean
  titleAction?: React.ReactNode
  children: React.ReactNode
}) {
  const stored = useWorkbenchUiStore((s) => s.workStatusExpandedSections[id])
  const setExpanded = useWorkbenchUiStore((s) => s.setWorkStatusSectionExpanded)
  const expanded = stored ?? defaultExpanded
  const hasSummary = summary !== undefined && summary !== null

  return (
    <section data-work-status-section={id} className="flex flex-col [&:not(:first-child)]:mt-5">
      <div data-work-status-heading="" className="mb-0.5 flex h-6 items-center gap-1">
        <div className="group/ws-head relative flex min-w-0 flex-1 items-center">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(id, !expanded)}
            className="absolute inset-0 cursor-pointer rounded-md border-0 bg-transparent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--interactive-focus-ring)]"
          />
          <div className="pointer-events-none relative flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 text-left">
            <span className="relative inline-flex h-[13px] w-[13px] shrink-0 items-center justify-center">
              <span
                className={cn(
                  'inline-flex transition-opacity',
                  expanded ? 'opacity-0' : 'group-hover/ws-head:opacity-0'
                )}
              >
                <Icon className="h-[13px] w-[13px] text-[var(--surface-muted-foreground)]" />
              </span>
              <span
                className={cn(
                  'absolute inset-0 inline-flex items-center justify-center text-[var(--surface-muted-foreground)] transition-opacity',
                  expanded ? 'opacity-100' : 'opacity-0 group-hover/ws-head:opacity-100'
                )}
              >
                {expanded ? (
                  <RiArrowDownSLine className="h-[14px] w-[14px]" />
                ) : (
                  <RiArrowRightSLine className="h-[14px] w-[14px]" />
                )}
              </span>
            </span>
            <span className="min-w-0 truncate text-[13px] font-medium text-[var(--surface-foreground)]">
              {title}
            </span>
            {titleAction && (
              <span className="pointer-events-auto inline-flex shrink-0 items-center">
                {titleAction}
              </span>
            )}
            <span className="flex-1" />
            {hasSummary && (
              <span className="min-w-0 max-w-[58%] truncate text-right text-[13px] tabular-nums text-[var(--surface-foreground)]">
                {summary}
              </span>
            )}
          </div>
        </div>
      </div>
      {expanded && children}
    </section>
  )
}

function StatusRow({
  icon: Icon,
  leading,
  label,
  value,
  detail,
  muted,
  title,
  onClick,
  ariaLabel
}: {
  icon?: typeof RiChat4Line
  leading?: React.ReactNode
  label: React.ReactNode
  value?: React.ReactNode
  detail?: React.ReactNode
  muted?: boolean
  title?: string
  onClick?: () => void
  ariaLabel?: string
}) {
  const twoLines = detail !== undefined && detail !== null
  const leadingNode =
    leading ??
    (Icon ? <Icon className="h-[13px] w-[13px] shrink-0 text-[var(--surface-muted-foreground)]" /> : null)

  const body = twoLines ? (
    <>
      {leadingNode && <span className="flex h-5 shrink-0 items-center">{leadingNode}</span>}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex h-5 min-w-0 items-center gap-2">
          <span
            className={cn(
              'min-w-0 flex-1 truncate text-[13px]',
              muted ? 'text-[var(--surface-muted-foreground)]' : 'text-[var(--surface-foreground)]'
            )}
          >
            {label}
          </span>
          {value !== undefined && value !== null && (
            <span className="flex shrink-0 items-center gap-1.5 text-[13px] tabular-nums text-[var(--surface-foreground)]">
              {value}
            </span>
          )}
        </span>
        <span className="min-w-0 truncate text-[11px] leading-4 text-[var(--surface-muted-foreground)]">
          {detail}
        </span>
      </span>
    </>
  ) : (
    <>
      {leadingNode}
      <span
        className={cn(
          'min-w-0 flex-1 truncate text-[13px]',
          muted ? 'text-[var(--surface-muted-foreground)]' : 'text-[var(--surface-foreground)]'
        )}
      >
        {label}
      </span>
      {value !== undefined && value !== null && (
        <span className="flex shrink-0 items-center gap-1.5 text-[13px] tabular-nums text-[var(--surface-foreground)]">
          {value}
        </span>
      )}
    </>
  )

  const rowClass = cn(
    'flex w-full rounded-md px-1 text-left text-[13px] text-[var(--surface-muted-foreground)]',
    twoLines ? 'items-start gap-2 py-[3px]' : 'h-[26px] items-center gap-2'
  )

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={ariaLabel}
        title={title}
        className={cn(
          rowClass,
          'cursor-pointer border-0 bg-transparent transition-colors hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--interactive-focus-ring)]'
        )}
      >
        {body}
      </button>
    )
  }

  return (
    <div className={rowClass} title={title}>
      {body}
    </div>
  )
}

function StatusMeter({ percent, color }: { percent: number; color: string }) {
  const clamped = Math.max(0, Math.min(100, percent))
  return (
    <div className="mx-1 mb-[5px] mt-[3px] h-1 overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--surface-foreground)_9%,transparent)]">
      <div
        className={cn('h-full rounded-full transition-[width] duration-300', clamped > 0 && 'min-w-1')}
        style={{ width: `${clamped}%`, backgroundColor: color }}
      />
    </div>
  )
}

function StatusNote({ children, title }: { children: React.ReactNode; title?: string }) {
  return (
    <p
      className="mx-1 mb-1 mt-0 truncate text-[11px] leading-4 tabular-nums text-[var(--surface-muted-foreground)]"
      title={title}
    >
      {children}
    </p>
  )
}

interface GitSummary {
  branch: string
  staged: number
  unstaged: number
  total: number
}

function summarizeGit(res: GitStatusResponse): GitSummary {
  let staged = 0
  let unstaged = 0
  for (const entry of res.entries ?? []) {
    const x = entry.x || ' '
    const y = entry.y || ' '
    if (x === '!' && y === '!') continue
    if (x === '??' || y === '??' || (x === '?' && y === '?')) {
      unstaged += 1
      continue
    }
    if (x !== ' ' && x !== '?' && x !== '!') staged += 1
    if (y !== ' ' && y !== '!') unstaged += 1
  }
  return {
    branch: (res.branch || '').trim(),
    staged,
    unstaged,
    total: staged + unstaged
  }
}

export function WorkStatusSidebar({
  instanceName,
  visible,
  overlay = false,
  turnActive,
  activeProvider,
  activeModel,
  providers,
  catalog,
  catalogLoading = false,
  extensionPendingKey = null,
  extensionNotice = null,
  telemetry,
  hasTurns = false,
  onSelectProvider,
  onRefreshProviders,
  onRefreshCatalog,
  onExtensionAction,
  onClearExtensionNotice,
  onInsertText,
  onOpenDockTab,
  onOpenFile,
  onOpenGit,
  onJumpToTurn,
  onRequestCloseOverlay
}: WorkStatusSidebarProps) {
  const sectionOrder = useWorkbenchUiStore((s) => s.workStatusSectionOrder)
  const hiddenSections = useWorkbenchUiStore((s) => s.workStatusHiddenSections)
  const [sectionsDialogOpen, setSectionsDialogOpen] = useState(false)
  const [gitSummary, setGitSummary] = useState<GitSummary | null>(null)
  const [gitLoading, setGitLoading] = useState(false)
  const [pluginDraft, setPluginDraft] = useState('')
  const [pluginError, setPluginError] = useState('')

  const asideRef = useRef<HTMLElement | null>(null)
  const gitSeqRef = useRef(0)
  const prevTurnActiveRef = useRef(turnActive)
  const prevVisibleRef = useRef(false)

  const hiddenSet = useMemo(() => new Set(hiddenSections), [hiddenSections])
  const showRepository = !hiddenSet.has('repository')

  const fetchGitSummary = useCallback(async () => {
    const seq = ++gitSeqRef.current
    if (!instanceName) {
      setGitSummary(null)
      return
    }
    const payload = buildGitRequest('git_status', '')
    if (!payload) return
    setGitLoading(true)
    try {
      const res = await project<GitStatusResponse>(instanceName, payload)
      if (seq !== gitSeqRef.current) return
      if (res && res.ok === true) {
        setGitSummary(summarizeGit(res))
      } else {
        setGitSummary(null)
      }
    } catch {
      if (seq === gitSeqRef.current) setGitSummary(null)
    } finally {
      if (seq === gitSeqRef.current) setGitLoading(false)
    }
  }, [instanceName])

  // Clear git snapshot on instance change
  useEffect(() => {
    gitSeqRef.current += 1
    setGitSummary(null)
    if (visible && showRepository) {
      void fetchGitSummary()
    }
  }, [instanceName])

  // Refresh when panel becomes visible or when an agent turn finishes
  useEffect(() => {
    const becameVisible = visible && !prevVisibleRef.current
    const turnFinished = prevTurnActiveRef.current && !turnActive
    prevVisibleRef.current = visible
    prevTurnActiveRef.current = turnActive

    if (visible && showRepository && (becameVisible || turnFinished)) {
      void fetchGitSummary()
    }
  }, [visible, showRepository, turnActive, fetchGitSummary])

  // Overlay outside-click & Escape dismiss
  useEffect(() => {
    if (!overlay || !visible || sectionsDialogOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (!target) return
      if (asideRef.current?.contains(target)) return
      if (target.closest('[data-work-status-toggle]')) return
      if (target.closest('[role="dialog"]')) return
      onRequestCloseOverlay?.()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        onRequestCloseOverlay?.()
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [overlay, visible, sectionsDialogOpen, onRequestCloseOverlay])

  const meterColor =
    telemetry.contextTone === 'critical'
      ? 'var(--status-error)'
      : telemetry.contextTone === 'warn'
        ? 'var(--status-warning)'
        : 'var(--surface-muted-foreground)'

  const pct = telemetry.hasMeasuredContext ? Math.min(telemetry.contextPercent, 100) : 0
  const pctLabel = telemetry.hasMeasuredContext
    ? `${Math.min(telemetry.contextPercent, 999).toFixed(1)}%`
    : '—'
  const costText = telemetry.hasCostData
    ? formatUsd(telemetry.displayCostUsd, telemetry.costIsEstimated)
    : null

  const providerList = useMemo<readonly ProviderInfo[]>(() => {
    if (providers.length > 0) return providers
    return PROVIDER_IDS.map((id) => ({
      id,
      label: PROVIDER_LABELS[id],
      available: id === activeProvider,
      capabilities: { tools: true, approval: true, thinking: true, resume: true }
    }))
  }, [providers, activeProvider])

  const availableProviders = providerList.filter((p) => p.available).length

  const visibleOrderedSections = useMemo(
    () =>
      sectionOrder.filter((id) => {
        if (hiddenSet.has(id)) return false
        if (id === 'activities' && telemetry.toolsTotal === 0) return false
        if (id === 'files' && telemetry.touchedFiles.length === 0) return false
        return true
      }),
    [sectionOrder, hiddenSet, telemetry.toolsTotal, telemetry.touchedFiles.length]
  )

  const allHidden = sectionOrder.every((id) => hiddenSet.has(id))

  const renderSection = (id: WorkStatusSectionId): React.ReactNode => {
    switch (id) {
      case 'session':
        return (
          <StatusSection key={id} title="会话" icon={RiChat4Line}>
            <StatusRow
              icon={RiDonutChartLine}
              onClick={() => onOpenDockTab('status')}
              ariaLabel="打开上下文面板"
              label="上下文"
              value={
                <StatusValue>
                  {pctLabel}
                  {costText ? (
                    <span className="text-[var(--surface-muted-foreground)]"> · {costText}</span>
                  ) : null}
                </StatusValue>
              }
            />
            <StatusMeter percent={pct} color={meterColor} />
            <StatusNote>
              {telemetry.hasMeasuredContext
                ? `${formatTokensCompact(telemetry.latestContextTokens)} / ${formatTokensCompact(telemetry.contextLimit)} · 入 ${formatTokensCompact(telemetry.totalInputTokens)} · 出 ${formatTokensCompact(telemetry.totalOutputTokens)}`
                : '发送消息后实时统计上下文'}
            </StatusNote>
            {telemetry.cacheHitPercent !== null && (
              <StatusRow
                icon={RiDatabase2Line}
                label="提示缓存"
                title="累计提示缓存命中率"
                value={<StatusValue>{telemetry.cacheHitPercent.toFixed(1)}%</StatusValue>}
              />
            )}
            <StatusRow
              icon={RiPulseLine}
              label={PROVIDER_LABELS[activeProvider]}
              detail={activeModel || '默认模型'}
              value={
                <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--surface-muted-foreground)]">
                  <span
                    className={cn(
                      'h-1.5 w-1.5 rounded-full',
                      turnActive ? 'animate-pulse bg-[var(--primary-base)]' : 'bg-[var(--status-success)]'
                    )}
                    aria-hidden="true"
                  />
                  <span>{turnActive ? '运行中' : '就绪'}</span>
                </span>
              }
            />
          </StatusSection>
        )

      case 'repository':
        return (
          <StatusSection
            key={id}
            title="项目"
            icon={RiFolder3Line}
            subject={instanceName}
          >
            {gitSummary?.branch && (
              <StatusRow
                icon={RiGitBranchLine}
                onClick={() => onOpenGit('')}
                ariaLabel="打开 Git 变更面板"
                label={gitSummary.branch}
                value={
                  gitSummary.total > 0 ? (
                    <StatusValue tone="muted">{gitSummary.total} 处</StatusValue>
                  ) : undefined
                }
              />
            )}
            {gitSummary && gitSummary.total > 0 && (
              <StatusRow
                icon={RiFileEditLine}
                onClick={() => onOpenGit('')}
                ariaLabel="查看 Git 变更文件"
                label={`${gitSummary.total} 个文件有变更`}
                value={
                  <StatusValue tone="muted">
                    {`暂存 ${gitSummary.staged} · 未暂存 ${gitSummary.unstaged}`}
                  </StatusValue>
                }
              />
            )}
            {gitSummary && gitSummary.total === 0 && (
              <StatusRow
                icon={RiCheckboxCircleLine}
                label="工作区干净"
                muted
                onClick={() => onOpenGit('')}
                value={
                  gitLoading ? (
                    <RiLoader4Line className="h-3 w-3 animate-spin text-[var(--surface-muted-foreground)]" />
                  ) : undefined
                }
              />
            )}
            <StatusRow
              icon={RiFolder3Line}
              label={WORKSPACE_ROOT}
              muted
              onClick={() => onOpenDockTab('files')}
              ariaLabel="打开文件浏览器"
            />
          </StatusSection>
        )

      case 'usage':
        return (
          <CollapsibleSection
            key={id}
            id="usage"
            title="用量"
            icon={RiDashboard3Line}
            summary={
              costText ??
              (telemetry.totalInputTokens + telemetry.totalOutputTokens > 0
                ? formatTokensCompact(telemetry.totalInputTokens + telemetry.totalOutputTokens)
                : '0')
            }
          >
            <StatusRow
              label="输入 Token"
              muted
              value={<StatusValue>{telemetry.totalInputTokens.toLocaleString()}</StatusValue>}
            />
            <StatusRow
              label="输出 Token"
              muted
              value={<StatusValue>{telemetry.totalOutputTokens.toLocaleString()}</StatusValue>}
            />
            <StatusRow
              label="缓存读取"
              muted
              value={<StatusValue>{telemetry.totalCacheReadTokens.toLocaleString()}</StatusValue>}
            />
            {costText && (
              <StatusRow
                label={telemetry.costIsEstimated ? '估算费用' : '累计费用'}
                muted
                value={<StatusValue>{costText}</StatusValue>}
              />
            )}
            <StatusRow
              icon={RiExternalLinkLine}
              label="查看完整上下文"
              muted
              onClick={() => onOpenDockTab('status')}
            />
          </CollapsibleSection>
        )

      case 'sources': {
        const skills = catalog?.skills ?? []
        const commands = catalog?.commands ?? []
        return (
          <CollapsibleSection
            key={id}
            id="sources"
            title="上下文来源"
            icon={RiBookOpenLine}
            summary={`${skills.length} 技能 · ${commands.length} 命令`}
            titleAction={
              onRefreshCatalog ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onRefreshCatalog(activeProvider, true)
                  }}
                  aria-label="刷新技能与命令"
                  title="刷新技能与命令"
                  className="oc-quiet-icon inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded border-0 bg-transparent"
                >
                  {catalogLoading ? (
                    <RiLoader4Line className="h-3 w-3 animate-spin" />
                  ) : (
                    <RiRefreshLine className="h-3 w-3" />
                  )}
                </button>
              ) : undefined
            }
          >
            <div className="oc-scroll flex max-h-[16rem] flex-col overflow-y-auto">
              {skills.length === 0 && commands.length === 0 ? (
                <StatusNote>
                  {catalogLoading ? '正在加载技能与命令…' : '当前引擎暂无已加载技能或命令'}
                </StatusNote>
              ) : (
                <>
                  {skills.length > 0 && (
                    <div className="mb-1">
                      <div className="px-1 py-0.5 text-[10.5px] font-medium text-[var(--surface-muted-foreground)]">
                        Skills 技能
                      </div>
                      {skills.map((skill) => {
                        const token = skill.trigger?.trim() || `$${skill.name}`
                        return (
                          <StatusRow
                            key={`skill:${skill.source}:${skill.name}`}
                            label={<span className="font-mono text-[12px]">{token}</span>}
                            detail={skill.description || undefined}
                            value={
                              <span className="text-[10.5px] text-[var(--surface-muted-foreground)]">
                                {skill.source}
                              </span>
                            }
                            title={skill.description ? `${token} · ${skill.description}` : `点击插入 ${token}`}
                            onClick={onInsertText ? () => onInsertText(`${token} `) : undefined}
                          />
                        )
                      })}
                    </div>
                  )}
                  {commands.length > 0 && (
                    <div>
                      <div className="px-1 py-0.5 text-[10.5px] font-medium text-[var(--surface-muted-foreground)]">
                        命令
                      </div>
                      {commands.map((cmd) => {
                        const norm = cmd.name.trim().replace(/^\/+/, '')
                        return (
                          <StatusRow
                            key={`cmd:${cmd.source}:${norm}`}
                            label={<span className="font-mono text-[12px]">/{norm}</span>}
                            detail={cmd.description || undefined}
                            value={
                              <span className="rounded bg-[color-mix(in_srgb,var(--surface-foreground)_7%,transparent)] px-1 py-px text-[10px] text-[var(--surface-muted-foreground)]">
                                {EXECUTION_BADGES[cmd.execution]}
                              </span>
                            }
                            title={cmd.description ? `/${norm} · ${cmd.description}` : `点击插入 /${norm}`}
                            onClick={onInsertText ? () => onInsertText(`/${norm} `) : undefined}
                          />
                        )
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          </CollapsibleSection>
        )
      }

      case 'mcp': {
        const servers = catalog?.mcp_servers ?? []
        const enabledCount = servers.filter(
          (s) => s.status === 'connected' || s.status === 'enabled'
        ).length
        return (
          <CollapsibleSection
            key={id}
            id="mcp"
            title="MCP"
            icon={RiPlugLine}
            defaultExpanded
            summary={`${enabledCount}/${servers.length}`}
            titleAction={
              onRefreshCatalog ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onRefreshCatalog(activeProvider, true)
                  }}
                  aria-label="刷新 MCP 状态"
                  title="刷新 MCP 状态"
                  className="oc-quiet-icon inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded border-0 bg-transparent"
                >
                  {catalogLoading ? (
                    <RiLoader4Line className="h-3 w-3 animate-spin" />
                  ) : (
                    <RiRefreshLine className="h-3 w-3" />
                  )}
                </button>
              ) : undefined
            }
          >
            <div className="oc-scroll flex max-h-[14rem] flex-col overflow-y-auto">
              {servers.length === 0 ? (
                <StatusNote>
                  {catalogLoading ? '正在加载 MCP 服务…' : '未配置 MCP 服务'}
                </StatusNote>
              ) : (
                servers.map((srv) => {
                  const isOn = srv.status === 'connected' || srv.status === 'enabled'
                  const nextAction: ExtensionActionName = isOn ? 'disable' : 'enable'
                  const actionKey = `${activeProvider}:mcp:${nextAction}:${srv.name}`
                  const isPending = extensionPendingKey === actionKey
                  const dot = (
                    <span
                      className="mx-[3px] h-[6px] w-[6px] shrink-0 rounded-full"
                      style={{ backgroundColor: mcpDotColor(srv.status) }}
                      aria-hidden="true"
                    />
                  )
                  return (
                    <StatusRow
                      key={srv.name}
                      leading={dot}
                      label={srv.name}
                      detail={
                        srv.transport || srv.target
                          ? [srv.transport, srv.target].filter(Boolean).join(' · ')
                          : MCP_STATUS_LABELS[srv.status]
                      }
                      title={`${srv.name} · ${MCP_STATUS_LABELS[srv.status]}${srv.target ? ` (${srv.target})` : ''}`}
                      value={
                        isPending ? (
                          <RiLoader4Line className="h-3.5 w-3.5 animate-spin text-[var(--primary-base)]" />
                        ) : srv.manageable && onExtensionAction ? (
                          <button
                            type="button"
                            role="switch"
                            aria-checked={isOn}
                            aria-label={`${isOn ? '禁用' : '启用'} MCP ${srv.name}`}
                            data-checked={isOn ? 'true' : 'false'}
                            disabled={Boolean(extensionPendingKey)}
                            onClick={() =>
                              onExtensionAction(activeProvider, 'mcp', nextAction, srv.name)
                            }
                            className="oc-switch scale-[0.76] origin-right"
                          >
                            <span className="oc-switch-thumb" />
                          </button>
                        ) : (
                          <span className="text-[11px] text-[var(--surface-muted-foreground)]">
                            {srv.transport || MCP_STATUS_LABELS[srv.status]}
                          </span>
                        )
                      }
                    />
                  )
                })
              )}
            </div>
          </CollapsibleSection>
        )
      }

      case 'plugins': {
        const plugins = catalog?.plugins ?? []
        const enabledCount = plugins.filter((p) => p.enabled).length
        const submitInstall = () => {
          const target = pluginDraft.trim()
          if (!target || !isExtensionTarget(target)) {
            setPluginError('插件标识格式无效')
            return
          }
          setPluginError('')
          onExtensionAction?.(activeProvider, 'plugin', 'install', target)
          setPluginDraft('')
        }
        const installPending =
          extensionPendingKey !== null &&
          extensionPendingKey.startsWith(`${activeProvider}:plugin:install:`)
        return (
          <CollapsibleSection
            key={id}
            id="plugins"
            title="插件"
            icon={RiPuzzleLine}
            summary={`${enabledCount}/${plugins.length}`}
            titleAction={
              onRefreshCatalog ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onRefreshCatalog(activeProvider, true)
                  }}
                  aria-label="刷新插件列表"
                  title="刷新插件列表"
                  className="oc-quiet-icon inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded border-0 bg-transparent"
                >
                  {catalogLoading ? (
                    <RiLoader4Line className="h-3 w-3 animate-spin" />
                  ) : (
                    <RiRefreshLine className="h-3 w-3" />
                  )}
                </button>
              ) : undefined
            }
          >
            <div className="flex flex-col gap-1.5">
              {plugins.length === 0 ? (
                <StatusNote>
                  {catalogLoading ? '正在加载插件列表…' : '暂无已安装插件'}
                </StatusNote>
              ) : (
                <div className="oc-scroll flex max-h-[14rem] flex-col overflow-y-auto">
                  {plugins.map((plugin) => {
                    const toggleAction: ExtensionActionName = plugin.enabled ? 'disable' : 'enable'
                    const toggleKey = `${activeProvider}:plugin:${toggleAction}:${plugin.id}`
                    const uninstallKey = `${activeProvider}:plugin:uninstall:${plugin.id}`
                    const isPending =
                      extensionPendingKey === toggleKey || extensionPendingKey === uninstallKey
                    const detail = [plugin.version, plugin.source].filter(Boolean).join(' · ')
                    return (
                      <StatusRow
                        key={plugin.id}
                        label={plugin.name || plugin.id}
                        detail={detail || plugin.description || undefined}
                        title={[plugin.name, plugin.id, plugin.version, plugin.description]
                          .filter(Boolean)
                          .join(' · ')}
                        muted={!plugin.enabled}
                        value={
                          isPending ? (
                            <RiLoader4Line className="h-3.5 w-3.5 animate-spin text-[var(--primary-base)]" />
                          ) : plugin.manageable && onExtensionAction ? (
                            <span className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                role="switch"
                                aria-checked={plugin.enabled}
                                aria-label={`${plugin.enabled ? '禁用' : '启用'}插件 ${plugin.name}`}
                                data-checked={plugin.enabled ? 'true' : 'false'}
                                disabled={Boolean(extensionPendingKey)}
                                onClick={() =>
                                  onExtensionAction(
                                    activeProvider,
                                    'plugin',
                                    toggleAction,
                                    plugin.id
                                  )
                                }
                                className="oc-switch scale-[0.74] origin-right"
                              >
                                <span className="oc-switch-thumb" />
                              </button>
                              <button
                                type="button"
                                disabled={Boolean(extensionPendingKey)}
                                aria-label={`卸载插件 ${plugin.name}`}
                                title={`卸载插件 ${plugin.name}`}
                                onClick={() =>
                                  onExtensionAction(
                                    activeProvider,
                                    'plugin',
                                    'uninstall',
                                    plugin.id
                                  )
                                }
                                className="oc-quiet-icon inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded border-0 bg-transparent hover:!text-[var(--status-error)] disabled:opacity-40"
                              >
                                <RiDeleteBinLine className="h-3 w-3" />
                              </button>
                            </span>
                          ) : (
                            <span className="text-[11px] text-[var(--surface-muted-foreground)]">
                              {plugin.enabled ? '已启用' : '已禁用'}
                            </span>
                          )
                        }
                      />
                    )
                  })}
                </div>
              )}

              {onExtensionAction && (
                <div className="px-1 pt-0.5">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={pluginDraft}
                      disabled={installPending}
                      onChange={(e) => {
                        setPluginDraft(e.target.value)
                        if (pluginError) setPluginError('')
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          submitInstall()
                        }
                      }}
                      placeholder="安装插件 ID / 包名"
                      aria-label="安装插件"
                      className="h-7 min-w-0 flex-1 rounded-md border border-[var(--interactive-border)] bg-[var(--surface-background)] px-2 font-mono text-[11px] text-[var(--surface-foreground)] outline-none focus:border-[var(--primary-base)]"
                    />
                    <button
                      type="button"
                      disabled={installPending || Boolean(extensionPendingKey)}
                      onClick={submitInstall}
                      className="oc-button h-7 shrink-0 px-2.5 text-[11px]"
                    >
                      {installPending ? (
                        <RiLoader4Line className="h-3 w-3 animate-spin" />
                      ) : (
                        '安装'
                      )}
                    </button>
                  </div>
                  {pluginError && (
                    <p className="m-0 mt-1 text-[10.5px] text-[var(--status-error)]">
                      {pluginError}
                    </p>
                  )}
                </div>
              )}
            </div>
          </CollapsibleSection>
        )
      }

      case 'telemetry':
        return (
          <CollapsibleSection
            key={id}
            id="telemetry"
            title="轮次统计"
            icon={RiBarChart2Line}
            summary={
              telemetry.lastDurationMs !== null
                ? formatDurationCompact(telemetry.lastDurationMs)
                : '—'
            }
          >
            {telemetry.latestTurn?.tokensPerSec !== null &&
              telemetry.latestTurn?.tokensPerSec !== undefined && (
                <StatusRow
                  label="输出速率"
                  muted
                  value={<StatusValue>{telemetry.latestTurn.tokensPerSec.toFixed(1)} tok/s</StatusValue>}
                />
              )}
            {telemetry.lastDurationMs !== null && (
              <StatusRow
                label="本轮耗时"
                muted
                value={<StatusValue>{formatDurationCompact(telemetry.lastDurationMs)}</StatusValue>}
              />
            )}
            {telemetry.totalDurationMs > 0 && (
              <StatusRow
                label="累计耗时"
                muted
                value={<StatusValue>{formatDurationCompact(telemetry.totalDurationMs)}</StatusValue>}
              />
            )}
            {telemetry.latestTurn && (
              <StatusRow
                label="本轮 Token"
                muted
                value={
                  <StatusValue>
                    {`${formatTokensCompact(telemetry.latestTurn.inputTokens)} / ${formatTokensCompact(telemetry.latestTurn.outputTokens)}`}
                  </StatusValue>
                }
              />
            )}
            {telemetry.latestTurn?.cacheHitPercent !== null &&
              telemetry.latestTurn?.cacheHitPercent !== undefined && (
                <StatusRow
                  label="本轮缓存命中"
                  muted
                  value={
                    <StatusValue
                      tone={telemetry.latestTurn.cacheHitPercent >= 50 ? 'success' : 'default'}
                    >
                      {`${telemetry.latestTurn.cacheHitPercent.toFixed(1)}%`}
                    </StatusValue>
                  }
                />
              )}
            <StatusRow
              label="对话轮次"
              muted
              value={
                <StatusValue>
                  {`${telemetry.userTurns} 问 · ${telemetry.assistantTurns} 答`}
                </StatusValue>
              }
            />
          </CollapsibleSection>
        )

      case 'activities':
        return (
          <CollapsibleSection
            key={id}
            id="activities"
            title="工具与活动"
            icon={RiToolsLine}
            defaultExpanded
            summary={
              telemetry.toolsRunning > 0
                ? `${telemetry.toolsRunning}/${telemetry.toolsTotal}`
                : `${telemetry.toolsTotal}`
            }
          >
            <div className="oc-scroll flex max-h-[16rem] flex-col overflow-y-auto">
              {telemetry.toolRows.slice(0, 20).map((row) => {
                const iconNode =
                  row.status === 'running' || row.status === 'pending' ? (
                    <RiLoader4Line className="h-[13px] w-[13px] animate-spin text-[var(--primary-base)]" />
                  ) : row.status === 'success' ? (
                    <RiCheckboxCircleLine className="h-[13px] w-[13px] text-[var(--status-success)]" />
                  ) : row.status === 'failed' ? (
                    <RiErrorWarningLine className="h-[13px] w-[13px] text-[var(--status-error)]" />
                  ) : (
                    <RiCloseCircleLine className="h-[13px] w-[13px] text-[var(--status-warning)]" />
                  )
                return (
                  <StatusRow
                    key={row.id}
                    leading={iconNode}
                    label={row.name}
                    detail={row.target || undefined}
                    title={row.target ? `${row.name} · ${row.target}` : row.name}
                    onClick={() => {
                      if (row.filePath) onOpenFile(row.filePath)
                      else onJumpToTurn?.(row.turnId)
                    }}
                  />
                )
              })}
            </div>
          </CollapsibleSection>
        )

      case 'engines':
        return (
          <CollapsibleSection
            key={id}
            id="engines"
            title="CLI 引擎"
            icon={RiSparkling2Line}
            defaultExpanded
            summary={`${availableProviders}/${providerList.length}`}
            titleAction={
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onRefreshProviders()
                }}
                aria-label="刷新 CLI 引擎状态"
                title="刷新 CLI 引擎状态"
                className="oc-quiet-icon inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded border-0 bg-transparent"
              >
                <RiRefreshLine className="h-3 w-3" />
              </button>
            }
          >
            <div className="flex flex-col">
              {providerList.map((p) => {
                const isActive = p.id === activeProvider
                const dot = (
                  <span
                    className={cn(
                      'mx-[3px] h-[6px] w-[6px] shrink-0 rounded-full',
                      p.available
                        ? 'bg-[var(--status-success)]'
                        : 'bg-[color-mix(in_srgb,var(--surface-foreground)_22%,transparent)]'
                    )}
                    aria-hidden="true"
                  />
                )
                return (
                  <StatusRow
                    key={p.id}
                    leading={dot}
                    label={p.label || PROVIDER_LABELS[p.id]}
                    muted={!p.available && !isActive}
                    title={
                      isActive
                        ? p.version
                          ? `${p.label} ${p.version}`
                          : p.label
                        : p.available
                          ? hasTurns
                            ? `用 ${p.label || PROVIDER_LABELS[p.id]} 新建对话${p.version ? `（${p.version}）` : ''}`
                            : `切换为 ${p.label || PROVIDER_LABELS[p.id]}${p.version ? `（${p.version}）` : ''}`
                          : '未检测到 CLI'
                    }
                    onClick={p.available && !isActive ? () => onSelectProvider(p.id) : undefined}
                    value={
                      <span className="flex min-w-0 items-center gap-1">
                        {p.transport && p.transport !== 'cli' && (
                          <span className="shrink-0 rounded bg-[color-mix(in_srgb,var(--surface-foreground)_7%,transparent)] px-1 py-px font-mono text-[9.5px] text-[var(--surface-muted-foreground)]">
                            {p.transport === 'app-server' ? 'app-server' : p.transport}
                          </span>
                        )}
                        {isActive ? (
                          <span className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--primary-base)_14%,transparent)] px-1.5 py-px text-[10.5px] font-medium text-[var(--primary-base)]">
                            当前
                          </span>
                        ) : (
                          <span
                            className="max-w-[96px] truncate text-[12px] text-[var(--surface-muted-foreground)]"
                            title={p.version || undefined}
                          >
                            {p.available ? p.version || '可用' : '不可用'}
                          </span>
                        )}
                      </span>
                    }
                  />
                )
              })}
            </div>
          </CollapsibleSection>
        )

      case 'files':
        return (
          <CollapsibleSection
            key={id}
            id="files"
            title="涉及文件"
            icon={RiFileTextLine}
            summary={`${telemetry.touchedFiles.length}`}
          >
            <div className="oc-scroll flex max-h-[14rem] flex-col overflow-y-auto">
              {telemetry.touchedFiles.slice(0, 15).map((file) => {
                const basename = file.split('/').filter(Boolean).pop() || file
                return (
                  <StatusRow
                    key={file}
                    icon={RiFileTextLine}
                    label={<span className="font-mono text-[12px]">{basename}</span>}
                    detail={file !== basename ? file : undefined}
                    muted
                    title={file}
                    onClick={() => onOpenFile(file)}
                  />
                )
              })}
            </div>
          </CollapsibleSection>
        )
    }
  }

  if (overlay && !visible) {
    return (
      <WorkStatusSectionsDialog
        open={sectionsDialogOpen}
        onOpenChange={setSectionsDialogOpen}
      />
    )
  }

  const innerContent = (
    <div
      className={cn(
        'relative flex min-h-0 flex-1 flex-col',
        !overlay && 'border-l border-[var(--oc-edge-muted)]'
      )}
      style={overlay ? undefined : { width: WORK_STATUS_PANEL_WIDTH }}
    >
      <button
        type="button"
        aria-label="管理工作状态栏显示项"
        title="管理工作状态栏显示项"
        onClick={() => setSectionsDialogOpen(true)}
        className={cn(
          'oc-quiet-icon absolute z-10 inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded border-0 bg-transparent',
          overlay ? 'right-2 top-2' : 'right-3 top-3'
        )}
      >
        <RiListSettingsLine className="h-[13px] w-[13px]" />
      </button>

      {allHidden ? (
        <div className="flex flex-col items-center justify-center px-4 py-10 text-center">
          <span className="text-xs text-[var(--surface-muted-foreground)]">
            已隐藏全部工作状态项
          </span>
          <button
            type="button"
            onClick={() => setSectionsDialogOpen(true)}
            className="mt-2 cursor-pointer rounded-md border-0 bg-transparent px-2 py-1 text-xs font-medium text-[var(--primary-base)] hover:bg-[var(--interactive-hover)]"
          >
            管理显示项
          </button>
        </div>
      ) : (
        <div
          className={cn(
            'oc-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden [&>section:first-child>[data-work-status-heading]]:pr-7',
            overlay ? 'p-2.5' : 'p-3'
          )}
        >
          {extensionNotice && (
            <div
              role="status"
              className={cn(
                'mb-3 flex items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] leading-snug',
                extensionNotice.ok
                  ? 'border-[color-mix(in_srgb,var(--status-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--status-success)_8%,transparent)] text-[var(--status-success)]'
                  : 'border-[color-mix(in_srgb,var(--status-error)_30%,transparent)] bg-[color-mix(in_srgb,var(--status-error)_8%,transparent)] text-[var(--status-error)]'
              )}
            >
              <span className="min-w-0 flex-1 break-words">{extensionNotice.message}</span>
              {onClearExtensionNotice && (
                <button
                  type="button"
                  onClick={onClearExtensionNotice}
                  aria-label="关闭通知"
                  className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-current opacity-70 hover:opacity-100"
                >
                  <RiCloseLine className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}
          {visibleOrderedSections.map((id) => renderSection(id))}
        </div>
      )}
    </div>
  )

  return (
    <>
      <aside
        ref={asideRef}
        data-theme-part="work-status"
        aria-label="工作状态"
        aria-hidden={!visible}
        className={cn(
          overlay
            ? 'oc-glass-popover absolute right-3 top-3 z-30 flex max-h-[calc(100%-1.5rem)] w-[300px] max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-xl border border-[var(--oc-edge)]'
            : 'relative flex min-h-0 shrink-0 flex-col self-stretch overflow-hidden bg-[var(--surface-background)] transition-[width,opacity] duration-200 ease-out motion-reduce:transition-none'
        )}
        style={
          overlay
            ? undefined
            : {
                width: visible ? WORK_STATUS_PANEL_WIDTH : 0,
                opacity: visible ? 1 : 0,
                pointerEvents: visible ? undefined : 'none'
              }
        }
      >
        {innerContent}
      </aside>

      <WorkStatusSectionsDialog
        open={sectionsDialogOpen}
        onOpenChange={setSectionsDialogOpen}
      />
    </>
  )
}

export default WorkStatusSidebar
