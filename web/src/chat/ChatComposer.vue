<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { sendPayload } from '../chat-protocol'
import { CHAT_COUNT_AT, CHAT_MAX_BYTES, CHAT_MAX_FRAME, type ChatMode, type ConnState } from './useChatStream'

defineOptions({ name: 'ChatComposer' })

interface SlashCommandItem {
  id: string
  command: string
  description: string
}

interface PastedSnippet {
  id: number
  text: string
  lines: number
  expanded: boolean
}

const SLASH_COMMANDS: readonly SlashCommandItem[] = [
  { id: 'clear', command: '/clear', description: '清空当前会话消息' },
  { id: 'new', command: '/new', description: '新建一个对话会话' },
  { id: 'mode', command: '/mode', description: '切换 问答 / 工具 模式' },
  { id: 'files', command: '/files', description: '打开或聚焦 文件面板' },
  { id: 'git', command: '/git', description: '打开或聚焦 Git 面板' },
  { id: 'preview', command: '/preview', description: '打开或聚焦 预览面板' },
  { id: 'terminal', command: '/terminal', description: '打开或聚焦 终端面板' }
]

const LARGE_PASTE_THRESHOLD = 1200
const ESC_ABORT_WINDOW_MS = 900

const props = defineProps<{
  modelValue: string
  mode: ChatMode
  autoRead: boolean
  canType: boolean
  canChooseMode: boolean
  turnActive: boolean
  remoteBusy: boolean
  cancelling: boolean
  state: ConnState
  sessionLoading: boolean
  resetting: boolean
  compact: boolean
  workspaceFiles: string[]
  filesLoading: boolean
  promptHistory: string[]
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  'update:mode': [mode: ChatMode]
  'update:autoRead': [value: boolean]
  submit: [text: string]
  queue: [text: string]
  cancel: []
  'slash-command': [cmd: string]
  'ensure-files': []
}>()

const encoder = new TextEncoder()
const textareaRef = ref<HTMLTextAreaElement | null>(null)
const composing = ref(false)
const touch = ref(false)
const snippets = ref<PastedSnippet[]>([])
let snippetSeq = 0

// Autocomplete state
const popupMode = ref<'none' | 'file' | 'slash'>('none')
const popupQuery = ref('')
const popupIndex = ref(0)
const mentionRange = ref<{ start: number; end: number } | null>(null)

// Prompt history cycling
const historyIndex = ref(-1)
let historySavedDraft = ''

// Double-escape abort hint
const escArmed = ref(false)
let escTimer: number | null = null

const combinedOutgoing = computed(() => {
  const parts: string[] = []
  const body = props.modelValue.trim()
  if (body) parts.push(body)
  for (const snippet of snippets.value) {
    parts.push(snippet.text)
  }
  return parts.join('\n\n')
})

const bytes = computed(() => encoder.encode(combinedOutgoing.value).byteLength)
const frameBytes = computed(
  () =>
    encoder.encode(
      JSON.stringify(sendPayload(combinedOutgoing.value, props.mode === 'tool', props.mode === 'tool' && props.autoRead))
    ).byteLength
)
const draftError = computed(() => {
  if (!combinedOutgoing.value) return ''
  if (bytes.value > CHAT_MAX_BYTES) {
    return `消息超过 ${CHAT_MAX_BYTES} 字节（当前 ${bytes.value} 字节），请精简后发送。`
  }
  if (frameBytes.value >= CHAT_MAX_FRAME) {
    return '消息编码后超过 64 KiB，请精简后发送。'
  }
  return ''
})
const showCount = computed(() => bytes.value >= CHAT_COUNT_AT)
const canSendNow = computed(
  () =>
    props.canType &&
    !props.turnActive &&
    !props.remoteBusy &&
    !props.cancelling &&
    combinedOutgoing.value.length > 0 &&
    !draftError.value
)
const canQueueNow = computed(
  () =>
    props.state === 'ready' &&
    !props.sessionLoading &&
    !props.resetting &&
    (props.turnActive || props.remoteBusy) &&
    combinedOutgoing.value.length > 0 &&
    !draftError.value
)

const actionKind = computed<'send' | 'queue' | 'stop'>(() => {
  if (props.turnActive) {
    return combinedOutgoing.value.length > 0 ? 'queue' : 'stop'
  }
  if (props.remoteBusy && combinedOutgoing.value.length > 0) return 'queue'
  return 'send'
})

