<script setup lang="ts">
import { computed, defineAsyncComponent, defineComponent, h, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch, type PropType } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useServer } from './store'
import TerminalPane from './TerminalPane.vue'
import ChatPane from './ChatPane.vue'
import type { TerminalStatus, TerminalStatusPayload } from './terminal-protocol'

type WorkbenchView = 'terminal' | 'chat' | 'files' | 'git' | 'preview'
interface OpenRequest {
  path: string
  seq: number
}

const TABS: readonly { id: WorkbenchView; label: string }[] = [
  { id: 'terminal', label: '终端' },
  { id: 'chat', label: '对话' },
  { id: 'files', label: '文件' },
  { id: 'git', label: 'Git' },
  { id: 'preview', label: '预览' }
]
const STATUS_DOT: Record<TerminalStatus, string> = {
  ready: 'bg-success',
  connecting: 'bg-theme animate-pulse',
  reconnecting: 'bg-warning',
  taken: 'bg-warning',
  exited: 'bg-g-500',
  error: 'bg-danger',
  unauthorized: 'bg-danger'
}

const FilesPane = defineAsyncComponent(() => import('./project/FilesPane.vue'))
const GitPane = defineAsyncComponent(() => import('./project/GitPane.vue'))
const PreviewPane = defineAsyncComponent(() => import('./project/PreviewPane.vue'))

