import { create } from 'zustand'
import { resolveTheme, THEME_FAMILIES } from './presets'
import type { FarHavenTheme, ThemeFamilyId, ThemeMode, ThemeModePreference } from './types'

const STORAGE_FAMILY_KEY = 'farhaven-theme-family'
const LEGACY_FAMILY_KEY = 'farhaven-oc-theme-family'
const STORAGE_MODE_KEY = 'farhaven-theme-mode'
const LEGACY_MODE_KEY = 'theme'

function readStoredFamily(): ThemeFamilyId {
  try {
    const raw = localStorage.getItem(STORAGE_FAMILY_KEY)
    if (THEME_FAMILIES.some((f) => f.id === raw)) return raw as ThemeFamilyId
    const legacy = localStorage.getItem(LEGACY_FAMILY_KEY)
    if (legacy !== null) {
      const migrated: ThemeFamilyId = THEME_FAMILIES.some((f) => f.id === legacy)
        ? (legacy as ThemeFamilyId)
        : 'farhaven'
      localStorage.setItem(STORAGE_FAMILY_KEY, migrated)
      localStorage.removeItem(LEGACY_FAMILY_KEY)
      return migrated
    }
  } catch {
    // ignore storage errors
  }
  return 'farhaven'
}

function getSystemMode(): ThemeMode {
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark'
  }
  return 'light'
}

function resolveModePreference(pref: ThemeModePreference): ThemeMode {
  return pref === 'system' ? getSystemMode() : pref
}

function readStoredModePreference(): ThemeModePreference {
  try {
    const raw = localStorage.getItem(STORAGE_MODE_KEY)
    if (raw === 'system' || raw === 'dark' || raw === 'light') return raw
    const legacy = localStorage.getItem(LEGACY_MODE_KEY)
    if (legacy === 'dark' || legacy === 'light') {
      localStorage.setItem(STORAGE_MODE_KEY, legacy)
      return legacy
    }
  } catch {
    // ignore storage errors
  }
  return 'system'
}

export function applyThemeToDocument(theme: FarHavenTheme): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const isDark = theme.metadata.variant === 'dark'
  const c = theme.colors

  root.classList.toggle('dark', isDark)
  root.dataset.themeId = theme.metadata.id
  root.dataset.themeFamily = theme.metadata.family
  root.style.colorScheme = isDark ? 'dark' : 'light'

  const vars: Record<string, string> = {
    '--primary-base': c.primary.base,
    '--primary-foreground': c.primary.foreground ?? (isDark ? '#07161a' : '#ffffff'),
    '--primary-hover': c.primary.hover,
    '--primary-active': c.primary.active,
    '--primary-muted': c.primary.muted,

    '--surface-background': c.surface.background,
    '--surface-foreground': c.surface.foreground,
    '--surface-muted': c.surface.muted,
    '--surface-muted-foreground': c.surface.mutedForeground,
    '--surface-elevated': c.surface.elevated,
    '--surface-elevated-foreground': c.surface.elevatedForeground ?? c.surface.foreground,
    '--surface-subtle': c.surface.subtle ?? c.surface.elevated,
    '--surface-overlay': c.surface.overlay ?? (isDark ? 'rgba(0, 0, 0, 0.45)' : 'rgba(38, 37, 33, 0.14)'),

    '--interactive-border': c.interactive.border,
    '--interactive-border-hover': c.interactive.borderHover,
    '--interactive-hover': c.interactive.hover,
    '--interactive-active': c.interactive.active,
    '--interactive-focus-ring': c.interactive.focusRing,
    '--interactive-selection': c.interactive.selection,
    '--interactive-cursor': c.interactive.cursor ?? c.primary.base,

    '--status-error': c.status.error,
    '--status-warning': c.status.warning,
    '--status-success': c.status.success,
    '--status-info': c.status.info,

    '--chat-user-message-background': c.chat.userMessageBackground,
    '--chat-divider': c.chat.divider,
    '--chat-background': c.chat.background,

    '--markdown-link': c.markdown.link,
    '--markdown-link-hover': c.markdown.linkHover ?? c.markdown.link,
    '--markdown-inline-code': c.markdown.inlineCode,
    '--markdown-inline-code-background': c.markdown.inlineCodeBackground,
    '--markdown-blockquote': c.markdown.blockquote,
    '--markdown-blockquote-border': c.markdown.blockquoteBorder,
    '--markdown-list-marker': c.markdown.listMarker ?? c.primary.muted,

    '--tools-border': c.tools.border,
    '--tools-icon': c.tools.icon,
    '--tools-title': c.tools.title,
    '--tools-description': c.tools.description,
    '--tools-edit-added-background': c.tools.edit.addedBackground,
    '--tools-edit-removed-background': c.tools.edit.removedBackground,

    '--syntax-background': c.syntax.base.background,
    '--syntax-comment': c.syntax.base.comment,
    '--syntax-keyword': c.syntax.base.keyword,
    '--syntax-string': c.syntax.base.string,
    '--syntax-number': c.syntax.base.number,
    '--syntax-function': c.syntax.base.function,
    '--syntax-variable': c.syntax.base.variable,
    '--syntax-type': c.syntax.base.type,
    '--syntax-operator': c.syntax.base.operator,
    '--syntax-diff-added': c.syntax.highlights.diffAdded,
    '--syntax-diff-removed': c.syntax.highlights.diffRemoved,
    '--syntax-diff-modified': c.syntax.highlights.diffModified,
    '--syntax-diff-added-background': c.syntax.highlights.diffAddedBackground ?? c.tools.edit.addedBackground,
    '--syntax-diff-removed-background': c.syntax.highlights.diffRemovedBackground ?? c.tools.edit.removedBackground,
    '--syntax-diff-modified-background':
      c.syntax.highlights.diffModifiedBackground ?? c.tools.edit.modifiedBackground ?? 'rgba(45, 125, 140, 0.14)',

    '--oc-corners': String(theme.corners ?? 1),

    // Bridge aliases for shadcn/tailwind tokens & existing CodeMirror theme
    '--background': c.surface.background,
    '--foreground': c.surface.foreground,
    '--card': c.surface.elevated,
    '--card-foreground': c.surface.foreground,
    '--popover': c.surface.elevated,
    '--popover-foreground': c.surface.foreground,
    '--primary': c.primary.base,
    '--secondary': c.surface.muted,
    '--secondary-foreground': c.surface.foreground,
    '--muted': c.surface.muted,
    '--muted-foreground': c.surface.mutedForeground,
    '--accent': c.interactive.hover,
    '--accent-foreground': c.surface.foreground,
    '--destructive': c.status.error,
    '--border': c.interactive.border,
    '--input': c.interactive.border,
    '--ring': c.primary.base,

    // Legacy FarHaven/Art Design Pro aliases used by untouched project/codemirror/theme.ts
    '--theme-color': c.primary.base,
    '--main-color': c.primary.base,
    '--default-bg-color': c.surface.muted,
    '--default-box-color': c.surface.background,
    '--art-color': c.primary.foreground ?? (isDark ? '#07161a' : '#ffffff'),
    '--art-card-border': c.interactive.border,
    '--default-border': c.interactive.borderHover,
    '--art-hover-color': c.interactive.hover,
    '--art-active-color': c.interactive.active,
    '--art-gray-100': c.surface.muted,
    '--art-gray-200': c.surface.elevated,
    '--art-gray-300': c.interactive.border,
    '--art-gray-400': c.interactive.borderHover,
    '--art-gray-500': c.surface.mutedForeground,
    '--art-gray-600': c.surface.mutedForeground,
    '--art-gray-700': c.surface.foreground,
    '--art-gray-800': c.surface.foreground,
    '--art-gray-900': c.surface.foreground,
    '--art-primary': c.syntax.base.type,
    '--art-secondary': c.syntax.base.function,
    '--art-success': c.status.success,
    '--art-warning': c.status.warning,
    '--art-danger': c.status.error,
    '--art-info': c.status.info
  }

  for (const [key, value] of Object.entries(vars)) {
    root.style.setProperty(key, value)
  }
}