const placeholder = computed(() => {
  if (props.state === 'connecting') return '正在连接对话服务…'
  if (props.state === 'offline') return '连接已断开，正在自动重连…'
  if (props.state === 'unauthorized') return '登录已失效，请重新登录'
  if (props.state === 'error') return '连接异常，正在尝试重连…'
  if (props.resetting) return '正在清空会话…'
  if (props.sessionLoading) return '正在加载会话…'
  if (props.turnActive) return '回复中，输入内容可加入发送队列（双击 Esc 停止）'
  return '输入消息… 使用 @ 引用文件，/ 执行工作台命令'
})

const fileMatches = computed(() => {
  if (popupMode.value !== 'file') return []
  const q = popupQuery.value.trim().toLowerCase()
  const list = props.workspaceFiles
  if (!q) return list.slice(0, 10)
  const prefix: string[] = []
  const base: string[] = []
  const sub: string[] = []
  for (const file of list) {
    const lower = file.toLowerCase()
    const name = lower.slice(lower.lastIndexOf('/') + 1)
    if (name.startsWith(q)) prefix.push(file)
    else if (name.includes(q)) base.push(file)
    else if (lower.includes(q)) sub.push(file)
    if (prefix.length >= 10) break
  }
  return [...prefix, ...base, ...sub].slice(0, 10)
})

const slashMatches = computed(() => {
  if (popupMode.value !== 'slash') return []
  const q = popupQuery.value.trim().toLowerCase()
  return SLASH_COMMANDS.filter(
    (item) => !q || item.command.slice(1).startsWith(q) || item.description.toLowerCase().includes(q)
  )
})

const popupCount = computed(() =>
  popupMode.value === 'file' ? fileMatches.value.length : popupMode.value === 'slash' ? slashMatches.value.length : 0
)

function resize() {
  const el = textareaRef.value
  if (!el) return
  el.style.height = 'auto'
  const maxHeight = props.compact ? 84 : 168
  el.style.height = `${Math.min(maxHeight, Math.max(40, el.scrollHeight))}px`
}

watch(
  () => [props.modelValue, props.compact],
  () => {
    void nextTick(resize)
  }
)

function detectTouch() {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      (window.matchMedia('(pointer: coarse)').matches || window.matchMedia('(hover: none)').matches)
    )
  } catch {
    return false
  }
}

