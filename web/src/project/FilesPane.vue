<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { project, ProjectError } from './api'
import CodeEditor from './CodeEditor.vue'
import FileTreeItem, { type DirNodeState, type TreeEntry } from './FileTreeItem.vue'
import {
  errorMessage,
  isValidEntryName,
  joinPath,
  normalizeWorkspacePath,
  parentOf,
  validateEntryName,
  validateMoveTarget
} from './paths'
import { useEditorTabs } from './useEditorTabs'

defineOptions({ name: 'FilesPane' })

const props = defineProps<{
  name: string
  active: boolean
  openFile: { path: string; seq: number } | null
}>()

const emit = defineEmits<{
  git: [payload: string]
  preview: [payload: string]
  'dirty-count': [count: number]
}>()

interface ListResponse {
  ok: true
  entries: Array<{ name: string; kind: 'dir' | 'file' | 'link' | 'other'; size: number }>
  truncated: boolean
}

const IMAGE_PREVIEW_EXTS = new Set(['png', 'jpeg', 'jpg', 'webp'])
const KIND_ORDER: Record<TreeEntry['kind'], number> = { dir: 0, file: 1, link: 2, other: 3 }
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const NARROW_QUERY = '(max-width: 680px)'

const nameRef = computed(() => props.name)
const editor = useEditorTabs(nameRef)

const dirMap = reactive<Record<string, DirNodeState>>({})
const expanded = ref<Set<string>>(new Set())
const filterQuery = ref('')
const isNarrow = ref(false)
const mobileView = ref<'tree' | 'editor'>('tree')
const notice = ref('')

// Dialog state for create / mkdir / rename
const formOpen = ref(false)
const formMode = ref<'file' | 'dir' | 'rename'>('file')
const formBaseDir = ref('')
const formTarget = ref<TreeEntry | null>(null)
const formValue = ref('')
const formError = ref('')
const formBusy = ref(false)

// Dialog state for delete
const deleteState = reactive({
  open: false,
  loading: false,
  deleting: false,
  target: null as TreeEntry | null,
  version: '',
  error: ''
})

let lastOpenSeq = 0
let mediaQuery: MediaQueryList | null = null

const rootState = computed(() => dirMap[''])
const dirtySet = computed(() => new Set(editor.dirtyPaths.value))

watch(
  () => editor.dirtyPaths.value.length,
  (count) => emit('dirty-count', count),
  { immediate: true }
)

const filteredRootEntries = computed(() => {
  const list = rootState.value?.entries ?? []
  const q = filterQuery.value.trim().toLowerCase()
  if (!q) return list
  return list.filter((item) => {
    if (item.name.toLowerCase().includes(q)) return true
    if (item.kind === 'dir') {
      const sub = dirMap[item.path]
      return Boolean(sub?.entries.some((e) => e.name.toLowerCase().includes(q) || e.path.toLowerCase().includes(q)))
    }
    return false
  })
})

function isImagePath(path: string): boolean {
  const base = path.slice(path.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  return dot > 0 && IMAGE_PREVIEW_EXTS.has(base.slice(dot + 1).toLowerCase())
}

function normalizeEntries(dir: string, raw: ListResponse['entries']): TreeEntry[] {
  const out: TreeEntry[] = []
  for (const item of raw ?? []) {
    if (!item?.name) continue
    let kind: TreeEntry['kind']
    if (isValidEntryName(item.name) && (item.kind === 'dir' || item.kind === 'file')) {
      kind = item.kind
    } else if (item.kind === 'link') {
      kind = 'link'
    } else {
      kind = 'other'
    }
    out.push({
      name: item.name,
      kind,
      size: typeof item.size === 'number' && Number.isFinite(item.size) ? item.size : 0,
      path: joinPath(dir, item.name)
    })
  }
  out.sort((a, b) => {
    const rank = KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    return rank !== 0 ? rank : collator.compare(a.name, b.name)
  })
  return out
}

async function loadDir(dir: string, force = false) {
  const target = props.name
  if (!target) return
  if (!force && dirMap[dir]?.loaded) return
  if (!dirMap[dir]) {
    dirMap[dir] = { loaded: false, loading: true, error: '', truncated: false, entries: [] }
  } else {
    dirMap[dir].loading = true
    dirMap[dir].error = ''
  }
  try {
    const res = await project<ListResponse>(target, { op: 'list', path: dir })
    if (props.name !== target) return
    dirMap[dir] = {
      loaded: true,
      loading: false,
      error: '',
      truncated: Boolean(res.truncated),
      entries: normalizeEntries(dir, res.entries)
    }
  } catch (err) {
    if (props.name !== target) return
    dirMap[dir].loading = false
    dirMap[dir].error = errorMessage(err, '无法读取目录')
  }
}

async function toggleDir(dir: string) {
  const next = new Set(expanded.value)
  if (next.has(dir)) {
    next.delete(dir)
    expanded.value = next
    return
  }
  next.add(dir)
  expanded.value = next
  await loadDir(dir, false)
}

async function expandToPath(relPath: string) {
  const parts = relPath.split('/').filter(Boolean)
  parts.pop()
  if (parts.length === 0) return
  const next = new Set(expanded.value)
  let acc = ''
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part
    next.add(acc)
    await loadDir(acc, false)
  }
  expanded.value = next
}

