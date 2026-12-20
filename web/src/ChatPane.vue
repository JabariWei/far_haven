<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { EXAMPLE_MARKDOWN } from './content/example'
import type { ChatStreamController } from './chat/useChatStream'
import { useTranscriptScroll } from './chat/useTranscriptScroll'
import { useWorkspaceFilesIndex } from './chat/useWorkspaceFilesIndex'
import ChatTurnView from './chat/ChatTurnView.vue'
import ChatPermissionDock from './chat/ChatPermissionDock.vue'
import ChatQueueStrip from './chat/ChatQueueStrip.vue'
import ChatComposer from './chat/ChatComposer.vue'

defineOptions({ name: 'ChatPane' })

const MessageContent = defineAsyncComponent(() => import('./content/MessageContent.vue'))

const STARTERS = [
  '帮我梳理这个项目的目录结构和核心模块',
  '检查当前 Git 变更并总结主要改动',
  '定位并解释最近可能存在的性能或类型问题'
] as const

const props = withDefaults(
  defineProps<{
    name: string
    chat: ChatStreamController
    sidebarOpen?: boolean
    compact?: boolean
  }>(),
  { sidebarOpen: true, compact: false }
)

const emit = defineEmits<{
  'open-file': [path: string]
  'open-panel': [panel: 'files' | 'git' | 'preview' | 'terminal']
  'toggle-sidebar': []
}>()

const scrollerRef = ref<HTMLElement | null>(null)
const composerRef = ref<InstanceType<typeof ChatComposer> | null>(null)
const showExample = ref(false)
const copyState = ref<{ key: string; ok: boolean } | null>(null)
const resetDialogOpen = ref(false)
const createDialogOpen = ref(false)
const newSessionTitle = ref('')
const newSessionError = ref('')
let copyTimer = 0

const nameRef = computed(() => props.name)
const filesIndex = useWorkspaceFilesIndex(nameRef)

const activeTurnId = computed(() => {
  const list = props.chat.turns.value
  return list.length > 0 ? list[list.length - 1].id : null
})

const scroll = useTranscriptScroll({
  scrollerRef,
  activeTurnElGetter: () => {
    const root = scrollerRef.value
    const id = activeTurnId.value
    if (!root || !id) return null
    return root.querySelector<HTMLElement>(`[data-turn-id="${id}"]`)
  },
  isStreaming: () => props.chat.streamingKey.value !== null || props.chat.turnActive.value,
  paused: () => showExample.value
})

watch(
  () => props.chat.contentTick.value,
  () => {
    scroll.notifyContent(props.chat.contentInstant.value)
  }
)

watch(
  () => props.chat.resetTick.value,
  () => {
    showExample.value = false
    scroll.resetScroll()
  }
)

watch(
  () => props.chat.turns.value.length,
  (len) => {
    if (len > 0 && showExample.value) {
      showExample.value = false
    }
  }
)

const statusDotClass = computed(() => {
  const st = props.chat.state.value
  if (st === 'ready') return props.chat.turnActive.value ? 'is-busy' : 'is-ready'
  if (st === 'connecting') return 'is-connecting'
  return 'is-error'
})

const showReconnect = computed(
  () =>
    props.chat.state.value === 'offline' ||
    props.chat.state.value === 'error' ||
    props.chat.remoteBusy.value
)

const bannerMessage = computed(() => {
  const st = props.chat.state.value
  if (st === 'ready' || st === 'connecting') return ''
  return props.chat.note.value || '连接暂不可用，正在尝试重连…'
})

const jumpVisible = computed(() => !showExample.value && (!scroll.stick.value || scroll.fresh.value))
const jumpLabel = computed(() => (scroll.fresh.value ? '有新内容 · 回到底部' : '↓ 回到底部'))

const draftModel = computed({
  get: () => props.chat.draft.value,
  set: (val: string) => {
    props.chat.draft.value = val
  }
})

