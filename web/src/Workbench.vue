<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useServer } from './store'
import ChatPane from './ChatPane.vue'
import ChatSessionSidebar from './chat/ChatSessionSidebar.vue'
import { useChatStream } from './chat/useChatStream'
import WorkbenchDock, { type DockOpenRequest, type DockTab } from './workbench/WorkbenchDock.vue'
import type { TerminalStatusPayload } from './terminal-protocol'

defineOptions({ name: 'Workbench' })

type MobileView = 'chat' | DockTab

interface LayoutPrefs {
  sidebarOpen: boolean
  sidebarWidth: number
  dockOpen: boolean
  dockPosition: 'right' | 'bottom'
  dockTab: DockTab
  dockRightWidth: number
  dockBottomHeight: number
}

const LAYOUT_KEY = 'farhaven-wb-layout'
const DESKTOP_MIN = 1024
const SIDEBAR_MIN = 200
const SIDEBAR_MAX = 340
const RIGHT_DOCK_MIN = 320
const BOTTOM_DOCK_MIN = 200

const DOCK_BUTTONS: readonly { id: DockTab; label: string }[] = [
  { id: 'files', label: '文件' },
  { id: 'git', label: 'Git' },
  { id: 'preview', label: '预览' },
  { id: 'terminal', label: '终端' }
]

const MOBILE_TABS: readonly { id: MobileView; label: string }[] = [
  { id: 'chat', label: '对话' },
  { id: 'files', label: '文件' },
  { id: 'git', label: 'Git' },
  { id: 'preview', label: '预览' },
  { id: 'terminal', label: '终端' }
]

function loadLayout(): LayoutPrefs {
  const defaults: LayoutPrefs = {
    sidebarOpen: true,
    sidebarWidth: 240,
    dockOpen: true,
    dockPosition: 'right',
    dockTab: 'files',
    dockRightWidth: 460,
    dockBottomHeight: 280
  }
  try {
    const raw = localStorage.getItem(LAYOUT_KEY)
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as Partial<LayoutPrefs>
    return {
      sidebarOpen: typeof parsed.sidebarOpen === 'boolean' ? parsed.sidebarOpen : defaults.sidebarOpen,
      sidebarWidth:
        typeof parsed.sidebarWidth === 'number'
          ? Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, parsed.sidebarWidth))
          : defaults.sidebarWidth,
      dockOpen: typeof parsed.dockOpen === 'boolean' ? parsed.dockOpen : defaults.dockOpen,
      dockPosition: parsed.dockPosition === 'bottom' ? 'bottom' : 'right',
      dockTab:
        parsed.dockTab === 'git' || parsed.dockTab === 'preview' || parsed.dockTab === 'terminal'
          ? parsed.dockTab
          : 'files',
      dockRightWidth:
        typeof parsed.dockRightWidth === 'number'
          ? Math.max(RIGHT_DOCK_MIN, Math.min(900, parsed.dockRightWidth))
          : defaults.dockRightWidth,
      dockBottomHeight:
        typeof parsed.dockBottomHeight === 'number'
          ? Math.max(BOTTOM_DOCK_MIN, Math.min(600, parsed.dockBottomHeight))
          : defaults.dockBottomHeight
    }
  } catch {
    return defaults
  }
}

const route = useRoute()
const router = useRouter()
const server = useServer()

const name = computed(() => {
  const raw = route.params.name
  return Array.isArray(raw) ? raw[0] ?? '' : String(raw ?? '')
})

// Single shared chat WebSocket per instance (used by both ChatSessionSidebar and ChatPane).
const chat = useChatStream(name)

const layout = reactive<LayoutPrefs>(loadLayout())
const mountedTabs = reactive<Record<DockTab, boolean>>({
  files: layout.dockOpen && layout.dockTab === 'files',
  git: layout.dockOpen && layout.dockTab === 'git',
  preview: layout.dockOpen && layout.dockTab === 'preview',
  terminal: false // Lazy mount to conserve server-wide 8 WS permits.
})

