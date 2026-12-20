<script setup lang="ts">
import CodeEditor from './CodeEditor.vue'
import { useFilesPane } from './useFilesPane'

defineOptions({ name: 'FilesPane' })

const props = defineProps<{
  name: string
  active: boolean
  openFile: { path: string; seq: number } | null
}>()

const emit = defineEmits<{
  git: [payload: string]
  preview: [payload: string]
}>()

const {
  isNarrow,
  currentDir,
  entries,
  truncated,
  listLoading,
  listError,
  notice,
  openPath,
  formOpen,
  formMode,
  formValue,
  formTargetPath,
  formError,
  formBusy,
  formInputRef,
  discardOpen,
  discardMessage,
  discardConfirmText,
  deleteState,
  crumbs,
  canCreate,
  hasOpenFile,
  listPaneHidden,
  editorPaneHidden,
  editorActive,
  deleteBusy,
  formTitle,
  formLabel,
  formPlaceholder,
  formSubmitText,
  formHint,
  deleteTitle,
  formatSize,
  isOperable,
  entryPath,
  entryAriaLabel,
  entryTitle,
  navigateTo,
  refreshDir,
  goParent,
  emitGit,
  activateEntry,
  onEditorDirty,
  onEditorSaved,
  onEditorPreview,
  onEditorBack,
  resolveDiscard,
  onDiscardVisibility,
  onDiscardClosed,
  openCreateDialog,
  openMoveDialog,
  closeFormDialog,
  onFormClosed,
  focusFormInput,
  onFormEnter,
  submitForm,
  startDelete,
  retryDelete,
  confirmDelete,
  closeDeleteDialog,
  onDeleteVisibility,
  onDeleteClosed
} = useFilesPane(props, emit)
</script>

