<script setup lang="ts">
import type { QueuedPrompt } from './useChatStream'

defineOptions({ name: 'ChatQueueStrip' })

defineProps<{
  items: QueuedPrompt[]
}>()

const emit = defineEmits<{
  remove: [id: string]
  move: [payload: { id: string; dir: -1 | 1 }]
  edit: [id: string]
}>()

function previewText(text: string): string {
  const single = text.replace(/\s+/g, ' ').trim()
  return single.length > 96 ? `${single.slice(0, 96)}…` : single
}
</script>

<template>
  <section v-if="items.length > 0" class="queue-strip art-card-xs" aria-label="待发送消息队列">
    <div class="queue-head">
      <span class="queue-dot" aria-hidden="true"></span>
      <span class="queue-title">待发送队列 · {{ items.length }}</span>
      <span class="queue-hint">当前回复完成后将按顺序自动发送</span>
    </div>
    <ul class="queue-list">
      <li v-for="(item, index) in items" :key="item.id" class="queue-row">
        <span class="queue-mode" :class="{ 'is-tool': item.mode === 'tool' }">
          {{ item.mode === 'tool' ? '工具' : '问答' }}
        </span>
        <span class="queue-text" :title="item.text">{{ previewText(item.text) }}</span>
        <div class="queue-actions">
          <button
            type="button"
            class="queue-btn"
            :disabled="index === 0"
            aria-label="上移"
            title="上移"
            @click="emit('move', { id: item.id, dir: -1 })"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m18 15-6-6-6 6" />
            </svg>
          </button>
          <button
            type="button"
            class="queue-btn"
            :disabled="index === items.length - 1"
            aria-label="下移"
            title="下移"
            @click="emit('move', { id: item.id, dir: 1 })"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
          <button
            type="button"
            class="queue-btn"
            aria-label="放回输入框编辑"
            title="放回输入框编辑"
            @click="emit('edit', item.id)"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
            </svg>
          </button>
          <button
            type="button"
            class="queue-btn is-danger"
            aria-label="移除队列项"
            title="移除"
            @click="emit('remove', item.id)"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.queue-strip {
  overflow: hidden;
  border: 1px solid var(--art-card-border);
  background: var(--default-box-color);
}

.queue-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--art-card-border);
  background: var(--art-gray-100);
  font-size: 12px;
  color: var(--art-gray-700);
}

.queue-dot {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--theme-color);
}

.queue-title {
  font-weight: 500;
  color: var(--art-gray-900);
}

.queue-hint {
  margin-left: auto;
  color: var(--art-gray-500);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.queue-list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 4px 8px;
  list-style: none;
}

.queue-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  padding: 4px 4px;
}

.queue-row + .queue-row {
  border-top: 1px solid var(--art-card-border);
}

.queue-mode {
  flex-shrink: 0;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--art-gray-200);
  color: var(--art-gray-700);
  font-size: 10px;
  line-height: 12px;
}

.queue-mode.is-tool {
  background: color-mix(in srgb, var(--theme-color) 14%, transparent);
  color: var(--theme-color);
}

.queue-text {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--art-gray-800);
}

.queue-actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 2px;
}

.queue-btn {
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

.queue-btn:hover:not(:disabled) {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.queue-btn.is-danger:hover:not(:disabled) {
  color: var(--art-danger);
}

.queue-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

@media (max-width: 640px) {
  .queue-hint { display: none; }
}
</style>