function updatePopup() {
  const el = textareaRef.value
  if (!el) {
    popupMode.value = 'none'
    return
  }
  const caret = el.selectionStart ?? props.modelValue.length
  const before = props.modelValue.slice(0, caret)

  // Slash command only at the very start of input with no newlines/spaces yet.
  const slashMatch = /^\/([^\s/]*)$/.exec(before)
  if (slashMatch) {
    popupMode.value = 'slash'
    popupQuery.value = slashMatch[1]
    popupIndex.value = 0
    mentionRange.value = { start: 0, end: caret }
    return
  }

  // @file mention after start or whitespace.
  const fileMatch = /(?:^|[\s(])@([^\s@]*)$/.exec(before)
  if (fileMatch) {
    const query = fileMatch[1]
    const start = caret - query.length - 1
    popupMode.value = 'file'
    popupQuery.value = query
    popupIndex.value = 0
    mentionRange.value = { start, end: caret }
    emit('ensure-files')
    return
  }

  popupMode.value = 'none'
  mentionRange.value = null
}

function closePopup() {
  popupMode.value = 'none'
  mentionRange.value = null
}

function applyFileMention(path: string) {
  const range = mentionRange.value
  if (!range) return
  const before = props.modelValue.slice(0, range.start)
  const after = props.modelValue.slice(range.end)
  const inserted = `@${path} `
  emit('update:modelValue', `${before}${inserted}${after}`)
  closePopup()
  void nextTick(() => {
    const el = textareaRef.value
    if (!el) return
    const pos = before.length + inserted.length
    el.focus()
    el.setSelectionRange(pos, pos)
    resize()
  })
}

function applySlashCommand(item: SlashCommandItem) {
  emit('update:modelValue', '')
  closePopup()
  emit('slash-command', item.id)
  void nextTick(() => {
    resize()
    textareaRef.value?.focus()
  })
}

function acceptPopupItem() {
  if (popupMode.value === 'file') {
    const target = fileMatches.value[popupIndex.value]
    if (target) applyFileMention(target)
  } else if (popupMode.value === 'slash') {
    const target = slashMatches.value[popupIndex.value]
    if (target) applySlashCommand(target)
  }
}

function onInput(event: Event) {
  const target = event.target as HTMLTextAreaElement
  emit('update:modelValue', target.value)
  historyIndex.value = -1
  resize()
  void nextTick(updatePopup)
}

function onPaste(event: ClipboardEvent) {
  const text = event.clipboardData?.getData('text/plain')
  if (!text || text.length < LARGE_PASTE_THRESHOLD) return
  event.preventDefault()
  snippets.value.push({
    id: ++snippetSeq,
    text,
    lines: text.split('\n').length,
    expanded: false
  })
}

function removeSnippet(id: number) {
  snippets.value = snippets.value.filter((item) => item.id !== id)
}

function clearEscArm() {
  escArmed.value = false
  if (escTimer !== null) {
    window.clearTimeout(escTimer)
    escTimer = null
  }
}

function triggerPrimaryAction() {
  if (actionKind.value === 'stop') {
    emit('cancel')
    return
  }
  const trimmed = props.modelValue.trim()
  if (snippets.value.length === 0 && /^\/[a-z]+$/i.test(trimmed)) {
    const match = SLASH_COMMANDS.find((item) => item.command === trimmed.toLowerCase())
    if (match) {
      applySlashCommand(match)
      return
    }
  }
  const payload = combinedOutgoing.value
  if (!payload || draftError.value) return
  if (actionKind.value === 'queue') {
    if (!canQueueNow.value) return
    emit('queue', payload)
    emit('update:modelValue', '')
    snippets.value = []
    historyIndex.value = -1
    closePopup()
    return
  }
  if (!canSendNow.value) return
  emit('submit', payload)
  snippets.value = []
  historyIndex.value = -1
  closePopup()
}

function onKeyDown(event: KeyboardEvent) {
  if (composing.value || event.isComposing) return

  if (popupMode.value !== 'none') {
    if (event.key === 'Escape') {
      event.preventDefault()
      closePopup()
      return
    }
    if (popupCount.value > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        popupIndex.value = (popupIndex.value + 1) % popupCount.value
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        popupIndex.value = (popupIndex.value - 1 + popupCount.value) % popupCount.value
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        acceptPopupItem()
        return
      }
    }
  }

  // Double-Escape abort without clearing draft.
  if (event.key === 'Escape' && props.turnActive && !props.cancelling) {
    event.preventDefault()
    if (escArmed.value) {
      clearEscArm()
      emit('cancel')
    } else {
      escArmed.value = true
      escTimer = window.setTimeout(clearEscArm, ESC_ABORT_WINDOW_MS)
    }
    return
  }

  // Prompt history cycling (Up/Down when at start/end line).
  const el = textareaRef.value
  if (el && props.promptHistory.length > 0 && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
    const caret = el.selectionStart ?? 0
    const end = el.selectionEnd ?? 0
    if (caret === end) {
      const onFirstLine = !props.modelValue.slice(0, caret).includes('\n')
      const onLastLine = !props.modelValue.slice(caret).includes('\n')
      if (event.key === 'ArrowUp' && onFirstLine && (props.modelValue === '' || historyIndex.value >= 0)) {
        event.preventDefault()
        if (historyIndex.value === -1) historySavedDraft = props.modelValue
        const nextIdx = Math.min(props.promptHistory.length - 1, historyIndex.value + 1)
        historyIndex.value = nextIdx
        emit('update:modelValue', props.promptHistory[nextIdx])
        return
      }
      if (event.key === 'ArrowDown' && onLastLine && historyIndex.value >= 0) {
        event.preventDefault()
        const nextIdx = historyIndex.value - 1
        historyIndex.value = nextIdx
        emit('update:modelValue', nextIdx === -1 ? historySavedDraft : props.promptHistory[nextIdx])
        return
      }
    }
  }

  if (event.key === 'Enter' && !event.shiftKey && !touch.value) {
    event.preventDefault()
    triggerPrimaryAction()
  }
}

onBeforeUnmount(clearEscArm)

defineExpose({
  focus: () => textareaRef.value?.focus()
})
</script>

