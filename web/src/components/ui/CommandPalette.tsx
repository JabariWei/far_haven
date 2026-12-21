import { useEffect } from 'react'
import { Command } from 'cmdk'
import * as Dialog from '@radix-ui/react-dialog'
import {
  RiAddLine,
  RiArrowLeftLine,
  RiComputerLine,
  RiEyeLine,
  RiFolder3Line,
  RiGitBranchLine,
  RiLayoutLeftLine,
  RiLayoutRight2Line,
  RiLayoutRightLine,
  RiMoonLine,
  RiPaletteLine,
  RiPulseLine,
  RiSearchLine,
  RiSparklingLine,
  RiSunLine,
  RiTerminalBoxLine
} from '@remixicon/react'
import { THEME_FAMILIES } from '@/lib/theme/presets'
import { useThemeStore } from '@/lib/theme/themeStore'
import { useWorkbenchUiStore, type DockTab } from '@/store/workbenchUiStore'

export interface CommandPaletteProviderItem {
  id: string
  label?: string
  name?: string
}

interface CommandPaletteProps {
  providers?: CommandPaletteProviderItem[]
  activeProvider?: string
  onSelectProvider?: (id: string) => void
  onCreateSession?: () => void
  onOpenDockTab: (tab: DockTab) => void
  onToggleSidebar: () => void
  onToggleDock: () => void
  onToggleWorkStatus?: () => void
  onGoBack: () => void
}