async function openFilePath(rawPath: string) {
  const normalized = normalizeWorkspacePath(rawPath)
  const rel = normalized.ok ? normalized.rel : rawPath
  if (isImagePath(rel)) {
    emit('preview', rel)
    return
  }
  await expandToPath(rel)
  await editor.openTab(rel)
  if (isNarrow.value) mobileView.value = 'editor'
}

function collapseAll() {
  expanded.value = new Set()
}

async function refreshAll() {
  await loadDir('', true)
  const dirs = Array.from(expanded.value)
  await Promise.all(dirs.map((dir) => loadDir(dir, true)))
}

function openCreate(mode: 'file' | 'dir', dir = '') {
  formMode.value = mode
  formBaseDir.value = dir
  formTarget.value = null
  formValue.value = ''
  formError.value = ''
  formOpen.value = true
}

function openRename(entry: TreeEntry) {
  formMode.value = 'rename'
  formBaseDir.value = parentOf(entry.path)
  formTarget.value = entry
  formValue.value = entry.path
  formError.value = ''
  formOpen.value = true
}

async function submitForm() {
  if (formBusy.value) return
  formError.value = ''
  const targetInstance = props.name
  if (formMode.value === 'rename' && formTarget.value) {
    const check = validateMoveTarget(
      formTarget.value.path,
      formTarget.value.kind === 'dir' ? 'dir' : 'file',
      formValue.value
    )
    if (!check.ok) {
      formError.value = check.error
      return
    }
    formBusy.value = true
    try {
      await project(targetInstance, {
        op: 'rename',
        path: formTarget.value.path,
        to: check.target
      })
      editor.onFileRenamed(formTarget.value.path, check.target)
      formOpen.value = false
      await loadDir(parentOf(formTarget.value.path), true)
      await loadDir(parentOf(check.target), true)
      notice.value = '已更新路径'
    } catch (err) {
      formError.value = errorMessage(err, '重命名/移动失败')
    } finally {
      formBusy.value = false
    }
    return
  }

  const check = validateEntryName(formValue.value)
  if (!check.ok) {
    formError.value = check.error
    return
  }
  const dest = joinPath(formBaseDir.value, check.name)
  formBusy.value = true
  try {
    await project(targetInstance, {
      op: formMode.value === 'dir' ? 'mkdir' : 'create',
      path: dest
    })
    formOpen.value = false
    if (formBaseDir.value) {
      const next = new Set(expanded.value)
      next.add(formBaseDir.value)
      expanded.value = next
    }
    await loadDir(formBaseDir.value, true)
    if (formMode.value === 'file') {
      await editor.openTab(dest)
      if (isNarrow.value) mobileView.value = 'editor'
    }
  } catch (err) {
    formError.value = errorMessage(err, formMode.value === 'dir' ? '新建目录失败' : '新建文件失败')
  } finally {
    formBusy.value = false
  }
}

