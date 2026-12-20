import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { markEditorUnsaved } from '../store'
import { project, ProjectError } from './api'
import {
  checkTextConstraints,
  detectEol,
  fileBaseName,
  normalizeNewlines,
  serializeText,
  type EolMode
} from './code-editor'
import { errorMessage } from './paths'

const MAX_TABS = 12

interface ReadResponse {
  ok: true
  text: string
  version: string
}

interface WriteResponse {
  ok: true
  version: string
}

export type TabPhase = 'loading' | 'ready' | 'error'

export interface EditorTab {
  path: string
  name: string
  phase: TabPhase
  baseText: string
  draft: string
  version: string
  eol: EolMode
  dirty: boolean
  saving: boolean
  reloading: boolean
  conflict: boolean
  loadError: string
  actionError: string
  scrollTop: number
  dirtyToken: symbol
}

export function useEditorTabs(instanceName: Ref<string>) {
  const tabs = ref<EditorTab[]>([])
  const activePath = ref('')
  const pendingClosePath = ref<string | null>(null)
  const diskModal = ref<{ open: boolean; loading: boolean; path: string; text: string; error: string }>({
    open: false,
    loading: false,
    path: '',
    text: '',
    error: ''
  })

  const loadSeqMap = new Map<string, number>()

  const activeTab = computed<EditorTab | null>(
    () => tabs.value.find((t) => t.path === activePath.value) ?? null
  )

  const dirtyPaths = computed<string[]>(() =>
    tabs.value.filter((t) => t.dirty).map((t) => t.path)
  )

  const syncDirtyFlag = (tab: EditorTab) => {
    tab.dirty = tab.phase === 'ready' && tab.draft !== tab.baseText
    markEditorUnsaved(tab.dirtyToken, tab.dirty)
  }

  const cleanupTab = (tab: EditorTab) => {
    markEditorUnsaved(tab.dirtyToken, false)
    loadSeqMap.delete(tab.path)
  }

  const clearAllTabs = () => {
    for (const tab of tabs.value) {
      cleanupTab(tab)
    }
    tabs.value = []
    activePath.value = ''
    pendingClosePath.value = null
    diskModal.value = { open: false, loading: false, path: '', text: '', error: '' }
  }

  const loadTab = async (path: string) => {
    const tab = tabs.value.find((t) => t.path === path)
    const name = instanceName.value
    if (!tab || !name) return
    const nextSeq = (loadSeqMap.get(path) ?? 0) + 1
    loadSeqMap.set(path, nextSeq)
    tab.phase = tab.baseText ? tab.phase : 'loading'
    tab.reloading = true
    tab.loadError = ''
    tab.actionError = ''
    tab.conflict = false

    try {
      const res = await project<ReadResponse>(name, { op: 'read', path })
      if (loadSeqMap.get(path) !== nextSeq || instanceName.value !== name) return
      const target = tabs.value.find((t) => t.path === path)
      if (!target) return
      const raw = typeof res.text === 'string' ? res.text : ''
      target.eol = detectEol(raw)
      const normalized = normalizeNewlines(raw)
      target.baseText = normalized
      target.draft = normalized
      target.version = typeof res.version === 'string' ? res.version : ''
      target.phase = 'ready'
      syncDirtyFlag(target)
    } catch (err) {
      if (loadSeqMap.get(path) !== nextSeq || instanceName.value !== name) return
      const target = tabs.value.find((t) => t.path === path)
      if (!target) return
      target.phase = 'error'
      target.loadError = errorMessage(err, '读取文件失败')
    } finally {
      const target = tabs.value.find((t) => t.path === path)
      if (target && loadSeqMap.get(path) === nextSeq) {
        target.reloading = false
      }
    }
  }

  const openTab = async (path: string) => {
    if (!path) return
    const existing = tabs.value.find((t) => t.path === path)
    if (existing) {
      activePath.value = path
      return
    }
    if (tabs.value.length >= MAX_TABS) {
      const evictIdx = tabs.value.findIndex((t) => !t.dirty && t.path !== activePath.value)
      if (evictIdx >= 0) {
        const [evicted] = tabs.value.splice(evictIdx, 1)
        cleanupTab(evicted)
      }
    }
    const tab: EditorTab = {
      path,
      name: fileBaseName(path),
      phase: 'loading',
      baseText: '',
      draft: '',
      version: '',
      eol: '\n',
      dirty: false,
      saving: false,
      reloading: true,
      conflict: false,
      loadError: '',
      actionError: '',
      scrollTop: 0,
      dirtyToken: Symbol(`editor:${path}`)
    }
    tabs.value.push(tab)
    activePath.value = path
    await loadTab(path)
  }

  const updateDraft = (path: string, text: string) => {
    const tab = tabs.value.find((t) => t.path === path)
    if (!tab || tab.phase !== 'ready') return
    tab.draft = text
    tab.actionError = ''
    syncDirtyFlag(tab)
  }

  const saveTab = async (path: string): Promise<boolean> => {
    const tab = tabs.value.find((t) => t.path === path)
    const name = instanceName.value
    if (!tab || !name || tab.phase !== 'ready' || tab.saving) return false
    const serialized = serializeText(tab.draft, tab.eol)
    const issue = checkTextConstraints(serialized)
    if (issue === 'too_large') {
      tab.actionError = '文件超过 512 KiB 保存上限，请精简后再试。'
      return false
    }
    if (issue === 'nul') {
      tab.actionError = '内容包含 NUL 空字节，无法保存为文本文件。'
      return false
    }

    tab.saving = true
    tab.actionError = ''
    const savedDraft = tab.draft
    try {
      const res = await project<WriteResponse>(name, {
        op: 'write',
        path,
        text: serialized,
        version: tab.version
      })
      if (instanceName.value !== name) return false
      const target = tabs.value.find((t) => t.path === path)
      if (!target) return false
      target.version = typeof res.version === 'string' ? res.version : target.version
      target.baseText = savedDraft
      target.conflict = false
      syncDirtyFlag(target)
      return true
    } catch (err) {
      if (instanceName.value !== name) return false
      const target = tabs.value.find((t) => t.path === path)
      if (!target) return false
      if (err instanceof ProjectError && err.code === 'conflict') {
        target.conflict = true
        target.actionError = '磁盘上的文件已被修改，请先查看磁盘版本或重新加载。'
      } else {
        target.actionError = errorMessage(err, '保存文件失败')
      }
      return false
    } finally {
      const target = tabs.value.find((t) => t.path === path)
      if (target) target.saving = false
    }
  }

  const viewDisk = async (path: string) => {
    const name = instanceName.value
    if (!name || !path) return
    diskModal.value = { open: true, loading: true, path, text: '', error: '' }
    try {
      const res = await project<ReadResponse>(name, { op: 'read', path })
      diskModal.value.text = typeof res.text === 'string' ? res.text : ''
    } catch (err) {
      diskModal.value.error = errorMessage(err, '读取磁盘版本失败')
    } finally {
      diskModal.value.loading = false
    }
  }

  const removeTab = (path: string) => {
    const idx = tabs.value.findIndex((t) => t.path === path)
    if (idx < 0) return
    const [removed] = tabs.value.splice(idx, 1)
    cleanupTab(removed)
    if (activePath.value === path) {
      const next = tabs.value[idx] ?? tabs.value[idx - 1] ?? null
      activePath.value = next ? next.path : ''
    }
  }

  const requestCloseTab = (path: string, force = false) => {
    const tab = tabs.value.find((t) => t.path === path)
    if (!tab) return
    if (tab.dirty && !force) {
      pendingClosePath.value = path
      return
    }
    removeTab(path)
  }

  const confirmClosePending = () => {
    if (pendingClosePath.value) {
      removeTab(pendingClosePath.value)
      pendingClosePath.value = null
    }
  }

  const cancelClosePending = () => {
    pendingClosePath.value = null
  }

  const onFileRenamed = (oldPath: string, newPath: string) => {
    for (const tab of tabs.value) {
      if (tab.path === oldPath) {
        tab.path = newPath
        tab.name = fileBaseName(newPath)
      } else if (tab.path.startsWith(`${oldPath}/`)) {
        tab.path = `${newPath}${tab.path.slice(oldPath.length)}`
        tab.name = fileBaseName(tab.path)
      }
    }
    if (activePath.value === oldPath) activePath.value = newPath
    else if (activePath.value.startsWith(`${oldPath}/`)) {
      activePath.value = `${newPath}${activePath.value.slice(oldPath.length)}`
    }
  }

  const onFileDeleted = (targetPath: string, kind: 'file' | 'dir') => {
    const toRemove = tabs.value.filter((t) =>
      kind === 'dir' ? t.path === targetPath || t.path.startsWith(`${targetPath}/`) : t.path === targetPath
    )
    for (const tab of toRemove) {
      removeTab(tab.path)
    }
  }

  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (dirtyPaths.value.length > 0) {
      event.preventDefault()
      event.returnValue = ''
    }
  }

  watch(instanceName, clearAllTabs)

  onMounted(() => {
    window.addEventListener('beforeunload', onBeforeUnload)
  })

  onBeforeUnmount(() => {
    window.removeEventListener('beforeunload', onBeforeUnload)
    clearAllTabs()
  })

  return {
    tabs,
    activePath,
    activeTab,
    dirtyPaths,
    pendingClosePath,
    diskModal,
    openTab,
    updateDraft,
    saveTab,
    reloadTab: loadTab,
    viewDisk,
    requestCloseTab,
    confirmClosePending,
    cancelClosePending,
    onFileRenamed,
    onFileDeleted
  }
}

export type EditorTabsController = ReturnType<typeof useEditorTabs>
