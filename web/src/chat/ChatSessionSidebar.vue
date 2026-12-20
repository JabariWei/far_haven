<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { MenuCommand, SessionItem } from '../chat-protocol'
import type { ConnState } from './useChatStream'

defineOptions({ name: 'ChatSessionSidebar' })

const MAX_TITLE_POINTS = 60
const CONTROL_RE = /\p{Cc}/u

const props = withDefaults(
  defineProps<{
    sessions: SessionItem[]
    activeSession: string
    statusLabel: string
    connState: ConnState
    disabled: boolean
    pending: boolean
    error: string
    turnActive: boolean
    mobileDrawer?: boolean
  }>(),
  { mobileDrawer: false }
)

const emit = defineEmits<{
  command: [payload: MenuCommand]
  reconnect: []
  close: []
}>()

const search = ref('')
const dialogOpen = ref(false)
const dialogMode = ref<'create' | 'rename' | 'delete' | 'reset'>('create')
const formTitle = ref('')
const formError = ref('')
const targetItem = ref<SessionItem | null>(null)

const filteredSessions = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return props.sessions
  return props.sessions.filter((item) => item.title.toLowerCase().includes(q) || item.id.includes(q))
})

const statusDotClass = computed(() => {
  if (props.connState === 'ready') return props.turnActive ? 'is-busy' : 'is-ready'
  if (props.connState === 'connecting') return 'is-connecting'
  return 'is-error'
})

const dialogTitle = computed(() => {
  if (dialogMode.value === 'create') return '新建会话'
  if (dialogMode.value === 'rename') return '重命名会话'
  if (dialogMode.value === 'delete') return '删除会话'
  return '清空当前会话'
})

function defaultTitle(): string {
  const used = new Set(props.sessions.map((item) => item.title.trim()))
  for (let i = 2; i <= props.sessions.length + 2; i += 1) {
    const candidate = `对话 ${i}`
    if (!used.has(candidate)) return candidate
  }
  return `对话 ${props.sessions.length + 2}`
}

function validateTitle(raw: string): { ok: true; title: string } | { ok: false; error: string } {
  const title = raw.trim()
  if (!title) return { ok: false, error: '会话标题不能为空。' }
  if (CONTROL_RE.test(title)) return { ok: false, error: '会话标题不能包含控制字符。' }
  if (Array.from(title).length > MAX_TITLE_POINTS) return { ok: false, error: '会话标题不能超过 60 个字符。' }
  return { ok: true, title }
}

function openCreate() {
  if (props.disabled) return
  dialogMode.value = 'create'
  formTitle.value = defaultTitle()
  formError.value = ''
  targetItem.value = null
  dialogOpen.value = true
}

function openRename(item: SessionItem) {
  if (props.disabled) return
  dialogMode.value = 'rename'
  formTitle.value = item.title
  formError.value = ''
  targetItem.value = item
  dialogOpen.value = true
}

function openDelete(item: SessionItem) {
  if (props.disabled || item.id === 'main') return
  dialogMode.value = 'delete'
  formError.value = ''
  targetItem.value = item
  dialogOpen.value = true
}

function openReset() {
  if (props.disabled) return
  dialogMode.value = 'reset'
  formError.value = ''
  targetItem.value = null
  dialogOpen.value = true
}

function selectSession(id: string) {
  if (props.disabled || id === props.activeSession) {
    if (props.mobileDrawer) emit('close')
    return
  }
  emit('command', { type: 'select', id })
  if (props.mobileDrawer) emit('close')
}

function submitDialog() {
  if (dialogMode.value === 'create') {
    const check = validateTitle(formTitle.value)
    if (!check.ok) {
      formError.value = check.error
      return
    }
    emit('command', { type: 'create', title: check.title })
    dialogOpen.value = false
    if (props.mobileDrawer) emit('close')
    return
  }
  if (dialogMode.value === 'rename' && targetItem.value) {
    const check = validateTitle(formTitle.value)
    if (!check.ok) {
      formError.value = check.error
      return
    }
    emit('command', { type: 'rename', id: targetItem.value.id, title: check.title })
    dialogOpen.value = false
    return
  }
  if (dialogMode.value === 'delete' && targetItem.value) {
    emit('command', { type: 'delete', id: targetItem.value.id })
    dialogOpen.value = false
    return
  }
  if (dialogMode.value === 'reset') {
    emit('command', { type: 'reset' })
    dialogOpen.value = false
  }
}

