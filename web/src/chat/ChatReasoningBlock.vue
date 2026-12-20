<script setup lang="ts">
import { computed, ref, watch } from 'vue'

defineOptions({ name: 'ChatReasoningBlock' })

const props = defineProps<{
  text: string
  streaming: boolean
}>()

const expanded = ref(props.streaming)

watch(
  () => props.streaming,
  (active, prev) => {
    if (active) expanded.value = true
    else if (prev && !active) expanded.value = false
  }
)

const summary = computed(() => {
  const first = props.text
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0)
  if (!first) return props.streaming ? '思考中…' : '思考过程'
  const short = first.length > 64 ? `${first.slice(0, 64)}…` : first
  return props.streaming ? `思考中 · ${short}` : `思考过程 · ${short}`
})
</script>

<template>
  <section class="reasoning-block art-card-xs" :class="{ 'is-streaming': streaming }">
    <button
      type="button"
      class="reasoning-toggle"
      :aria-expanded="expanded"
      @click="expanded = !expanded"
    >
      <span class="reasoning-dot" aria-hidden="true"></span>
      <span class="reasoning-label">{{ summary }}</span>
      <svg
        class="reasoning-chevron"
        :class="{ 'is-open': expanded }"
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
        <path d="m6 9 6 6 6-6" />
      </svg>
    </button>
    <div v-if="expanded" class="reasoning-body">{{ text || '正在梳理思路…' }}</div>
  </section>
</template>

<style scoped>
.reasoning-block {
  overflow: hidden;
  border: 1px solid var(--art-card-border);
  background: var(--art-gray-100);
}

.reasoning-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 32px;
  padding: 6px 12px;
  border: 0;
  background: transparent;
  color: var(--art-gray-700);
  font-size: 12px;
  line-height: 16px;
  text-align: left;
  cursor: pointer;
}

.reasoning-toggle:hover {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.reasoning-toggle:focus-visible {
  outline: 2px solid var(--theme-color);
  outline-offset: -2px;
}

.reasoning-dot {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--art-gray-500);
}

.reasoning-block.is-streaming .reasoning-dot {
  background: var(--theme-color);
  animation: reasoning-pulse 1.2s ease-in-out infinite;
}

.reasoning-label {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.reasoning-chevron {
  flex-shrink: 0;
  transition: transform 0.2s;
}

.reasoning-chevron.is-open {
  transform: rotate(180deg);
}

.reasoning-body {
  max-height: 240px;
  overflow-y: auto;
  padding: 8px 12px 12px;
  border-top: 1px solid var(--art-card-border);
  color: var(--art-gray-700);
  font-size: 12px;
  line-height: 20px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

@keyframes reasoning-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}
</style>
