import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { RiCheckLine, RiComputerLine, RiMoonLine, RiPaletteLine, RiSunLine } from '@remixicon/react'
import { THEME_FAMILIES } from '@/lib/theme/presets'
import { useThemeStore } from '@/lib/theme/themeStore'
import { cn } from '@/lib/utils'

interface ThemePickerProps {
  className?: string
  compact?: boolean
}

export function ThemePicker({ className, compact = false }: ThemePickerProps) {
  const family = useThemeStore((s) => s.family)
  const mode = useThemeStore((s) => s.mode)
  const modePreference = useThemeStore((s) => s.modePreference)
  const setFamily = useThemeStore((s) => s.setFamily)
  const setMode = useThemeStore((s) => s.setMode)

  const currentFamily = THEME_FAMILIES.find((item) => item.id === family) ?? THEME_FAMILIES[0]

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className={cn(
            'inline-flex items-center justify-center gap-1.5 h-7 rounded-[calc(0.4375rem*var(--oc-corners,1))]',
            'text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] hover:bg-[var(--interactive-hover)]',
            'focus-visible:outline-2 focus-visible:outline-[var(--interactive-focus-ring)] cursor-pointer transition-colors',
            compact ? 'w-7 px-0' : 'px-2 typography-meta',
            className
          )}
          aria-label="切换主题与外观"
          title={`主题：${currentFamily.name} (${modePreference === 'system' ? `跟随系统·${mode === 'dark' ? '深色' : '浅色'}` : mode === 'dark' ? '深色' : '浅色'})`}
        >
          <RiPaletteLine className="w-4 h-4 shrink-0" />
          {!compact && <span className="hidden lg:inline">{currentFamily.name}</span>}
        </button>
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          className="oc-glass-popover z-50 w-56 p-1.5 border border-[var(--oc-edge)] text-[var(--surface-foreground)]"
        >
          <DropdownMenu.Label className="px-2 py-1 text-[11px] font-medium uppercase tracking-wider text-[var(--surface-muted-foreground)]">
            外观模式
          </DropdownMenu.Label>
          <div className="grid grid-cols-3 gap-1 px-1 pb-1.5">
            <button
              type="button"
              onClick={() => setMode('system')}
              className={cn(
                'flex items-center justify-center gap-1 h-7 rounded-[calc(0.375rem*var(--oc-corners,1))] text-xs cursor-pointer transition-colors',
                modePreference === 'system'
                  ? 'bg-[var(--interactive-selection)] text-[var(--surface-foreground)] font-medium'
                  : 'text-[var(--surface-muted-foreground)] hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)]'
              )}
            >
              <RiComputerLine className="w-3.5 h-3.5" />
              跟随系统
            </button>
            <button
              type="button"
              onClick={() => setMode('light')}
              className={cn(
                'flex items-center justify-center gap-1 h-7 rounded-[calc(0.375rem*var(--oc-corners,1))] text-xs cursor-pointer transition-colors',
                modePreference === 'light'
                  ? 'bg-[var(--interactive-selection)] text-[var(--surface-foreground)] font-medium'
                  : 'text-[var(--surface-muted-foreground)] hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)]'
              )}
            >
              <RiSunLine className="w-3.5 h-3.5" />
              浅色
            </button>
            <button
              type="button"
              onClick={() => setMode('dark')}
              className={cn(
                'flex items-center justify-center gap-1 h-7 rounded-[calc(0.375rem*var(--oc-corners,1))] text-xs cursor-pointer transition-colors',
                modePreference === 'dark'
                  ? 'bg-[var(--interactive-selection)] text-[var(--surface-foreground)] font-medium'
                  : 'text-[var(--surface-muted-foreground)] hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)]'
              )}
            >
              <RiMoonLine className="w-3.5 h-3.5" />
              深色
            </button>
          </div>

          <DropdownMenu.Separator className="my-1 h-px bg-[var(--oc-edge-muted)]" />

          <DropdownMenu.Label className="px-2 py-1 text-[11px] font-medium uppercase tracking-wider text-[var(--surface-muted-foreground)]">
            主题配色
          </DropdownMenu.Label>
          {THEME_FAMILIES.map((item) => {
            const active = item.id === family
            const swatch = mode === 'dark' ? item.swatchDark : item.swatchLight
            return (
              <DropdownMenu.Item
                key={item.id}
                onSelect={() => setFamily(item.id)}
                className={cn(
                  'flex items-center gap-2.5 px-2 py-1.5 rounded-[calc(0.375rem*var(--oc-corners,1))] outline-none cursor-pointer transition-colors',
                  'data-[highlighted]:bg-[var(--interactive-selection)]',
                  active ? 'text-[var(--surface-foreground)] font-medium' : 'text-[var(--surface-foreground)]/90'
                )}
              >
                <span
                  className="w-3.5 h-3.5 rounded-full shrink-0 ring-1 ring-black/15 dark:ring-white/20"
                  style={{ backgroundColor: swatch }}
                  aria-hidden="true"
                />
                <span className="flex flex-col min-w-0 flex-1">
                  <span className="text-xs leading-tight">{item.name}</span>
                  <span className="text-[11px] leading-tight text-[var(--surface-muted-foreground)] truncate">
                    {item.description}
                  </span>
                </span>
                {active && <RiCheckLine className="w-3.5 h-3.5 shrink-0 text-[var(--primary-base)]" />}
              </DropdownMenu.Item>
            )
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
