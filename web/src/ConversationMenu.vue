<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'

defineOptions({ name: 'ConversationMenu' })

interface SessionItem {
  id: string
  title: string
}

type Command =
  | { type: 'sessions' }
  | { type: 'create'; title: string }
  | { type: 'select'; id: string }
  | { type: 'rename'; id: string; title: string }
  | { type: 'delete'; id: string }
  | { type: 'reset' }

type PendingCommand = Exclude<Command, { type: 'reset' }>
type PendingKind = PendingCommand['type']

const props = defineProps<{
  items: SessionItem[]
  active: string
  disabled: boolean
  status: string
  error: string
  pending: boolean
}>()

const emit = defineEmits<{ command: [payload: Command] }>()

const MAX_TITLE_POINTS = 60
const CONTROL_RE = /\p{Cc}/u

const open = ref(false)
const view = ref<'list' | 'create' | 'rename' | 'delete'>('list')
const formTitle = ref('')
const formError = ref('')
const renameId = ref('')
const deleteTarget = ref<SessionItem | null>(null)
const awaiting = ref<{ kind: PendingKind; sawPending: boolean; seq: number } | null>(null)
let actionSeq = 0

const locked = computed(() => props.disabled || props.pending || awaiting.value !== null)
const closable = computed(() => !props.pending && (props.disabled || awaiting.value === null))
const busyKind = computed(() => awaiting.value?.kind ?? null)
const activeTitle = computed(() => {
  const current = props.items.find((item) => item.id === props.active)
  return current ? current.title : props.active || '会话'
})
const titleCount = computed(() => codePointLength(formTitle.value.trim()))
const dialogTitle = computed(() => {
  if (view.value === 'create') return '新建会话'
  if (view.value === 'rename') return '重命名会话'
  if (view.value === 'delete') return '删除会话'
  return '会话管理'
})
const statusTone = computed(() => {
  const text = props.status.toLowerCase()
  if (/已连接|回复中|发送中|停止中|ready|connected/.test(text)) return 'success'
  if (/连接中|占用|重连|connecting|occupied/.test(text)) return 'warning'
  if (/断开|异常|错误|失效|offline|error|unauthorized/.test(text)) return 'danger'
  return 'neutral'
})

function codePointLength(value: string): number {
  return Array.from(value).length
}

function validateTitle(raw: string): { ok: true; title: string } | { ok: false; error: string } {
  const title = raw.trim()
  if (!title) return { ok: false, error: '会话标题不能为空。' }
  if (CONTROL_RE.test(title)) return { ok: false, error: '会话标题不能包含控制字符。' }
  if (codePointLength(title) > MAX_TITLE_POINTS) {
    return { ok: false, error: '会话标题不能超过 60 个字符。' }
  }
  return { ok: true, title }
}

function defaultTitle(): string {
  const used = new Set(props.items.map((item) => item.title.trim()))
  for (let index = 2; index <= props.items.length + 2; index += 1) {
    const candidate = `对话 ${index}`
    if (!used.has(candidate)) return candidate
  }
  return `对话 ${props.items.length + 2}`
}

function resetDialog(): void {
  view.value = 'list'
  formTitle.value = ''
  formError.value = ''
  renameId.value = ''
  deleteTarget.value = null
}

function openList(): void {
  if (locked.value) return
  formError.value = ''
  view.value = 'list'
  open.value = true
}

function openCreate(): void {
  if (locked.value) return
  startCreate()
  open.value = true
}

function startCreate(): void {
  if (locked.value) return
  renameId.value = ''
  deleteTarget.value = null
  formError.value = ''
  formTitle.value = defaultTitle()
  view.value = 'create'
}

function startRename(item: SessionItem): void {
  if (locked.value) return
  renameId.value = item.id
  deleteTarget.value = null
  formError.value = ''
  formTitle.value = item.title
  view.value = 'rename'
}

function startDelete(item: SessionItem): void {
  if (locked.value || item.id === 'main') return
  deleteTarget.value = { id: item.id, title: item.title }
  formError.value = ''
  view.value = 'delete'
}

function backToList(): void {
  if (!closable.value) return
  formError.value = ''
  deleteTarget.value = null
  renameId.value = ''
  view.value = 'list'
}