<template>
  <div class="composer-shell">
    <div v-if="popupMode !== 'none'" class="autocomplete-popup art-card-xs" role="listbox" :aria-label="popupMode === 'file' ? '文件引用建议' : '工作台命令'">
      <template v-if="popupMode === 'file'">
        <div v-if="filesLoading && fileMatches.length === 0" class="popup-empty">正在索引工作区文件…</div>
        <div v-else-if="fileMatches.length === 0" class="popup-empty">未找到匹配文件</div>
        <button
          v-for="(file, idx) in fileMatches"
          :key="file"
          type="button"
          class="popup-item"
          :class="{ 'is-active': idx === popupIndex }"
          role="option"
          :aria-selected="idx === popupIndex"
          @mousedown.prevent="applyFileMention(file)"
        >
          <span class="popup-mono">{{ file }}</span>
        </button>
      </template>

      <template v-else-if="popupMode === 'slash'">
        <div v-if="slashMatches.length === 0" class="popup-empty">无匹配命令</div>
        <button
          v-for="(item, idx) in slashMatches"
          :key="item.id"
          type="button"
          class="popup-item"
          :class="{ 'is-active': idx === popupIndex }"
          role="option"
          :aria-selected="idx === popupIndex"
          @mousedown.prevent="applySlashCommand(item)"
        >
          <span class="popup-cmd">{{ item.command }}</span>
          <span class="popup-desc">{{ item.description }}</span>
        </button>
      </template>
    </div>

    <div class="composer-box art-card-sm">
      <div v-if="snippets.length > 0" class="snippets-bar">
        <div v-for="snippet in snippets" :key="snippet.id" class="snippet-chip">
          <button
            type="button"
            class="snippet-label"
            @click="snippet.expanded = !snippet.expanded"
          >
            已粘贴片段 · {{ snippet.lines }} 行
          </button>
          <button
            type="button"
            class="snippet-remove"
            aria-label="移除粘贴片段"
            @click="removeSnippet(snippet.id)"
          >
            ×
          </button>
          <pre v-if="snippet.expanded" class="snippet-pre">{{ snippet.text }}</pre>
        </div>
      </div>

      <textarea
        ref="textareaRef"
        class="composer-textarea"
        :value="modelValue"
        :placeholder="placeholder"
        :disabled="!canType && !turnActive && !remoteBusy"
        rows="1"
        aria-label="对话输入框"
        @focus="touch = detectTouch()"
        @input="onInput"
        @paste="onPaste"
        @keydown="onKeyDown"
        @click="updatePopup"
        @compositionstart="composing = true"
        @compositionend="composing = false"
      ></textarea>

      <div class="composer-toolbar">
        <div class="mode-switch" role="group" aria-label="对话模式">
          <button
            type="button"
            class="mode-btn"
            :class="{ 'is-active': mode === 'chat' }"
            :disabled="!canChooseMode"
            :aria-pressed="mode === 'chat'"
            @click="emit('update:mode', 'chat')"
          >
            问答
          </button>
          <button
            type="button"
            class="mode-btn"
            :class="{ 'is-active': mode === 'tool' }"
            :disabled="!canChooseMode"
            :aria-pressed="mode === 'tool'"
            @click="emit('update:mode', 'tool')"
          >
            工具
          </button>
        </div>

        <button
          v-if="mode === 'tool'"
          type="button"
          class="auto-read-pill"
          :class="{ 'is-active': autoRead }"
          :disabled="!canChooseMode"
          :aria-pressed="autoRead"
          title="开启后自动放行 Read / Glob / Grep，Write / Edit / Bash 仍需手动审批"
          @click="emit('update:autoRead', !autoRead)"
        >
          只读免审
        </button>

        <span v-if="escArmed" class="composer-hint is-warn">再按一次 Esc 停止回复</span>
        <span v-else-if="showCount" class="composer-hint" :class="{ 'is-warn': bytes > CHAT_MAX_BYTES }">
          {{ bytes }} / {{ CHAT_MAX_BYTES }} B
        </span>
        <span v-else-if="!touch && !compact" class="composer-hint">
          Enter 发送 · Shift+Enter 换行
        </span>

        <div class="action-group">
          <button
            v-if="turnActive && actionKind !== 'stop'"
            type="button"
            class="composer-stop-secondary"
            :disabled="cancelling"
            aria-label="停止回复"
            title="停止回复"
            @click="emit('cancel')"
          >
            停止
          </button>

          <button
            type="button"
            class="composer-action-btn"
            :class="`is-${actionKind}`"
            :disabled="
              actionKind === 'send'
                ? !canSendNow
                : actionKind === 'queue'
                  ? !canQueueNow
                  : cancelling
            "
            :aria-label="actionKind === 'stop' ? '停止回复' : actionKind === 'queue' ? '加入队列' : '发送消息'"
            :title="actionKind === 'stop' ? '停止回复' : actionKind === 'queue' ? '加入待发送队列' : '发送'"
            @click="triggerPrimaryAction"
          >
            <svg v-if="actionKind === 'stop'" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <rect x="6" y="6" width="12" height="12" rx="2" />
            </svg>
            <svg v-else-if="actionKind === 'queue'" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 7v5l3 2" />
            </svg>
            <svg v-else width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 19V5M5 12l7-7 7 7" />
            </svg>
          </button>
        </div>
      </div>
    </div>

    <p v-if="draftError" class="composer-error" role="alert">{{ draftError }}</p>
  </div>
