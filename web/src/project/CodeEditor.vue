<script setup lang="ts">
import { useCodeEditor } from './useCodeEditor'

defineOptions({ name: 'CodeEditor' })

const props = defineProps<{
  name: string
  path: string
  active: boolean
}>()

const emit = defineEmits<{
  (e: 'dirty', value: boolean): void
  (e: 'saved'): void
  (e: 'preview'): void
  (e: 'back'): void
}>()

const {
  ZERO_WIDTH,
  FILE_LIMIT_LABEL,
  textareaRef,
  cancelButtonRef,
  phase,
  draft,
  loadError,
  conflict,
  actionError,
  saving,
  reloading,
  confirmOpen,
  composing,
  cursorLine,
  cursorColumn,
  selectionCount,
  liveMessage,
  copyState,
  copying,
  diskView,
  fileName,
  language,
  canPreview,
  draftIssue,
  byteLabel,
  eolName,
  dirty,
  showPreviewSavedHint,
  lineCount,
  draftProblemText,
  highlighted,
  gutterWidth,
  gutterText,
  gutterStyle,
  highlightStyle,
  canSave,
  reloadBusy,
  reloadBusyLabel,
  reloadDisabled,
  statusTone,
  statusText,
  copyLabel,
  closeDiskView,
  handleScroll,
  handleCursorEvent,
  retryLoad,
  save,
  viewDisk,
  requestReload,
  confirmReload,
  cancelConfirm,
  copyDraft,
  handleInput,
  handleTextareaKeydown,
  handleCompositionStart,
  handleCompositionEnd
} = useCodeEditor(props, emit)
</script>

