<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import CodeMirrorSurface from './codemirror/CodeMirrorSurface.vue'
import { cmLanguageForPath } from './codemirror/languages'
import { eolLabel, formatBytes, utf8ByteLength } from './code-editor'
import { previewFileKind } from './preview'
import type { EditorTabsController } from './useEditorTabs'

defineOptions({ name: 'CodeEditor' })

const props = withDefaults(
  defineProps<{
    editor: EditorTabsController
    active: boolean
    showBack?: boolean
  }>(),
  { showBack: false }
)

const emit = defineEmits<{
  preview: [path: string]
  back: []
}>()

const cmRef = ref<InstanceType<typeof CodeMirrorSurface> | null>(null)
const wordWrap = ref(false)
const cursorInfo = ref({ line: 1, column: 1, selected: 0 })

const currentTab = computed(() => props.editor.activeTab.value)
const currentLang = computed(() => (currentTab.value ? cmLanguageForPath(currentTab.value.path).label : ''))
const canPreview = computed(() => Boolean(currentTab.value && previewFileKind(currentTab.value.path)))
const byteLabel = computed(() => (currentTab.value ? formatBytes(utf8ByteLength(currentTab.value.draft)) : '0 B'))

const closeDialogOpen = computed({
  get: () => props.editor.pendingClosePath.value !== null,
  set: (val: boolean) => {
    if (!val) props.editor.cancelClosePending()
  }
})

const draftModel = computed({
  get: () => currentTab.value?.draft ?? '',
  set: (val: string) => {
    if (currentTab.value) props.editor.updateDraft(currentTab.value.path, val)
  }
})

const diskDialogOpen = computed({
  get: () => props.editor.diskModal.value.open,
  set: (val: boolean) => {
    props.editor.diskModal.value.open = val
  }
})

const reloadDialogOpen = ref(false)

function onRequestReload() {
  const tab = currentTab.value
  if (!tab || tab.reloading) return
  if (tab.dirty) {
    reloadDialogOpen.value = true
    return
  }
  void props.editor.reloadTab(tab.path)
}

function confirmReload() {
  reloadDialogOpen.value = false
  if (currentTab.value) void props.editor.reloadTab(currentTab.value.path)
}

function onSave() {
  if (currentTab.value) void props.editor.saveTab(currentTab.value.path)
}

function onSearch() {
  cmRef.value?.openSearch()
}

function onMiddleClose(event: MouseEvent, path: string) {
  if (event.button === 1) {
    event.preventDefault()
    props.editor.requestCloseTab(path)
  }
}

watch(
  () => props.editor.activePath.value,
  () => {
    cursorInfo.value = { line: 1, column: 1, selected: 0 }
  }
)
</script>