</template>

<style scoped>
.composer-shell {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.autocomplete-popup {
  position: absolute;
  right: 0;
  bottom: calc(100% + 8px);
  left: 0;
  z-index: 3;
  max-height: 240px;
  overflow-y: auto;
  padding: 4px;
  border: 1px solid var(--default-border);
  background: var(--default-box-color);
  box-shadow: 0 8px 24px color-mix(in srgb, var(--art-gray-900) 10%, transparent);
}

.popup-empty {
  padding: 8px 12px;
  color: var(--art-gray-500);
  font-size: 12px;
}

.popup-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 12px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--art-gray-800);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.popup-item:hover,
.popup-item.is-active {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.popup-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.popup-cmd {
  flex-shrink: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-weight: 600;
  color: var(--theme-color);
}

.popup-desc {
  color: var(--art-gray-600);
}

.composer-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid var(--default-border);
  background: var(--default-box-color);
  transition: border-color 0.15s;
}

.composer-box:focus-within {
  border-color: var(--theme-color);
}

.snippets-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.snippet-chip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 2px 8px;
  border: 1px solid var(--art-card-border);
  border-radius: 6px;
  background: var(--art-gray-100);
  font-size: 12px;
  color: var(--art-gray-700);
}

.snippet-label {
  border: 0;
  background: transparent;
  color: inherit;
  font-size: 12px;
  cursor: pointer;
}

.snippet-remove {
  border: 0;
  background: transparent;
  color: var(--art-gray-500);
  cursor: pointer;
}

.snippet-remove:hover {
  color: var(--art-danger);
}

.snippet-pre {
  width: 100%;
  max-height: 120px;
  overflow: auto;
  margin: 4px 0 0;
  padding: 8px;
  border-radius: 4px;
  background: var(--default-box-color);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  white-space: pre-wrap;
}

.composer-textarea {
  width: 100%;
  min-height: 40px;
  max-height: 168px;
  padding: 4px 0;
  border: 0;
  outline: none;
  resize: none;
  background: transparent;
  color: var(--art-gray-900);
  font-family: inherit;
  font-size: 14px;
  line-height: 22px;
}

.composer-textarea::placeholder {
  color: var(--art-gray-500);
}

.composer-textarea:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.composer-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
}

.mode-switch {
  display: inline-flex;
  padding: 2px;
  border-radius: 6px;
  background: var(--art-gray-100);
  border: 1px solid var(--art-card-border);
}

.mode-btn {
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--art-gray-600);
  font-size: 12px;
  cursor: pointer;
}

.mode-btn.is-active {
  background: var(--default-box-color);
  color: var(--art-gray-900);
  font-weight: 500;
}

.mode-btn:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.auto-read-pill {
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--default-border);
  border-radius: 6px;
  background: transparent;
  color: var(--art-gray-600);
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}

.auto-read-pill.is-active {
  border-color: var(--theme-color);
  background: color-mix(in srgb, var(--theme-color) 12%, transparent);
  color: var(--theme-color);
  font-weight: 500;
}

.auto-read-pill:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.composer-hint {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--art-gray-500);
}

.composer-hint.is-warn {
  color: var(--art-warning);
  font-weight: 500;
}

.action-group {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.composer-stop-secondary {
  height: 32px;
  padding: 0 8px;
  border: 1px solid var(--default-border);
  border-radius: 6px;
  background: var(--default-box-color);
  color: var(--art-danger);
  font-size: 12px;
  cursor: pointer;
}

.composer-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  border: 0;
  border-radius: 8px;
  background: var(--theme-color);
  color: var(--art-color);
  cursor: pointer;
  transition: opacity 0.15s;
}

.composer-action-btn.is-stop {
  background: var(--art-danger);
}

.composer-action-btn.is-queue {
  background: var(--art-gray-800);
}

.composer-action-btn:hover:not(:disabled) {
  opacity: 0.9;
}

.composer-action-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.composer-error {
  margin: 0;
  color: var(--art-danger);
  font-size: 12px;
}
</style>
