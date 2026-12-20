<script setup lang="ts">
import { computed } from 'vue'

defineOptions({ name: 'FileTreeItem' })

export interface TreeEntry {
  name: string
  kind: 'dir' | 'file' | 'link' | 'other'
  size: number
  path: string
}

export interface DirNodeState {
  loaded: boolean
  loading: boolean
  error: string
  truncated: boolean
  entries: TreeEntry[]
}

const props = defineProps<{
  entry: TreeEntry
  depth: number
  dirMap: Record<string, DirNodeState>
  expanded: Set<string>
  activePath: string
  dirtyPaths: Set<string>
  filter: string
}>()

const emit = defineEmits<{
  toggle: [path: string]
  open: [path: string]
  'new-file': [dir: string]
  'new-dir': [dir: string]
  rename: [entry: TreeEntry]
  delete: [entry: TreeEntry]
}>()

const isExpanded = computed(() => props.entry.kind === 'dir' && props.expanded.has(props.entry.path))
const isOpen = computed(() => props.entry.kind === 'file' && props.activePath === props.entry.path)
const isDirty = computed(() => props.entry.kind === 'file' && props.dirtyPaths.has(props.entry.path))
const operable = computed(() => props.entry.kind === 'dir' || props.entry.kind === 'file')
const childState = computed(() => (props.entry.kind === 'dir' ? props.dirMap[props.entry.path] : undefined))

const filteredChildren = computed(() => {
  const list = childState.value?.entries ?? []
  const q = props.filter.trim().toLowerCase()
  if (!q) return list
  return list.filter((child) => {
    if (child.name.toLowerCase().includes(q)) return true
    if (child.kind === 'dir') {
      const sub = props.dirMap[child.path]
      return Boolean(sub?.entries.some((e) => e.name.toLowerCase().includes(q) || e.path.toLowerCase().includes(q)))
    }
    return false
  })
})

function onClick() {
  if (props.entry.kind === 'dir') emit('toggle', props.entry.path)
  else if (props.entry.kind === 'file') emit('open', props.entry.path)
}
</script>

<template>
  <li class="tree-node" role="treeitem" :aria-expanded="entry.kind === 'dir' ? isExpanded : undefined">
    <div
      class="node-row"
      :class="{ 'is-open': isOpen, 'is-disabled': !operable }"
      :style="{ paddingLeft: `${depth * 12 + 8}px` }"
    >
      <button
        type="button"
        class="node-main"
        :disabled="!operable"
        :title="entry.path"
        @click="onClick"
      >
        <svg
          v-if="entry.kind === 'dir'"
          class="node-chevron"
          :class="{ 'is-open': isExpanded }"
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="m9 18 6-6-6-6" />
        </svg>
        <span v-else class="node-chevron-spacer" aria-hidden="true"></span>

        <svg
          v-if="entry.kind === 'dir'"
          class="node-icon is-dir"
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
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
        </svg>
        <svg
          v-else
          class="node-icon"
          :class="`is-${entry.kind}`"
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
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
          <path d="M14 2v6h6" />
        </svg>

        <span class="node-name">{{ entry.name }}</span>
        <span v-if="isDirty" class="dirty-dot" title="有未保存修改" aria-label="未保存"></span>
      </button>

      <div v-if="operable" class="node-actions">
        <button
          v-if="entry.kind === 'dir'"
          type="button"
          class="act-btn"
          title="新建文件"
          aria-label="在此目录新建文件"
          @click.stop="emit('new-file', entry.path)"
        >
          +F
        </button>
        <button
          v-if="entry.kind === 'dir'"
          type="button"
          class="act-btn"
          title="新建目录"
          aria-label="在此目录新建目录"
          @click.stop="emit('new-dir', entry.path)"
        >
          +D
        </button>
        <button
          type="button"
          class="act-btn"
          title="重命名或移动"
          aria-label="重命名或移动"
          @click.stop="emit('rename', entry)"
        >
          ✎
        </button>
        <button
          type="button"
          class="act-btn is-danger"
          title="删除"
          aria-label="删除"
          @click.stop="emit('delete', entry)"
        >
          ×
        </button>
      </div>
    </div>

    <ul v-if="isExpanded" class="tree-children" role="group">
      <li
        v-if="childState?.loading && !childState.entries.length"
        class="tree-hint"
        :style="{ paddingLeft: `${(depth + 1) * 12 + 24}px` }"
      >
        加载中…
      </li>
      <li
        v-else-if="childState?.error"
        class="tree-hint is-error"
        :style="{ paddingLeft: `${(depth + 1) * 12 + 24}px` }"
      >
        {{ childState.error }}
      </li>
      <li
        v-else-if="childState?.loaded && filteredChildren.length === 0"
        class="tree-hint"
        :style="{ paddingLeft: `${(depth + 1) * 12 + 24}px` }"
      >
        空目录
      </li>
      <FileTreeItem
        v-for="child in filteredChildren"
        :key="child.path"
        :entry="child"
        :depth="depth + 1"
        :dir-map="dirMap"
        :expanded="expanded"
        :active-path="activePath"
        :dirty-paths="dirtyPaths"
        :filter="filter"
        @toggle="emit('toggle', $event)"
        @open="emit('open', $event)"
        @new-file="emit('new-file', $event)"
        @new-dir="emit('new-dir', $event)"
        @rename="emit('rename', $event)"
        @delete="emit('delete', $event)"
      />
    </ul>
  </li>
</template>

<style scoped>
.tree-node {
  list-style: none;
}

.tree-children {
  margin: 0;
  padding: 0;
}

.node-row {
  display: flex;
  align-items: center;
  gap: 2px;
  min-height: 28px;
  padding-right: 4px;
  border-radius: 6px;
}

.node-row:hover {
  background: var(--art-hover-color);
}

.node-row.is-open {
  background: color-mix(in srgb, var(--theme-color) 12%, transparent);
}

.node-row.is-disabled {
  opacity: 0.5;
}

.node-main {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  flex: 1;
  height: 28px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--art-gray-800);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.node-row.is-open .node-main {
  color: var(--art-gray-900);
  font-weight: 500;
}

.node-chevron {
  flex-shrink: 0;
  color: var(--art-gray-500);
  transition: transform 0.15s;
}

.node-chevron.is-open {
  transform: rotate(90deg);
}

.node-chevron-spacer {
  width: 12px;
  flex-shrink: 0;
}

.node-icon {
  flex-shrink: 0;
  color: var(--art-gray-500);
}

.node-icon.is-dir {
  color: var(--theme-color);
}

.node-name {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dirty-dot {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  margin-right: 4px;
  border-radius: 50%;
  background: var(--art-warning);
}

.node-actions {
  display: none;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.node-row:hover .node-actions,
.node-row:focus-within .node-actions {
  display: inline-flex;
}

.act-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 2px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--art-gray-600);
  font-size: 10px;
  line-height: 1;
  cursor: pointer;
}

.act-btn:hover {
  background: var(--default-box-color);
  color: var(--art-gray-900);
}

.act-btn.is-danger:hover {
  color: var(--art-danger);
}

.tree-hint {
  padding: 4px 8px;
  font-size: 12px;
  color: var(--art-gray-500);
  list-style: none;
}

.tree-hint.is-error {
  color: var(--art-danger);
}
</style>