const mobileView = ref<MobileView>('chat')
const mobileDrawerOpen = ref(false)
const filesOpenFile = ref<DockOpenRequest | null>(null)
const gitOpenRoot = ref<DockOpenRequest | null>(null)
const previewOpenFile = ref<DockOpenRequest | null>(null)
const dirtyCount = ref(0)
const terminalStatus = ref<TerminalStatusPayload>({ state: 'connecting', label: '终端未启动' })
const loaded = ref(false)
const viewportHeight = ref<number | null>(null)
const viewportWidth = ref<number | null>(null)
const dockRef = ref<InstanceType<typeof WorkbenchDock> | null>(null)
const dragging = ref<'sidebar' | 'right' | 'bottom' | null>(null)

let openSeq = 0
let previousTitle = ''
let viewportFrame: number | undefined

const isDesktop = computed(() => (viewportWidth.value ?? 1280) >= DESKTOP_MIN)
const compact = computed(
  () =>
    viewportHeight.value !== null &&
    viewportHeight.value <= 540 &&
    (viewportWidth.value ?? 0) <= 900
)

const instance = computed(() => server.instances.find((item) => item.name === name.value))
const desktopUrl = computed(() => {
  const item = instance.value
  return item && item.status === 'ready' ? `http://127.0.0.1:${item.port}/` : ''
})
const desktopTitle = computed(() => {
  if (desktopUrl.value) return '在新标签页打开桌面'
  if (!loaded.value || server.refreshing) return '正在读取实例桌面地址'
  if (!instance.value) return '未找到实例的桌面地址'
  return '实例桌面尚未就绪'
})

const workbenchStyle = computed(() => {
  if (viewportHeight.value === null) return undefined
  return {
    height: compact.value
      ? `${viewportHeight.value}px`
      : `calc(${viewportHeight.value}px - var(--header-height))`
  }
})

const effectiveSidebarWidth = computed(() => {
  if (!isDesktop.value || !layout.sidebarOpen) return 0
  return layout.sidebarWidth
})

const effectiveRightDockWidth = computed(() => {
  if (!isDesktop.value || !layout.dockOpen || layout.dockPosition !== 'right') return 0
  const maxWidth = Math.max(RIGHT_DOCK_MIN, Math.round((viewportWidth.value ?? 1280) * 0.62))
  return Math.min(maxWidth, layout.dockRightWidth)
})

const effectiveBottomDockHeight = computed(() => {
  if (!isDesktop.value || !layout.dockOpen || layout.dockPosition !== 'bottom') return 0
  const maxHeight = Math.max(BOTTOM_DOCK_MIN, Math.round((viewportHeight.value ?? 800) * 0.6))
  return Math.min(maxHeight, layout.dockBottomHeight)
})

const sidebarStyle = computed(() => ({ width: `${effectiveSidebarWidth.value}px` }))
const rightDockStyle = computed(() => ({ width: `${effectiveRightDockWidth.value}px` }))
const bottomDockStyle = computed(() => ({ height: `${effectiveBottomDockHeight.value}px` }))

const globalStatusLabel = computed(() => {
  if (layout.dockOpen && layout.dockTab === 'terminal' && mountedTabs.terminal) {
    return terminalStatus.value.label
  }
  return chat.statusLabel.value
})

const globalStatusTone = computed(() => {
  if (layout.dockOpen && layout.dockTab === 'terminal' && mountedTabs.terminal) {
    if (terminalStatus.value.state === 'ready') return 'is-ready'
    if (terminalStatus.value.state === 'connecting' || terminalStatus.value.state === 'reconnecting') return 'is-busy'
    return 'is-error'
  }
  if (chat.state.value === 'ready') return chat.turnActive.value ? 'is-busy' : 'is-ready'
  if (chat.state.value === 'connecting') return 'is-busy'
  return 'is-error'
})

function persistLayout() {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout))
  } catch {
    // ignore storage errors
  }
}

watch(
  () => ({ ...layout }),
  persistLayout,
  { deep: true }
)

function ensureMounted(tab: DockTab) {
  mountedTabs[tab] = true
}

function nextRequest(path: string): DockOpenRequest {
  openSeq += 1
  return { path, seq: openSeq }
}