<template>
  <section class="code-editor art-card" :aria-label="`编辑文件 ${path || fileName}`">
    <header class="editor-head">
      <div class="head-main">
        <button type="button" class="tool-btn back-btn" aria-label="返回" @click="emit('back')">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m15 18-6-6 6-6" />
          </svg>
          <span>返回</span>
        </button>
        <div class="file-info">
          <div class="file-title-row">
            <span class="file-name" :title="path || '未选择文件'">{{ fileName }}</span>
            <span
              v-if="dirty || conflict"
              class="dirty-flag"
              :class="{ 'is-conflict': conflict, 'is-saving': saving && !conflict }"
            >
              <span class="dirty-dot" aria-hidden="true"></span>
              {{ conflict ? '保存冲突' : saving ? '保存中' : '未保存' }}
            </span>
          </div>
          <span class="file-path" :title="path">{{ path || '未选择文件' }}</span>
        </div>
      </div>

      <div class="head-actions">
        <button
          v-if="canPreview"
          type="button"
          class="tool-btn"
          aria-label="预览"
          :title="showPreviewSavedHint ? '预览为已保存版本' : '预览'"
          @click="emit('preview')"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
          <span>预览</span>
        </button>
        <button
          type="button"
          class="tool-btn"
          :disabled="reloadDisabled"
          :aria-busy="reloadBusy"
          :aria-label="reloadBusy ? reloadBusyLabel : '重新加载'"
          @click="requestReload"
        >
          <svg :class="{ spin: reloadBusy }" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <path d="M21 3v6h-6" />
          </svg>
          <span>{{ reloadBusy ? reloadBusyLabel : '重新加载' }}</span>
        </button>
        <button
          type="button"
          class="tool-btn primary"
          :disabled="!canSave"
          :aria-busy="saving"
          :aria-label="saving ? '正在保存' : '保存'"
          @click="save"
        >
          <svg v-if="saving" class="spin" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-6.22-8.56" />
          </svg>
          <svg v-else width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z" />
            <path d="M17 21v-8H7v8M7 3v5h8" />
          </svg>
          <span>{{ saving ? '保存中' : '保存' }}</span>
        </button>
      </div>
    </header>

    <div v-if="showPreviewSavedHint" class="preview-hint" role="status">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
        <circle cx="12" cy="12" r="3" />
      </svg>
      <p>当前有未保存修改，预览为已保存版本。</p>
    </div>

    <div v-if="conflict" class="banner conflict-banner" role="alert">
      <div class="banner-copy">
        <svg class="banner-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
          <path d="M12 9v4m0 4h.01" />
        </svg>
        <p><strong>保存冲突</strong>：磁盘文件已变更，本地草稿已保留，未写入磁盘。</p>
      </div>
      <div class="banner-actions">
        <button
          type="button"
          class="mini-btn"
          :disabled="reloading || diskView.loading"
          :aria-busy="diskView.loading"
          @click="viewDisk"
        >
          <svg v-if="diskView.loading" class="spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-6.22-8.56" />
          </svg>
          <span>{{ diskView.loading ? '读取中…' : '查看磁盘内容' }}</span>
        </button>
        <button
          type="button"
          class="mini-btn"
          :class="{ 'is-ok': copyState === 'ok', 'is-fail': copyState === 'fail' }"
          :disabled="reloading || copying"
          :aria-busy="copying"
          @click="copyDraft"
        >
          {{ copyLabel }}
        </button>
        <button
          type="button"
          class="mini-btn danger"
          :disabled="reloading"
          :aria-busy="reloading"
          @click="confirmReload"
        >
          <svg v-if="reloading" class="spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-6.22-8.56" />
          </svg>
          <span>{{ reloading ? '重载中…' : '确认重载' }}</span>
        </button>
      </div>
    </div>

    <div v-if="draftProblemText && !conflict" class="banner warn-banner" role="alert">
      <svg class="banner-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
        <path d="M12 9v4m0 4h.01" />
      </svg>
      <p>{{ draftProblemText }} 请精简或修正内容后再保存。</p>
    </div>

    <div v-if="actionError" class="banner error-banner" role="alert">
      <svg class="banner-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 8v4m0 4h.01" />
      </svg>
      <p>{{ actionError }}</p>
    </div>

    <div class="editor-stage">
      <div v-if="phase === 'loading'" class="state-panel" role="status" aria-live="polite">
        <svg class="spin state-icon is-busy" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 12a9 9 0 1 1-6.22-8.56" />
        </svg>
        <p class="state-title">正在读取文件…</p>
        <p class="state-hint">{{ path || '未选择文件' }}</p>
      </div>

      <div v-else-if="phase === 'error'" class="state-panel" role="alert">
        <svg class="state-icon is-error" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 8v4m0 4h.01" />
        </svg>
        <p class="state-title">无法打开文件</p>
        <p class="state-hint error-text">{{ loadError || '读取文件失败' }}</p>
        <button type="button" class="tool-btn" @click="retryLoad">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <path d="M21 3v6h-6" />
          </svg>
          <span>重试</span>
        </button>
      </div>

      <div v-else class="editor-main" :class="{ 'is-composing': composing }">
        <div class="editor-gutter" aria-hidden="true" :style="{ width: gutterWidth }">
          <pre class="gutter-pre" :style="gutterStyle">{{ gutterText }}</pre>
        </div>

        <div class="editor-code">
          <div class="highlight-layer" aria-hidden="true">
            <pre class="editor-pre" :style="highlightStyle"><code v-if="highlighted"><template v-for="(token, index) in highlighted" :key="index"><span v-if="token.cls" :class="token.cls">{{ token.text }}</span><template v-else>{{ token.text }}</template></template><span class="pre-sentinel">{{ ZERO_WIDTH }}</span></code><code v-else>{{ draft }}<span class="pre-sentinel">{{ ZERO_WIDTH }}</span></code></pre>
          </div>
          <textarea
            ref="textareaRef"
            class="editor-input"
            :class="{ 'is-composing': composing }"
            :value="draft"
            :readonly="reloading"
            :aria-label="`编辑文件 ${path || fileName}`"
            :aria-busy="reloading"
            wrap="off"
            spellcheck="false"
            autocomplete="off"
            autocapitalize="off"
            autocorrect="off"
            @input="handleInput"
            @scroll="handleScroll"
            @keydown="handleTextareaKeydown"
            @keyup="handleCursorEvent"
            @click="handleCursorEvent"
            @select="handleCursorEvent"
            @mouseup="handleCursorEvent"
            @focus="handleCursorEvent"
            @compositionstart="handleCompositionStart"
            @compositionend="handleCompositionEnd"
          ></textarea>
          <div v-if="reloading" class="reload-cover" role="status" aria-live="polite">
            <span class="reload-chip">
              <svg class="spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 12a9 9 0 1 1-6.22-8.56" />
              </svg>
              正在重载磁盘版本…
            </span>
          </div>
        </div>

        <div v-if="diskView.open" class="disk-view" role="region" aria-label="磁盘文件内容">
          <div class="disk-head">
            <div class="disk-title-wrap">
              <span class="disk-title">磁盘内容</span>
              <span v-if="diskView.version" class="disk-version" :title="`版本 ${diskView.version}`">版本 {{ diskView.version }}</span>
            </div>
            <button type="button" class="mini-btn" @click="closeDiskView">返回草稿</button>
          </div>
          <div class="disk-body">
            <div v-if="diskView.loading" class="disk-state" role="status" aria-live="polite">
              <svg class="spin" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 12a9 9 0 1 1-6.22-8.56" />
              </svg>
              <span>正在读取磁盘内容…</span>
            </div>
            <div v-else-if="diskView.error" class="disk-state is-error" role="alert">{{ diskView.error }}</div>
            <pre v-else class="disk-pre" tabindex="0">{{ diskView.text }}<span class="pre-sentinel">{{ ZERO_WIDTH }}</span></pre>
          </div>
        </div>
      </div>
    </div>

    <footer class="editor-status">
      <span class="status-item status-main" :class="statusTone">
        <span class="status-dot" aria-hidden="true"></span>
        <span class="status-label">{{ statusText }}</span>
      </span>
      <span class="status-item cursor-status" :title="`第 ${cursorLine} 行，第 ${cursorColumn} 列，共 ${lineCount} 行`">行 {{ cursorLine }}，列 {{ cursorColumn }}</span>
      <span v-if="selectionCount > 0" class="status-item selection-status">已选 {{ selectionCount }}</span>
      <span class="status-item lang-status">{{ language.label }}</span>
      <span class="status-item eol-status" :title="`保存时保持 ${eolName} 换行风格`">{{ eolName }}</span>
      <span class="status-item size-status" :class="{ 'is-danger': draftIssue === 'too_large' || draftIssue === 'nul' }" :title="`UTF-8 草稿大小：${byteLabel}，上限 ${FILE_LIMIT_LABEL}`">{{ byteLabel }}</span>
    </footer>

    <div v-if="confirmOpen" class="confirm-layer" @click.self="cancelConfirm">
      <div class="confirm-dialog art-card-sm" role="alertdialog" aria-modal="true" aria-label="确认重新加载">
        <h2 class="confirm-title">重新加载磁盘版本？</h2>
        <p class="confirm-text">本地未保存的草稿将被磁盘内容替换，此操作无法撤销。</p>
        <div class="confirm-actions">
          <button ref="cancelButtonRef" type="button" class="tool-btn" @click="cancelConfirm">取消</button>
          <button type="button" class="tool-btn primary" @click="confirmReload">确认重载</button>
        </div>
      </div>
    </div>

    <span class="sr-only" role="status" aria-live="polite">{{ liveMessage }}</span>
  </section>
