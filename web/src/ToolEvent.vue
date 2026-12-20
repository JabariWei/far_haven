<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  MAX_WRITE_CHARS,
  MAX_WRITE_LINES,
  STATUS_LABEL,
  buildEditDiff,
  escapeCommandText,
  escapeUnsafeText,
  parseToolInput,
  resolveToolKind,
  singleLine,
  validateToolArgs,
  type EditDiff,
  type ParsedInput,
  type ToolKind,
  type ToolStatus
} from './tool-event'
import { extractToolFilePath } from './chat/activity-groups'

interface ToolData {
  id: string
  name: string
  status: ToolStatus
  input: string
  output: string
}

const props = withDefaults(
  defineProps<{ tool: ToolData; disabled: boolean; compact?: boolean; hideDecisionFooter?: boolean }>(),
  { compact: false, hideDecisionFooter: false }
)
const emit = defineEmits<{
  decision: [payload: { id: string; allow: boolean }]
  'open-file': [path: string]
}>()

const toolKind = computed<ToolKind>(() => resolveToolKind(props.tool.name))

const toolLabel = computed(() => {
  if (toolKind.value !== 'Other') return toolKind.value
  return escapeUnsafeText(props.tool.name.trim()).slice(0, 32) || 'Tool'
})

const statusLabel = computed(() => {
  return Object.hasOwn(STATUS_LABEL, props.tool.status)
    ? STATUS_LABEL[props.tool.status]
    : escapeUnsafeText(String(props.tool.status).slice(0, 24))
})

const isTerminal = computed(
  () => props.tool.status === 'success' || props.tool.status === 'failed' || props.tool.status === 'denied'
)

const parsed = computed<ParsedInput>(() => parseToolInput(props.tool.input))

function field(key: string): string | null {
  const current = parsed.value
  if (!current.ok || !Object.hasOwn(current.data, key)) return null
  const value = current.data[key]
  return typeof value === 'string' ? value : null
}

function pick(...keys: string[]): string | null {
  for (const key of keys) {
    const value = field(key)
    if (value !== null && value.trim() !== '') return value
  }
  return null
}

const incompleteReason = computed(() => validateToolArgs(toolKind.value, parsed.value))

const incomplete = computed(() => incompleteReason.value !== '')

const summary = computed(() => {
  if (!parsed.value.ok) return '参数无法解析'
  const kind = toolKind.value
  let text = ''
  if (kind === 'Bash') {
    text = pick('command') ?? ''
  } else if (kind === 'Read' || kind === 'Write' || kind === 'Edit') {
    text = pick('file_path', 'path', 'file') ?? ''
  } else if (kind === 'Glob' || kind === 'Grep') {
    const pattern = pick('pattern') ?? ''
    const path = pick('path') ?? ''
    text = pattern + (path ? ` · ${path}` : '')
  } else {
    text = pick('command', 'file_path', 'path', 'pattern') ?? ''
  }
  if (!text) return kind === 'Bash' ? '未提供命令' : '查看原始参数'
  return singleLine(escapeCommandText(text))
})

const summaryTitle = computed(() => (summary.value.length > 240 ? `${summary.value.slice(0, 240)}…` : summary.value))
const rawInputText = computed(() => escapeUnsafeText(props.tool.input))
const outputDisplay = computed(() => escapeUnsafeText(props.tool.output))

const collapsed = ref(isTerminal.value)
const locked = ref(false)
const decision = ref<'allow' | 'deny' | null>(null)

const canDeny = computed(() => props.tool.status === 'pending' && !props.disabled && !locked.value)
const canAllow = computed(() => canDeny.value && !incomplete.value)
const bodyVisible = computed(() => props.tool.status === 'pending' || !collapsed.value)
const canToggle = computed(() => props.tool.status !== 'pending')

watch(
  [() => props.tool.id, () => props.tool.status],
  ([id, status], [oldId, oldStatus]) => {
    if (id !== oldId || (status === 'pending' && oldStatus !== 'pending')) {
      locked.value = false
      decision.value = null
    }
    if (id !== oldId || status !== oldStatus) {
      collapsed.value = status === 'success' || status === 'failed' || status === 'denied'
    }
  }
)

