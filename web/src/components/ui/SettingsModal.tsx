import React, { useMemo, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  RiArrowLeftLine,
  RiChat3Line,
  RiCheckLine,
  RiCloseLine,
  RiCpuLine,
  RiComputerLine,
  RiExternalLinkLine,
  RiFolderOpenLine,
  RiLayoutBottomLine,
  RiLayoutRightLine,
  RiLogoutBoxRLine,
  RiMoonLine,
  RiPaletteLine,
  RiRefreshLine,
  RiSearchLine,
  RiServerLine,
  RiSettings3Line,
  RiSunLine
} from '@remixicon/react'
import {
  PROVIDER_IDS,
  PROVIDER_LABELS,
  isModelId,
  type ProviderCatalog,
  type ProviderId,
  type ProviderInfo
} from '@/chat-protocol'
import { THEME_FAMILIES } from '@/lib/theme/presets'
import { useThemeStore } from '@/lib/theme/themeStore'
import type { InstanceMountConfig } from '@/store/serverStore'
import {
  useWorkbenchUiStore,
  type SettingsTab
} from '@/store/workbenchUiStore'
import { cn } from '@/lib/utils'

export interface SettingsModalProps {
  open: boolean
  activeTab: SettingsTab
  onOpenChange: (open: boolean) => void
  onSelectTab: (tab: SettingsTab) => void
  instanceName: string
  instanceStatusLabel: string
  desktopUrl: string
  mountConfig?: InstanceMountConfig
  onOpenMount?: () => void
  refreshing: boolean
  providers: readonly ProviderInfo[]
  catalogs?: Partial<Record<ProviderId, ProviderCatalog>>
  catalogLoading?: boolean
  nativeExtensions?: boolean
  activeProvider: ProviderId
  activeModel: string
  toolsEnabled: boolean
  autoReadEnabled: boolean
  canChooseMode: boolean
  onSelectProvider: (id: ProviderId) => void
  onChangeModel: (model: string) => void
  onRefreshProviders: () => void
  onRefreshCatalog?: (provider?: ProviderId, refresh?: boolean) => void
  onToggleNativeExtensions?: (enabled: boolean) => void
  onToggleTools: (enabled: boolean) => void
  onToggleAutoRead: (enabled: boolean) => void
  onRefreshInstance: () => void
  onGoBack: () => void
  onLogout: () => void
}

interface NavItem {
  id: SettingsTab
  label: string
  keywords: string
  icon: typeof RiSettings3Line
  group: 'app' | 'workspace'
}

const NAV_ITEMS: readonly NavItem[] = [
  { id: 'general', label: '通用', keywords: '布局 侧栏 面板 快捷键 重置 general layout', icon: RiSettings3Line, group: 'app' },
  { id: 'appearance', label: '外观', keywords: '主题 浅色 深色 配色 appearance theme dark light', icon: RiPaletteLine, group: 'app' },
  { id: 'chat', label: '聊天', keywords: '思考 代码块 换行 工具 自动只读 权限 chat', icon: RiChat3Line, group: 'app' },
  { id: 'engines', label: 'CLI 引擎', keywords: 'claude codex antigravity opencode 模型 model', icon: RiCpuLine, group: 'workspace' },
  { id: 'workspace', label: '工作区与实例', keywords: '实例 桌面 刷新 返回 退出 登录 docker', icon: RiServerLine, group: 'workspace' }
]