const modeModel = computed({
  get: () => props.chat.mode.value,
  set: (val: 'chat' | 'tool') => {
    props.chat.setMode(val)
  }
})

const autoReadModel = computed({
  get: () => props.chat.autoRead.value,
  set: (val: boolean) => {
    props.chat.setAutoRead(val)
  }
})

function onSubmit(text: string) {
  showExample.value = false
  scroll.resetForNewTurn()
  const ok = props.chat.submit(text)
  if (ok) {
    props.chat.draft.value = ''
    scroll.jumpToBottom(true)
  }
}

function onQueue(text: string) {
  props.chat.enqueuePrompt(text)
}

function onReusePrompt(text: string) {
  props.chat.reusePrompt(text)
  void nextTick(() => composerRef.value?.focus())
}

function onStarterClick(text: string) {
  props.chat.draft.value = text
  void nextTick(() => composerRef.value?.focus())
}

async function onCopy(payload: { key: string; text: string }) {
  let ok = false
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(payload.text)
      ok = true
    }
  } catch {
    ok = false
  }
  copyState.value = { key: payload.key, ok }
  if (copyTimer) window.clearTimeout(copyTimer)
  copyTimer = window.setTimeout(() => {
    copyState.value = null
    copyTimer = 0
  }, 2400)
}

function openCreateDialog() {
  const used = new Set(props.chat.sessions.value.map((item) => item.title.trim()))
  let candidate = `对话 ${props.chat.sessions.value.length + 1}`
  for (let i = 2; i <= props.chat.sessions.value.length + 2; i += 1) {
    const next = `对话 ${i}`
    if (!used.has(next)) {
      candidate = next
      break
    }
  }
  newSessionTitle.value = candidate
  newSessionError.value = ''
  createDialogOpen.value = true
}

function confirmCreateSession() {
  const title = newSessionTitle.value.trim()
  if (!title) {
    newSessionError.value = '会话标题不能为空。'
    return
  }
  if (Array.from(title).length > 60) {
    newSessionError.value = '会话标题不能超过 60 个字符。'
    return
  }
  const ok = props.chat.sendMenuCommand({ type: 'create', title })
  if (ok) createDialogOpen.value = false
  else newSessionError.value = props.chat.menuError.value || '创建会话失败'
}

function confirmResetSession() {
  const ok = props.chat.requestReset(() => {
    resetDialogOpen.value = false
  })
  if (!ok && props.chat.resetError.value) {
    return
  }
}

function onSlashCommand(cmd: string) {
  switch (cmd) {
    case 'clear':
      if (props.chat.canReset.value) resetDialogOpen.value = true
      break
    case 'new':
      if (!props.chat.menuDisabled.value) openCreateDialog()
      break
    case 'mode':
      if (props.chat.canChooseMode.value) {
        props.chat.setMode(props.chat.mode.value === 'tool' ? 'chat' : 'tool')
      }
      break
    case 'files':
      emit('open-panel', 'files')
      break
    case 'git':
      emit('open-panel', 'git')
      break
    case 'preview':
      emit('open-panel', 'preview')
      break
    case 'terminal':
      emit('open-panel', 'terminal')
      break
  }
}

function openExample() {
  showExample.value = true
  scroll.resetScroll()
}

function closeExample() {
  showExample.value = false
  scroll.jumpToBottom(true)
}

onMounted(() => {
  scroll.jumpToBottom(true)
})

onBeforeUnmount(() => {
  if (copyTimer) window.clearTimeout(copyTimer)
})
</script>