const pendingNote = computed(() => {
  if (locked.value && decision.value) {
    return decision.value === 'allow' ? '已允许这一次，等待执行…' : '已拒绝，等待结果…'
  }
  if (props.disabled) {
    return incomplete.value ? '参数不完整，仅可拒绝；审批已失效或已提交。' : '审批已失效或已提交。'
  }
  if (incomplete.value) return `${incompleteReason.value}，仅可拒绝。`
  return '未操作将在 120 秒后自动拒绝，仅本次有效。'
})

const liveMessage = computed(() => {
  if (props.tool.status === 'pending') {
    if (locked.value && decision.value) {
      return decision.value === 'allow' ? '已允许这一次，等待执行' : '已拒绝，等待结果'
    }
    if (props.disabled) return incomplete.value ? '参数不完整，仅可拒绝；审批已失效或已提交' : '审批已失效或已提交'
    if (incomplete.value) return `${incompleteReason.value}，仅可拒绝`
    return ''
  }
  return statusLabel.value
})

function decide(allow: boolean) {
  if (allow ? !canAllow.value : !canDeny.value) return
  locked.value = true
  decision.value = allow ? 'allow' : 'deny'
  emit('decision', { id: props.tool.id, allow })
}

const bashCommand = computed(() => (toolKind.value === 'Bash' ? pick('command') : null))
const hasBashCommand = computed(() => bashCommand.value !== null)
const bashCommandText = computed(() => (bashCommand.value === null ? '' : escapeCommandText(bashCommand.value)))

const editDiff = computed<EditDiff | null>(() => {
  if (toolKind.value !== 'Edit') return null
  const oldText = field('old_string') ?? field('old_str') ?? field('oldText')
  const newText = field('new_string') ?? field('new_str') ?? field('newText')
  if (oldText === null && newText === null) return null
  return buildEditDiff(oldText ?? '', newText ?? '')
})

interface WritePreview {
  path: string
  text: string
  truncated: boolean
}

const writePreview = computed<WritePreview | null>(() => {
  if (toolKind.value !== 'Write') return null
  const content = field('content') ?? field('contents') ?? field('text')
  if (content === null) return null
  const path = pick('file_path', 'path', 'file')
  const lines = content.split('\n')
  let shown = lines.slice(0, MAX_WRITE_LINES).join('\n')
  let truncated = lines.length > MAX_WRITE_LINES
  if (shown.length > MAX_WRITE_CHARS) {
    shown = shown.slice(0, MAX_WRITE_CHARS)
    truncated = true
  }
  return {
    path: path ? singleLine(escapeUnsafeText(path)) : '',
    text: escapeUnsafeText(shown),
    truncated
  }
})

const showOutput = computed(() => isTerminal.value || (props.tool.status === 'running' && props.tool.output !== ''))
const openablePath = computed(() =>
  extractToolFilePath({
    id: props.tool.id,
    name: props.tool.name,
    status: props.tool.status,
    input: props.tool.input,
    output: props.tool.output
  })
)
const hasRichPreview = computed(
  () =>
    !incomplete.value &&
    ((toolKind.value === 'Bash' && hasBashCommand.value) ||
      (toolKind.value === 'Edit' && Boolean(editDiff.value && editDiff.value.rows.length)) ||
      (toolKind.value === 'Write' && Boolean(writePreview.value)))
)
const rawOpen = ref(!hasRichPreview.value)
watch([() => props.tool.id, hasRichPreview, incomplete], () => {
  if (!hasRichPreview.value || incomplete.value) rawOpen.value = true
})
</script>