function openDockTab(tab: DockTab, toggleIfActive = false) {
  if (!isDesktop.value) {
    ensureMounted(tab)
    mobileView.value = tab
    if (tab === 'terminal') void nextTick(() => dockRef.value?.refitTerminal())
    return
  }
  if (toggleIfActive && layout.dockOpen && layout.dockTab === tab) {
    layout.dockOpen = false
    return
  }
  ensureMounted(tab)
  layout.dockTab = tab
  layout.dockOpen = true
  // Keep chat column >= 360px when opening right dock on tight desktop widths.
  if (layout.dockPosition === 'right') {
    const vw = viewportWidth.value ?? 1280
    if (vw - layout.dockRightWidth - (layout.sidebarOpen ? layout.sidebarWidth : 0) < 360) {
      layout.sidebarOpen = false
    }
  }
  if (tab === 'terminal') {
    void nextTick(() => {
      dockRef.value?.refitTerminal()
      dockRef.value?.focusTerminal()
    })
  }
}

function toggleSidebar() {
  if (!isDesktop.value) {
    mobileDrawerOpen.value = !mobileDrawerOpen.value
    return
  }
  layout.sidebarOpen = !layout.sidebarOpen
}

function toggleDockPosition() {
  layout.dockPosition = layout.dockPosition === 'right' ? 'bottom' : 'right'
  if (layout.dockTab === 'terminal') {
    void nextTick(() => dockRef.value?.refitTerminal())
  }
}

function openFiles(path: string) {
  filesOpenFile.value = nextRequest(path)
  openDockTab('files', false)
}

function openGit(path: string) {
  gitOpenRoot.value = nextRequest(path)
  openDockTab('git', false)
}

function openPreview(path: string) {
  previewOpenFile.value = nextRequest(path)
  openDockTab('preview', false)
}

function selectMobileView(target: MobileView) {
  mobileView.value = target
  if (target !== 'chat') {
    ensureMounted(target)
    if (target === 'terminal') {
      void nextTick(() => dockRef.value?.refitTerminal())
    }
  }
}

function startResize(kind: 'sidebar' | 'right' | 'bottom', event: PointerEvent) {
  event.preventDefault()
  dragging.value = kind
  const startX = event.clientX
  const startY = event.clientY
  const initialSidebar = layout.sidebarWidth
  const initialRight = layout.dockRightWidth
  const initialBottom = layout.dockBottomHeight

  const onMove = (e: PointerEvent) => {
    if (kind === 'sidebar') {
      layout.sidebarWidth = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, initialSidebar + (e.clientX - startX)))
    } else if (kind === 'right') {
      const vw = viewportWidth.value ?? 1280
      const maxRight = Math.max(RIGHT_DOCK_MIN, Math.min(Math.round(vw * 0.62), vw - 360 - effectiveSidebarWidth.value))
      layout.dockRightWidth = Math.max(RIGHT_DOCK_MIN, Math.min(maxRight, initialRight - (e.clientX - startX)))
    } else {
      const vh = viewportHeight.value ?? 800
      const maxBottom = Math.max(BOTTOM_DOCK_MIN, Math.round(vh * 0.6))
      layout.dockBottomHeight = Math.max(BOTTOM_DOCK_MIN, Math.min(maxBottom, initialBottom - (e.clientY - startY)))
    }
  }

  const onUp = () => {
    dragging.value = null
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    if (layout.dockTab === 'terminal') {
      void nextTick(() => dockRef.value?.refitTerminal())
    }
  }

  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
}

function updateTitle() {
  document.title = `${name.value || '工作台'} · 工作台 · FarHaven（远栖）`
}

async function loadInstances() {
  if (!server.session) return
  await server.refresh()
  loaded.value = true
}

function goBack() {
  const back = window.history.state?.back
  if (typeof back === 'string' && back.startsWith('/') && !back.startsWith('/workbench')) {
    router.back()
  } else {
    void router.push('/')
  }
}

function syncViewport() {
  const height = window.visualViewport?.height ?? window.innerHeight
  const width = window.visualViewport?.width ?? window.innerWidth
  viewportHeight.value = Math.max(0, Math.round(height))
  viewportWidth.value = Math.max(0, Math.round(width))
}

function scheduleViewportSync() {
  if (viewportFrame !== undefined) return
  viewportFrame = window.requestAnimationFrame(() => {
    viewportFrame = undefined
    syncViewport()
  })
}

watch(name, () => {
  filesOpenFile.value = null
  gitOpenRoot.value = null
  previewOpenFile.value = null
  dirtyCount.value = 0
  terminalStatus.value = { state: 'connecting', label: '终端未启动' }
  mountedTabs.terminal = false
  if (layout.dockOpen && layout.dockTab === 'files') mountedTabs.files = true
  updateTitle()
  void loadInstances()
})