async function startDelete(entry: TreeEntry) {
  deleteState.open = true
  deleteState.target = entry
  deleteState.version = ''
  deleteState.error = ''
  deleteState.deleting = false
  if (entry.kind === 'dir') {
    deleteState.loading = false
    return
  }
  deleteState.loading = true
  try {
    const res = await project<{ ok: true; version: string }>(props.name, {
      op: 'read',
      path: entry.path
    })
    deleteState.version = typeof res.version === 'string' ? res.version : ''
  } catch (err) {
    if (err instanceof ProjectError && (err.code === 'binary' || err.code === 'limit')) {
      deleteState.error = '该文件为二进制文件或超过 512 KiB，暂不支持在 Web 面板直接删除，请在终端中操作。'
    } else {
      deleteState.error = errorMessage(err, '无法校验文件版本，请重试。')
    }
  } finally {
    deleteState.loading = false
  }
}

async function confirmDelete() {
  const entry = deleteState.target
  if (!entry || deleteState.deleting || deleteState.loading || deleteState.error) return
  deleteState.deleting = true
  try {
    await project(props.name, {
      op: 'delete',
      path: entry.path,
      version: entry.kind === 'dir' ? '' : deleteState.version
    })
    editor.onFileDeleted(entry.path, entry.kind === 'dir' ? 'dir' : 'file')
    deleteState.open = false
    await loadDir(parentOf(entry.path), true)
    notice.value = `已删除 ${entry.name}`
  } catch (err) {
    deleteState.error = errorMessage(err, '删除失败')
  } finally {
    deleteState.deleting = false
  }
}

const formTitle = computed(() => {
  if (formMode.value === 'file') return '新建文件'
  if (formMode.value === 'dir') return '新建目录'
  return '重命名或移动'
})

function syncMedia() {
  isNarrow.value = Boolean(mediaQuery?.matches)
}

watch(
  () => props.openFile,
  (req) => {
    if (!req || req.seq === lastOpenSeq) return
    lastOpenSeq = req.seq
    void openFilePath(req.path)
  },
  { immediate: true }
)

watch(
  () => props.active,
  (on) => {
    if (on && !dirMap['']?.loaded && !dirMap['']?.loading) {
      void loadDir('', false)
    }
  },
  { immediate: true }
)

watch(
  () => props.name,
  () => {
    for (const key of Object.keys(dirMap)) delete dirMap[key]
    expanded.value = new Set()
    notice.value = ''
    if (props.active) void loadDir('', true)
  }
)

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    mediaQuery = window.matchMedia(NARROW_QUERY)
    syncMedia()
    mediaQuery.addEventListener('change', syncMedia)
  }
  if (props.active && !dirMap['']?.loaded) void loadDir('', false)
})

onBeforeUnmount(() => {
  mediaQuery?.removeEventListener('change', syncMedia)
})
</script>