<template>
  <article
    class="tool-card"
    :class="[`status-${tool.status}`, { 'is-collapsed': !bodyVisible, 'is-compact': compact }]"
    :aria-label="`${toolLabel} 工具调用`"
  >
    <header class="tool-head">
      <div class="tool-ident">
        <span class="tool-name" :title="toolLabel">{{ toolLabel }}</span>
        <button
          v-if="openablePath"
          type="button"
          class="tool-summary is-link"
          :title="`在编辑器中打开 ${openablePath}`"
          @click="emit('open-file', openablePath)"
        >
          {{ summary }}
        </button>
        <span v-else class="tool-summary" :title="summaryTitle">{{ summary }}</span>
      </div>
      <div class="tool-head-right">
        <span class="status-chip" :class="`is-${tool.status}`">
          <span class="status-dot" aria-hidden="true"></span>{{ statusLabel }}
        </span>
        <button
          v-if="canToggle"
          type="button"
          class="toggle-btn"
          :aria-expanded="bodyVisible"
          :aria-label="bodyVisible ? `收起 ${toolLabel} 详情` : `展开 ${toolLabel} 详情`"
          @click="collapsed = !collapsed"
        >
          <span>{{ bodyVisible ? '收起' : '展开' }}</span>
          <svg class="chevron" :class="{ 'is-open': bodyVisible }" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
      </div>
    </header>

    <div
      v-if="bodyVisible"
      class="tool-body"
      tabindex="0"
      role="region"
      :aria-label="`${toolLabel} 参数与结果`"
    >
      <p v-if="tool.status === 'running'" class="tool-note">正在运行，本次调用不可再审批。</p>

      <template v-if="toolKind === 'Bash'">
        <div class="bash-warning" role="note">
          <svg class="warning-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 3 2.5 20h19L12 3Z" />
            <path d="M12 9v5m0 3v.01" />
          </svg>
          <p>
            <strong>Bash</strong>
            <span class="warn-full"> 会在实例内以 <code>abc</code> 执行命令，可能访问项目外。请核对完整命令后再审批。</span>
            <span class="warn-compact"> 以 <code>abc</code> 在实例内执行，可能访问项目外。</span>
          </p>
        </div>
        <section class="tool-section">
          <div class="section-head"><span>命令预览</span></div>
          <pre v-if="hasBashCommand" class="preview preview-wrap" tabindex="0">{{ bashCommandText }}</pre>
          <p v-else class="tool-muted">未提供 command 字符串字段，请查看原始参数。</p>
        </section>
      </template>

      <section class="tool-section">
        <div class="section-head">
          <span>原始参数</span>
          <div class="raw-head-actions">
            <span class="section-meta">{{ incomplete ? '参数不完整' : '完整 JSON' }}</span>
            <button
              v-if="hasRichPreview"
              type="button"
              class="raw-toggle-btn"
              :aria-expanded="rawOpen"
              @click="rawOpen = !rawOpen"
            >
              {{ rawOpen ? '收起' : '查看原始参数' }}
            </button>
          </div>
        </div>
        <pre v-if="rawOpen || !hasRichPreview" class="raw-pre" tabindex="0">{{ rawInputText }}</pre>
      </section>

      <section v-if="toolKind === 'Edit'" class="tool-section">
        <div class="section-head"><span>新旧文本差异</span></div>
        <template v-if="editDiff && editDiff.rows.length">
          <div class="diff-scroll" tabindex="0" role="group" aria-label="新旧文本差异预览">
            <div class="diff-lines"><div v-for="(row, index) in editDiff.rows" :key="index" class="diff-line" :class="`diff-${row.kind}`"><span class="diff-marker" aria-hidden="true">{{ row.marker }}</span><span class="diff-text">{{ row.text }}</span></div></div>
          </div>
          <p v-if="editDiff.truncated" class="tool-muted">差异较长，仅预览前 {{ editDiff.rows.length }} 行；完整内容见原始参数。</p>
        </template>
        <p v-else class="tool-muted">未提供可比较的 old_string / new_string。</p>
      </section>

      <section v-if="toolKind === 'Write'" class="tool-section">
        <div class="section-head">
          <span>写入内容</span>
          <span v-if="writePreview?.path" class="section-meta">{{ writePreview.path }}</span>
        </div>
        <pre v-if="writePreview && writePreview.text" class="preview" tabindex="0">{{ writePreview.text }}</pre>
        <p v-else class="tool-muted">{{ writePreview ? '内容为空。' : '未提供 content 字符串字段，请查看原始参数。' }}</p>
        <p v-if="writePreview?.truncated" class="tool-muted">内容较长，仅预览前 {{ writePreview.text.length }} 个字符；完整内容见原始参数。</p>
      </section>

      <section v-if="showOutput" class="tool-section">
        <div class="section-head">
          <span>输出</span>
          <span class="section-meta">纯文本 · 可能截断</span>
        </div>
        <pre v-if="tool.output" class="preview output-pre" tabindex="0">{{ outputDisplay }}</pre>
        <p v-else class="tool-muted">无输出。</p>
      </section>
    </div>

    <footer v-if="tool.status === 'pending' && !hideDecisionFooter" class="decision-bar">
      <p class="decision-note" :class="{ 'is-warn': disabled && !locked, 'is-locked': locked }">{{ pendingNote }}</p>
      <div class="decision-actions">
        <button type="button" class="decision-btn deny-btn" :disabled="!canDeny" @click="decide(false)">拒绝</button>
        <button
          type="button"
          class="decision-btn allow-btn"
          :disabled="!canAllow"
          :title="incomplete ? incompleteReason : undefined"
          @click="decide(true)"
        >
          允许这一次
        </button>
      </div>
    </footer>

    <span class="sr-only" role="status" aria-live="polite">{{ liveMessage }}</span>
  </article>