<template>
  <section class="chat-pane" :class="{ 'is-compact': compact }" aria-label="AI 对话工作区">
    <header v-if="!compact" class="chat-bar">
      <button
        type="button"
        class="bar-icon-btn"
        :aria-label="sidebarOpen ? '收起会话栏' : '展开会话栏'"
        :title="sidebarOpen ? '收起会话栏' : '展开会话栏'"
        @click="emit('toggle-sidebar')"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M9 4v16" />
        </svg>
      </button>

      <div class="bar-title-group">
        <h2 class="bar-title" :title="chat.activeSessionTitle.value">
          {{ chat.activeSessionTitle.value }}
        </h2>
        <span class="bar-status">
          <span class="bar-status-dot" :class="statusDotClass" aria-hidden="true"></span>
          <span>{{ chat.statusLabel.value }}</span>
        </span>
      </div>

      <div class="bar-actions">
        <button
          v-if="showReconnect"
          type="button"
          class="bar-btn"
          @click="chat.connect(true)"
        >
          重连
        </button>
        <button
          type="button"
          class="bar-btn"
          :disabled="!chat.canReset.value"
          @click="resetDialogOpen = true"
        >
          清空
        </button>
        <button
          type="button"
          class="bar-btn is-primary"
          :disabled="chat.menuDisabled.value"
          @click="openCreateDialog"
        >
          新建
        </button>
      </div>
    </header>

    <div v-if="bannerMessage" class="chat-banner">
      <ElAlert
        :type="chat.state.value === 'unauthorized' ? 'error' : 'warning'"
        :title="bannerMessage"
        :closable="false"
        show-icon
      />
    </div>
    <div v-if="chat.remoteBusy.value" class="chat-banner">
      <ElAlert
        type="warning"
        title="当前会话正在其他窗口回复中，完成后可点击重连刷新。"
        :closable="false"
        show-icon
      />
    </div>
    <div v-if="chat.chatError.value" class="chat-banner">
      <ElAlert
        type="error"
        :title="chat.chatError.value"
        closable
        show-icon
        @close="chat.clearChatError()"
      />
    </div>

    <div class="chat-stage">
      <div
        ref="scrollerRef"
        class="chat-scroll"
        role="log"
        aria-live="polite"
        aria-label="对话记录"
        @scroll="scroll.onScroll"
      >
        <div v-if="showExample" class="example-wrap">
          <div class="example-bar art-card-xs">
            <span>本地 Markdown 与数据视图排版示例</span>
            <button type="button" class="bar-btn" @click="closeExample">关闭示例</button>
          </div>
          <MessageContent :source="EXAMPLE_MARKDOWN" :streaming="false" />
        </div>

        <div v-else-if="chat.sessionLoading.value && !chat.hasAnyMessages.value" class="empty-state">
          <span class="loading-spinner" aria-hidden="true"></span>
          <p class="empty-sub">正在加载会话记录…</p>
        </div>

        <div v-else-if="!chat.hasAnyMessages.value" class="empty-state">
          <div class="empty-hero">
            <div class="empty-badge" aria-hidden="true">C</div>
            <h3 class="empty-title">开始与 Claude 协作</h3>
            <p class="empty-sub">
              支持 <strong>@文件</strong> 引用项目代码、<strong>/命令</strong> 快捷操作工作台，切换为<strong>工具模式</strong>可审批读写与终端命令。
            </p>
          </div>

          <div class="starter-grid">
            <button
              v-for="starter in STARTERS"
              :key="starter"
              type="button"
              class="starter-card art-card-xs"
              @click="onStarterClick(starter)"
            >
              {{ starter }}
            </button>
          </div>

          <button type="button" class="example-link" @click="openExample">
            查看 Markdown 与数据块排版示例
          </button>
        </div>

        <div v-else class="turn-list">
          <ChatTurnView
            v-for="(turn, idx) in chat.turns.value"
            :key="turn.id"
            :turn="turn"
            :is-active-turn="idx === chat.turns.value.length - 1"
            :turn-active="chat.turnActive.value"
            :cancelling="chat.cancelling.value"
            :pending-echo="chat.pendingEcho.value !== null"
            :disabled-ids="chat.disabledToolIds.value"
            :copied-key="copyState?.key ?? null"
            :copy-ok="copyState?.ok ?? false"
            @copy="onCopy"
            @reuse-prompt="onReusePrompt"
            @decision="chat.decideTool($event)"
            @open-file="emit('open-file', $event)"
          />
        </div>
      </div>

      <button
        v-if="jumpVisible"
        type="button"
        class="jump-btn"
        :class="{ 'is-fresh': scroll.fresh.value }"
        @click="scroll.jumpToBottom(false)"
      >
        {{ jumpLabel }}
      </button>
    </div>

    <footer class="chat-footer">
      <div class="footer-inner">
        <ChatPermissionDock
          :pending-tools="chat.pendingTools.value"
          :scrolled-up="scroll.scrolledUp.value"
          :disabled="chat.state.value !== 'ready' || chat.cancelling.value"
          @decision="chat.decideTool($event)"
          @open-file="emit('open-file', $event)"
        />
        <ChatQueueStrip
          :items="chat.queue.value"
          @remove="chat.removeQueued($event)"
          @move="chat.moveQueued($event.id, $event.dir)"
          @edit="chat.editQueued($event)"
        />
        <ChatComposer
          ref="composerRef"
          v-model="draftModel"
          v-model:mode="modeModel"
          v-model:auto-read="autoReadModel"
          :can-type="chat.canType.value"
          :can-choose-mode="chat.canChooseMode.value"
          :turn-active="chat.turnActive.value"
          :remote-busy="chat.remoteBusy.value"
          :cancelling="chat.cancelling.value"
          :state="chat.state.value"
          :session-loading="chat.sessionLoading.value"
          :resetting="chat.resetting.value"
          :compact="compact"
          :workspace-files="filesIndex.files.value"
          :files-loading="filesIndex.loading.value"
          :prompt-history="chat.promptHistory.value"
          @submit="onSubmit"
          @queue="onQueue"
          @cancel="chat.cancel()"
          @slash-command="onSlashCommand"
          @ensure-files="filesIndex.ensureIndexed()"
        />
      </div>
    </footer>

    <ElDialog v-model="resetDialogOpen" title="清空当前会话" width="440px" align-center append-to-body>
      <p class="dialog-copy">确定清空当前会话的全部消息吗？此操作不可撤销。</p>
      <p v-if="chat.resetError.value" class="dialog-error" role="alert">{{ chat.resetError.value }}</p>
      <template #footer>
        <div class="flex justify-end gap-2">
          <ElButton @click="resetDialogOpen = false">取消</ElButton>
          <ElButton type="danger" :loading="chat.resetting.value" @click="confirmResetSession">
            清空
          </ElButton>
        </div>
      </template>
    </ElDialog>

    <ElDialog v-model="createDialogOpen" title="新建会话" width="440px" align-center append-to-body>
      <label class="dialog-label" for="fh-new-chat-title">会话标题（1–60 字符）</label>
      <ElInput
        id="fh-new-chat-title"
        v-model="newSessionTitle"
        maxlength="60"
        placeholder="输入会话标题"
        @keydown.enter.prevent="confirmCreateSession"
      />
      <p v-if="newSessionError" class="dialog-error" role="alert">{{ newSessionError }}</p>
      <template #footer>
        <div class="flex justify-end gap-2">
          <ElButton @click="createDialogOpen = false">取消</ElButton>
          <ElButton type="primary" :loading="chat.menuPending.value" @click="confirmCreateSession">
            创建
          </ElButton>
        </div>
      </template>
    </ElDialog>
  </section>