function closeDialog(): void {
  if (!closable.value) return
  open.value = false
}

function finish(kind: PendingKind): void {
  awaiting.value = null
  if (props.error || formError.value) return
  nextTick(() => {
    if (props.error || formError.value) return
    if (kind === 'select' || kind === 'create') {
      open.value = false
      return
    }
    if (kind === 'rename' || kind === 'delete') {
      formError.value = ''
      deleteTarget.value = null
      renameId.value = ''
      formTitle.value = ''
      view.value = 'list'
    }
  })
}

function dispatch(command: PendingCommand): void {
  if (locked.value) return
  const seq = ++actionSeq
  awaiting.value = { kind: command.type, sawPending: false, seq }
  emit('command', command)
  nextTick(() => {
    const current = awaiting.value
    if (current && current.seq === seq && !current.sawPending && !props.pending) awaiting.value = null
  })
}

function refreshSessions(): void {
  if (locked.value) return
  formError.value = ''
  dispatch({ type: 'sessions' })
}

function selectSession(item: SessionItem): void {
  if (locked.value || item.id === props.active) return
  dispatch({ type: 'select', id: item.id })
}

function onTitleEnter(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return
  submitForm()
}

function submitForm(): void {
  if (locked.value) return
  const result = validateTitle(formTitle.value)
  if (!result.ok) {
    formError.value = result.error
    return
  }
  formError.value = ''
  if (view.value === 'create') {
    dispatch({ type: 'create', title: result.title })
  } else if (view.value === 'rename') {
    if (!renameId.value) {
      formError.value = '未选择要重命名的会话。'
      return
    }
    dispatch({ type: 'rename', id: renameId.value, title: result.title })
  }
}

function confirmDelete(): void {
  if (locked.value || !deleteTarget.value) return
  dispatch({ type: 'delete', id: deleteTarget.value.id })
}

function resetCurrent(): void {
  if (locked.value) return
  emit('command', { type: 'reset' })
  open.value = false
}

watch(() => props.pending, (pending) => {
  const current = awaiting.value
  if (!current) return
  if (pending) {
    current.sawPending = true
    return
  }
  if (!current.sawPending) return
  finish(current.kind)
})

watch(() => props.error, (error) => {
  if (!error || !awaiting.value) return
  awaiting.value = null
})
</script>