</template>

<style scoped>
.tool-card {
  --tool-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', 'PingFang SC', 'Microsoft YaHei', monospace;
  --te-head-pad: 8px 12px;
  --te-head-min: 40px;
  --te-body-max: 44vh;
  --te-body-pad: 12px;
  --te-body-gap: 12px;
  --te-pre-pad: 8px 12px;
  --te-warn-pad: 8px 12px;
  --te-warn-lh: 1.5;
  --te-bar-pad: 8px 12px;
  --te-bar-gap: 8px 12px;
  --te-btn-h: 36px;
  --te-btn-fs: 14px;
  --te-note-lh: 1.5;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  margin: 0;
  overflow: hidden;
  border: 1px solid var(--art-card-border);
  border-radius: calc(var(--custom-radius) - 4px);
  background: var(--default-box-color);
  color: var(--art-gray-900);
  text-align: left;
  white-space: normal;
  overflow-wrap: normal;
  word-break: normal;
}

.tool-head {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
  min-height: var(--te-head-min);
  padding: var(--te-head-pad);
  background: var(--art-gray-100);
}

.tool-card:not(.is-collapsed) .tool-head {
  border-bottom: 1px solid var(--art-card-border);
}

.tool-ident {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.tool-name {
  flex-shrink: 0;
  max-width: 112px;
  overflow: hidden;
  padding: 4px 8px;
  border-radius: calc(var(--custom-radius) / 2);
  background: var(--art-gray-200);
  color: var(--art-gray-900);
  font-family: var(--tool-mono);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.2;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tool-summary {
  min-width: 0;
  overflow: hidden;
  color: var(--art-gray-700);
  font-family: var(--tool-mono);
  font-size: 12px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tool-head-right {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
}

.status-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: calc(var(--custom-radius) / 2);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.2;
  white-space: nowrap;
}

.status-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 9999px;
  background: currentColor;
}

.status-chip.is-pending {
  border-color: color-mix(in srgb, var(--art-warning) 30%, transparent);
  background: color-mix(in srgb, var(--art-warning) 14%, transparent);
  color: color-mix(in srgb, var(--art-warning) 58%, var(--art-gray-900));
}

.status-chip.is-running {
  border-color: color-mix(in srgb, var(--theme-color) 30%, transparent);
  background: color-mix(in srgb, var(--theme-color) 12%, transparent);
  color: color-mix(in srgb, var(--theme-color) 72%, var(--art-gray-900));
}

.status-chip.is-running .status-dot {
  animation: tool-pulse 1.4s ease-in-out infinite;
}

.status-chip.is-success {
  border-color: color-mix(in srgb, var(--art-success) 28%, transparent);
  background: color-mix(in srgb, var(--art-success) 14%, transparent);
  color: color-mix(in srgb, var(--art-success) 58%, var(--art-gray-900));
}

.status-chip.is-failed {
  border-color: color-mix(in srgb, var(--art-danger) 30%, transparent);
  background: color-mix(in srgb, var(--art-danger) 13%, transparent);
  color: color-mix(in srgb, var(--art-danger) 68%, var(--art-gray-900));
}

.status-chip.is-denied {
  border-color: var(--art-card-border);
  background: var(--art-gray-200);
  color: var(--art-gray-700);
}

@keyframes tool-pulse {
  0%,
  100% {
    opacity: 1;
  }

  50% {
    opacity: 0.4;
  }
}

.toggle-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 32px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: calc(var(--custom-radius) / 2);
  background: transparent;
  color: var(--art-gray-700);
  font-size: 12px;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: all 0.2s;
}