watch(
  compact,
  (on) => {
    document.documentElement.classList.toggle('compact-viewport', on)
  },
  { immediate: true }
)

onMounted(() => {
  previousTitle = document.title
  updateTitle()
  syncViewport()
  window.addEventListener('resize', scheduleViewportSync)
  window.visualViewport?.addEventListener('resize', scheduleViewportSync)
  void loadInstances()
})

onBeforeUnmount(() => {
  document.documentElement.classList.remove('compact-viewport')
  if (previousTitle) document.title = previousTitle
  window.removeEventListener('resize', scheduleViewportSync)
  window.visualViewport?.removeEventListener('resize', scheduleViewportSync)
  if (viewportFrame !== undefined) window.cancelAnimationFrame(viewportFrame)
})
</script>

<template>
  <main
    class="ide-workbench"
    :class="{ 'is-compact': compact, 'is-dragging': dragging !== null }"
    :style="workbenchStyle"
    :aria-label="name ? `${name} 工作台` : '工作台'"
  >
    <div v-if="compact" class="compact-bar">
      <button type="button" class="wb-btn is-icon" aria-label="返回实例列表" @click="goBack">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m15 18-6-6 6-6" />
        </svg>
      </button>
      <div class="compact-tabs" role="tablist">
        <button
          v-for="tab in MOBILE_TABS"
          :key="tab.id"
          type="button"
          role="tab"
          class="wb-pill"
          :class="{ 'is-active': mobileView === tab.id }"
          :aria-selected="mobileView === tab.id"
          @click="selectMobileView(tab.id)"
        >
          {{ tab.label }}
        </button>
      </div>
    </div>

    <header v-else class="wb-header">
      <div class="wb-head-left">
        <button type="button" class="wb-btn" aria-label="返回实例列表" @click="goBack">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m15 18-6-6 6-6" />
          </svg>
          <span class="hidden sm:inline">实例</span>
        </button>
        <h1 class="wb-title" :title="name">{{ name || '工作台' }}</h1>
        <span class="wb-status">
          <span class="wb-status-dot" :class="globalStatusTone" aria-hidden="true"></span>
          <span class="hidden md:inline">{{ globalStatusLabel }}</span>
        </span>
      </div>

      <div v-if="isDesktop" class="wb-head-right">
        <div class="dock-toggle-group" role="group" aria-label="辅助面板开关">
          <button
            v-for="btn in DOCK_BUTTONS"
            :key="btn.id"
            type="button"
            class="wb-pill"
            :class="{ 'is-active': layout.dockOpen && layout.dockTab === btn.id }"
            @click="openDockTab(btn.id, true)"
          >
            {{ btn.label }}
            <span v-if="btn.id === 'files' && dirtyCount > 0" class="pill-dirty-dot"></span>
          </button>
        </div>

        <button
          type="button"
          class="wb-btn is-icon"
          :disabled="server.refreshing"
          :aria-label="server.refreshing ? '正在刷新实例信息' : '刷新实例信息'"
          title="刷新实例信息"
          @click="loadInstances"
        >
          <svg :class="{ 'animate-spin': server.refreshing }" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <path d="M21 3v6h-6" />
          </svg>
        </button>

        <a
          v-if="desktopUrl"
          class="wb-btn is-link"
          :href="desktopUrl"
          target="_blank"
          rel="noopener noreferrer"
          :title="desktopTitle"
        >
          桌面
        </a>
        <span v-else class="wb-btn is-disabled" aria-disabled="true" :title="desktopTitle">桌面</span>
      </div>

      <div v-else class="mobile-tabs" role="tablist" aria-label="工作台视图">
        <button
          v-for="tab in MOBILE_TABS"
          :key="tab.id"
          type="button"
          role="tab"
          class="wb-pill"
          :class="{ 'is-active': mobileView === tab.id }"
          :aria-selected="mobileView === tab.id"
          @click="selectMobileView(tab.id)"
        >
          {{ tab.label }}
        </button>
      </div>
    </header>

    <div v-if="isDesktop" class="ide-body">
      <div v-show="layout.sidebarOpen" class="sidebar-slot" :style="sidebarStyle">
        <ChatSessionSidebar
          :sessions="chat.sessions.value"
          :active-session="chat.activeSession.value"
          :status-label="chat.statusLabel.value"
          :conn-state="chat.state.value"
          :disabled="chat.menuDisabled.value"
          :pending="chat.menuPending.value"
          :error="chat.menuError.value"
          :turn-active="chat.turnActive.value"
          @command="chat.sendMenuCommand($event)"
          @reconnect="chat.connect(true)"
          @close="layout.sidebarOpen = false"
        />
      </div>
      <div
        v-show="layout.sidebarOpen"
        class="splitter is-vertical"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整会话栏宽度"
        @pointerdown="startResize('sidebar', $event)"
      ></div>

      <div class="center-column">
        <div class="chat-slot">
          <ChatPane
            :name="name"
            :chat="chat"
            :sidebar-open="layout.sidebarOpen"
            @open-file="openFiles"
            @open-panel="openDockTab($event, false)"
            @toggle-sidebar="toggleSidebar"
          />
        </div>

        <template v-if="layout.dockOpen && layout.dockPosition === 'bottom'">
          <div
            class="splitter is-horizontal"
            role="separator"
            aria-orientation="horizontal"
            aria-label="调整底部面板高度"
            @pointerdown="startResize('bottom', $event)"
          ></div>
          <div class="bottom-dock-slot" :style="bottomDockStyle">
            <WorkbenchDock
              ref="dockRef"
              :name="name"
              :active-tab="layout.dockTab"
              position="bottom"
              :mounted-tabs="mountedTabs"
              :files-open-file="filesOpenFile"
              :git-open-root="gitOpenRoot"
              :preview-open-file="previewOpenFile"
              :dirty-count="dirtyCount"
              :terminal-status="terminalStatus"
              @select-tab="openDockTab($event, false)"
              @toggle-position="toggleDockPosition"
              @close="layout.dockOpen = false"
              @open-files="openFiles"
              @open-git="openGit"
              @open-preview="openPreview"
              @terminal-status="terminalStatus = $event"
              @dirty-count="dirtyCount = $event"
            />
          </div>
        </template>
      </div>

      <template v-if="layout.dockOpen && layout.dockPosition === 'right'">
        <div
          class="splitter is-vertical"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整右侧面板宽度"
          @pointerdown="startResize('right', $event)"
        ></div>
        <div class="right-dock-slot" :style="rightDockStyle">
          <WorkbenchDock
            ref="dockRef"
            :name="name"
            :active-tab="layout.dockTab"
            position="right"
            :mounted-tabs="mountedTabs"
            :files-open-file="filesOpenFile"
            :git-open-root="gitOpenRoot"
            :preview-open-file="previewOpenFile"
            :dirty-count="dirtyCount"
            :terminal-status="terminalStatus"
            @select-tab="openDockTab($event, false)"
            @toggle-position="toggleDockPosition"
            @close="layout.dockOpen = false"
            @open-files="openFiles"
            @open-git="openGit"
            @open-preview="openPreview"
            @terminal-status="terminalStatus = $event"
            @dirty-count="dirtyCount = $event"
          />
        </div>
      </template>
    </div>

    <div v-else class="mobile-body">
      <div
        class="mobile-layer"
        :class="{ 'is-hidden': mobileView !== 'chat' }"
        :aria-hidden="mobileView !== 'chat'"
        :inert="mobileView !== 'chat'"
      >
        <ChatPane
          :name="name"
          :chat="chat"
          :sidebar-open="mobileDrawerOpen"
          :compact="compact"
          @open-file="openFiles"
          @open-panel="openDockTab($event, false)"
          @toggle-sidebar="mobileDrawerOpen = !mobileDrawerOpen"
        />
      </div>

      <div
        v-if="mobileView !== 'chat'"
        class="mobile-layer"
      >
        <WorkbenchDock
          ref="dockRef"
          :name="name"
          :active-tab="mobileView"
          position="right"
          standalone
          :mounted-tabs="mountedTabs"
          :files-open-file="filesOpenFile"
          :git-open-root="gitOpenRoot"
          :preview-open-file="previewOpenFile"
          :dirty-count="dirtyCount"
          :terminal-status="terminalStatus"
          @open-files="openFiles"
          @open-git="openGit"
          @open-preview="openPreview"
          @terminal-status="terminalStatus = $event"
          @dirty-count="dirtyCount = $event"
        />
      </div>

      <div v-if="mobileDrawerOpen" class="drawer-backdrop" @click="mobileDrawerOpen = false">
        <div class="drawer-sheet" @click.stop>
          <ChatSessionSidebar
            :sessions="chat.sessions.value"
            :active-session="chat.activeSession.value"
            :status-label="chat.statusLabel.value"
            :conn-state="chat.state.value"
            :disabled="chat.menuDisabled.value"
            :pending="chat.menuPending.value"
            :error="chat.menuError.value"
            :turn-active="chat.turnActive.value"
            mobile-drawer
            @command="chat.sendMenuCommand($event)"
            @reconnect="chat.connect(true)"
            @close="mobileDrawerOpen = false"
          />
        </div>
      </div>
    </div>
  </main>