export function CommandPalette({
  providers = [],
  activeProvider,
  onSelectProvider,
  onCreateSession,
  onOpenDockTab,
  onToggleSidebar,
  onToggleDock,
  onToggleWorkStatus,
  onGoBack
}: CommandPaletteProps) {
  const open = useWorkbenchUiStore((s) => s.commandPaletteOpen)
  const setOpen = useWorkbenchUiStore((s) => s.setCommandPaletteOpen)
  const toggleOpen = useWorkbenchUiStore((s) => s.toggleCommandPalette)
  const dockPosition = useWorkbenchUiStore((s) => s.dockPosition)
  const toggleDockPosition = useWorkbenchUiStore((s) => s.toggleDockPosition)

  const family = useThemeStore((s) => s.family)
  const modePreference = useThemeStore((s) => s.modePreference)
  const setFamily = useThemeStore((s) => s.setFamily)
  const setMode = useThemeStore((s) => s.setMode)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        toggleOpen()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toggleOpen])

  const run = (fn: () => void) => {
    setOpen(false)
    fn()
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/35 backdrop-blur-[2px]" />
        <Dialog.Content
          aria-label="命令面板"
          className="oc-glass-popover fixed left-1/2 top-[16vh] z-50 w-[min(560px,calc(100vw-24px))] -translate-x-1/2 overflow-hidden border border-[var(--oc-edge)] outline-none focus:outline-none"
        >
          <Dialog.Title className="sr-only">命令面板</Dialog.Title>
          <Dialog.Description className="sr-only">
            快速切换面板、主题、模型提供方或会话操作
          </Dialog.Description>

          <Command label="命令面板" className="flex flex-col">
            <div className="flex items-center gap-2 px-3 h-11 border-b border-[var(--oc-edge-muted)]">
              <RiSearchLine className="w-4 h-4 shrink-0 text-[var(--surface-muted-foreground)]" />
              <Command.Input
                autoFocus
                placeholder="输入命令或搜索操作…"
                className="flex-1 bg-transparent text-sm text-[var(--surface-foreground)] placeholder:text-[var(--surface-muted-foreground)] outline-none"
              />
              <kbd className="px-1.5 py-0.5 text-[10px] rounded border border-[var(--oc-edge)] text-[var(--surface-muted-foreground)]">
                ESC
              </kbd>
            </div>

            <Command.List className="oc-scroll max-h-[min(420px,62vh)] overflow-y-auto p-1.5">
              <Command.Empty className="py-8 text-center text-xs text-[var(--surface-muted-foreground)]">
                没有匹配的命令
              </Command.Empty>

              <Command.Group heading="会话与导航">
                {onCreateSession && (
                  <Command.Item onSelect={() => run(onCreateSession)}>
                    <RiAddLine className="w-4 h-4 text-[var(--surface-muted-foreground)]" />
                    <span>新建会话</span>
                  </Command.Item>
                )}
                <Command.Item onSelect={() => run(onGoBack)}>
                  <RiArrowLeftLine className="w-4 h-4 text-[var(--surface-muted-foreground)]" />
                  <span>返回实例列表</span>
                </Command.Item>
              </Command.Group>

              <Command.Group heading="工作台面板">
                <Command.Item onSelect={() => run(() => onOpenDockTab('status'))}>
                  <RiPulseLine className="w-4 h-4 text-[var(--surface-muted-foreground)]" />
                  <span>打开工作状态与遥测</span>
                </Command.Item>
                <Command.Item onSelect={() => run(() => onOpenDockTab('files'))}>
                  <RiFolder3Line className="w-4 h-4 text-[var(--surface-muted-foreground)]" />
                  <span>打开文件与编辑器</span>
                </Command.Item>
                <Command.Item onSelect={() => run(() => onOpenDockTab('git'))}>
                  <RiGitBranchLine className="w-4 h-4 text-[var(--surface-muted-foreground)]" />
                  <span>打开 Git 变更</span>
                </Command.Item>
                <Command.Item onSelect={() => run(() => onOpenDockTab('preview'))}>
                  <RiEyeLine className="w-4 h-4 text-[var(--surface-muted-foreground)]" />
                  <span>打开预览面板</span>
                </Command.Item>
                <Command.Item onSelect={() => run(() => onOpenDockTab('terminal'))}>
                  <RiTerminalBoxLine className="w-4 h-4 text-[var(--surface-muted-foreground)]" />
                  <span>打开终端</span>
                </Command.Item>
                <Command.Item onSelect={() => run(onToggleSidebar)}>
                  <RiLayoutLeftLine className="w-4 h-4 text-[var(--surface-muted-foreground)]" />
                  <span>切换左侧会话栏</span>
                </Command.Item>
                {onToggleWorkStatus && (
                  <Command.Item onSelect={() => run(onToggleWorkStatus)}>
                    <RiLayoutRight2Line className="w-4 h-4 text-[var(--surface-muted-foreground)]" />
                    <span>切换右侧工作状态栏</span>
                  </Command.Item>
                )}
                <Command.Item onSelect={() => run(onToggleDock)}>
                  <RiLayoutRightLine className="w-4 h-4 text-[var(--surface-muted-foreground)]" />
                  <span>切换辅助面板显示</span>
                </Command.Item>
                <Command.Item onSelect={() => run(toggleDockPosition)}>
                  <RiLayoutRightLine className="w-4 h-4 text-[var(--surface-muted-foreground)]" />
                  <span>将面板停靠到{dockPosition === 'right' ? '底部' : '右侧'}</span>
                </Command.Item>
              </Command.Group>

              {providers.length > 0 && onSelectProvider && (
                <Command.Group heading="切换或用指定引擎新建对话">
                  {providers.map((item) => {
                    const label = item.label || item.name || item.id
                    const isCurrent = item.id === activeProvider
                    return (
                      <Command.Item key={item.id} onSelect={() => run(() => onSelectProvider(item.id))}>
                        <RiSparklingLine className="w-4 h-4 text-[var(--surface-muted-foreground)]" />
                        <span className="flex-1">{label}</span>
                        {isCurrent && (
                          <span className="text-[11px] text-[var(--primary-base)]">当前</span>
                        )}
                      </Command.Item>
                    )
                  })}
                </Command.Group>
              )}

              <Command.Group heading="主题与外观">
                {(
                  [
                    ['system', '跟随系统', RiComputerLine],
                    ['light', '浅色模式', RiSunLine],
                    ['dark', '深色模式', RiMoonLine]
                  ] as const
                ).map(([id, label, Icon]) => (
                  <Command.Item key={id} onSelect={() => run(() => setMode(id))}>
                    <Icon className="w-4 h-4 text-[var(--surface-muted-foreground)]" />
                    <span className="flex-1">外观：{label}</span>
                    {modePreference === id && (
                      <span className="text-[11px] text-[var(--primary-base)]">当前</span>
                    )}
                  </Command.Item>
                ))}
                {THEME_FAMILIES.map((item) => (
                  <Command.Item key={item.id} onSelect={() => run(() => setFamily(item.id))}>
                    <RiPaletteLine className="w-4 h-4 text-[var(--surface-muted-foreground)]" />
                    <span className="flex-1">主题：{item.name}</span>
                    {family === item.id && (
                      <span className="text-[11px] text-[var(--primary-base)]">当前</span>
                    )}
                  </Command.Item>
                ))}
              </Command.Group>
            </Command.List>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