function SwitchRow({
  title,
  description,
  checked,
  disabled,
  onChange
}: {
  title: string
  description: string
  checked: boolean
  disabled?: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <div className="flex items-start justify-between gap-6 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] font-medium text-[var(--surface-foreground)]">{title}</div>
        <p className="m-0 mt-0.5 text-[12px] leading-relaxed text-[var(--surface-muted-foreground)]">
          {description}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        data-checked={checked ? 'true' : 'false'}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="oc-switch mt-0.5"
      >
        <span className="oc-switch-thumb" aria-hidden="true" />
      </button>
    </div>
  )
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  activeTab,
  onOpenChange,
  onSelectTab,
  instanceName,
  instanceStatusLabel,
  desktopUrl,
  mountConfig,
  onOpenMount,
  refreshing,
  providers,
  catalogs,
  catalogLoading = false,
  nativeExtensions = true,
  activeProvider,
  activeModel,
  toolsEnabled,
  autoReadEnabled,
  canChooseMode,
  onSelectProvider,
  onChangeModel,
  onRefreshProviders,
  onRefreshCatalog,
  onToggleNativeExtensions,
  onToggleTools,
  onToggleAutoRead,
  onRefreshInstance,
  onGoBack,
  onLogout
}) => {
  const [search, setSearch] = useState('')
  const [modelDraft, setModelDraft] = useState(activeModel)
  const [modelError, setModelError] = useState('')

  const family = useThemeStore((s) => s.family)
  const mode = useThemeStore((s) => s.mode)
  const modePreference = useThemeStore((s) => s.modePreference)
  const setFamily = useThemeStore((s) => s.setFamily)
  const setMode = useThemeStore((s) => s.setMode)

  const sidebarOpen = useWorkbenchUiStore((s) => s.sidebarOpen)
  const setSidebarOpen = useWorkbenchUiStore((s) => s.setSidebarOpen)
  const dockPosition = useWorkbenchUiStore((s) => s.dockPosition)
  const setDockPosition = useWorkbenchUiStore((s) => s.setDockPosition)
  const expandReasoningWhileStreaming = useWorkbenchUiStore((s) => s.expandReasoningWhileStreaming)
  const setExpandReasoningWhileStreaming = useWorkbenchUiStore((s) => s.setExpandReasoningWhileStreaming)
  const codeBlockLineWrap = useWorkbenchUiStore((s) => s.codeBlockLineWrap)
  const setCodeBlockLineWrap = useWorkbenchUiStore((s) => s.setCodeBlockLineWrap)
  const resetLayout = useWorkbenchUiStore((s) => s.resetLayout)

  const providerMap = useMemo(() => {
    const map = new Map<ProviderId, ProviderInfo>()
    for (const p of providers) map.set(p.id, p)
    return map
  }, [providers])

  const filteredNav = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return NAV_ITEMS
    return NAV_ITEMS.filter(
      (item) => item.label.toLowerCase().includes(q) || item.keywords.toLowerCase().includes(q)
    )
  }, [search])

  const appItems = filteredNav.filter((item) => item.group === 'app')
  const workspaceItems = filteredNav.filter((item) => item.group === 'workspace')

  const applyModel = () => {
    const trimmed = modelDraft.trim()
    if (trimmed && !isModelId(trimmed)) {
      setModelError('模型 ID 包含无效字符')
      return
    }
    setModelError('')
    onChangeModel(trimmed)
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setModelDraft(activeModel)
          setModelError('')
        }
        onOpenChange(next)
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/20 backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 flex h-[min(640px,84vh)] w-[min(860px,92vw)] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-[var(--oc-edge)] bg-[var(--surface-background)] text-[var(--surface-foreground)] shadow-[var(--oc-elevation-floating)] outline-none"
        >
          <Dialog.Title className="sr-only">工作台设置</Dialog.Title>

          {/* Left Navigation Column */}
          <aside className="flex w-52 shrink-0 flex-col gap-3 border-r border-[var(--oc-edge-muted)] bg-[var(--surface-muted)] p-3 sm:w-56">
            <div className="flex h-8 items-center gap-1.5 rounded-lg bg-[color-mix(in_srgb,var(--surface-foreground)_5%,transparent)] px-2.5">
              <RiSearchLine className="h-3.5 w-3.5 shrink-0 text-[var(--surface-muted-foreground)]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索设置"
                aria-label="搜索设置"
                className="min-w-0 flex-1 border-0 bg-transparent text-[12.5px] text-[var(--surface-foreground)] outline-none placeholder:text-[var(--surface-muted-foreground)]"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)]"
                  aria-label="清空搜索"
                >
                  <RiCloseLine className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <nav className="oc-scroll flex flex-1 flex-col gap-4 overflow-y-auto pr-0.5" aria-label="设置分类">
              {appItems.length > 0 && (
                <div className="flex flex-col gap-0.5">
                  <div className="px-2.5 pb-1 text-[11px] font-medium text-[var(--surface-muted-foreground)]">
                    FarHaven
                  </div>
                  {appItems.map(({ id, label, icon: Icon }) => {
                    const active = activeTab === id
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => onSelectTab(id)}
                        className={cn(
                          'flex h-8 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors',
                          active
                            ? 'bg-[color-mix(in_srgb,var(--surface-foreground)_8%,transparent)] font-medium text-[var(--surface-foreground)]'
                            : 'text-[var(--surface-muted-foreground)] hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)]'
                        )}
                      >
                        <Icon className="h-4 w-4 shrink-0" />
                        <span className="truncate">{label}</span>
                      </button>
                    )
                  })}
                </div>
              )}

              {workspaceItems.length > 0 && (
                <div className="flex flex-col gap-0.5">
                  <div className="px-2.5 pb-1 text-[11px] font-medium text-[var(--surface-muted-foreground)]">
                    工作区与引擎
                  </div>
                  {workspaceItems.map(({ id, label, icon: Icon }) => {
                    const active = activeTab === id
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => onSelectTab(id)}
                        className={cn(
                          'flex h-8 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors',
                          active
                            ? 'bg-[color-mix(in_srgb,var(--surface-foreground)_8%,transparent)] font-medium text-[var(--surface-foreground)]'
                            : 'text-[var(--surface-muted-foreground)] hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)]'
                        )}
                      >
                        <Icon className="h-4 w-4 shrink-0" />
                        <span className="truncate">{label}</span>
                      </button>
                    )
                  })}
                </div>
              )}

              {filteredNav.length === 0 && (
                <div className="px-2.5 py-6 text-center text-xs text-[var(--surface-muted-foreground)]">
                  没有匹配的设置项
                </div>
              )}
            </nav>
          </aside>

          {/* Right Content Pane */}
          <div className="relative flex min-w-0 flex-1 flex-col bg-[var(--surface-background)]">
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="关闭设置"
                className="oc-quiet-icon absolute right-4 top-4 z-10 inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md"
              >
                <RiCloseLine className="h-4 w-4" />
              </button>
            </Dialog.Close>

            <div className="oc-scroll flex-1 overflow-y-auto px-7 py-6">
              {activeTab === 'general' && (
                <div className="max-w-lg">
                  <h2 className="m-0 text-[17px] font-semibold tracking-tight">通用</h2>
                  <p className="m-0 mt-1 text-[12.5px] text-[var(--surface-muted-foreground)]">
                    管理工作台布局与常用快捷键。
                  </p>

                  <div className="mt-5 divide-y divide-[var(--oc-edge-muted)]">
                    <SwitchRow
                      title="显示左侧会话栏"
                      description="展开或收起会话列表与搜索栏，为对话留出更大空间。"
                      checked={sidebarOpen}
                      onChange={setSidebarOpen}
                    />

                    <div className="py-3.5">
                      <div className="text-[13.5px] font-medium">辅助面板停靠位置</div>
                      <p className="m-0 mt-0.5 text-[12px] text-[var(--surface-muted-foreground)]">
                        选择上下文、Git、文件、预览和终端面板打开时的位置。
                      </p>
                      <div className="mt-2.5 inline-flex rounded-lg bg-[var(--surface-muted)] p-0.5">
                        <button
                          type="button"
                          onClick={() => setDockPosition('right')}
                          className={cn(
                            'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 text-xs transition-colors',
                            dockPosition === 'right'
                              ? 'bg-[var(--surface-background)] font-medium text-[var(--surface-foreground)] shadow-[var(--oc-elevation-button)]'
                              : 'text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)]'
                          )}
                        >
                          <RiLayoutRightLine className="h-3.5 w-3.5" />
                          右侧
                        </button>
                        <button
                          type="button"
                          onClick={() => setDockPosition('bottom')}
                          className={cn(
                            'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 text-xs transition-colors',
                            dockPosition === 'bottom'
                              ? 'bg-[var(--surface-background)] font-medium text-[var(--surface-foreground)] shadow-[var(--oc-elevation-button)]'
                              : 'text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)]'
                          )}
                        >
                          <RiLayoutBottomLine className="h-3.5 w-3.5" />
                          底部
                        </button>
                      </div>
                    </div>

                    <div className="py-3.5">
                      <div className="text-[13.5px] font-medium">快捷键</div>
                      <div className="mt-2.5 flex flex-col gap-2 text-xs">
                        {[
                          ['命令面板', '⌘K'],
                          ['发送消息', 'Enter'],
                          ['换行', 'Shift + Enter'],
                          ['停止当前回复', 'Esc × 2']
                        ].map(([label, key]) => (
                          <div key={label} className="flex items-center justify-between">
                            <span className="text-[var(--surface-muted-foreground)]">{label}</span>
                            <kbd className="rounded-md bg-[var(--surface-muted)] px-2 py-0.5 font-mono text-[11px] text-[var(--surface-foreground)]">
                              {key}
                            </kbd>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-4 py-3.5">
                      <div>
                        <div className="text-[13.5px] font-medium">重置默认布局</div>
                        <p className="m-0 mt-0.5 text-[12px] text-[var(--surface-muted-foreground)]">
                          恢复侧栏宽度与右侧辅助面板默认收起状态（保留置顶会话）。
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={resetLayout}
                        className="oc-button shrink-0"
                      >
                        重置布局
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'appearance' && (
                <div className="max-w-lg">
                  <h2 className="m-0 text-[17px] font-semibold tracking-tight">外观</h2>
                  <p className="m-0 mt-1 text-[12.5px] text-[var(--surface-muted-foreground)]">
                    选择浅色/深色模式与工作台配色方案。
                  </p>

                  <div className="mt-5">
                    <div className="mb-2 text-xs font-medium text-[var(--surface-muted-foreground)]">
                      外观模式
                    </div>
                    <div className="inline-flex rounded-lg bg-[var(--surface-muted)] p-0.5">
                      <button
                        type="button"
                        onClick={() => setMode('system')}
                        className={cn(
                          'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-4 text-xs transition-colors',
                          modePreference === 'system'
                            ? 'bg-[var(--surface-background)] font-medium text-[var(--surface-foreground)] shadow-[var(--oc-elevation-button)]'
                            : 'text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)]'
                        )}
                      >
                        <RiComputerLine className="h-3.5 w-3.5" />
                        跟随系统
                      </button>
                      <button
                        type="button"
                        onClick={() => setMode('light')}
                        className={cn(
                          'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-4 text-xs transition-colors',
                          modePreference === 'light'
                            ? 'bg-[var(--surface-background)] font-medium text-[var(--surface-foreground)] shadow-[var(--oc-elevation-button)]'
                            : 'text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)]'
                        )}
                      >
                        <RiSunLine className="h-3.5 w-3.5" />
                        浅色
                      </button>
                      <button
                        type="button"
                        onClick={() => setMode('dark')}
                        className={cn(
                          'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-4 text-xs transition-colors',
                          modePreference === 'dark'
                            ? 'bg-[var(--surface-background)] font-medium text-[var(--surface-foreground)] shadow-[var(--oc-elevation-button)]'
                            : 'text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)]'
                        )}
                      >
                        <RiMoonLine className="h-3.5 w-3.5" />
                        深色
                      </button>
                    </div>
                    {modePreference === 'system' && (
                      <p className="m-0 mt-2 text-[11.5px] text-[var(--surface-muted-foreground)]">
                        当前跟随系统外观：{mode === 'dark' ? '深色' : '浅色'}
                      </p>
                    )}
                  </div>

                  <div className="mt-6">
                    <div className="mb-2.5 text-xs font-medium text-[var(--surface-muted-foreground)]">
                      主题配色
                    </div>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {THEME_FAMILIES.map((item) => {
                        const active = item.id === family
                        const swatch = mode === 'dark' ? item.swatchDark : item.swatchLight
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => setFamily(item.id)}
                            className={cn(
                              'flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 text-left transition-all',
                              active
                                ? 'border-[var(--primary-base)] bg-[color-mix(in_srgb,var(--primary-base)_6%,var(--surface-muted))]'
                                : 'border-[var(--oc-edge-muted)] bg-[var(--surface-muted)] hover:border-[var(--interactive-border-hover)]'
                            )}
                          >
                            <span
                              className="mt-0.5 h-5 w-5 shrink-0 rounded-full ring-1 ring-black/15 dark:ring-white/20"
                              style={{ backgroundColor: swatch }}
                              aria-hidden="true"
                            />
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center justify-between gap-2">
                                <span className="text-[13px] font-medium text-[var(--surface-foreground)]">
                                  {item.name}
                                </span>
                                {active && <RiCheckLine className="h-4 w-4 shrink-0 text-[var(--primary-base)]" />}
                              </span>
                              <span className="mt-0.5 block text-[11.5px] text-[var(--surface-muted-foreground)]">
                                {item.description}
                              </span>
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'chat' && (
                <div className="max-w-lg">
                  <h2 className="m-0 text-[17px] font-semibold tracking-tight">聊天</h2>
                  <p className="m-0 mt-1 text-[12.5px] text-[var(--surface-muted-foreground)]">
                    配置对话展示偏好与工具执行权限策略。
                  </p>

                  <div className="mt-5">
                    <div className="mb-1 text-xs font-medium text-[var(--surface-muted-foreground)]">
                      显示偏好
                    </div>
                    <div className="divide-y divide-[var(--oc-edge-muted)]">
                      <SwitchRow
                        title="流式回复时自动展开思考过程"
                        description="模型生成推理内容时自动展开时间线，回复完成后自动折叠。"
                        checked={expandReasoningWhileStreaming}
                        onChange={setExpandReasoningWhileStreaming}
                      />
                      <SwitchRow
                        title="代码块自动换行"
                        description="长代码行在对话消息中自动折行，避免横向滚动。"
                        checked={codeBlockLineWrap}
                        onChange={setCodeBlockLineWrap}
                      />
                    </div>
                  </div>

                  <div className="mt-6">
                    <div className="mb-1 text-xs font-medium text-[var(--surface-muted-foreground)]">
                      工具与权限
                    </div>
                    <div className="divide-y divide-[var(--oc-edge-muted)]">
                      <SwitchRow
                        title="启用工作区工具调用（开发模式）"
                        description="允许 CLI 代理读取、编辑工作区文件并执行命令。关闭后仅进行纯对话。"
                        checked={toolsEnabled}
                        disabled={!canChooseMode}
                        onChange={onToggleTools}
                      />
                      <SwitchRow
                        title="自动放行只读工具"
                        description="自动批准 Read / Glob / Grep 等只读操作；写入、编辑与命令执行仍需你确认。"
                        checked={toolsEnabled && autoReadEnabled}
                        disabled={!canChooseMode || !toolsEnabled}
                        onChange={onToggleAutoRead}
                      />
                    </div>
                  </div>
                </div>
              )}

              {activeTab === 'engines' && (
                <div className="max-w-lg">
                  <div className="flex items-start justify-between gap-4 pr-8">
                    <div>
                      <h2 className="m-0 text-[17px] font-semibold tracking-tight">CLI 引擎</h2>
                      <p className="m-0 mt-1 text-[12.5px] text-[var(--surface-muted-foreground)]">
                        选择当前对话使用的开发 CLI 引擎或指定自定义模型 ID。
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {onRefreshCatalog && (
                        <button
                          type="button"
                          onClick={() => onRefreshCatalog(activeProvider, true)}
                          className="oc-button shrink-0"
                        >
                          <RiRefreshLine className={cn('h-3.5 w-3.5', catalogLoading && 'animate-spin')} />
                          刷新目录
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={onRefreshProviders}
                        className="oc-button shrink-0"
                      >
                        <RiRefreshLine className="h-3.5 w-3.5" />
                        刷新检测
                      </button>
                    </div>
                  </div>

                  <div className="mt-5 flex flex-col gap-2">
                    {PROVIDER_IDS.map((id) => {
                      const info = providerMap.get(id)
                      const cat = catalogs?.[id]
                      const selected = id === activeProvider
                      const transport = cat?.transport || info?.transport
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
                          className={cn(
                            'flex w-full cursor-pointer items-center gap-3 rounded-xl border px-4 py-3 text-left transition-all',
                            selected
                              ? 'border-[var(--primary-base)] bg-[color-mix(in_srgb,var(--primary-base)_6%,var(--surface-muted))]'
                              : 'border-[var(--oc-edge-muted)] bg-[var(--surface-muted)] hover:border-[var(--interactive-border-hover)]'
                          )}
                        >
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: dotColor }}
                            aria-hidden="true"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 text-[13.5px] font-medium text-[var(--surface-foreground)]">
                              <span className="truncate">{info?.label || PROVIDER_LABELS[id]}</span>
                              {transport && transport !== 'cli' && (
                                <span className="shrink-0 rounded bg-[color-mix(in_srgb,var(--surface-foreground)_8%,transparent)] px-1.5 py-px font-mono text-[10px] font-normal text-[var(--surface-muted-foreground)]">
                                  {transport}
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--surface-muted-foreground)]" title={info?.version || undefined}>
                              {info
                                ? info.available
                                  ? info.version || '已就绪'
                                  : '未安装 / 不可用'
                                : '正在检测…'}
                            </div>
                            {cat && (
                              <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10.5px] tabular-nums text-[var(--surface-muted-foreground)]">
                                <span>模型 {cat.models.length}</span>
                                <span>技能 {cat.skills.length}</span>
                                <span>命令 {cat.commands.length}</span>
                                <span>MCP {cat.mcp_servers.length}</span>
                                <span>插件 {cat.plugins.length}</span>
                              </div>
                            )}
                          </div>
                          {selected && (
                            <RiCheckLine className="h-4 w-4 shrink-0 text-[var(--primary-base)]" />
                          )}
                        </button>
                      )
                    })}
                  </div>

                  {onToggleNativeExtensions && (
                    <div className="mt-5 divide-y divide-[var(--oc-edge-muted)] rounded-xl bg-[var(--surface-muted)] px-4">
                      <SwitchRow
                        title="默认启用原生命令 / MCP / 插件"
                        description="允许 CLI 在会话中加载其原生配置的斜杠命令、MCP 服务与扩展插件。"
                        checked={nativeExtensions}
                        onChange={onToggleNativeExtensions}
                      />
                    </div>
                  )}

                  <div className="mt-6 rounded-xl bg-[var(--surface-muted)] p-4">
                    <label
                      htmlFor="fh-settings-model-input"
                      className="block text-[13px] font-medium text-[var(--surface-foreground)]"
                    >
                      自定义模型 ID（可选）
                    </label>
                    <p className="m-0 mt-0.5 text-[11.5px] text-[var(--surface-muted-foreground)]">
                      留空则使用当前引擎的默认模型，例如 `sonnet`、`gpt-5`、`o3`。
                    </p>
                    <div className="mt-2.5 flex items-center gap-2">
                      <input
                        id="fh-settings-model-input"
                        type="text"
                        value={modelDraft}
                        disabled={!canChooseMode}
                        onChange={(e) => {
                          setModelDraft(e.target.value)
                          setModelError('')
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            applyModel()
                          }
                        }}
                        placeholder="默认模型"
                        className="h-8 min-w-0 flex-1 rounded-lg border border-[var(--interactive-border)] bg-[var(--surface-background)] px-2.5 font-mono text-xs text-[var(--surface-foreground)] outline-none focus:border-[var(--primary-base)] disabled:opacity-50"
                      />
                      <button
                        type="button"
                        disabled={!canChooseMode}
                        onClick={applyModel}
                        className="oc-button oc-button-primary"
                      >
                        应用
                      </button>
                      {activeModel && (
                        <button
                          type="button"
                          disabled={!canChooseMode}
                          onClick={() => {
                            setModelDraft('')
                            setModelError('')
                            onChangeModel('')
                          }}
                          className="oc-button"
                        >
                          恢复默认
                        </button>
                      )}
                    </div>
                    {modelError && (
                      <p className="m-0 mt-1.5 text-[11px] text-[var(--status-error)]">
                        {modelError}
                      </p>
                    )}
                  </div>
                </div>
              )}

              {activeTab === 'workspace' && (
                <div className="max-w-lg">
                  <h2 className="m-0 text-[17px] font-semibold tracking-tight">工作区与实例</h2>
                  <p className="m-0 mt-1 text-[12.5px] text-[var(--surface-muted-foreground)]">
                    管理当前连接的 Docker 实例、远程桌面与登录会话。
                  </p>

                  <div className="mt-5 rounded-xl bg-[var(--surface-muted)] p-4">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="font-mono text-sm font-semibold text-[var(--surface-foreground)]">
                          {instanceName || '未命名实例'}
                        </div>
                        <div className="mt-0.5 text-xs text-[var(--surface-muted-foreground)]">
                          {instanceStatusLabel}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={refreshing}
                        onClick={onRefreshInstance}
                        className="oc-button"
                      >
                        <RiRefreshLine className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
                        刷新状态
                      </button>
                    </div>

                    <div className="mt-4 flex flex-wrap gap-2">
                      {desktopUrl && (
                        <a
                          href={desktopUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="oc-button no-underline"
                        >
                          <RiExternalLinkLine className="h-3.5 w-3.5" />
                          打开远程桌面
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          onOpenChange(false)
                          onGoBack()
                        }}
                        className="oc-button"
                      >
                        <RiArrowLeftLine className="h-3.5 w-3.5" />
                        返回实例列表
                      </button>
                    </div>
                  </div>

                  <div className="mt-4 rounded-xl bg-[var(--surface-muted)] p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 text-[13.5px] font-medium text-[var(--surface-foreground)]">
                          <RiFolderOpenLine className="h-4 w-4 text-[var(--primary-base)]" />
                          <span>本机目录挂载（/workspace/code）</span>
                        </div>
                        <p className="m-0 mt-1 truncate font-mono text-xs text-[var(--surface-muted-foreground)]" title={mountConfig?.enabled ? mountConfig.hostPath : undefined}>
                          {mountConfig?.enabled && mountConfig.hostPath
                            ? `${mountConfig.hostPath}（${mountConfig.readOnly ? '只读' : '读写'}）`
                            : '未挂载，当前使用容器独立工作区'}
                        </p>
                      </div>
                      {onOpenMount && (
                        <button
                          type="button"
                          onClick={onOpenMount}
                          className="oc-button shrink-0"
                        >
                          配置挂载
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="mt-6 flex items-center justify-between gap-4 rounded-xl border border-[color-mix(in_srgb,var(--status-error)_22%,transparent)] bg-[color-mix(in_srgb,var(--status-error)_5%,transparent)] p-4">
                    <div>
                      <div className="text-[13.5px] font-medium text-[var(--surface-foreground)]">
                        退出登录
                      </div>
                      <p className="m-0 mt-0.5 text-[12px] text-[var(--surface-muted-foreground)]">
                        清除当前浏览器保存的登录会话（同步退出其他标签页）。
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onOpenChange(false)
                        onLogout()
                      }}
                      className="oc-button oc-button-danger shrink-0"
                    >
                      <RiLogoutBoxRLine className="h-3.5 w-3.5" />
                      退出登录
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export default SettingsModal