.toggle-btn:hover {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.chevron {
  transition: transform 0.2s;
}

.chevron:not(.is-open) {
  transform: rotate(-90deg);
}

.tool-body {
  display: flex;
  flex: 0 1 auto;
  flex-direction: column;
  gap: var(--te-body-gap);
  max-height: var(--te-body-max);
  min-height: 0;
  padding: var(--te-body-pad);
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  background: var(--default-box-color);
  -webkit-overflow-scrolling: touch;
}

.tool-body:focus-visible,
.raw-pre:focus-visible,
.preview:focus-visible,
.diff-scroll:focus-visible {
  outline: 2px solid var(--theme-color);
  outline-offset: -2px;
}

.tool-note,
.tool-muted {
  margin: 0;
  color: var(--art-gray-600);
  font-size: 12px;
  line-height: 1.5;
}

.tool-note {
  padding: 8px 12px;
  border-radius: calc(var(--custom-radius) / 2);
  background: color-mix(in srgb, var(--theme-color) 8%, transparent);
  color: var(--art-gray-700);
}

.bash-warning {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: var(--te-warn-pad);
  border: 1px solid color-mix(in srgb, var(--art-warning) 42%, transparent);
  border-radius: calc(var(--custom-radius) / 2);
  background: color-mix(in srgb, var(--art-warning) 14%, transparent);
  color: color-mix(in srgb, var(--art-warning) 56%, var(--art-gray-900));
  font-size: 12px;
  line-height: var(--te-warn-lh);
}

.bash-warning p {
  margin: 0;
  min-width: 0;
}

.warn-compact {
  display: none;
}

.bash-warning strong {
  font-weight: 600;
}

.bash-warning code {
  padding: 0 4px;
  border-radius: calc(var(--custom-radius) / 2);
  background: color-mix(in srgb, var(--art-warning) 18%, transparent);
  font-family: var(--tool-mono);
  font-size: 12px;
}

.warning-icon {
  flex: none;
  margin-top: 4px;
}

.tool-section {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px 8px;
  color: var(--art-gray-600);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
}

.section-meta {
  min-width: 0;
  max-width: 70%;
  overflow: hidden;
  color: var(--art-gray-600);
  font-family: var(--tool-mono);
  font-size: 12px;
  font-weight: 400;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.raw-pre,
.preview {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  margin: 0;
  padding: var(--te-pre-pad);
  border: 1px solid var(--art-card-border);
  border-radius: calc(var(--custom-radius) / 2);
  background: var(--art-gray-100);
  color: var(--art-gray-900);
  font-family: var(--tool-mono);
  font-size: 12px;
  line-height: 1.6;
  tab-size: 2;
  white-space: pre;
}

.raw-pre,
.preview:not(.preview-wrap) {
  overflow-x: auto;
  overscroll-behavior-x: contain;
  -webkit-overflow-scrolling: touch;
}

.preview-wrap,
.output-pre {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  word-break: break-word;
}

.diff-scroll {
  max-width: 100%;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  border: 1px solid var(--art-card-border);
  border-radius: calc(var(--custom-radius) / 2);
  background: var(--art-gray-100);
  -webkit-overflow-scrolling: touch;
}

.diff-lines {
  width: max-content;
  min-width: 100%;
  font-family: var(--tool-mono);
  font-size: 12px;
  line-height: 1.6;
}

.diff-line {
  display: flex;
  align-items: flex-start;
  width: max-content;
  min-width: 100%;
  padding-right: 12px;
}

.diff-marker {
  flex: 0 0 24px;
  width: 24px;
  color: var(--art-gray-500);
  text-align: center;
  user-select: none;
  -webkit-user-select: none;
}

.diff-text {
  white-space: pre;
  tab-size: 2;
}

.diff-line.diff-add {
  background: color-mix(in srgb, var(--art-success) 14%, transparent);
}

.diff-line.diff-add .diff-marker {
  color: color-mix(in srgb, var(--art-success) 60%, var(--art-gray-900));
  font-weight: 600;
}

.diff-line.diff-del {
  background: color-mix(in srgb, var(--art-danger) 13%, transparent);
}

.diff-line.diff-del .diff-marker {
  color: color-mix(in srgb, var(--art-danger) 68%, var(--art-gray-900));
  font-weight: 600;
}

.decision-bar {
  display: flex;
  flex-shrink: 0;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--te-bar-gap);
  padding: var(--te-bar-pad);
  border-top: 1px solid var(--art-card-border);
  background: var(--default-box-color);
}

.decision-note {
  flex: 1 1 200px;
  min-width: 0;
  margin: 0;
  color: var(--art-gray-600);
  font-size: 12px;
  line-height: var(--te-note-lh);
}

.decision-note.is-warn {
  color: color-mix(in srgb, var(--art-warning) 58%, var(--art-gray-900));
}

.decision-note.is-locked {
  color: var(--art-gray-700);
}

.decision-actions {
  display: flex;
  flex-shrink: 0;
  gap: 8px;
  margin-left: auto;
}

.decision-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: var(--te-btn-h);
  min-width: 88px;
  padding: 0 12px;
  border: 1px solid var(--default-border);
  border-radius: calc(var(--custom-radius) / 2);
  background: var(--default-box-color);
  color: var(--art-gray-800);
  font-size: var(--te-btn-fs);
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: all 0.2s;
}