</template>

<style scoped>
.code-editor {
  --code-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', 'PingFang SC', 'Microsoft YaHei', monospace;
  position: relative;
  box-sizing: border-box;
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 240px;
  overflow: hidden;
  background: var(--default-box-color);
  color: var(--art-gray-900);
  text-align: left;
}

.editor-head {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--art-card-border);
  background: var(--default-box-color);
}

.head-main {
  display: flex;
  flex: 1 1 180px;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.file-info {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
}

.file-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.file-name {
  min-width: 0;
  overflow: hidden;
  color: var(--art-gray-900);
  font-size: 14px;
  font-weight: 500;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-path {
  overflow: hidden;
  color: var(--art-gray-600);
  font-size: 12px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dirty-flag {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
  color: color-mix(in srgb, var(--art-warning) 65%, var(--art-gray-900));
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
}

.dirty-flag.is-saving {
  color: var(--theme-color);
}

.dirty-flag.is-conflict {
  color: color-mix(in srgb, var(--art-danger) 72%, var(--art-gray-900));
}

.dirty-dot {
  width: 6px;
  height: 6px;
  flex: 0 0 auto;
  border-radius: 50%;
  background: currentColor;
}

.head-actions {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-left: auto;
}

.tool-btn,
.mini-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  border: 1px solid var(--default-border);
  background: var(--default-box-color);
  color: var(--art-gray-800);
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.2s, border-color 0.2s, color 0.2s;
}

.tool-btn {
  height: 36px;
  padding: 0 12px;
  border-radius: calc(var(--custom-radius) / 3 + 2px);
  font-size: 14px;
  line-height: 1;
}

.mini-btn {
  height: 32px;
  padding: 0 12px;
  border-radius: calc(var(--custom-radius) / 2);
  font-size: 12px;
  line-height: 1;
}

.tool-btn:hover:not(:disabled),
.mini-btn:hover:not(:disabled) {
  border-color: var(--art-gray-400);
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.tool-btn.primary {
  border-color: var(--theme-color);
  background: var(--theme-color);
  color: var(--el-color-white);
}

.tool-btn.primary:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--theme-color) 86%, var(--art-gray-900));
  background: color-mix(in srgb, var(--theme-color) 86%, var(--art-gray-900));
  color: var(--el-color-white);
}

