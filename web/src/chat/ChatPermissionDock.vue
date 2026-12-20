<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ToolDecision } from '../chat-protocol'
import {
  MAX_WRITE_CHARS,
  MAX_WRITE_LINES,
  buildEditDiff,
  escapeCommandText,
  escapeUnsafeText,
  parseToolInput,
  resolveToolKind,
  singleLine,
  validateToolArgs
} from '../tool-event'
import { extractToolFilePath, type TurnToolPart } from './activity-groups'

defineOptions({ name: 'ChatPermissionDock' })

const APPROVAL_TIMEOUT_SEC = 120

const props = defineProps<{
  pendingTools: TurnToolPart[]
  scrolledUp: boolean
  disabled: boolean
}>()

const emit = defineEmits<{
  decision: [payload: ToolDecision]
  'open-file': [path: string]
}>()

const selectedId = ref<string | null>(null)
const collapsed = ref(false)
const rawOpen = ref(false)
const nowMs = ref(Date.now())
let timer: number | null = null

const currentIndex = computed(() => {
  if (props.pendingTools.length === 0) return 0
  const idx = props.pendingTools.findIndex((p) => p.tool.id === selectedId.value)
  return idx >= 0 ? idx : 0
})

const currentPart = computed<TurnToolPart | null>(() => {
  if (props.pendingTools.length === 0) return null
  return props.pendingTools[currentIndex.value] ?? props.pendingTools[0] ?? null
})

watch(
  () => currentPart.value?.tool.id,
  (id, prev) => {
    if (id && id !== prev) {
      collapsed.value = false
      rawOpen.value = false
    }
  }
)

watch(
  () => props.scrolledUp,
  (up, prev) => {
    if (up && !prev && props.pendingTools.length > 0) {
      collapsed.value = true
    } else if (!up && prev && props.pendingTools.length > 0) {
      collapsed.value = false
    }
  }
)

const updateClock = () => {
  if (props.pendingTools.length > 0) {
    nowMs.value = Date.now()
  }
}

onMounted(() => {
  timer = window.setInterval(updateClock, 1000)
  window.addEventListener('keydown', onWindowKeyDown, true)
})

onBeforeUnmount(() => {
  if (timer !== null) window.clearInterval(timer)
  window.removeEventListener('keydown', onWindowKeyDown, true)
})

const kind = computed(() => (currentPart.value ? resolveToolKind(currentPart.value.tool.name) : 'Other'))
const parsed = computed(() => parseToolInput(currentPart.value?.tool.input ?? ''))
const incompleteReason = computed(() => validateToolArgs(kind.value, parsed.value))
const incomplete = computed(() => incompleteReason.value !== '')
const remainingSec = computed(() => {
  if (!currentPart.value) return APPROVAL_TIMEOUT_SEC
  const elapsed = Math.floor((nowMs.value - currentPart.value.receivedAt) / 1000)
  return Math.max(0, APPROVAL_TIMEOUT_SEC - elapsed)
})

function field(key: string): string | null {
  const cur = parsed.value
  if (!cur.ok || !Object.hasOwn(cur.data, key)) return null
  const val = cur.data[key]
  return typeof val === 'string' ? val : null
}

function pick(...keys: string[]): string | null {
  for (const key of keys) {
    const val = field(key)
    if (val !== null && val.trim() !== '') return val
  }
  return null
}

const openablePath = computed(() => (currentPart.value ? extractToolFilePath(currentPart.value.tool) : null))

const summary = computed(() => {
  if (!parsed.value.ok) return '参数无法解析'
  if (kind.value === 'Bash') return singleLine(escapeCommandText(pick('command') ?? '')) || '未提供命令'
  if (kind.value === 'Read' || kind.value === 'Write' || kind.value === 'Edit') {
    return singleLine(escapeCommandText(pick('file_path', 'path', 'file') ?? '')) || '查看原始参数'
  }
  if (kind.value === 'Glob' || kind.value === 'Grep') {
    const pat = pick('pattern') ?? ''
    const path = pick('path') ?? ''
    return singleLine(escapeCommandText(pat + (path ? ` · ${path}` : ''))) || '查看原始参数'
  }
  return singleLine(escapeCommandText(pick('command', 'file_path', 'path', 'pattern') ?? '')) || '查看原始参数'
})

const bashCommand = computed(() => (kind.value === 'Bash' ? pick('command') : null))
const bashCommandText = computed(() => (bashCommand.value === null ? '' : escapeCommandText(bashCommand.value)))
const editDiff = computed(() => {
  if (kind.value !== 'Edit') return null
  const oldText = field('old_string') ?? field('old_str') ?? field('oldText')
  const newText = field('new_string') ?? field('new_str') ?? field('newText')
  if (oldText === null && newText === null) return null
  return buildEditDiff(oldText ?? '', newText ?? '')
})
const writePreview = computed(() => {
  if (kind.value !== 'Write') return null
  const content = field('content') ?? field('contents') ?? field('text')
  if (content === null) return null
  const lines = content.split('\n')
  let shown = lines.slice(0, MAX_WRITE_LINES).join('\n')
  let truncated = lines.length > MAX_WRITE_LINES
  if (shown.length > MAX_WRITE_CHARS) {
    shown = shown.slice(0, MAX_WRITE_CHARS)
    truncated = true
  }
  return { text: escapeUnsafeText(shown), truncated }
})

