<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import ToolEvent from '../ToolEvent.vue'
import type { ToolDecision } from '../chat-protocol'
import {
  PHASE_LABELS,
  boundLiveActivity,
  formatActivitySummary,
  groupTurnActivity,
  summarizeActivity,
  type TurnToolPart
} from './activity-groups'

defineOptions({ name: 'ChatActivityFold' })

const LIVE_VISIBLE_LIMIT = 6

const props = defineProps<{
  toolParts: TurnToolPart[]
  live: boolean
  hasFinalAnswer: boolean
  disabledIds: Record<string, boolean>
}>()

const emit = defineEmits<{
  decision: [payload: ToolDecision]
  'open-file': [path: string]
}>()

const summary = computed(() => summarizeActivity(props.toolParts))
const summaryText = computed(() => formatActivitySummary(summary.value))
const segments = computed(() => groupTurnActivity(props.toolParts, props.live))

const autoFolded = computed(() => !props.live || props.hasFinalAnswer)
const expanded = ref(!autoFolded.value)
const showAllLive = ref(false)
const deepExpanded = ref(false)

watch(autoFolded, (fold, prev) => {
  if (fold && !prev && summary.value.pending === 0) {
    expanded.value = false
    showAllLive.value = false
  } else if (!fold) {
    expanded.value = true
  }
})

watch(
  () => summary.value.pending,
  (count) => {
    if (count > 0) expanded.value = true
  }
)

const toneClass = computed(() => {
  if (summary.value.pending > 0) return 'is-pending'
  if (summary.value.running > 0) return 'is-running'
  if (summary.value.failed > 0) return 'is-failed'
  if (summary.value.denied > 0) return 'is-denied'
  return 'is-success'
})

const boundedLive = computed(() => {
  if (autoFolded.value || showAllLive.value || props.toolParts.length <= LIVE_VISIBLE_LIMIT) {
    return { items: props.toolParts, hiddenCount: 0 }
  }
  const { visible, hiddenCount } = boundLiveActivity(props.toolParts, LIVE_VISIBLE_LIMIT)
  return { items: visible, hiddenCount }
})

const displaySegments = computed(() => {
  if (autoFolded.value || showAllLive.value || boundedLive.value.hiddenCount === 0) {
    return segments.value
  }
  return groupTurnActivity(boundedLive.value.items, props.live)
})

function toggleFold(event: MouseEvent) {
  if (event.altKey) {
    deepExpanded.value = !deepExpanded.value
    expanded.value = true
    showAllLive.value = true
    return
  }
  expanded.value = !expanded.value
}
</script>

<template>
  <section class="activity-fold art-card-xs" :class="toneClass">
    <button
      type="button"
      class="fold-header"
      :aria-expanded="expanded"
      :title="autoFolded ? '点击展开/收起工具记录（Alt+点击展开全部）' : '工具执行过程'"
      @click="toggleFold"
    >
      <span class="fold-dot" aria-hidden="true"></span>
      <span class="fold-title">{{ autoFolded ? '已执行' : '正在执行' }}</span>
      <span class="fold-sep" aria-hidden="true">·</span>
      <span class="fold-summary">{{ summaryText }}</span>
      <svg
        class="fold-chevron"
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

    <div v-if="expanded" class="fold-body">
      <button
        v-if="boundedLive.hiddenCount > 0"
        type="button"
        class="fold-more-btn"
        @click="showAllLive = true"
      >
        展开其余 {{ boundedLive.hiddenCount }} 项历史操作
      </button>

      <div v-for="segment in displaySegments" :key="segment.key" class="phase-group">
        <div v-if="displaySegments.length > 1 || segment.grouped" class="phase-head">
          <span class="phase-label">{{ PHASE_LABELS[segment.phase] }}</span>
          <span class="phase-count">{{ segment.parts.length }}</span>
        </div>
        <div class="phase-list">
          <ToolEvent
            v-for="part in segment.parts"
            :key="part.key"
            :data-tool-id="part.tool.id"
            :tool="part.tool"
            :disabled="Boolean(disabledIds[part.tool.id])"
            compact
            :hide-decision-footer="part.live && !part.aborted && part.tool.status === 'pending'"
            @decision="emit('decision', $event)"
            @open-file="emit('open-file', $event)"
          />
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.activity-fold {
  overflow: hidden;
  border: 1px solid var(--art-card-border);
  background: var(--art-gray-100);
}

.fold-header {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 36px;
  padding: 6px 12px;
  border: 0;
  background: transparent;
  color: var(--art-gray-800);
  font-size: 12px;
  line-height: 16px;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.2s;
}

.fold-header:hover {
  background: var(--art-hover-color);
}

.fold-header:focus-visible {
  outline: 2px solid var(--theme-color);
  outline-offset: -2px;
}

.fold-dot {
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--art-success);
}

.activity-fold.is-pending .fold-dot {
  background: var(--art-warning);
  animation: fold-pulse 1.2s ease-in-out infinite;
}

.activity-fold.is-running .fold-dot {
  background: var(--theme-color);
  animation: fold-pulse 1.2s ease-in-out infinite;
}

.activity-fold.is-failed .fold-dot {
  background: var(--art-danger);
}

.activity-fold.is-denied .fold-dot {
  background: var(--art-warning);
}

.fold-title {
  flex-shrink: 0;
  font-weight: 500;
  color: var(--art-gray-900);
}

.fold-sep {
  flex-shrink: 0;
  color: var(--art-gray-500);
}

.fold-summary {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--art-gray-600);
}

.fold-chevron {
  flex-shrink: 0;
  color: var(--art-gray-500);
  transition: transform 0.2s;
}

.fold-chevron.is-open {
  transform: rotate(180deg);
}

.fold-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 12px 12px;
  border-top: 1px solid var(--art-card-border);
  background: var(--default-bg-color);
}

.fold-more-btn {
  align-self: flex-start;
  padding: 4px 8px;
  border: 1px solid var(--default-border);
  border-radius: calc(var(--custom-radius) / 2);
  background: var(--default-box-color);
  color: var(--art-gray-700);
  font-size: 12px;
  cursor: pointer;
}

.fold-more-btn:hover {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.phase-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.phase-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--art-gray-600);
}

.phase-label {
  font-weight: 500;
}

.phase-count {
  padding: 0 6px;
  border-radius: 9999px;
  background: var(--art-gray-200);
  color: var(--art-gray-700);
  font-size: 10px;
  line-height: 16px;
}

.phase-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

@keyframes fold-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}
</style>