.mini-btn.danger {
  border-color: color-mix(in srgb, var(--art-danger) 45%, var(--default-border));
  color: color-mix(in srgb, var(--art-danger) 72%, var(--art-gray-900));
}

.mini-btn.danger:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--art-danger) 60%, var(--default-border));
  background: color-mix(in srgb, var(--art-danger) 10%, var(--default-box-color));
  color: color-mix(in srgb, var(--art-danger) 78%, var(--art-gray-900));
}

.mini-btn.is-ok {
  color: color-mix(in srgb, var(--art-success) 58%, var(--art-gray-900));
}

.mini-btn.is-fail {
  color: color-mix(in srgb, var(--art-danger) 72%, var(--art-gray-900));
}

.tool-btn:disabled,
.mini-btn:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.tool-btn:focus-visible,
.mini-btn:focus-visible,
.disk-pre:focus-visible {
  outline: 2px solid var(--theme-color);
  outline-offset: 2px;
}

.back-btn {
  flex: 0 0 auto;
}

.spin {
  flex: 0 0 auto;
  animation: editor-spin 0.9s linear infinite;
}

.preview-hint {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
  padding: 4px 12px;
  border-bottom: 1px solid var(--art-card-border);
  background: var(--art-gray-100);
  color: var(--art-gray-700);
  font-size: 12px;
  line-height: 1.5;
}

.preview-hint svg {
  flex: 0 0 auto;
  color: var(--art-gray-600);
}

.preview-hint p {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
}

.banner {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--art-card-border);
  color: var(--art-gray-900);
  font-size: 12px;
  line-height: 1.5;
}

.banner p {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
}

.banner strong {
  font-weight: 600;
}

.banner-icon {
  flex: 0 0 auto;
  margin-top: 2px;
}

.banner-copy {
  display: flex;
  flex: 1 1 200px;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
}

.banner-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-left: auto;
}

.conflict-banner {
  border-bottom-color: color-mix(in srgb, var(--art-warning) 38%, var(--art-card-border));
  background: color-mix(in srgb, var(--art-warning) 14%, var(--default-box-color));
}