<template>
  <div class="files-pane art-card" :class="{ 'is-narrow': isNarrow }">
    <aside class="list-pane" :class="{ 'pane-hidden': listPaneHidden }" aria-label="项目文件">
      <div class="dir-bar">
        <button
          type="button"
          class="icon-btn"
          :disabled="currentDir === ''"
          aria-label="返回父目录"
          title="返回父目录"
          @click="goParent"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 19V5" />
            <path d="m5 12 7-7 7 7" />
          </svg>
        </button>

        <nav class="crumbs" aria-label="当前目录">
          <button
            type="button"
            class="crumb"
            :class="{ 'is-current': currentDir === '' }"
            :aria-current="currentDir === '' ? 'location' : undefined"
            title="工作区根目录"
            @click="navigateTo('')"
          >工作区</button>
          <template v-for="crumb in crumbs" :key="crumb.path">
            <span class="crumb-sep" aria-hidden="true">/</span>
            <button
              type="button"
              class="crumb"
              :class="{ 'is-current': crumb.path === currentDir }"
              :aria-current="crumb.path === currentDir ? 'location' : undefined"
              :title="crumb.path"
              @click="navigateTo(crumb.path)"
            >{{ crumb.name }}</button>
          </template>
        </nav>

        <button
          type="button"
          class="icon-btn"
          :disabled="listLoading"
          aria-label="刷新目录"
          title="刷新目录"
          @click="refreshDir"
        >
          <svg :class="{ spin: listLoading }" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <path d="M21 3v6h-6" />
          </svg>
        </button>
      </div>

      <div class="toolbar" role="toolbar" aria-label="目录操作">
        <button type="button" class="tool-chip" :disabled="!canCreate" title="在当前目录新建文件" @click="openCreateDialog('file')">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
            <path d="M14 2v6h6" />
            <path d="M12 18v-6" />
            <path d="M9 15h6" />
          </svg>
          <span>新文件</span>
        </button>
        <button type="button" class="tool-chip" :disabled="!canCreate" title="在当前目录新建目录" @click="openCreateDialog('dir')">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
            <path d="M12 11v6" />
            <path d="M9 14h6" />
          </svg>
          <span>新目录</span>
        </button>
        <button type="button" class="tool-chip tool-chip-git" title="在当前目录查看 Git" @click="emitGit">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="6" cy="18" r="3" />
            <circle cx="18" cy="6" r="3" />
            <path d="M6 15V3" />
            <path d="M18 9a9 9 0 0 1-9 9" />
          </svg>
          <span>在此看 Git</span>
        </button>
      </div>

      <p v-if="notice" class="pane-message is-notice" role="status">
        <span class="message-text">{{ notice }}</span>
        <button type="button" class="message-close" aria-label="关闭提示" @click="notice = ''">×</button>
      </p>
      <p v-if="truncated && !listError" class="pane-message is-warning">目录内容较多，仅显示部分条目。</p>

      <div class="file-list" role="list" aria-label="目录内容">
        <div v-if="listLoading && entries.length === 0" class="state-box" role="status">
          <span class="spinner" aria-hidden="true"></span>
          <span>正在加载目录…</span>
        </div>

        <div v-else-if="listError" class="state-box is-error" role="alert">
          <p class="state-title">无法读取目录</p>
          <p class="state-error">{{ listError }}</p>
          <ElButton size="small" @click="refreshDir">重试</ElButton>
        </div>

        <div v-else-if="entries.length === 0" class="state-box is-empty">
          <ElEmpty :image-size="120" description="此目录为空" />
        </div>

        <template v-else>
          <div v-if="listLoading" class="list-status" role="status">
            <span class="spinner is-small" aria-hidden="true"></span>
            <span>正在刷新目录…</span>
          </div>
          <div
            v-for="item in entries"
            :key="item.name"
            class="entry-row"
            :class="{
              'is-open': item.kind === 'file' && entryPath(item) === openPath,
              'is-disabled': !isOperable(item)
            }"
            role="listitem"
            :title="entryTitle(item)"
          >
            <button
              type="button"
              class="entry-main"
              :disabled="!isOperable(item) || (item.kind === 'dir' && listLoading)"
              :aria-label="entryAriaLabel(item)"
              @click="activateEntry(item)"
            >
              <span class="entry-icon" :class="`is-${item.kind}`" aria-hidden="true">
                <svg v-if="item.kind === 'dir'" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
                </svg>
                <svg v-else-if="item.kind === 'link'" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M10 13a5 5 0 0 0 7.07 0l2-2a5 5 0 0 0-7.07-7.07l-1 1" />
                  <path d="M14 11a5 5 0 0 0-7.07 0l-2 2a5 5 0 0 0 7.07 7.07l1-1" />
                </svg>
                <svg v-else-if="item.kind === 'other'" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M8 12h8" />
                </svg>
                <svg v-else width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
                  <path d="M14 2v6h6" />
                </svg>
              </span>
              <span class="entry-name">{{ item.name }}</span>
              <span v-if="item.kind === 'link'" class="entry-tag">符号链接 · 不可操作</span>
              <span v-else-if="item.kind === 'other'" class="entry-tag">特殊文件 · 不可操作</span>
              <span v-else-if="item.kind === 'file'" class="entry-size">{{ formatSize(item.size) }}</span>
            </button>

            <div v-if="isOperable(item)" class="entry-actions">
              <button
                type="button"
                class="row-btn"
                :disabled="!canCreate"
                :aria-label="`重命名或移动 ${item.name}`"
                :title="`重命名或移动 ${item.name}`"
                @click="openMoveDialog(item)"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 20h9" />
                  <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                </svg>
              </button>
              <button
                type="button"
                class="row-btn is-danger"
                :disabled="!canCreate"
                :aria-label="`删除 ${item.name}`"
                :title="item.kind === 'dir' ? `删除空目录 ${item.name}` : `删除文件 ${item.name}`"
                @click="startDelete(item)"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M3 6h18" />
                  <path d="M8 6V4h8v2" />
                  <path d="M19 6l-1 14H6L5 6" />
                  <path d="M10 11v6" />
                  <path d="M14 11v6" />
                </svg>
              </button>
            </div>
          </div>
        </template>
      </div>
    </aside>

    <section class="editor-pane" :class="{ 'pane-hidden': editorPaneHidden }" aria-label="代码编辑器">
      <template v-if="hasOpenFile">
        <div class="editor-host">
          <CodeEditor
            :name="name"
            :path="openPath"
            :active="editorActive"
            class="editor-component"
            @dirty="onEditorDirty"
            @saved="onEditorSaved"
            @preview="onEditorPreview"
            @back="onEditorBack"
          />
        </div>
      </template>

      <div v-else class="state-box is-empty editor-empty">
        <ElEmpty :image-size="120" description="选择一个文件开始编辑" />
        <p class="empty-hint">新建文件后会自动在此打开。</p>
      </div>
    </section>

    <ElDialog
      v-model="formOpen"
      :title="formTitle"
      width="520px"
      align-center
      append-to-body
      class="files-dialog"
      :close-on-click-modal="false"
      :close-on-press-escape="!formBusy"
      :show-close="!formBusy"
      @opened="focusFormInput"
      @closed="onFormClosed"
    >
      <div class="dialog-body">
        <p v-if="formMode === 'move'" class="dialog-text">
          当前路径：<code class="dialog-code">{{ formTargetPath }}</code>
        </p>
        <label class="dialog-label" for="files-form-input">{{ formLabel }}</label>
        <ElInput
          id="files-form-input"
          ref="formInputRef"
          v-model="formValue"
          type="text"
          autocomplete="off"
          :placeholder="formPlaceholder"
          :disabled="formBusy"
          :aria-label="formLabel"
          @input="formError = ''"
          @keydown.enter="onFormEnter"
        />
        <p class="dialog-hint">{{ formHint }}</p>
        <p v-if="formError" class="dialog-error" role="alert">{{ formError }}</p>
      </div>
      <template #footer>
        <div class="dialog-footer">
          <ElButton :disabled="formBusy" @click="closeFormDialog">取消</ElButton>
          <ElButton type="primary" :loading="formBusy" :disabled="formBusy" @click="submitForm">
            {{ formSubmitText }}
          </ElButton>
        </div>
      </template>
    </ElDialog>

    <ElDialog
      v-model="discardOpen"
      title="放弃未保存的修改"
      width="520px"
      align-center
      append-to-body
      class="files-dialog"
      :close-on-click-modal="false"
      @update:model-value="onDiscardVisibility"
      @closed="onDiscardClosed"
    >
      <div class="dialog-body">
        <p class="dialog-text">{{ discardMessage }}</p>
        <p class="dialog-hint">继续后，当前文件未保存的修改将丢失；选择“取消”可保留当前文件与修改。</p>
      </div>
      <template #footer>
        <div class="dialog-footer">
          <ElButton @click="resolveDiscard(false)">取消</ElButton>
          <ElButton type="danger" @click="resolveDiscard(true)">{{ discardConfirmText }}</ElButton>
        </div>
      </template>
    </ElDialog>

    <ElDialog
      :model-value="deleteState.open"
      :title="deleteTitle"
      width="520px"
      align-center
      append-to-body
      class="files-dialog"
      :close-on-click-modal="false"
      :close-on-press-escape="!deleteBusy"
      :show-close="!deleteBusy"
      @update:model-value="onDeleteVisibility"
      @closed="onDeleteClosed"
    >
      <div class="dialog-body">
        <template v-if="deleteState.phase === 'loading'">
          <p class="dialog-text">{{ deleteState.kind === 'dir' ? '正在确认目录为空…' : '正在读取文件版本…' }}</p>
          <p class="dialog-hint">
            {{ deleteState.kind === 'dir' ? '只会删除空目录，不会递归删除任何内容。' : '读取版本用于确认删除的是当前文件。' }}
          </p>
        </template>
        <template v-else-if="deleteState.phase === 'error'">
          <p class="dialog-text">无法删除「{{ deleteState.path }}」。</p>
          <p class="dialog-error" role="alert">{{ deleteState.error }}</p>
        </template>
        <template v-else>
          <p v-if="deleteState.kind === 'dir'" class="dialog-text">
            确认删除空目录「{{ deleteState.path }}」吗？
          </p>
          <p v-else class="dialog-text">确认删除文件「{{ deleteState.path }}」吗？</p>
          <p class="dialog-hint">
            {{ deleteState.kind === 'dir'
              ? '仅删除这一个空目录，不会递归删除任何内容、子目录或其他文件。'
              : '仅删除这一个文件，不会删除其他文件或目录。' }}
          </p>
        </template>
      </div>
      <template #footer>
        <div class="dialog-footer">
          <template v-if="deleteState.phase === 'error'">
            <ElButton @click="closeDeleteDialog">关闭</ElButton>
            <ElButton type="primary" @click="retryDelete">重试</ElButton>
          </template>
          <template v-else>
            <ElButton :disabled="deleteBusy" @click="closeDeleteDialog">取消</ElButton>
            <ElButton
              type="danger"
              :loading="deleteState.phase === 'loading' || deleteState.phase === 'deleting'"
              :disabled="deleteBusy || deleteState.phase === 'loading'"
              @click="confirmDelete"
            >确认删除</ElButton>
          </template>
        </div>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.files-pane.art-card {
  display: flex;
  flex: 1 1 auto;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  box-sizing: border-box;
  background: var(--default-box-color);
  color: var(--art-gray-900);
  font-size: 14px;
  line-height: 1.5;
}