<template>
  <section class="editor-shell" aria-label="代码编辑器">
    <header v-if="editor.tabs.value.length > 0" class="tab-strip" role="tablist" aria-label="打开的文件标签">
      <button
        v-if="showBack"
        type="button"
        class="tab-back-btn"
        aria-label="返回文件树"
        title="返回文件树"
        @click="emit('back')"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m15 18-6-6 6-6" />
        </svg>
      </button>

      <div
        v-for="tab in editor.tabs.value"
        :key="tab.path"
        class="editor-tab"
        :class="{ 'is-active': tab.path === editor.activePath.value }"
        role="tab"
        :aria-selected="tab.path === editor.activePath.value"
        @auxclick="onMiddleClose($event, tab.path)"
      >
        <button
          type="button"
          class="tab-label-btn"
          :title="tab.path"
          @click="editor.activePath.value = tab.path"
        >
          <span v-if="tab.dirty" class="tab-dirty-dot" aria-label="未保存"></span>
          <span class="tab-name">{{ tab.name }}</span>
        </button>
        <button
          type="button"
          class="tab-close-btn"
          :aria-label="`关闭 ${tab.name}`"
          @click.stop="editor.requestCloseTab(tab.path)"
        >
          ×
        </button>
      </div>
    </header>

    <div v-if="currentTab" class="editor-toolbar">
      <span class="toolbar-path" :title="currentTab.path">{{ currentTab.path }}</span>
      <div class="toolbar-actions">
        <button
          type="button"
          class="tb-btn"
          :class="{ 'is-active': wordWrap }"
          title="切换自动换行"
          @click="wordWrap = !wordWrap"
        >
          换行
        </button>
        <button
          type="button"
          class="tb-btn"
          title="查找与替换 (Ctrl/Cmd+F)"
          @click="onSearch"
        >
          查找
        </button>
        <button
          v-if="canPreview"
          type="button"
          class="tb-btn"
          title="预览已保存版本"
          @click="emit('preview', currentTab.path)"
        >
          预览
        </button>
        <button
          type="button"
          class="tb-btn"
          :disabled="currentTab.reloading || currentTab.saving"
          @click="onRequestReload"
        >
          {{ currentTab.reloading ? '加载中' : '重载' }}
        </button>
        <button
          type="button"
          class="tb-btn is-primary"
          :disabled="currentTab.phase !== 'ready' || currentTab.saving || (!currentTab.dirty && !currentTab.conflict)"
          @click="onSave"
        >
          {{ currentTab.saving ? '保存中' : '保存' }}
        </button>
      </div>
    </div>

    <div v-if="currentTab?.conflict" class="editor-alert">
      <ElAlert
        type="warning"
        title="磁盘上的文件已被外部修改，为避免覆盖请先对比或重载。"
        :closable="false"
        show-icon
      />
      <div class="conflict-btns">
        <button type="button" class="tb-btn" @click="editor.viewDisk(currentTab.path)">查看磁盘版本</button>
        <button type="button" class="tb-btn" @click="editor.reloadTab(currentTab.path)">重载磁盘版本</button>
      </div>
    </div>
    <div v-else-if="currentTab?.actionError" class="editor-alert">
      <ElAlert type="error" :title="currentTab.actionError" :closable="false" show-icon />
    </div>

    <div class="editor-body">
      <div v-if="!currentTab" class="editor-empty">
        <ElEmpty :image-size="120" description="从左侧文件树选择文件开始编辑" />
      </div>
      <div v-else-if="currentTab.phase === 'loading'" class="editor-empty" role="status">
        <span class="ed-spinner" aria-hidden="true"></span>
        <span>正在读取 {{ currentTab.name }}…</span>
      </div>
      <div v-else-if="currentTab.phase === 'error'" class="editor-empty is-error" role="alert">
        <p class="ed-error-title">无法打开文件</p>
        <p class="ed-error-msg">{{ currentTab.loadError }}</p>
        <ElButton size="small" @click="editor.reloadTab(currentTab.path)">重试</ElButton>
      </div>
      <CodeMirrorSurface
        v-else
        ref="cmRef"
        v-model="draftModel"
        :path="currentTab.path"
        :word-wrap="wordWrap"
        :active="active"
        @cursor="cursorInfo = $event"
        @save="onSave"
      />
    </div>

    <footer v-if="currentTab && currentTab.phase === 'ready'" class="editor-status">
      <span>行 {{ cursorInfo.line }}, 列 {{ cursorInfo.column }}<template v-if="cursorInfo.selected">（已选 {{ cursorInfo.selected }}）</template></span>
      <span class="status-spacer"></span>
      <span>{{ currentLang }}</span>
      <span>{{ eolLabel(currentTab.eol) }}</span>
      <span>{{ byteLabel }}</span>
      <span :class="{ 'status-dirty': currentTab.dirty }">
        {{ currentTab.saving ? '保存中…' : currentTab.dirty ? '未保存' : '已保存' }}
      </span>
    </footer>

    <ElDialog v-model="closeDialogOpen" title="关闭未保存文件" width="440px" align-center append-to-body>
      <p class="dialog-copy">当前标签有未保存修改，确定丢弃修改并关闭吗？</p>
      <template #footer>
        <div class="flex justify-end gap-2">
          <ElButton @click="editor.cancelClosePending()">取消</ElButton>
          <ElButton type="danger" @click="editor.confirmClosePending()">丢弃并关闭</ElButton>
        </div>
      </template>
    </ElDialog>

    <ElDialog v-model="reloadDialogOpen" title="重新加载文件" width="440px" align-center append-to-body>
      <p class="dialog-copy">重新加载将丢弃当前未保存的修改，确定继续吗？</p>
      <template #footer>
        <div class="flex justify-end gap-2">
          <ElButton @click="reloadDialogOpen = false">取消</ElButton>
          <ElButton type="warning" @click="confirmReload">确定重载</ElButton>
        </div>
      </template>
    </ElDialog>

    <ElDialog
      v-model="diskDialogOpen"
      :title="`磁盘版本 · ${editor.diskModal.value.path}`"
      width="720px"
      align-center
      append-to-body
    >
      <p v-if="editor.diskModal.value.loading" class="dialog-copy">正在读取磁盘内容…</p>
      <ElAlert
        v-else-if="editor.diskModal.value.error"
        type="error"
        :title="editor.diskModal.value.error"
        :closable="false"
        show-icon
      />
      <pre v-else class="disk-pre">{{ editor.diskModal.value.text }}</pre>
      <template #footer>
        <div class="flex justify-end gap-2">
          <ElButton @click="diskDialogOpen = false">关闭</ElButton>
        </div>
      </template>
    </ElDialog>
  </section>