.conflict-banner .banner-icon {
  color: color-mix(in srgb, var(--art-warning) 65%, var(--art-gray-900));
}

.warn-banner,
.error-banner {
  align-items: flex-start;
  border-bottom-color: color-mix(in srgb, var(--art-danger) 32%, var(--art-card-border));
  background: color-mix(in srgb, var(--art-danger) 10%, var(--default-box-color));
}

.warn-banner .banner-icon,
.error-banner .banner-icon {
  color: color-mix(in srgb, var(--art-danger) 72%, var(--art-gray-900));
}

.editor-stage {
  position: relative;
  display: flex;
  flex: 1 1 0%;
  min-width: 0;
  min-height: 96px;
  overflow: hidden;
  background: var(--art-gray-100);
}

.state-panel {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-width: 0;
  min-height: 0;
  padding: 20px;
  overflow: auto;
  background: var(--art-gray-100);
  text-align: center;
}

.state-icon {
  flex: 0 0 auto;
}

.state-icon.is-busy {
  color: var(--theme-color);
}

.state-icon.is-error {
  color: color-mix(in srgb, var(--art-danger) 72%, var(--art-gray-900));
}

.state-title {
  margin: 0;
  color: var(--art-gray-900);
  font-size: 14px;
  font-weight: 500;
  line-height: 1.5;
}

.state-hint {
  max-width: 100%;
  margin: 0;
  color: var(--art-gray-600);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.error-text {
  color: color-mix(in srgb, var(--art-danger) 72%, var(--art-gray-900));
}

.editor-main {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--art-gray-100);
}

.editor-gutter {
  position: relative;
  flex: 0 0 auto;
  box-sizing: border-box;
  min-height: 0;
  overflow: hidden;
  border-right: 1px solid var(--art-card-border);
  background: var(--art-gray-200);
  user-select: none;
  -webkit-user-select: none;
}

.gutter-pre {
  position: absolute;
  top: 0;
  left: 0;
  box-sizing: border-box;
  width: 100%;
  margin: 0;
  padding: 12px 12px 12px 0;
  color: var(--art-gray-700);
  font-family: var(--code-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 22px;
  text-align: right;
  white-space: pre;
  pointer-events: none;
  will-change: transform;
}

.editor-code {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--art-gray-100);
}

.editor-code:focus-within {
  box-shadow: inset 0 0 0 2px var(--theme-color);
}

.highlight-layer {
  position: absolute;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  pointer-events: none;
}

.editor-pre {
  position: absolute;
  top: 0;
  left: 0;
  box-sizing: border-box;
  width: max-content;
  min-width: 100%;
  margin: 0;
  padding: 12px 16px;
  background: transparent;
  color: var(--art-gray-900);
  font-family: var(--code-mono);
  font-size: 14px;
  font-variant-ligatures: none;
  font-weight: 400;
  letter-spacing: 0;
  line-height: 22px;
  tab-size: 2;
  -moz-tab-size: 2;
  white-space: pre;
  overflow-wrap: normal;
  word-break: normal;
  will-change: transform;
}

.editor-pre code {
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  letter-spacing: inherit;
  line-height: inherit;
  white-space: inherit;
}

.editor-input {
  position: absolute;
  inset: 0;
  z-index: 1;
  box-sizing: border-box;
  display: block;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 12px 16px;
  overflow: auto;
  overscroll-behavior: contain;
  border: 0;
  border-radius: 0;
  outline: none;
  resize: none;
  background: transparent;
  color: transparent;
  caret-color: var(--theme-color);
  -webkit-text-fill-color: transparent;
  font-family: var(--code-mono);
  font-size: 14px;
  font-variant-ligatures: none;
  font-weight: 400;
  letter-spacing: 0;
  line-height: 22px;
  tab-size: 2;
  -moz-tab-size: 2;
  white-space: pre;
  overflow-wrap: normal;
  word-break: normal;
  -webkit-appearance: none;
  appearance: none;
  -webkit-overflow-scrolling: touch;
}

