import { create } from 'zustand'

export type DockTab = 'status' | 'files' | 'git' | 'preview' | 'terminal'
export type DockPosition = 'right' | 'bottom'

export const SIDEBAR_MIN = 200
export const SIDEBAR_MAX = 360
export const RIGHT_DOCK_MIN = 320
export const RIGHT_DOCK_MAX = 960
export const BOTTOM_DOCK_MIN = 200
export const BOTTOM_DOCK_MAX = 640

const STORAGE_KEY = 'farhaven-wb-layout'

interface PersistedLayout {
  sidebarOpen: boolean
  sidebarWidth: number
  dockOpen: boolean
  dockPosition: DockPosition
  dockTab: DockTab
  dockRightWidth: number
  dockBottomHeight: number
  expandReasoningWhileStreaming: boolean
  codeBlockLineWrap: boolean
}

const DEFAULT_LAYOUT: PersistedLayout = {
  sidebarOpen: true,
  sidebarWidth: 248,
  dockOpen: true,
  dockPosition: 'right',
  dockTab: 'status',
  dockRightWidth: 420,
  dockBottomHeight: 280,
  expandReasoningWhileStreaming: true,
  codeBlockLineWrap: false
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)))
}

function loadLayout(): PersistedLayout {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULT_LAYOUT
    const parsed = JSON.parse(raw) as Partial<PersistedLayout>
    const tab: DockTab =
      parsed.dockTab === 'status' ||
      parsed.dockTab === 'files' ||
      parsed.dockTab === 'git' ||
      parsed.dockTab === 'preview' ||
      parsed.dockTab === 'terminal'
        ? parsed.dockTab
        : DEFAULT_LAYOUT.dockTab
    return {
      sidebarOpen: typeof parsed.sidebarOpen === 'boolean' ? parsed.sidebarOpen : DEFAULT_LAYOUT.sidebarOpen,
      sidebarWidth:
        typeof parsed.sidebarWidth === 'number'
          ? clamp(parsed.sidebarWidth, SIDEBAR_MIN, SIDEBAR_MAX)
          : DEFAULT_LAYOUT.sidebarWidth,
      dockOpen: typeof parsed.dockOpen === 'boolean' ? parsed.dockOpen : DEFAULT_LAYOUT.dockOpen,
      dockPosition: parsed.dockPosition === 'bottom' ? 'bottom' : 'right',
      dockTab: tab,
      dockRightWidth:
        typeof parsed.dockRightWidth === 'number'
          ? clamp(parsed.dockRightWidth, RIGHT_DOCK_MIN, RIGHT_DOCK_MAX)
          : DEFAULT_LAYOUT.dockRightWidth,
      dockBottomHeight:
        typeof parsed.dockBottomHeight === 'number'
          ? clamp(parsed.dockBottomHeight, BOTTOM_DOCK_MIN, BOTTOM_DOCK_MAX)
          : DEFAULT_LAYOUT.dockBottomHeight,
      expandReasoningWhileStreaming:
        typeof parsed.expandReasoningWhileStreaming === 'boolean'
          ? parsed.expandReasoningWhileStreaming
          : DEFAULT_LAYOUT.expandReasoningWhileStreaming,
      codeBlockLineWrap:
        typeof parsed.codeBlockLineWrap === 'boolean'
          ? parsed.codeBlockLineWrap
          : DEFAULT_LAYOUT.codeBlockLineWrap
    }
  } catch {
    return DEFAULT_LAYOUT
  }
}

function saveLayout(state: PersistedLayout): void {
  try {
    const payload: PersistedLayout = {
      sidebarOpen: state.sidebarOpen,
      sidebarWidth: state.sidebarWidth,
      dockOpen: state.dockOpen,
      dockPosition: state.dockPosition,
      dockTab: state.dockTab,
      dockRightWidth: state.dockRightWidth,
      dockBottomHeight: state.dockBottomHeight,
      expandReasoningWhileStreaming: state.expandReasoningWhileStreaming,
      codeBlockLineWrap: state.codeBlockLineWrap
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
  } catch {
    // ignore storage errors
  }
}

interface WorkbenchUiStoreState extends PersistedLayout {
  commandPaletteOpen: boolean
  setSidebarOpen: (open: boolean) => void
  toggleSidebar: () => void
  setSidebarWidth: (width: number) => void
  setDockOpen: (open: boolean) => void
  setDockPosition: (position: DockPosition) => void
  toggleDockPosition: () => void
  setDockTab: (tab: DockTab, toggleIfActive?: boolean) => void
  setDockRightWidth: (width: number) => void
  setDockBottomHeight: (height: number) => void
  setExpandReasoningWhileStreaming: (enabled: boolean) => void
  setCodeBlockLineWrap: (enabled: boolean) => void
  setCommandPaletteOpen: (open: boolean) => void
  toggleCommandPalette: () => void
}

const initial = loadLayout()

export const useWorkbenchUiStore = create<WorkbenchUiStoreState>((set, get) => ({
  ...initial,
  commandPaletteOpen: false,

  setSidebarOpen: (sidebarOpen) => {
    set({ sidebarOpen })
    saveLayout(get())
  },

  toggleSidebar: () => {
    const next = !get().sidebarOpen
    set({ sidebarOpen: next })
    saveLayout(get())
  },

  setSidebarWidth: (width) => {
    set({ sidebarWidth: clamp(width, SIDEBAR_MIN, SIDEBAR_MAX) })
    saveLayout(get())
  },

  setDockOpen: (dockOpen) => {
    set({ dockOpen })
    saveLayout(get())
  },

  setDockPosition: (dockPosition) => {
    set({ dockPosition })
    saveLayout(get())
  },

  toggleDockPosition: () => {
    const next: DockPosition = get().dockPosition === 'right' ? 'bottom' : 'right'
    set({ dockPosition: next })
    saveLayout(get())
  },

  setDockTab: (tab, toggleIfActive = false) => {
    const state = get()
    if (toggleIfActive && state.dockOpen && state.dockTab === tab) {
      set({ dockOpen: false })
    } else {
      set({ dockTab: tab, dockOpen: true })
    }
    saveLayout(get())
  },

  setDockRightWidth: (width) => {
    set({ dockRightWidth: clamp(width, RIGHT_DOCK_MIN, RIGHT_DOCK_MAX) })
    saveLayout(get())
  },

  setDockBottomHeight: (height) => {
    set({ dockBottomHeight: clamp(height, BOTTOM_DOCK_MIN, BOTTOM_DOCK_MAX) })
    saveLayout(get())
  },

  setExpandReasoningWhileStreaming: (expandReasoningWhileStreaming) => {
    set({ expandReasoningWhileStreaming })
    saveLayout(get())
  },

  setCodeBlockLineWrap: (codeBlockLineWrap) => {
    set({ codeBlockLineWrap })
    saveLayout(get())
  },

  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  toggleCommandPalette: () => set((s) => ({ commandPaletteOpen: !s.commandPaletteOpen }))
}))