const hasRichPreview = computed(
  () =>
    !incomplete.value &&
    ((kind.value === 'Bash' && bashCommand.value !== null) ||
      (kind.value === 'Edit' && Boolean(editDiff.value?.rows.length)) ||
      (kind.value === 'Write' && Boolean(writePreview.value)))
)
const rawInputText = computed(() => escapeUnsafeText(currentPart.value?.tool.input ?? ''))

const canDeny = computed(() => Boolean(currentPart.value) && !props.disabled)
const canAllow = computed(() => canDeny.value && !incomplete.value)

function decide(allow: boolean) {
  const part = currentPart.value
  if (!part) return
  if (allow ? !canAllow.value : !canDeny.value) return
  emit('decision', { id: part.tool.id, allow })
}

function onWindowKeyDown(event: KeyboardEvent) {
  if (!currentPart.value || collapsed.value || props.disabled) return
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  if (document.querySelector('.el-dialog:not([style*="display: none"])')) return
  if (event.key === 'Enter' && canAllow.value) {
    event.preventDefault()
    event.stopPropagation()
    decide(true)
  } else if (event.key === 'Backspace' && canDeny.value) {
    event.preventDefault()
    event.stopPropagation()
    decide(false)
  }
}
</script>

<template>
  <section
    v-if="currentPart"
    class="permission-dock art-card-sm"
    role="region"
    aria-label="工具审批坞"
  >
    <header class="dock-head">
      <button
        type="button"
        class="dock-toggle"
        :aria-expanded="!collapsed"
        @click="collapsed = !collapsed"
      >
        <span class="dock-dot" aria-hidden="true"></span>
        <span class="dock-title">需要审批</span>
        <span class="dock-tool-tag">{{ currentPart.tool.name }}</span>
        <span v-if="pendingTools.length > 1" class="dock-progress">
          {{ currentIndex + 1 }} / {{ pendingTools.length }}
        </span>
        <span class="dock-timer" :class="{ 'is-urgent': remainingSec <= 20 }">
          剩余 {{ remainingSec }}s
        </span>
        <svg
          class="dock-chevron"
          :class="{ 'is-open': !collapsed }"
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="m18 15-6-6-6 6" />
        </svg>
      </button>

      <div v-if="pendingTools.length > 1" class="dock-dots" role="tablist" aria-label="待审批列表">
        <button
          v-for="(entry, idx) in pendingTools"
          :key="entry.tool.id"
          type="button"
          class="step-dot"
          :class="{ 'is-active': idx === currentIndex }"
          role="tab"
          :aria-selected="idx === currentIndex"
          :aria-label="`切换到第 ${idx + 1} 项：${entry.tool.name}`"
          @click="selectedId = entry.tool.id; collapsed = false"
        ></button>
      </div>
    </header>

    <div v-if="!collapsed" class="dock-body">
      <div class="dock-summary-row">
        <button
          v-if="openablePath"
          type="button"
          class="dock-path-btn"
          :title="`打开 ${openablePath}`"
          @click="emit('open-file', openablePath)"
        >
          {{ summary }}
        </button>
        <span v-else class="dock-summary-text" :title="summary">{{ summary }}</span>
        <button
          v-if="hasRichPreview"
          type="button"
          class="dock-raw-btn"
          @click="rawOpen = !rawOpen"
        >
          {{ rawOpen ? '收起 JSON' : '查看 JSON' }}
        </button>
      </div>

      <div v-if="kind === 'Bash'" class="dock-warning" role="note">
        Bash 会在实例内以 <code>abc</code> 执行命令，请核对后再允许。
      </div>
      <pre v-if="kind === 'Bash' && bashCommand !== null" class="dock-pre is-wrap">{{ bashCommandText }}</pre>

      <div v-if="kind === 'Edit' && editDiff?.rows.length" class="dock-diff">
        <div
          v-for="(row, idx) in editDiff.rows"
          :key="idx"
          class="dock-diff-line"
          :class="`is-${row.kind}`"
        >
          <span class="dock-diff-marker" aria-hidden="true">{{ row.marker }}</span>
          <span class="dock-diff-text">{{ row.text }}</span>
        </div>
      </div>

      <pre v-if="kind === 'Write' && writePreview?.text" class="dock-pre">{{ writePreview.text }}</pre>

      <pre v-if="!hasRichPreview || rawOpen" class="dock-pre">{{ rawInputText }}</pre>

      <p v-if="incomplete" class="dock-error">{{ incompleteReason }}，仅可拒绝。</p>
    </div>

    <footer class="dock-actions">
      <span class="dock-shortcut-hint">Alt+Enter 允许 · Alt+Backspace 拒绝</span>
      <div class="dock-btns">
        <button
          type="button"
          class="dock-btn is-deny"
          :disabled="!canDeny"
          @click="decide(false)"
        >
          拒绝
        </button>
        <button
          type="button"
          class="dock-btn is-allow"
          :disabled="!canAllow"
          :title="incomplete ? incompleteReason : '仅允许本次操作'"
          @click="decide(true)"
        >
          允许本次
        </button>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.permission-dock {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--art-warning) 45%, var(--art-card-border));
  background: var(--default-box-color);
}

