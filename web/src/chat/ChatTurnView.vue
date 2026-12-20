<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue'
import type { HistoryTool, ToolDecision, UsageStats } from '../chat-protocol'
import { hasShownStreamedText } from './stream-text-commit'
import type { ChatTurn, TurnReasoningPart, TurnToolPart } from './activity-groups'
import ChatActivityFold from './ChatActivityFold.vue'
import ChatReasoningBlock from './ChatReasoningBlock.vue'

defineOptions({ name: 'ChatTurnView' })

const MessageContent = defineAsyncComponent(() => import('../content/MessageContent.vue'))

const HISTORY_TOOL_LABELS: Record<HistoryTool['status'], string> = {
  success: '成功',
  failed: '失败',
  denied: '已拒绝'
}

const props = defineProps<{
  turn: ChatTurn
  isActiveTurn: boolean
  turnActive: boolean
  cancelling: boolean
  pendingEcho: boolean
  disabledIds: Record<string, boolean>
  copiedKey: string | null
  copyOk: boolean
}>()

const emit = defineEmits<{
  copy: [payload: { key: string; text: string }]
  'reuse-prompt': [text: string]
  decision: [payload: ToolDecision]
  'open-file': [path: string]
}>()

const toolParts = computed<TurnToolPart[]>(() =>
  props.turn.parts.filter((p): p is TurnToolPart => p.kind === 'tool')
)

const reasoningParts = computed<TurnReasoningPart[]>(() =>
  props.turn.parts.filter((p): p is TurnReasoningPart => p.kind === 'reasoning')
)

const historyToolItems = computed<HistoryTool[]>(() => {
  const out: HistoryTool[] = []
  for (const part of props.turn.parts) {
    if (part.kind === 'history-tools') out.push(...part.tools)
  }
  return out
})

const textParts = computed(() =>
  props.turn.parts.filter((p) => p.kind === 'text')
)

const lastToolIndex = computed(() => {
  let idx = -1
  props.turn.parts.forEach((p, i) => {
    if (p.kind === 'tool') idx = i
  })
  return idx
})

const hasFinalAnswer = computed(() => {
  if (!props.turn.live) return true
  if (lastToolIndex.value < 0) {
    return textParts.value.some((p) => hasShownStreamedText(p.text))
  }
  for (let i = lastToolIndex.value + 1; i < props.turn.parts.length; i += 1) {
    const part = props.turn.parts[i]
    if (part.kind === 'text' && hasShownStreamedText(part.text)) {
      return true
    }
  }
  return false
})

const fullAssistantText = computed(() =>
  textParts.value.map((p) => p.text).filter(Boolean).join('\n\n')
)

const hasAssistantContent = computed(
  () =>
    textParts.value.some((p) => p.text.length > 0) ||
    toolParts.value.length > 0 ||
    reasoningParts.value.length > 0 ||
    historyToolItems.value.length > 0
)

const awaitingModel = computed(() => {
  if (!props.isActiveTurn || !props.turnActive) return false
  if (textParts.value.some((p) => p.streaming && p.text.length > 0)) return false
  if (toolParts.value.some((p) => p.live && !p.aborted && (p.tool.status === 'pending' || p.tool.status === 'running'))) {
    return false
  }
  if (reasoningParts.value.some((p) => p.streaming)) return false
  return true
})

const thinkingLabel = computed(() => {
  if (props.cancelling) return '正在停止…'
  if (props.pendingEcho) return '正在发送…'
  return '正在思考回复…'
})

const copyKeyUser = computed(() => `${props.turn.id}:user`)
const copyKeyAssistant = computed(() => `${props.turn.id}:assistant`)

function copyLabel(key: string): string {
  if (props.copiedKey !== key) return '复制'
  return props.copyOk ? '已复制' : '失败'
}

function formatTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}

const usageSummary = computed(() => {
  const u: UsageStats | undefined = props.turn.usage
  if (!u) return ''
  const parts: string[] = []
  if (typeof u.duration_ms === 'number') {
    parts.push(`${(u.duration_ms / 1000).toFixed(1)}s`)
  }
  if (typeof u.input_tokens === 'number' || typeof u.output_tokens === 'number') {
    parts.push(`${formatTokens(u.input_tokens ?? 0)}/${formatTokens(u.output_tokens ?? 0)} tok`)
  }
  if (typeof u.cost_usd === 'number') {
    parts.push(`$${u.cost_usd.toFixed(u.cost_usd < 0.01 ? 4 : 3)}`)
  }
  return parts.join(' · ')
})
</script>