watch(
  () => props.error,
  (val) => {
    if (dialogOpen.value && val) formError.value = val
  }
)
</script>

<template>
  <aside class="session-sidebar" :class="{ 'is-drawer': mobileDrawer }" aria-label="会话列表">
    <header class="sidebar-head">
      <div class="head-title-wrap">
        <span class="status-dot" :class="statusDotClass" aria-hidden="true"></span>
        <span class="sidebar-title">会话</span>
        <span class="sidebar-count">{{ sessions.length }}</span>
      </div>
      <div class="head-actions">
        <button
          type="button"
          class="sidebar-icon-btn"
          :disabled="disabled"
          aria-label="新建会话"
          title="新建会话"
          @click="openCreate"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
        <button
          type="button"
          class="sidebar-icon-btn"
          aria-label="收起会话栏"
          title="收起会话栏"
          @click="emit('close')"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m15 18-6-6 6-6" />
          </svg>
        </button>
      </div>
    </header>

    <div v-if="sessions.length >= 4" class="sidebar-search">
      <ElInput v-model="search" placeholder="筛选会话…" size="small" clearable aria-label="筛选会话" />
    </div>

    <p v-if="error" class="sidebar-error" role="alert">{{ error }}</p>

    <ul class="session-list" role="listbox" aria-label="对话会话">
      <li
        v-for="item in filteredSessions"
        :key="item.id"
        class="session-row"
        :class="{ 'is-active': item.id === activeSession }"
      >
        <button
          type="button"
          class="session-select"
          role="option"
          :aria-selected="item.id === activeSession"
          :disabled="disabled && item.id !== activeSession"
          @click="selectSession(item.id)"
        >
          <span
            v-if="item.id === activeSession && turnActive"
            class="row-busy-dot"
            aria-label="回复中"
          ></span>
          <span class="session-name" :title="item.title">{{ item.title }}</span>
          <span v-if="item.id === 'main'" class="main-tag">主</span>
        </button>
        <div class="row-actions">
          <button
            type="button"
            class="row-icon-btn"
            :disabled="disabled"
            aria-label="重命名会话"
            title="重命名"
            @click.stop="openRename(item)"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
            </svg>
          </button>
          <button
            v-if="item.id !== 'main'"
            type="button"
            class="row-icon-btn is-danger"
            :disabled="disabled"
            aria-label="删除会话"
            title="删除"
            @click.stop="openDelete(item)"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
            </svg>
          </button>
        </div>
      </li>
      <li v-if="filteredSessions.length === 0" class="session-empty">未找到匹配会话</li>
    </ul>

    <footer class="sidebar-foot">
      <span class="foot-status">{{ statusLabel }}</span>
      <button
        v-if="connState === 'offline' || connState === 'error'"
        type="button"
        class="foot-action"
        @click="emit('reconnect')"
      >
        重连
      </button>
      <button
        v-else
        type="button"
        class="foot-action"
        :disabled="disabled"
        @click="openReset"
      >
        清空当前
      </button>
    </footer>

    <ElDialog
      v-model="dialogOpen"
      :title="dialogTitle"
      width="440px"
      align-center
      append-to-body
    >
      <template v-if="dialogMode === 'create' || dialogMode === 'rename'">
        <label class="dialog-label" for="fh-session-title">会话标题（1–60 字符）</label>
        <ElInput
          id="fh-session-title"
          v-model="formTitle"
          maxlength="60"
          placeholder="输入会话标题"
          @keydown.enter.prevent="submitDialog"
        />
      </template>
      <p v-else-if="dialogMode === 'delete'" class="dialog-copy">
        确定删除会话「{{ targetItem?.title }}」吗？删除后历史消息不可恢复。
      </p>
      <p v-else class="dialog-copy">
        确定清空当前会话的全部消息吗？此操作不可撤销。
      </p>
      <p v-if="formError" class="dialog-error" role="alert">{{ formError }}</p>
      <template #footer>
        <div class="flex justify-end gap-2">
          <ElButton @click="dialogOpen = false">取消</ElButton>
          <ElButton
            :type="dialogMode === 'delete' || dialogMode === 'reset' ? 'danger' : 'primary'"
            :loading="pending"
            @click="submitDialog"
          >
            {{ dialogMode === 'delete' ? '删除' : dialogMode === 'reset' ? '清空' : '确定' }}
          </ElButton>
        </div>
      </template>
    </ElDialog>
  </aside>