</template>

<style scoped>
.ide-workbench {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: calc(100vh - var(--header-height));
  height: calc(100dvh - var(--header-height));
  min-height: 0;
  overflow: hidden;
  background: var(--default-bg-color);
}

.ide-workbench.is-dragging {
  user-select: none;
}

.wb-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 44px;
  flex-shrink: 0;
  padding: 0 12px;
  border-bottom: 1px solid var(--art-card-border);
  background: var(--default-box-color);
}

.compact-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  flex-shrink: 0;
  padding: 0 8px;
  border-bottom: 1px solid var(--art-card-border);
  background: var(--default-box-color);
}

.compact-tabs,
.mobile-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  overflow-x: auto;
}

.wb-head-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.wb-title {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 600;
  color: var(--art-gray-900);
}

.wb-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  font-size: 12px;
  color: var(--art-gray-600);
}

.wb-status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--art-gray-400);
}

.wb-status-dot.is-ready { background: var(--art-success); }
.wb-status-dot.is-busy { background: var(--theme-color); }
.wb-status-dot.is-error { background: var(--art-danger); }

.wb-head-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.dock-toggle-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--art-card-border);
  border-radius: 8px;
  background: var(--art-gray-100);
}

.wb-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--art-gray-700);
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}

.wb-pill:hover {
  color: var(--art-gray-900);
}