.editor-input::selection {
  background: color-mix(in srgb, var(--theme-color) 28%, transparent);
  color: transparent;
  -webkit-text-fill-color: transparent;
}

.editor-input.is-composing {
  background: var(--art-gray-100);
  color: var(--art-gray-900);
  -webkit-text-fill-color: var(--art-gray-900);
}

.editor-main.is-composing .highlight-layer {
  visibility: hidden;
}

.editor-input::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}

.editor-input::-webkit-scrollbar-track {
  background: var(--art-gray-200);
}

.editor-input::-webkit-scrollbar-thumb {
  border-radius: 4px;
  background: var(--art-gray-400);
}

.pre-sentinel {
  user-select: none;
  -webkit-user-select: none;
}

.reload-cover {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
  background: color-mix(in srgb, var(--art-gray-100) 72%, transparent);
}

.reload-chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: 100%;
  padding: 8px 12px;
  border: 1px solid var(--art-card-border);
  border-radius: calc(var(--custom-radius) / 2);
  background: var(--default-box-color);
  box-shadow: 0 2px 8px color-mix(in srgb, var(--art-gray-900) 12%, transparent);
  color: var(--art-gray-800);
  font-size: 12px;
  line-height: 1.4;
}

.disk-view {
  position: absolute;
  inset: 0;
  z-index: 3;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--default-box-color);
}

.disk-head {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--art-card-border);
  background: var(--art-gray-200);
}

.disk-title-wrap {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.disk-title {
  flex: 0 0 auto;
  color: var(--art-gray-900);
  font-size: 14px;
  font-weight: 500;
  line-height: 1.4;
}

.disk-version {
  min-width: 0;
  overflow: hidden;
  color: var(--art-gray-600);
  font-family: var(--code-mono);
  font-size: 12px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.disk-body {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--art-gray-100);
}

.disk-pre {
  box-sizing: border-box;
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
  padding: 12px 16px;
  overflow: auto;
  overscroll-behavior: contain;
  background: var(--art-gray-100);
  color: var(--art-gray-900);
  font-family: var(--code-mono);
  font-size: 12px;
  line-height: 1.65;
  tab-size: 2;
  -moz-tab-size: 2;
  white-space: pre;
  -webkit-overflow-scrolling: touch;
}

.disk-pre:focus-visible {
  outline-offset: -2px;
}

.disk-pre::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}

.disk-pre::-webkit-scrollbar-track {
  background: var(--art-gray-200);
}

.disk-pre::-webkit-scrollbar-thumb {
  border-radius: 4px;
  background: var(--art-gray-400);
}

.disk-state {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-width: 0;
  padding: 20px;
  color: var(--art-gray-600);
  font-size: 14px;
  line-height: 1.5;
  text-align: center;
}

.disk-state.is-error {
  color: color-mix(in srgb, var(--art-danger) 72%, var(--art-gray-900));
}

.editor-status {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 12px;
  box-sizing: border-box;
  height: 28px;
  min-width: 0;
  padding: 0 12px;
  overflow: hidden;
  border-top: 1px solid var(--art-card-border);
  background: var(--art-gray-200);
  color: var(--art-gray-600);
  font-size: 12px;
  line-height: 1;
  white-space: nowrap;
}

.status-item {
  flex: 0 0 auto;
}

.status-main {
  display: inline-flex;
  flex: 0 1 auto;
  align-items: center;
  gap: 4px;
  min-width: 0;
  font-weight: 500;
}