type TabIcon = readonly [tag: string, attrs: Record<string, string | number>]
const TAB_ICONS: Record<WorkbenchView, readonly TabIcon[]> = {
  terminal: [
    ['rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }],
    ['path', { d: 'm7 9 3 3-3 3m6 0h4' }]
  ],
  chat: [['path', { d: 'M21 12a8 8 0 0 1-8 8H5l-2 2V12a9 9 0 0 1 9-9h1a8 8 0 0 1 8 8Z' }]],
  files: [['path', { d: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z' }]],
  git: [
    ['circle', { cx: 6, cy: 18, r: 3 }],
    ['circle', { cx: 18, cy: 6, r: 3 }],
    ['path', { d: 'M6 15V3M18 9a9 9 0 0 1-9 9' }]
  ],
  preview: [
    ['path', { d: 'M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z' }],
    ['circle', { cx: 12, cy: 12, r: 3 }]
  ]
}

// 桌面与紧凑布局共用同一份标签模板，避免重复维护。
const ViewTabs = defineComponent({
  name: 'WorkbenchViewTabs',
  props: {
    active: { type: String as PropType<WorkbenchView>, required: true },
    dense: { type: Boolean, default: false }
  },
  emits: {
    select: (id: WorkbenchView) => TABS.some((tab) => tab.id === id)
  },
  setup(props, { emit }) {
    return () =>
      h(
        'div',
        {
          class: 'view-tabs flex shrink-0 flex-nowrap items-center gap-1 rounded-custom-sm bg-g-100 p-1',
          role: 'tablist',
          'aria-label': '工作台视图'
        },
        TABS.map((tab) => {
          const active = props.active === tab.id
          return h(
            'button',
            {
              key: tab.id,
              id: `workbench-tab-${tab.id}`,
              type: 'button',
              role: 'tab',
              class: [
                'view-tab inline-flex h-8 shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-custom-xs border text-sm leading-none transition-all duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-theme',
                props.dense ? 'compact-tab gap-1 px-2' : 'gap-2 px-3',
                active
                  ? 'is-active border-card-border bg-box font-medium text-g-900'
                  : 'border-transparent bg-transparent text-g-700 hover:text-g-900'
              ],
              'aria-selected': active,
              'aria-controls': `workbench-panel-${tab.id}`,
              onClick: () => emit('select', tab.id)
            },
            props.dense
              ? tab.label
              : [
                  h(
                    'svg',
                    {
                      width: 16,
                      height: 16,
                      viewBox: '0 0 24 24',
                      fill: 'none',
                      stroke: 'currentColor',
                      'stroke-width': 1.8,
                      'stroke-linecap': 'round',
                      'stroke-linejoin': 'round',
                      'aria-hidden': 'true'
                    },
                    TAB_ICONS[tab.id].map(([tag, attrs], index) => h(tag, { key: index, ...attrs }))
                  ),
                  tab.label
                ]
          )
        })
      )
  }
})

const route = useRoute()
const router = useRouter()
const server = useServer()

const name = computed(() => {
  const raw = route.params.name
  return Array.isArray(raw) ? raw[0] ?? '' : String(raw ?? '')
})
const view = ref<WorkbenchView>('terminal')
const mounted = reactive<Record<WorkbenchView, boolean>>({
  terminal: true,
  chat: false,
  files: false,
  git: false,
  preview: false
})
const filesOpenFile = ref<OpenRequest | null>(null)
const gitOpenRoot = ref<OpenRequest | null>(null)
const previewOpenFile = ref<OpenRequest | null>(null)
const terminalRef = ref<InstanceType<typeof TerminalPane> | null>(null)
const terminalStatus = ref<TerminalStatusPayload>({ state: 'connecting', label: '正在连接终端…' })
const loaded = ref(false)
const viewportHeight = ref<number | null>(null)
const viewportWidth = ref<number | null>(null)

let openSeq = 0
let previousTitle = ''
let viewportFrame: number | undefined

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
const statusDotClass = computed(() => STATUS_DOT[terminalStatus.value.state])
// Narrow + short viewports (including a phone soft keyboard, visualViewport <= 540px):
// fold the app brand bar and secondary info, keep only back + view switch + content.
const compact = computed(
  () =>
    viewportHeight.value !== null &&
    viewportHeight.value <= 540 &&
    (viewportWidth.value ?? 0) <= 900
)
// Phones keep all view labels on one row: drop tab icons and tighten padding.
const narrow = computed(() => viewportWidth.value !== null && viewportWidth.value <= 640)
const workbenchStyle = computed(() => {
  if (viewportHeight.value === null) return undefined
  return {
    height: compact.value
      ? `${viewportHeight.value}px`
      : `calc(${viewportHeight.value}px - var(--header-height))`
  }
})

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

function clearOpenRequest(target: WorkbenchView) {
  if (target === 'files') filesOpenFile.value = null
  else if (target === 'git') gitOpenRoot.value = null
  else if (target === 'preview') previewOpenFile.value = null
}

function activate(next: WorkbenchView) {
  mounted[next] = true
  view.value = next
}

function selectView(next: WorkbenchView) {
  if (next === view.value) return
  activate(next)
  if (next === 'terminal') {
    void nextTick(() => {
      terminalRef.value?.refit()
      terminalRef.value?.focus()
    })
  }
}

function nextRequest(path: string): OpenRequest {
  openSeq += 1
  return { path, seq: openSeq }
}

// 跨视图请求只在事件发生时生成一次并递增序号；手动点标签不会重新赋值或重放旧路径。
function openGit(directory: string) {
  gitOpenRoot.value = nextRequest(directory)
  activate('git')
}

function openFiles(path: string) {
  filesOpenFile.value = nextRequest(path)
  activate('files')
}

function openPreview(path: string) {
  previewOpenFile.value = nextRequest(path)
  activate('preview')
}

function resetForInstance() {
  view.value = 'terminal'
  mounted.terminal = true
  mounted.chat = false
  mounted.files = false
  mounted.git = false
  mounted.preview = false
  filesOpenFile.value = null
  gitOpenRoot.value = null
  previewOpenFile.value = null
  openSeq = 0
  loaded.value = false
  terminalStatus.value = { state: 'connecting', label: '正在连接终端…' }
}

function onTerminalStatus(payload: TerminalStatusPayload) {
  terminalStatus.value = payload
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
  resetForInstance()
  updateTitle()
  void loadInstances()
})

// 离开某个新视图时丢弃已消费的跨视图请求，之后手动切回不会重开旧路径。
watch(view, (next, prev) => {
  if (prev && prev !== next) clearOpenRequest(prev)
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
    class="workbench mx-auto flex w-full max-w-6xl flex-col overflow-hidden px-4 py-4 sm:px-5 sm:py-5"
    :class="{ 'is-compact': compact }"
    :style="workbenchStyle"
    :aria-label="name ? `${name} 工作台` : '工作台'"
  >
    <div v-if="compact" class="compact-bar mb-2 flex-c shrink-0 gap-2">
      <button type="button" class="tool-btn compact-back shrink-0" aria-label="返回实例列表" @click="goBack">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m15 18-6-6 6-6" />
        </svg>
      </button>
      <ViewTabs class="ml-auto" :active="view" dense @select="selectView" />
    </div>

    <header v-show="!compact" class="mb-3 shrink-0 sm:mb-4">
      <div class="flex-c gap-2 sm:gap-3">
        <button type="button" class="tool-btn shrink-0" aria-label="返回实例列表" @click="goBack">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m15 18-6-6 6-6" />
          </svg>
          <span class="sm:hidden">返回</span>
          <span class="hidden sm:inline">实例列表</span>
        </button>
        <h1 class="min-w-0 flex-1 truncate text-xl font-medium text-g-900" :title="name">{{ name || '工作台' }}</h1>
        <button
          type="button"
          class="tool-btn shrink-0"
          :disabled="server.refreshing"
          :aria-label="server.refreshing ? '正在刷新工作台' : '刷新工作台'"
          @click="loadInstances"
        >
          <svg :class="{ 'animate-spin': server.refreshing }" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <path d="M21 3v6h-6" />
          </svg>
          <span class="hidden sm:inline">刷新</span>
        </button>
        <a
          v-if="desktopUrl"
          class="tool-btn tool-btn-link shrink-0"
          :href="desktopUrl"
          target="_blank"
          rel="noopener noreferrer"
          :title="desktopTitle"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M14 4h6v6M20 4l-9 9" />
            <path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5" />
          </svg>
          <span class="sm:hidden">桌面</span>
          <span class="hidden sm:inline">打开桌面</span>
        </a>
        <span v-else class="tool-btn is-disabled shrink-0" role="link" aria-disabled="true" :title="desktopTitle">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M14 4h6v6M20 4l-9 9" />
            <path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5" />
          </svg>
          <span class="sm:hidden">桌面</span>
          <span class="hidden sm:inline">打开桌面</span>
        </span>
      </div>

      <div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-g-600">
        <span class="flex-c gap-2 text-g-700" aria-live="polite">
          <span class="h-2 w-2 shrink-0 rounded-full" :class="statusDotClass" aria-hidden="true"></span>
          {{ terminalStatus.label }}
        </span>
        <span v-if="instance">桌面 127.0.0.1:{{ instance.port }}</span>
        <span v-if="loaded && !instance && !server.refreshing" class="text-warning">实例列表中未找到「{{ name }}」</span>
      </div>
      <ElAlert v-if="server.error" class="mt-3" type="warning" :title="server.error" :closable="false" />
    </header>

    <section class="art-card flex min-h-0 flex-1 flex-col overflow-hidden">
      <div v-if="!compact" class="flex shrink-0 items-center gap-2 border-b border-card-border px-3 py-2 sm:px-4">
        <ViewTabs :active="view" :dense="narrow" @select="selectView" />
      </div>

      <div class="workbench-body">
        <div
          id="workbench-panel-terminal"
          class="pane-layer terminal-layer"
          :class="{ 'pane-hidden': view !== 'terminal' }"
          :aria-hidden="view !== 'terminal'"
          :inert="view !== 'terminal'"
          role="tabpanel"
          aria-labelledby="workbench-tab-terminal"
        >
          <TerminalPane :key="name" ref="terminalRef" :name="name" @status="onTerminalStatus" />
        </div>
        <div
          v-if="mounted.chat"
          id="workbench-panel-chat"
          class="pane-layer chat-layer"
          :class="{ 'pane-hidden': view !== 'chat' }"
          :aria-hidden="view !== 'chat'"
          :inert="view !== 'chat'"
          role="tabpanel"
          aria-labelledby="workbench-tab-chat"
        >
          <ChatPane :key="name" :name="name" class="chat-pane" />
        </div>
        <div
          v-if="mounted.files"
          id="workbench-panel-files"
          class="pane-layer project-layer"
          :class="{ 'pane-hidden': view !== 'files' }"
          :aria-hidden="view !== 'files'"
          :inert="view !== 'files'"
          role="tabpanel"
          aria-labelledby="workbench-tab-files"
        >
          <FilesPane
            :key="name"
            class="project-pane"
            :name="name"
            :active="view === 'files'"
            :open-file="filesOpenFile"
            @git="openGit"
            @preview="openPreview"
          />
        </div>
        <div
          v-if="mounted.git"
          id="workbench-panel-git"
          class="pane-layer project-layer"
          :class="{ 'pane-hidden': view !== 'git' }"
          :aria-hidden="view !== 'git'"
          :inert="view !== 'git'"
          role="tabpanel"
          aria-labelledby="workbench-tab-git"
        >
          <GitPane
            :key="name"
            class="project-pane"
            :name="name"
            :active="view === 'git'"
            :open-root="gitOpenRoot"
            @open="openFiles"
          />
        </div>
        <div
          v-if="mounted.preview"
          id="workbench-panel-preview"
          class="pane-layer project-layer"
          :class="{ 'pane-hidden': view !== 'preview' }"
          :aria-hidden="view !== 'preview'"
          :inert="view !== 'preview'"
          role="tabpanel"
          aria-labelledby="workbench-tab-preview"
        >
          <PreviewPane
            :key="name"
            class="project-pane"
            :name="name"
            :active="view === 'preview'"
            :open-file="previewOpenFile"
            @open="openFiles"
          />
        </div>
      </div>
    </section>
  </main>
</template>

<style scoped>
.workbench {
  height: calc(100vh - var(--header-height));
  height: calc(100dvh - var(--header-height));
  min-height: 0;
}

.workbench.is-compact {
  padding: 8px;
}

.compact-back {
  width: 36px;
  padding: 0;
}

.workbench-body {
  position: relative;
  flex: 1 1 0%;
  min-height: 0;
}

.pane-layer {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.pane-hidden {
  visibility: hidden;
  opacity: 0;
  pointer-events: none;
}

.chat-layer {
  overflow-y: auto;
  overscroll-behavior: contain;
}

.chat-pane {
  flex: 1 1 auto;
  width: 100%;
  min-height: 0;
}

.pane-layer > .project-pane {
  flex: 1 1 auto;
  width: 100%;
  height: auto;
  max-height: none;
  min-height: 0;
  min-width: 0;
}

.tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--default-border);
  border-radius: calc(var(--custom-radius) / 2);
  background: var(--default-box-color);
  color: var(--art-gray-800);
  font-size: 14px;
  line-height: 1;
  white-space: nowrap;
  text-decoration: none;
  cursor: pointer;
  transition: all 0.2s;
}

.tool-btn:hover:not(:disabled):not(.is-disabled) {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.tool-btn:focus-visible {
  outline: 2px solid var(--theme-color);
  outline-offset: 2px;
}

.tool-btn:disabled,
.tool-btn.is-disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.tool-btn-link {
  color: var(--theme-color);
}
</style>