</template>

<style scoped>
.session-sidebar {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  border-right: 1px solid var(--art-card-border);
  background: var(--art-gray-100);
}

.session-sidebar.is-drawer {
  border-right: 0;
  background: var(--default-box-color);
}

.sidebar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 44px;
  padding: 0 8px 0 12px;
  border-bottom: 1px solid var(--art-card-border);
}

.head-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.status-dot {
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--art-gray-400);
}

.status-dot.is-ready { background: var(--art-success); }
.status-dot.is-busy,
.status-dot.is-connecting { background: var(--theme-color); animation: sb-pulse 1.2s ease-in-out infinite; }
.status-dot.is-error { background: var(--art-danger); }

.sidebar-title {
  font-size: 14px;
  font-weight: 500;
  color: var(--art-gray-900);
}

.sidebar-count {
  padding: 0 6px;
  border-radius: 9999px;
  background: var(--art-gray-200);
  color: var(--art-gray-600);
  font-size: 12px;
  line-height: 18px;
}

.head-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.sidebar-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--art-gray-700);
  cursor: pointer;
}

.sidebar-icon-btn:hover:not(:disabled) {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.sidebar-icon-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.sidebar-search {
  padding: 8px 12px 4px;
}

.sidebar-error {
  margin: 4px 12px 0;
  color: var(--art-danger);
  font-size: 12px;
}

.session-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1 1 0%;
  min-height: 0;
  overflow-y: auto;
  margin: 0;
  padding: 8px;
  list-style: none;
}

.session-row {
  display: flex;
  align-items: center;
  gap: 4px;
  border-radius: 6px;
  transition: background-color 0.15s;
}

.session-row:hover {
  background: var(--art-hover-color);
}

.session-row.is-active {
  background: color-mix(in srgb, var(--theme-color) 12%, transparent);
}

.session-select {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
  height: 36px;
  padding: 0 8px;
  border: 0;
  background: transparent;
  color: var(--art-gray-800);
  font-size: 14px;
  text-align: left;
  cursor: pointer;
}

.session-row.is-active .session-select {
  color: var(--art-gray-900);
  font-weight: 500;
}

.row-busy-dot {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--theme-color);
  animation: sb-pulse 1.2s ease-in-out infinite;
}

.session-name {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.main-tag {
  flex-shrink: 0;
  padding: 0 4px;
  border-radius: 4px;
  background: var(--art-gray-200);
  color: var(--art-gray-600);
  font-size: 10px;
  line-height: 16px;
}

.row-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  padding-right: 4px;
  opacity: 0;
  transition: opacity 0.15s;
}

.session-row:hover .row-actions,
.session-row:focus-within .row-actions,
.session-row.is-active .row-actions {
  opacity: 1;
}

.row-icon-btn {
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

.row-icon-btn:hover:not(:disabled) {
  background: var(--default-box-color);
  color: var(--art-gray-900);
}

.row-icon-btn.is-danger:hover:not(:disabled) {
  color: var(--art-danger);
}

.session-empty {
  padding: 16px 8px;
  text-align: center;
  font-size: 12px;
  color: var(--art-gray-500);
}

.sidebar-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 40px;
  padding: 0 12px;
  border-top: 1px solid var(--art-card-border);
  font-size: 12px;
  color: var(--art-gray-600);
}

.foot-status {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.foot-action {
  flex-shrink: 0;
  padding: 2px 8px;
  border: 1px solid var(--default-border);
  border-radius: 4px;
  background: var(--default-box-color);
  color: var(--art-gray-800);
  font-size: 12px;
  cursor: pointer;
}

.foot-action:hover:not(:disabled) {
  background: var(--art-hover-color);
}

.foot-action:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.dialog-label {
  display: block;
  margin-bottom: 8px;
  font-size: 14px;
  color: var(--art-gray-800);
}

.dialog-copy {
  margin: 0;
  font-size: 14px;
  color: var(--art-gray-800);
  line-height: 22px;
}

.dialog-error {
  margin: 8px 0 0;
  color: var(--art-danger);
  font-size: 12px;
}

@media (hover: none) {
  .row-actions { opacity: 1; }
}

@keyframes sb-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}
</style>