.list-pane {
  display: flex;
  flex: 0 0 264px;
  flex-direction: column;
  width: 264px;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border-right: 1px solid var(--art-card-border);
  background: var(--default-box-color);
}

.editor-pane {
  display: flex;
  flex: 1 1 0%;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--default-bg-color);
}

.pane-hidden {
  display: none;
}

.files-pane.is-narrow .list-pane,
.files-pane.is-narrow .editor-pane {
  flex: 1 1 0%;
  width: 100%;
  border-right: 0;
}

.dir-bar {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  height: 48px;
  padding: 0 8px;
  border-bottom: 1px solid var(--art-card-border);
}

.crumbs {
  display: flex;
  align-items: center;
  gap: 0;
  flex: 1 1 auto;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
  white-space: nowrap;
  scrollbar-width: none;
}

.crumbs::-webkit-scrollbar,
.toolbar::-webkit-scrollbar {
  display: none;
}

.crumb {
  flex: 0 0 auto;
  max-width: 128px;
  height: 28px;
  padding: 0 4px;
  overflow: hidden;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--art-gray-600);
  font-size: 12px;
  line-height: 28px;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.2s, color 0.2s;
}

.crumb:hover {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.crumb.is-current {
  color: var(--art-gray-900);
  font-weight: 500;
}

.crumb-sep {
  flex: 0 0 auto;
  color: var(--art-gray-400);
  font-size: 12px;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--art-gray-700);
  cursor: pointer;
  transition: background-color 0.2s, color 0.2s;
}