<template>
  <div class="conversation-menu flex-1 min-w-0">
    <div class="conv-bar">
      <span class="conv-brand" role="img" aria-label="Claude Code" title="Claude Code">
        <span class="conv-mark" aria-hidden="true">&gt;_</span>
        <span class="conv-brand-text" aria-hidden="true">Claude Code</span>
      </span>
      <span v-if="status" class="conv-status" role="status" aria-live="polite" :title="status">
        <span class="conv-dot" :class="`is-${statusTone}`" aria-hidden="true"></span>
        <span class="conv-status-text">{{ status }}</span>
      </span>
      <button
        type="button"
        class="conv-trigger"
        :disabled="locked"
        aria-haspopup="dialog"
        :aria-expanded="open ? 'true' : 'false'"
        title="打开会话列表"
        @click="openList"
      >
        <span class="conv-trigger-title">{{ activeTitle }}</span>
        <svg class="conv-chevron" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
      <ElButton class="conv-new" size="small" type="primary" plain :disabled="locked" @click="openCreate">新建</ElButton>
    </div>

    <ElDialog
      v-model="open"
      :title="dialogTitle"
      width="520px"
      align-center
      append-to-body
      class="conv-dialog"
      :close-on-click-modal="closable"
      :close-on-press-escape="closable"
      :show-close="closable"
      @closed="resetDialog"
    >
      <div class="conv-body">
        <p v-if="error" role="alert" class="conv-error">{{ error }}</p>

        <template v-if="view === 'list'">
          <div class="conv-toolbar">
            <span class="conv-count">共 {{ items.length }} 个会话</span>
            <div class="conv-toolbar-actions">
              <ElButton size="small" :loading="busyKind === 'sessions'" :disabled="locked" @click="refreshSessions">刷新</ElButton>
              <ElButton size="small" type="primary" plain :disabled="locked" @click="startCreate">新建</ElButton>
            </div>
          </div>
          <div v-if="!items.length" class="conv-empty">暂无会话记录</div>
          <div v-else class="conv-list" role="list">
            <div
              v-for="item in items"
              :key="item.id"
              class="conv-item"
              :class="{ 'is-current': item.id === active }"
              role="listitem"
            >
              <div class="conv-item-head">
                <span class="conv-item-title">{{ item.title }}</span>
                <span v-if="item.id === active" class="conv-tag">当前</span>
              </div>
              <div class="conv-item-actions">
                <ElButton v-if="item.id !== active" size="small" :disabled="locked" @click="selectSession(item)">切换</ElButton>
                <ElButton size="small" :disabled="locked" @click="startRename(item)">重命名</ElButton>
                <ElButton v-if="item.id === active" size="small" type="warning" plain title="清空当前会话" :disabled="locked" @click="resetCurrent">清空当前会话</ElButton>
                <ElButton
                  size="small"
                  type="danger"
                  plain
                  :title="item.id === 'main' ? '主会话不可删除' : '删除会话记录'"
                  :disabled="locked || item.id === 'main'"
                  @click="startDelete(item)"
                >删除</ElButton>
              </div>
            </div>
          </div>
        </template>

        <div v-else-if="view === 'create' || view === 'rename'" class="conv-form">
          <label class="conv-label" for="conv-title-input">会话标题</label>
          <ElInput
            id="conv-title-input"
            v-model="formTitle"
            class="conv-input"
            type="text"
            autocomplete="off"
            placeholder="输入会话标题"
            aria-label="会话标题"
            :disabled="locked"
            @input="formError = ''"
            @keydown.enter="onTitleEnter"
          />
          <div class="conv-field-meta">
            <span>最多 60 个字符</span>
            <span :class="{ 'is-over': titleCount > MAX_TITLE_POINTS }">{{ titleCount }} / 60</span>
          </div>
          <p v-if="formError" role="alert" class="conv-error">{{ formError }}</p>
        </div>

        <div v-else-if="view === 'delete'" class="conv-delete">
          <p class="conv-confirm">确认删除会话「{{ deleteTarget?.title }}」吗？</p>
          <p class="conv-hint">仅删除远栖工作台的会话记录，不会清除 Claude Code CLI 的本地对话记录。</p>
        </div>
      </div>

      <template #footer>
        <div class="conv-footer">
          <template v-if="view === 'list'">
            <ElButton :disabled="!closable" @click="closeDialog">关闭</ElButton>
          </template>
          <template v-else-if="view === 'create' || view === 'rename'">
            <ElButton :disabled="!closable" @click="backToList">取消</ElButton>
            <ElButton type="primary" :loading="busyKind === view" :disabled="locked" @click="submitForm">
              {{ view === 'create' ? '创建' : '保存' }}
            </ElButton>
          </template>
          <template v-else-if="view === 'delete'">
            <ElButton :disabled="!closable" @click="backToList">取消</ElButton>
            <ElButton type="danger" :loading="busyKind === 'delete'" :disabled="locked || !deleteTarget" @click="confirmDelete">确认删除</ElButton>
          </template>
        </div>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.conversation-menu {
  height: 40px;
  min-width: 0;
}

.conv-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  min-width: 0;
}

.conv-brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  min-width: 0;
}

.conv-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  font-weight: 500;
  color: var(--theme-color);
  background: var(--art-gray-200);
  border-radius: 6px;
}

.conv-brand-text {
  font-size: 14px;
  font-weight: 500;
  color: var(--art-gray-900);
  white-space: nowrap;
}

.conv-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--art-gray-600);
}

.conv-status-text {
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.conv-dot {
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  background: var(--art-gray-500);
  border-radius: 50%;
}

.conv-dot.is-success {
  background: var(--art-success);
}

.conv-dot.is-warning {
  background: var(--art-warning);
}

.conv-dot.is-danger {
  background: var(--art-danger);
}

.conv-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 1 1 auto;
  min-width: 0;
  height: 32px;
  padding: 0 8px;
  font: inherit;
  font-size: 14px;
  color: var(--art-gray-900);
  cursor: pointer;
  background: var(--default-box-color);
  border: 1px solid var(--default-border);
  border-radius: calc(var(--custom-radius) / 3 + 2px);
  transition: background-color 0.2s, border-color 0.2s;
}