interface ThemeStoreState {
  family: ThemeFamilyId
  modePreference: ThemeModePreference
  mode: ThemeMode
  theme: FarHavenTheme
  setFamily: (family: ThemeFamilyId) => void
  setMode: (pref: ThemeModePreference) => void
  toggleMode: () => void
  setTheme: (family: ThemeFamilyId, pref: ThemeModePreference) => void
  initialize: () => void
}

const initialFamily = readStoredFamily()
const initialPreference = readStoredModePreference()
const initialMode = resolveModePreference(initialPreference)
const initialTheme = resolveTheme(initialFamily, initialMode)

let systemListenerAttached = false

export const useThemeStore = create<ThemeStoreState>((set, get) => ({
  family: initialFamily,
  modePreference: initialPreference,
  mode: initialMode,
  theme: initialTheme,

  setFamily: (family) => {
    const mode = get().mode
    const theme = resolveTheme(family, mode)
    try {
      localStorage.setItem(STORAGE_FAMILY_KEY, family)
    } catch {
      // ignore storage errors
    }
    applyThemeToDocument(theme)
    set({ family, theme })
  },

  setMode: (pref) => {
    const family = get().family
    const mode = resolveModePreference(pref)
    const theme = resolveTheme(family, mode)
    try {
      localStorage.setItem(STORAGE_MODE_KEY, pref)
    } catch {
      // ignore storage errors
    }
    applyThemeToDocument(theme)
    set({ modePreference: pref, mode, theme })
  },

  toggleMode: () => {
    get().setMode(get().mode === 'dark' ? 'light' : 'dark')
  },

  setTheme: (family, pref) => {
    const mode = resolveModePreference(pref)
    const theme = resolveTheme(family, mode)
    try {
      localStorage.setItem(STORAGE_FAMILY_KEY, family)
      localStorage.setItem(STORAGE_MODE_KEY, pref)
    } catch {
      // ignore storage errors
    }
    applyThemeToDocument(theme)
    set({ family, modePreference: pref, mode, theme })
  },

  initialize: () => {
    applyThemeToDocument(get().theme)
    if (systemListenerAttached || typeof window === 'undefined' || !window.matchMedia) return
    systemListenerAttached = true
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      const state = get()
      if (state.modePreference !== 'system') return
      const mode = getSystemMode()
      const theme = resolveTheme(state.family, mode)
      applyThemeToDocument(theme)
      set({ mode, theme })
    })
  }
}))