<template>
  <article class="turn-item" :data-turn-id="turn.id">
    <div v-if="turn.userText" class="user-row">
      <div class="user-bubble-wrap">
        <div class="user-bubble">{{ turn.userText }}</div>
        <div class="msg-actions is-user">
          <button
            type="button"
            class="msg-action-btn"
            :aria-label="`复制用户消息`"
            @click="emit('copy', { key: copyKeyUser, text: turn.userText })"
          >
            {{ copyLabel(copyKeyUser) }}
          </button>
          <button
            type="button"
            class="msg-action-btn"
            aria-label="重新填入输入框"
            @click="emit('reuse-prompt', turn.userText)"
          >
            重用
          </button>
        </div>
      </div>
    </div>

    <div v-if="hasAssistantContent || awaitingModel || turn.error" class="assistant-row" data-assistant-body>
      <div class="assistant-avatar" aria-hidden="true">C</div>
      <div class="assistant-content">
        <div v-if="historyToolItems.length > 0" class="history-tools-row" aria-label="历史工具调用摘要">
          <span
            v-for="(item, idx) in historyToolItems"
            :key="idx"
            class="history-tool-chip"
            :class="`is-${item.status}`"
          >
            <span class="chip-dot" aria-hidden="true"></span>
            <span>{{ item.name }}</span>
            <span class="chip-sep">·</span>
            <span>{{ HISTORY_TOOL_LABELS[item.status] }}</span>
          </span>
        </div>

        <ChatReasoningBlock
          v-for="part in reasoningParts"
          :key="part.key"
          :text="part.text"
          :streaming="part.streaming"
        />

        <ChatActivityFold
          v-if="toolParts.length > 0"
          :tool-parts="toolParts"
          :live="turn.live"
          :has-final-answer="hasFinalAnswer"
          :disabled-ids="disabledIds"
          @decision="emit('decision', $event)"
          @open-file="emit('open-file', $event)"
        />

        <template v-for="part in textParts" :key="part.key">
          <MessageContent :source="part.text" :streaming="part.streaming" />
        </template>

        <div v-if="awaitingModel" class="awaiting-row" role="status" aria-live="polite">
          <span class="awaiting-dot" aria-hidden="true"></span>
          <span>{{ thinkingLabel }}</span>
        </div>

        <ElAlert
          v-if="turn.error"
          class="mt-2"
          type="error"
          :title="turn.error"
          :closable="false"
          show-icon
        />

        <div v-if="(fullAssistantText || usageSummary) && !turn.live" class="msg-actions is-assistant">
          <button
            v-if="fullAssistantText"
            type="button"
            class="msg-action-btn"
            aria-label="复制助手回复 Markdown 原文"
            @click="emit('copy', { key: copyKeyAssistant, text: fullAssistantText })"
          >
            {{ copyLabel(copyKeyAssistant) }} Markdown
          </button>
          <span v-if="usageSummary" class="usage-meta">{{ usageSummary }}</span>
        </div>
      </div>
    </div>
  </article>
</template>

<style scoped>
.turn-item {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
  max-width: 820px;
  margin: 0 auto;
}

.user-row {
  display: flex;
  justify-content: flex-end;
}

.user-bubble-wrap {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  max-width: 85%;
  min-width: 0;
}

.user-bubble {
  padding: 8px 12px;
  border-radius: var(--custom-radius) var(--custom-radius) 4px var(--custom-radius);
  background: var(--theme-color);
  color: var(--art-color);
  font-size: 14px;
  line-height: 22px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.assistant-row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
}

.assistant-avatar {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  margin-top: 2px;
  border: 1px solid var(--art-card-border);
  border-radius: 8px;
  background: var(--art-gray-100);
  color: var(--theme-color);
  font-size: 12px;
  font-weight: 600;
}

.assistant-content {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.history-tools-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.history-tool-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border: 1px solid var(--art-card-border);
  border-radius: 9999px;
  background: var(--art-gray-100);
  color: var(--art-gray-700);
  font-size: 12px;
  line-height: 18px;
}

.chip-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--art-success);
}

.history-tool-chip.is-failed .chip-dot {
  background: var(--art-danger);
}

.history-tool-chip.is-denied .chip-dot {
  background: var(--art-warning);
}

.chip-sep {
  color: var(--art-gray-400);
}

.awaiting-row {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  color: var(--art-gray-600);
  font-size: 12px;
}

.awaiting-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--theme-color);
  animation: turn-pulse 1.2s ease-in-out infinite;
}

.msg-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  opacity: 0;
  transition: opacity 0.15s;
}

.turn-item:hover .msg-actions,
.turn-item:focus-within .msg-actions {
  opacity: 1;
}

.msg-action-btn {
  padding: 2px 6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--art-gray-500);
  font-size: 12px;
  line-height: 16px;
  cursor: pointer;
}

.msg-action-btn:hover {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.usage-meta {
  font-size: 12px;
  line-height: 16px;
  color: var(--art-gray-500);
  font-variant-numeric: tabular-nums;
}

@media (hover: none) {
  .msg-actions { opacity: 1; }
}

@keyframes turn-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.3; }
}
</style>