.icon-btn:hover:not(:disabled) {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.icon-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.icon-btn:focus-visible,
.crumb:focus-visible,
.tool-chip:focus-visible,
.entry-main:focus-visible,
.row-btn:focus-visible,
.message-close:focus-visible {
  outline: 2px solid var(--theme-color);
  outline-offset: 2px;
}

.spin {
  animation: files-spin 1s linear infinite;
}

@keyframes files-spin {
  to {
    transform: rotate(360deg);
  }
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  padding: 8px;
  overflow-x: auto;
  border-bottom: 1px solid var(--art-card-border);
  scrollbar-width: none;
}

.tool-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  flex: 0 0 auto;
  height: 32px;
  padding: 0 8px;
  border: 1px solid var(--default-border);
  border-radius: 6px;
  background: var(--default-box-color);
  color: var(--art-gray-800);
  font-size: 12px;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.2s, border-color 0.2s, color 0.2s;
}

.tool-chip:hover:not(:disabled) {
  border-color: var(--art-gray-400);
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.tool-chip:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.tool-chip-git {
  color: var(--theme-color);
}

.tool-chip-git:hover:not(:disabled) {
  border-color: var(--theme-color);
  background: var(--art-active-color);
  color: var(--theme-color);
}

.pane-message {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  flex-shrink: 0;
  margin: 0;
  padding: 8px 12px;
  border-bottom: 1px solid var(--art-card-border);
  background: var(--art-gray-100);
  color: var(--art-gray-700);
  font-size: 12px;
  line-height: 1.5;
}

.pane-message.is-warning {
  color: var(--art-gray-800);
}

.message-text {
  flex: 1 1 auto;
  min-width: 0;
  word-break: break-word;
}

.message-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--art-gray-600);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}

.message-close:hover {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.file-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px;
}

.list-status {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px 8px;
  color: var(--art-gray-600);
  font-size: 12px;
}

.spinner {
  display: inline-block;
  width: 20px;
  height: 20px;
  border: 2px solid var(--art-gray-300);
  border-top-color: var(--theme-color);
  border-radius: 50%;
  animation: files-spin 0.8s linear infinite;
}

.spinner.is-small {
  width: 12px;
  height: 12px;
}

.state-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 220px;
  padding: 16px;
  color: var(--art-gray-600);
  font-size: 12px;
  text-align: center;
}