.conv-trigger:hover:not(:disabled) {
  background: var(--art-hover-color);
}

.conv-trigger:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.conv-trigger:focus-visible {
  outline: 2px solid var(--theme-color);
  outline-offset: 2px;
}

.conv-trigger-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.conv-chevron {
  flex-shrink: 0;
  color: var(--art-gray-600);
  transition: transform 0.2s;
}

.conv-trigger[aria-expanded='true'] .conv-chevron {
  transform: rotate(180deg);
}

.conv-new {
  flex-shrink: 0;
  height: 32px;
  padding: 0 12px;
}

.conv-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.conv-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.conv-count {
  font-size: 12px;
  color: var(--art-gray-600);
}

.conv-toolbar-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.conv-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.conv-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 8px 12px;
  background: var(--default-box-color);
  border: 1px solid var(--art-card-border);
  border-radius: calc(var(--custom-radius) / 2 + 2px);
}

.conv-item.is-current {
  background: color-mix(in srgb, var(--theme-color) 8%, var(--default-box-color));
  border-color: color-mix(in srgb, var(--theme-color) 48%, var(--art-card-border));
}

.conv-item-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 140px;
  min-width: 0;
}

.conv-item-title {
  min-width: 0;
  font-size: 14px;
  line-height: 1.4;
  color: var(--art-gray-900);
  overflow-wrap: anywhere;
  word-break: break-word;
}

.conv-tag {
  flex-shrink: 0;
  padding: 4px 8px;
  font-size: 12px;
  line-height: 1.4;
  color: color-mix(in srgb, var(--theme-color) 65%, var(--art-gray-900));
  background: color-mix(in srgb, var(--theme-color) 12%, transparent);
  border-radius: 4px;
}

.conv-item-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin-left: auto;
}

.conv-empty {
  padding: 20px 12px;
  font-size: 14px;
  color: var(--art-gray-600);
  text-align: center;
}

.conv-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.conv-label {
  font-size: 14px;
  color: var(--art-gray-800);
}

.conv-field-meta {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 4px 12px;
  font-size: 12px;
  color: var(--art-gray-600);
}

.conv-field-meta .is-over {
  color: var(--art-error);
}

.conv-error {
  margin: 0;
  padding: 8px 12px;
  font-size: 14px;
  line-height: 1.5;
  color: color-mix(in srgb, var(--art-error) 55%, var(--art-gray-900));
  background: color-mix(in srgb, var(--art-error) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--art-error) 30%, transparent);
  border-radius: calc(var(--custom-radius) / 2 + 2px);
  overflow-wrap: anywhere;
}

.conv-confirm {
  margin: 0;
  font-size: 14px;
  font-weight: 500;
  color: var(--art-gray-900);
  overflow-wrap: anywhere;
}

.conv-hint {
  margin: 0;
  font-size: 14px;
  line-height: 1.5;
  color: var(--art-gray-700);
  overflow-wrap: anywhere;
}

.conv-footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

@media (max-width: 768px) {
  .conv-input :deep(.el-input__inner) {
    font-size: 16px;
  }
}

@media (max-width: 640px) {
  .conv-bar {
    gap: 4px;
  }

  .conv-brand-text {
    display: none;
  }

  .conv-status-text {
    max-width: 64px;
  }

  .conv-new {
    padding: 0 8px;
  }
}

@media (max-width: 480px) {
  .conv-status-text {
    max-width: 48px;
  }
}
</style>

<style>
.conv-dialog {
  display: flex;
  flex-direction: column;
  max-width: calc(100vw - 32px);
  max-height: calc(100dvh - 24px);
}

.conv-dialog .el-dialog__header {
  flex-shrink: 0;
}

.conv-dialog .el-dialog__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.conv-dialog .el-dialog__footer {
  flex-shrink: 0;
}

@media (max-width: 480px) {
  .conv-dialog {
    max-width: calc(100vw - 24px);
  }
}
</style>