.wb-pill.is-active {
  background: var(--default-box-color);
  color: var(--art-gray-900);
  font-weight: 500;
  box-shadow: 0 0 0 1px var(--art-card-border);
}

.pill-dirty-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--art-warning);
}

.wb-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--default-border);
  border-radius: 6px;
  background: var(--default-box-color);
  color: var(--art-gray-800);
  font-size: 12px;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
}

.wb-btn.is-icon {
  width: 28px;
  padding: 0;
}

.wb-btn.is-link {
  color: var(--theme-color);
}

.wb-btn.is-disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.wb-btn:hover:not(:disabled):not(.is-disabled) {
  background: var(--art-hover-color);
}

.ide-body {
  display: flex;
  flex: 1 1 0%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.sidebar-slot,
.right-dock-slot {
  flex-shrink: 0;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

.center-column {
  display: flex;
  flex-direction: column;
  flex: 1 1 0%;
  min-width: 360px;
  min-height: 0;
  overflow: hidden;
}

.chat-slot {
  flex: 1 1 0%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.bottom-dock-slot {
  flex-shrink: 0;
  min-height: 0;
  overflow: hidden;
}

.splitter {
  flex-shrink: 0;
  background: transparent;
  transition: background-color 0.15s;
}

.splitter:hover {
  background: color-mix(in srgb, var(--theme-color) 35%, transparent);
}

.splitter.is-vertical {
  width: 4px;
  cursor: col-resize;
}

.splitter.is-horizontal {
  height: 4px;
  cursor: row-resize;
}

.mobile-body {
  position: relative;
  flex: 1 1 0%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.mobile-layer {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.mobile-layer.is-hidden {
  visibility: hidden;
  opacity: 0;
  pointer-events: none;
}

.drawer-backdrop {
  position: fixed;
  inset: 0;
  z-index: 300;
  background: color-mix(in srgb, var(--art-gray-900) 40%, transparent);
}

.drawer-sheet {
  width: 280px;
  max-width: 85vw;
  height: 100%;
  background: var(--default-box-color);
  box-shadow: 0 8px 32px color-mix(in srgb, var(--art-gray-900) 20%, transparent);
}
</style>