.status-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.status-dot {
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.status-main.is-saved {
  color: color-mix(in srgb, var(--art-success) 58%, var(--art-gray-900));
}

.status-main.is-dirty {
  color: color-mix(in srgb, var(--art-warning) 65%, var(--art-gray-900));
}

.status-main.is-error {
  color: color-mix(in srgb, var(--art-danger) 72%, var(--art-gray-900));
}

.status-main.is-busy {
  color: var(--theme-color);
}

.status-main.is-busy .status-dot {
  animation: editor-pulse 1.2s ease-in-out infinite;
}

.cursor-status {
  margin-left: auto;
  color: var(--art-gray-700);
  font-variant-numeric: tabular-nums;
}

.selection-status,
.eol-status,
.size-status {
  font-variant-numeric: tabular-nums;
}

.size-status.is-danger {
  color: color-mix(in srgb, var(--art-danger) 72%, var(--art-gray-900));
  font-weight: 500;
}

.confirm-layer {
  position: absolute;
  inset: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: color-mix(in srgb, var(--art-gray-900) 26%, transparent);
}

.confirm-dialog {
  box-sizing: border-box;
  width: min(320px, 100%);
  padding: 20px;
  background: var(--default-box-color);
  box-shadow: 0 8px 24px color-mix(in srgb, var(--art-gray-900) 20%, transparent);
}

.confirm-title {
  margin: 0;
  color: var(--art-gray-900);
  font-size: 16px;
  font-weight: 500;
  line-height: 1.4;
}

.confirm-text {
  margin: 8px 0 0;
  color: var(--art-gray-700);
  font-size: 14px;
  line-height: 1.6;
}

.confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}

/* Syntax highlighting: colours only, never font metrics, so the overlay stays
   glyph-for-glyph aligned with the transparent textarea. */
.editor-pre .hljs-comment,
.editor-pre .hljs-quote {
  color: var(--art-gray-600);
}

.editor-pre .hljs-keyword,
.editor-pre .hljs-literal,
.editor-pre .hljs-name,
.editor-pre .hljs-tag,
.editor-pre .hljs-selector-tag,
.editor-pre .hljs-doctag {
  color: var(--theme-color);
}

.editor-pre .hljs-string,
.editor-pre .hljs-regexp,
.editor-pre .hljs-addition,
.editor-pre .hljs-attribute,
.editor-pre .hljs-template-tag {
  color: color-mix(in srgb, var(--art-success) 58%, var(--art-gray-900));
}

.editor-pre .hljs-number,
.editor-pre .hljs-symbol,
.editor-pre .hljs-bullet,
.editor-pre .hljs-variable,
.editor-pre .hljs-template-variable,
.editor-pre .hljs-link,
.editor-pre .hljs-selector-class,
.editor-pre .hljs-selector-id,
.editor-pre .hljs-attr,
.editor-pre .hljs-property,
.editor-pre .hljs-meta {
  color: color-mix(in srgb, var(--art-warning) 62%, var(--art-gray-900));
}

.editor-pre .hljs-title,
.editor-pre .hljs-section,
.editor-pre .hljs-built_in,
.editor-pre .hljs-type,
.editor-pre .hljs-params {
  color: color-mix(in srgb, var(--art-secondary) 70%, var(--art-gray-900));
}

.editor-pre .hljs-deletion {
  color: color-mix(in srgb, var(--art-danger) 70%, var(--art-gray-900));
}

@keyframes editor-spin {
  to {
    transform: rotate(360deg);
  }
}

@keyframes editor-pulse {
  0%,
  100% {
    opacity: 1;
  }

  50% {
    opacity: 0.35;
  }
}

@media (max-width: 640px) {
  .editor-head {
    padding: 8px;
  }

  .tool-btn {
    padding: 0 8px;
    font-size: 14px;
  }

  .mini-btn {
    padding: 0 8px;
  }

  .banner {
    padding: 8px;
  }

  .preview-hint {
    padding: 4px 8px;
  }

  .gutter-pre {
    padding: 12px 8px 12px 0;
  }

  .editor-pre,
  .editor-input {
    padding: 12px;
  }

  .disk-head {
    padding: 8px;
  }

  .disk-pre {
    padding: 12px;
  }

  .editor-status {
    gap: 8px;
    padding: 0 8px;
  }

  .eol-status,
  .lang-status {
    display: none;
  }
}

@media (max-width: 420px) {
  .selection-status {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .spin,
  .status-main.is-busy .status-dot {
    animation: none;
  }
}
</style>