.dock-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 4px 12px;
  background: color-mix(in srgb, var(--art-warning) 10%, var(--default-box-color));
}

.dock-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
  padding: 4px 0;
  border: 0;
  background: transparent;
  color: var(--art-gray-900);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.dock-dot {
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--art-warning);
  animation: dock-pulse 1.2s ease-in-out infinite;
}

.dock-title {
  font-weight: 600;
  white-space: nowrap;
}

.dock-tool-tag {
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--art-gray-200);
  color: var(--art-gray-900);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 16px;
}

.dock-progress {
  color: var(--art-gray-600);
  font-variant-numeric: tabular-nums;
}

.dock-timer {
  margin-left: auto;
  color: var(--art-gray-600);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.dock-timer.is-urgent {
  color: var(--art-danger);
  font-weight: 600;
}

.dock-chevron {
  flex-shrink: 0;
  color: var(--art-gray-600);
  transition: transform 0.2s;
}

.dock-chevron.is-open {
  transform: rotate(180deg);
}

.dock-dots {
  display: flex;
  align-items: center;
  gap: 4px;
}

.step-dot {
  width: 8px;
  height: 8px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: var(--art-gray-300);
  cursor: pointer;
}

.step-dot.is-active {
  background: var(--theme-color);
}

.dock-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 36vh;
  overflow-y: auto;
  padding: 8px 12px;
  border-top: 1px solid var(--art-card-border);
}

.dock-summary-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.dock-summary-text,
.dock-path-btn {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
}

.dock-path-btn {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--theme-color);
  text-align: left;
  cursor: pointer;
}

.dock-path-btn:hover {
  text-decoration: underline;
}

.dock-raw-btn {
  flex-shrink: 0;
  padding: 2px 8px;
  border: 1px solid var(--default-border);
  border-radius: 4px;
  background: var(--default-box-color);
  color: var(--art-gray-700);
  font-size: 12px;
  cursor: pointer;
}

.dock-warning {
  padding: 6px 8px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--art-warning) 12%, transparent);
  color: var(--art-gray-800);
  font-size: 12px;
  line-height: 16px;
}

.dock-pre {
  max-height: 180px;
  overflow: auto;
  margin: 0;
  padding: 8px 12px;
  border: 1px solid var(--art-card-border);
  border-radius: 6px;
  background: var(--art-gray-100);
  color: var(--art-gray-900);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 18px;
}

.dock-pre.is-wrap {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.dock-diff {
  max-height: 180px;
  overflow: auto;
  border: 1px solid var(--art-card-border);
  border-radius: 6px;
  background: var(--art-gray-100);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 18px;
}

.dock-diff-line {
  display: flex;
  padding: 0 8px;
  white-space: pre;
}

.dock-diff-line.is-add {
  background: color-mix(in srgb, var(--art-success) 14%, transparent);
}

.dock-diff-line.is-del {
  background: color-mix(in srgb, var(--art-danger) 14%, transparent);
}

.dock-diff-marker {
  width: 16px;
  flex-shrink: 0;
  color: var(--art-gray-600);
}

.dock-error {
  margin: 0;
  color: var(--art-danger);
  font-size: 12px;
}

.dock-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-top: 1px solid var(--art-card-border);
  background: var(--art-gray-100);
}

.dock-shortcut-hint {
  font-size: 12px;
  color: var(--art-gray-500);
  white-space: nowrap;
}

.dock-btns {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.dock-btn {
  height: 32px;
  padding: 0 12px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.dock-btn.is-deny {
  border: 1px solid var(--default-border);
  background: var(--default-box-color);
  color: var(--art-gray-800);
}

.dock-btn.is-deny:hover:not(:disabled) {
  border-color: var(--art-danger);
  color: var(--art-danger);
}

.dock-btn.is-allow {
  border: 1px solid var(--theme-color);
  background: var(--theme-color);
  color: var(--art-color);
}

.dock-btn.is-allow:hover:not(:disabled) {
  opacity: 0.9;
}

.dock-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

@keyframes dock-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}

@media (max-width: 640px) {
  .dock-shortcut-hint { display: none; }
}
</style>
