<script setup lang="ts">
import { defineAsyncComponent, nextTick, ref, watch } from 'vue'
import TerminalPane from '../TerminalPane.vue'
import type { TerminalStatusPayload } from '../terminal-protocol'

defineOptions({ name: 'WorkbenchDock' })

export type DockTab = 'files' | 'git' | 'preview' | 'terminal'
export interface DockOpenRequest {
  path: string
  seq: number
}

const FilesPane = defineAsyncComponent(() => import('../project/FilesPane.vue'))
const GitPane = defineAsyncComponent(() => import('../project/GitPane.vue'))
const PreviewPane = defineAsyncComponent(() => import('../project/PreviewPane.vue'))

const DOCK_TABS: readonly { id: DockTab; label: string }[] = [
  { id: 'files', label: '文件' },
  { id: 'git', label: 'Git' },
  { id: 'preview', label: '预览' },
  { id: 'terminal', label: '终端' }
]

const props = withDefaults(
  defineProps<{
    name: string
    activeTab: DockTab
    position: 'right' | 'bottom'
    mountedTabs: Record<DockTab, boolean>
    filesOpenFile: DockOpenRequest | null
    gitOpenRoot: DockOpenRequest | null
    previewOpenFile: DockOpenRequest | null
    dirtyCount: number
    terminalStatus: TerminalStatusPayload
    standalone?: boolean
  }>(),
  { standalone: false }
)

const emit = defineEmits<{
  'select-tab': [tab: DockTab]
  'toggle-position': []
  close: []
  'open-files': [path: string]
  'open-git': [path: string]
  'open-preview': [path: string]
  'terminal-status': [payload: TerminalStatusPayload]
  'dirty-count': [count: number]
}>()

const terminalRef = ref<InstanceType<typeof TerminalPane> | null>(null)

watch(
  () => [props.activeTab, props.position] as const,
  ([tab]) => {
    if (tab === 'terminal') {
      void nextTick(() => {
        terminalRef.value?.refit()
      })
    }
  }
)

defineExpose({
  refitTerminal: () => terminalRef.value?.refit(),
  focusTerminal: () => terminalRef.value?.focus()
})
</script>

<template>
  <section class="wb-dock" :class="[`is-${position}`, { 'is-standalone': standalone }]" aria-label="辅助工作面板">
    <header v-if="!standalone" class="dock-head">
      <div class="dock-tabs" role="tablist" aria-label="辅助面板视图">
        <button
          v-for="tab in DOCK_TABS"
          :key="tab.id"
          type="button"
          role="tab"
          class="dock-tab"
          :class="{ 'is-active': activeTab === tab.id }"
          :aria-selected="activeTab === tab.id"
          @click="emit('select-tab', tab.id)"
        >
          <span>{{ tab.label }}</span>
          <span v-if="tab.id === 'files' && dirtyCount > 0" class="tab-dot is-warn" :title="`${dirtyCount} 个未保存文件`"></span>
          <span
            v-else-if="tab.id === 'terminal' && mountedTabs.terminal"
            class="tab-dot"
            :class="`is-${terminalStatus.state}`"
            :title="terminalStatus.label"
          ></span>
        </button>
      </div>

      <div class="dock-controls">
        <button
          type="button"
          class="dock-icon-btn"
          :aria-label="position === 'right' ? '停靠到底部' : '停靠到右侧'"
          :title="position === 'right' ? '停靠到底部' : '停靠到右侧'"
          @click="emit('toggle-position')"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path v-if="position === 'right'" d="M3 14h18" />
            <path v-else d="M14 4v16" />
          </svg>
        </button>
        <button
          type="button"
          class="dock-icon-btn"
          aria-label="收起辅助面板"
          title="收起辅助面板"
          @click="emit('close')"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>
    </header>

    <div class="dock-body">
      <div
        v-if="mountedTabs.files"
        class="dock-layer"
        :class="{ 'is-hidden': activeTab !== 'files' }"
        :aria-hidden="activeTab !== 'files'"
        :inert="activeTab !== 'files'"
      >
        <FilesPane
          :key="name"
          :name="name"
          :active="activeTab === 'files'"
          :open-file="filesOpenFile"
          @git="emit('open-git', $event)"
          @preview="emit('open-preview', $event)"
          @dirty-count="emit('dirty-count', $event)"
        />
      </div>

      <div
        v-if="mountedTabs.git"
        class="dock-layer"
        :class="{ 'is-hidden': activeTab !== 'git' }"
        :aria-hidden="activeTab !== 'git'"
        :inert="activeTab !== 'git'"
      >
        <GitPane
          :key="name"
          :name="name"
          :active="activeTab === 'git'"
          :open-root="gitOpenRoot"
          @open="emit('open-files', $event)"
        />
      </div>

      <div
        v-if="mountedTabs.preview"
        class="dock-layer"
        :class="{ 'is-hidden': activeTab !== 'preview' }"
        :aria-hidden="activeTab !== 'preview'"
        :inert="activeTab !== 'preview'"
      >
        <PreviewPane
          :key="name"
          :name="name"
          :active="activeTab === 'preview'"
          :open-file="previewOpenFile"
          @open="emit('open-files', $event)"
        />
      </div>

      <div
        v-if="mountedTabs.terminal"
        class="dock-layer"
        :class="{ 'is-hidden': activeTab !== 'terminal' }"
        :aria-hidden="activeTab !== 'terminal'"
        :inert="activeTab !== 'terminal'"
      >
        <TerminalPane
          :key="name"
          ref="terminalRef"
          :name="name"
          @status="emit('terminal-status', $event)"
        />
      </div>
    </div>
  </section>
</template>

<style scoped>
.wb-dock {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--default-box-color);
}

.wb-dock.is-right:not(.is-standalone) {
  border-left: 1px solid var(--art-card-border);
}

.wb-dock.is-bottom:not(.is-standalone) {
  border-top: 1px solid var(--art-card-border);
}

.dock-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 36px;
  flex-shrink: 0;
  padding: 0 8px;
  border-bottom: 1px solid var(--art-card-border);
  background: var(--art-gray-100);
}

.dock-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  overflow-x: auto;
}

.dock-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--art-gray-600);
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}

.dock-tab:hover {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.dock-tab.is-active {
  background: var(--default-box-color);
  color: var(--art-gray-900);
  font-weight: 500;
  box-shadow: 0 0 0 1px var(--art-card-border);
}

.tab-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--art-gray-400);
}

.tab-dot.is-warn,
.tab-dot.is-reconnecting,
.tab-dot.is-taken { background: var(--art-warning); }
.tab-dot.is-ready { background: var(--art-success); }
.tab-dot.is-connecting { background: var(--theme-color); }
.tab-dot.is-error,
.tab-dot.is-unauthorized { background: var(--art-danger); }

.dock-controls {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.dock-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--art-gray-600);
  cursor: pointer;
}

.dock-icon-btn:hover {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.dock-body {
  position: relative;
  flex: 1 1 0%;
  min-width: 0;
  min-height: 0;
}

.dock-layer {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.dock-layer.is-hidden {
  visibility: hidden;
  opacity: 0;
  pointer-events: none;
}
</style>