</template>

<style scoped>
.editor-shell {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--default-box-color);
}

.tab-strip {
  display: flex;
  flex-shrink: 0;
  align-items: stretch;
  gap: 2px;
  height: 36px;
  overflow-x: auto;
  padding: 0 4px;
  border-bottom: 1px solid var(--art-card-border);
  background: var(--art-gray-100);
}

.tab-back-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  flex-shrink: 0;
  border: 0;
  background: transparent;
  color: var(--art-gray-700);
  cursor: pointer;
}

.editor-tab {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  max-width: 180px;
  border-bottom: 2px solid transparent;
  background: transparent;
}

.editor-tab.is-active {
  border-bottom-color: var(--theme-color);
  background: var(--default-box-color);
}

.tab-label-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  height: 100%;
  padding: 0 4px 0 8px;
  border: 0;
  background: transparent;
  color: var(--art-gray-700);
  font-size: 12px;
  cursor: pointer;
}

.editor-tab.is-active .tab-label-btn {
  color: var(--art-gray-900);
  font-weight: 500;
}

.tab-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tab-dirty-dot {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--art-warning);
}

.tab-close-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  margin-right: 4px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--art-gray-500);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.tab-close-btn:hover {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.editor-toolbar {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 4px 12px;
  border-bottom: 1px solid var(--art-card-border);
  background: var(--default-box-color);
}

.toolbar-path {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: var(--art-gray-600);
}

.toolbar-actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
}

.tb-btn {
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--default-border);
  border-radius: 4px;
  background: var(--default-box-color);
  color: var(--art-gray-700);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}

.tb-btn:hover:not(:disabled) {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.tb-btn.is-active {
  border-color: var(--theme-color);
  color: var(--theme-color);
}

.tb-btn.is-primary {
  border-color: var(--theme-color);
  background: var(--theme-color);
  color: var(--art-color);
}

.tb-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.editor-alert {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
  padding: 8px 12px;
  border-bottom: 1px solid var(--art-card-border);
}

.conflict-btns {
  display: flex;
  gap: 8px;
}

.editor-body {
  position: relative;
  flex: 1 1 0%;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}

.editor-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 100%;
  padding: 16px;
  color: var(--art-gray-600);
  font-size: 12px;
  text-align: center;
}

.ed-error-title {
  margin: 0;
  font-size: 14px;
  font-weight: 500;
  color: var(--art-danger);
}

.ed-error-msg {
  margin: 0;
  font-size: 12px;
  color: var(--art-gray-600);
}

.ed-spinner {
  width: 20px;
  height: 20px;
  border: 2px solid var(--art-gray-300);
  border-top-color: var(--theme-color);
  border-radius: 50%;
  animation: ed-spin 0.8s linear infinite;
}

.editor-status {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 12px;
  height: 28px;
  padding: 0 12px;
  border-top: 1px solid var(--art-card-border);
  background: var(--art-gray-100);
  color: var(--art-gray-600);
  font-size: 12px;
  white-space: nowrap;
  overflow-x: auto;
}

.status-spacer {
  flex: 1;
}

.status-dirty {
  color: var(--art-warning);
  font-weight: 500;
}

.dialog-copy {
  margin: 0;
  font-size: 14px;
  color: var(--art-gray-800);
  line-height: 22px;
}

.disk-pre {
  max-height: 60vh;
  overflow: auto;
  margin: 0;
  padding: 12px;
  border: 1px solid var(--art-card-border);
  border-radius: 6px;
  background: var(--art-gray-100);
  color: var(--art-gray-900);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 18px;
}

@keyframes ed-spin {
  to { transform: rotate(360deg); }
}
</style>