<template>
  <div class="files-pane" :class="{ 'is-narrow': isNarrow }">
    <aside
      v-show="!isNarrow || mobileView === 'tree'"
      class="tree-pane"
      aria-label="项目文件树"
    >
      <div class="tree-head">
        <span class="tree-title">文件</span>
        <div class="tree-head-actions">
          <button type="button" class="tree-icon-btn" title="新建文件" aria-label="新建文件" @click="openCreate('file', '')">
            +F
          </button>
          <button type="button" class="tree-icon-btn" title="新建目录" aria-label="新建目录" @click="openCreate('dir', '')">
            +D
          </button>
          <button type="button" class="tree-icon-btn" title="全部折叠" aria-label="全部折叠" @click="collapseAll">
            ⊟
          </button>
          <button type="button" class="tree-icon-btn" title="打开 Git" aria-label="打开 Git" @click="emit('git', '')">
            Git
          </button>
          <button type="button" class="tree-icon-btn" title="刷新文件树" aria-label="刷新文件树" @click="refreshAll">
            ↻
          </button>
        </div>
      </div>

      <div class="tree-filter">
        <ElInput v-model="filterQuery" size="small" placeholder="筛选文件…" clearable aria-label="筛选文件" />
      </div>

      <p v-if="notice" class="tree-notice" role="status">
        <span>{{ notice }}</span>
        <button type="button" class="notice-close" aria-label="关闭提示" @click="notice = ''">×</button>
      </p>

      <div class="tree-scroll">
        <p v-if="rootState?.loading && !rootState.entries.length" class="tree-state">正在加载目录…</p>
        <div v-else-if="rootState?.error" class="tree-state is-error">
          <p>{{ rootState.error }}</p>
          <ElButton size="small" @click="loadDir('', true)">重试</ElButton>
        </div>
        <p v-else-if="rootState?.loaded && filteredRootEntries.length === 0" class="tree-state">暂无匹配文件</p>
        <ul v-else class="tree-root" role="tree" aria-label="工作区文件">
          <FileTreeItem
            v-for="entry in filteredRootEntries"
            :key="entry.path"
            :entry="entry"
            :depth="0"
            :dir-map="dirMap"
            :expanded="expanded"
            :active-path="editor.activePath.value"
            :dirty-paths="dirtySet"
            :filter="filterQuery"
            @toggle="toggleDir"
            @open="openFilePath"
            @new-file="openCreate('file', $event)"
            @new-dir="openCreate('dir', $event)"
            @rename="openRename"
            @delete="startDelete"
          />
        </ul>
      </div>
    </aside>

    <div v-show="!isNarrow || mobileView === 'editor'" class="editor-area">
      <CodeEditor
        :editor="editor"
        :active="active && (!isNarrow || mobileView === 'editor')"
        :show-back="isNarrow"
        @preview="emit('preview', $event)"
        @back="mobileView = 'tree'"
      />
    </div>

    <ElDialog v-model="formOpen" :title="formTitle" width="440px" align-center append-to-body>
      <label class="dialog-label" for="fh-file-form">
        {{ formMode === 'rename' ? '新的工作区相对路径' : `名称（位于 ${formBaseDir || '/workspace/code'}）` }}
      </label>
      <ElInput
        id="fh-file-form"
        v-model="formValue"
        :placeholder="formMode === 'rename' ? '例如 src/new-name.ts' : '输入名称'"
        @keydown.enter.prevent="submitForm"
      />
      <p v-if="formError" class="dialog-error" role="alert">{{ formError }}</p>
      <template #footer>
        <div class="flex justify-end gap-2">
          <ElButton @click="formOpen = false">取消</ElButton>
          <ElButton type="primary" :loading="formBusy" @click="submitForm">确定</ElButton>
        </div>
      </template>
    </ElDialog>

    <ElDialog v-model="deleteState.open" title="删除确认" width="440px" align-center append-to-body>
      <p v-if="deleteState.loading" class="dialog-copy">正在校验文件版本…</p>
      <p v-else-if="deleteState.error" class="dialog-error" role="alert">{{ deleteState.error }}</p>
      <p v-else class="dialog-copy">
        确定删除「{{ deleteState.target?.path }}」吗？
        <span v-if="deleteState.target?.kind === 'dir'">（目录须为空或由后端安全校验）</span>
      </p>
      <template #footer>
        <div class="flex justify-end gap-2">
          <ElButton @click="deleteState.open = false">取消</ElButton>
          <ElButton
            type="danger"
            :loading="deleteState.deleting"
            :disabled="deleteState.loading || Boolean(deleteState.error)"
            @click="confirmDelete"
          >
            删除
          </ElButton>
        </div>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.files-pane {
  display: flex;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--default-box-color);
}

.tree-pane {
  display: flex;
  flex-direction: column;
  width: 224px;
  min-width: 180px;
  flex-shrink: 0;
  border-right: 1px solid var(--art-card-border);
  background: var(--art-gray-100);
}

.files-pane.is-narrow .tree-pane {
  width: 100%;
  border-right: 0;
}

.tree-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  height: 36px;
  padding: 0 8px 0 12px;
  border-bottom: 1px solid var(--art-card-border);
}

.tree-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--art-gray-900);
}

.tree-head-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.tree-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 24px;
  padding: 0 4px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--art-gray-700);
  font-size: 10px;
  cursor: pointer;
}

.tree-icon-btn:hover {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.tree-filter {
  padding: 8px 8px 4px;
}

.tree-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 4px 8px;
  padding: 4px 8px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--theme-color) 10%, transparent);
  color: var(--theme-color);
  font-size: 12px;
}

.notice-close {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.tree-scroll {
  flex: 1 1 0%;
  min-height: 0;
  overflow: auto;
  padding: 4px;
}

.tree-root {
  margin: 0;
  padding: 0;
}

.tree-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 24px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--art-gray-500);
}

.tree-state.is-error {
  color: var(--art-danger);
}

.editor-area {
  flex: 1 1 0%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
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
</style>