.decision-btn:hover:not(:disabled) {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.decision-btn.allow-btn {
  border-color: var(--theme-color);
  background: var(--theme-color);
  color: var(--el-color-white);
}

.decision-btn.allow-btn:hover:not(:disabled) {
  border-color: var(--el-color-primary-dark-2);
  background: var(--el-color-primary-dark-2);
  color: var(--el-color-white);
}

.decision-btn:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.decision-btn:focus-visible,
.toggle-btn:focus-visible {
  outline: 2px solid var(--theme-color);
  outline-offset: 2px;
}

@media (max-width: 640px) {
  .decision-actions {
    flex: 1 1 100%;
  }

  .decision-btn {
    flex: 1 1 0;
  }
}

@media (max-height: 320px) {
  .tool-card {
    --te-head-pad: 4px 8px;
    --te-body-max: 46vh;
    --te-body-pad: 8px;
    --te-body-gap: 8px;
    --te-bar-pad: 4px 8px;
    --te-bar-gap: 4px 8px;
  }
}

/* Narrow + short screens (and Workbench compact mode when visualViewport is shorter than layout):
   pending card stays ~193px tall: header 33 + scrollable body 96 + footer ~62 + borders 2. */
@media (max-width: 640px) and (max-height: 600px) {
  .tool-card {
    --te-head-pad: 4px 8px;
    --te-head-min: 32px;
    --te-body-max: 96px;
    --te-body-pad: 4px 8px;
    --te-body-gap: 8px;
    --te-pre-pad: 4px 8px;
    --te-warn-pad: 4px 8px;
    --te-warn-lh: 1.4;
    --te-bar-pad: 4px 8px;
    --te-bar-gap: 4px 8px;
    --te-btn-h: 32px;
    --te-btn-fs: 12px;
    --te-note-lh: 1.4;
  }

  .warn-full {
    display: none;
  }

  .warn-compact {
    display: inline;
  }
}

:global(html.compact-viewport .tool-card) {
  --te-head-pad: 4px 8px;
  --te-head-min: 32px;
  --te-body-max: 96px;
  --te-body-pad: 4px 8px;
  --te-body-gap: 8px;
  --te-pre-pad: 4px 8px;
  --te-warn-pad: 4px 8px;
  --te-warn-lh: 1.4;
  --te-bar-pad: 4px 8px;
  --te-bar-gap: 4px 8px;
  --te-btn-h: 32px;
  --te-btn-fs: 12px;
  --te-note-lh: 1.4;
}

:global(html.compact-viewport .warn-full) {
  display: none;
}

:global(html.compact-viewport .warn-compact) {
  display: inline;
}

@media (prefers-reduced-motion: reduce) {
  .status-chip.is-running .status-dot {
    animation: none;
  }

  .chevron {
    transition: none;
  }
}

.tool-card.is-compact {
  --te-head-pad: 4px 8px;
  --te-head-min: 32px;
  --te-body-pad: 8px;
  --te-body-gap: 8px;
}

.tool-summary.is-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--theme-color);
  text-align: left;
  cursor: pointer;
}

.tool-summary.is-link:hover {
  text-decoration: underline;
}

.raw-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.raw-toggle-btn {
  padding: 2px 6px;
  border: 1px solid var(--default-border);
  border-radius: 4px;
  background: var(--default-box-color);
  color: var(--art-gray-700);
  font-size: 12px;
  line-height: 16px;
  cursor: pointer;
}

.raw-toggle-btn:hover {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}
</style>