</template>

<style scoped>
.chat-pane {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
  background: var(--default-box-color);
}

.chat-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 44px;
  flex-shrink: 0;
  padding: 0 12px;
  border-bottom: 1px solid var(--art-card-border);
  background: var(--default-box-color);
}

.bar-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--art-gray-700);
  cursor: pointer;
}

.bar-icon-btn:hover {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.bar-title-group {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  flex: 1;
}

.bar-title {
  min-width: 0;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 500;
  color: var(--art-gray-900);
}

.bar-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  font-size: 12px;
  color: var(--art-gray-600);
  white-space: nowrap;
}

.bar-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--art-gray-400);
}

.bar-status-dot.is-ready { background: var(--art-success); }
.bar-status-dot.is-busy,
.bar-status-dot.is-connecting { background: var(--theme-color); }
.bar-status-dot.is-error { background: var(--art-danger); }

.bar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.bar-btn {
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--default-border);
  border-radius: 6px;
  background: var(--default-box-color);
  color: var(--art-gray-700);
  font-size: 12px;
  cursor: pointer;
}

.bar-btn:hover:not(:disabled) {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.bar-btn.is-primary {
  border-color: var(--theme-color);
  background: color-mix(in srgb, var(--theme-color) 10%, var(--default-box-color));
  color: var(--theme-color);
}

.bar-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.chat-banner {
  flex-shrink: 0;
  padding: 8px 16px 0;
}

.chat-stage {
  position: relative;
  display: flex;
  flex: 1 1 0%;
  min-height: 0;
  min-width: 0;
}

.chat-scroll {
  flex: 1 1 0%;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 20px 16px;
}

.turn-list {
  display: flex;
  flex-direction: column;
  gap: 24px;
  padding-bottom: 12px;
}

.example-wrap {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 820px;
  margin: 0 auto;
}

.example-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid var(--art-card-border);
  background: var(--art-gray-100);
  font-size: 12px;
  color: var(--art-gray-700);
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 20px;
  min-height: 100%;
  max-width: 680px;
  margin: 0 auto;
  padding: 24px 16px;
  text-align: center;
}