.state-box.is-empty {
  min-height: 200px;
  padding: 8px;
}

.state-box.is-error {
  color: var(--art-gray-700);
}

.state-title {
  margin: 0;
  color: var(--art-gray-900);
  font-size: 14px;
  font-weight: 500;
}

.state-error {
  margin: 0;
  color: var(--art-gray-600);
  word-break: break-word;
}

.entry-row {
  display: flex;
  align-items: center;
  gap: 0;
  min-height: 32px;
  padding: 0;
  border-radius: 6px;
  transition: background-color 0.2s;
}

.entry-row:hover {
  background: var(--art-hover-color);
}

.entry-row.is-open {
  background: var(--art-el-active-color);
}

.entry-row.is-disabled:hover {
  background: transparent;
}

.entry-main {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 auto;
  min-width: 0;
  height: 32px;
  padding: 0 4px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.entry-main:disabled {
  cursor: not-allowed;
}

.entry-row.is-disabled .entry-main {
  color: var(--art-gray-500);
}

.entry-row.is-open .entry-main {
  color: var(--theme-color);
  font-weight: 500;
}

.entry-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 16px;
  height: 16px;
  color: var(--art-gray-600);
}

.entry-icon.is-dir,
.entry-icon.is-file {
  color: var(--theme-color);
}

.entry-icon.is-link,
.entry-icon.is-other {
  color: var(--art-gray-500);
}

.entry-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  font-size: 14px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.entry-size,
.entry-tag {
  flex: 0 0 auto;
  color: var(--art-gray-600);
  font-size: 12px;
  white-space: nowrap;
}

.entry-row.is-disabled .entry-tag {
  color: var(--art-gray-500);
}

.entry-actions {
  display: flex;
  align-items: center;
  gap: 0;
  flex: 0 0 auto;
  opacity: 0;
  transition: opacity 0.2s;
}

.entry-row:hover .entry-actions,
.entry-row:focus-within .entry-actions,
.entry-row.is-open .entry-actions {
  opacity: 1;
}

.files-pane.is-narrow .entry-actions {
  opacity: 1;
}

.row-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--art-gray-600);
  cursor: pointer;
  transition: background-color 0.2s, color 0.2s;
}

.row-btn:hover:not(:disabled) {
  background: var(--art-active-color);
  color: var(--art-gray-900);
}

.row-btn.is-danger:hover:not(:disabled) {
  color: var(--el-color-danger);
}

.row-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.files-pane.is-narrow .entry-main,
.files-pane.is-narrow .entry-row {
  min-height: 36px;
  height: 36px;
}

.files-pane.is-narrow .row-btn {
  width: 32px;
  height: 32px;
}

.editor-host {
  position: relative;
  display: flex;
  flex: 1 1 0%;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.editor-component {
  flex: 1 1 auto;
  width: 100%;
  height: 100%;
  min-height: 0;
}

.editor-empty {
  flex: 1 1 auto;
}

.empty-hint {
  margin: 0;
  color: var(--art-gray-600);
  font-size: 12px;
}

.dialog-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.dialog-label {
  color: var(--art-gray-800);
  font-size: 14px;
}

.dialog-text {
  margin: 0;
  color: var(--art-gray-900);
  font-size: 14px;
  line-height: 1.6;
  word-break: break-word;
}

.dialog-code {
  padding: 2px 4px;
  border-radius: 4px;
  background: var(--art-gray-200);
  color: var(--art-gray-800);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  word-break: break-all;
}

.dialog-hint {
  margin: 0;
  color: var(--art-gray-600);
  font-size: 12px;
  line-height: 1.6;
  word-break: break-word;
}

.dialog-error {
  margin: 0;
  color: var(--el-color-danger);
  font-size: 12px;
  line-height: 1.6;
  word-break: break-word;
}

.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.dialog-footer :deep(.el-button + .el-button) {
  margin-left: 0;
}

@media (hover: none) {
  .entry-actions {
    opacity: 1;
  }
}
</style>

<style>
.files-dialog {
  display: flex;
  flex-direction: column;
  max-width: calc(100vw - 32px);
  max-height: calc(100dvh - 24px);
}

.files-dialog .el-dialog__header {
  flex-shrink: 0;
}

.files-dialog .el-dialog__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.files-dialog .el-dialog__footer {
  flex-shrink: 0;
}
</style>