.empty-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.empty-badge {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: var(--custom-radius);
  background: color-mix(in srgb, var(--theme-color) 12%, transparent);
  color: var(--theme-color);
  font-size: 18px;
  font-weight: 600;
}

.empty-title {
  margin: 0;
  font-size: 18px;
  font-weight: 500;
  color: var(--art-gray-900);
}

.empty-sub {
  margin: 0;
  font-size: 14px;
  line-height: 22px;
  color: var(--art-gray-600);
}

.starter-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 8px;
  width: 100%;
}

.starter-card {
  padding: 12px;
  border: 1px solid var(--art-card-border);
  background: var(--art-gray-100);
  color: var(--art-gray-800);
  font-size: 12px;
  line-height: 18px;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s, background-color 0.15s;
}

.starter-card:hover {
  border-color: var(--theme-color);
  background: var(--art-hover-color);
}

.example-link {
  border: 0;
  background: transparent;
  color: var(--theme-color);
  font-size: 12px;
  cursor: pointer;
}

.example-link:hover {
  text-decoration: underline;
}

.loading-spinner {
  width: 20px;
  height: 20px;
  border: 2px solid var(--art-gray-300);
  border-top-color: var(--theme-color);
  border-radius: 50%;
  animation: chat-spin 0.8s linear infinite;
}

.jump-btn {
  position: absolute;
  bottom: 12px;
  left: 50%;
  z-index: 2;
  transform: translateX(-50%);
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--default-border);
  border-radius: 9999px;
  background: var(--default-box-color);
  color: var(--art-gray-800);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  box-shadow: 0 4px 12px color-mix(in srgb, var(--art-gray-900) 10%, transparent);
}

.jump-btn.is-fresh {
  border-color: var(--theme-color);
  color: var(--theme-color);
}

.chat-footer {
  flex-shrink: 0;
  padding: 8px 16px 12px;
  border-top: 1px solid var(--art-card-border);
  background: var(--default-bg-color);
}

.chat-pane.is-compact .chat-footer {
  padding: 8px;
}

.footer-inner {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: 820px;
  margin: 0 auto;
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

@keyframes chat-spin {
  to { transform: rotate(360deg); }
}

@media (max-width: 640px) {
  .bar-status { display: none; }
  .chat-scroll { padding: 12px; }
  .chat-footer { padding: 8px 12px; }
}
</style>
