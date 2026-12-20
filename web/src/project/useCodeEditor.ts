import { computed, inject, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, routerKey } from 'vue-router'
import { project, ProjectError } from './api'
import { highlightCode, type CodeToken } from '../content/highlight'
import { markEditorUnsaved } from '../store'
import {
  MAX_FILE_BYTES,
  checkTextConstraints,
  cursorPosition,
  detectEol,
  eolLabel,
  fileBaseName,
  formatBytes,
  indentSelection,
  languageForPath,
  normalizeNewlines,
  serializeText,
  utf8ByteLength,
  type EolMode,
  type TextConstraintIssue
} from './code-editor'

export interface CodeEditorProps {
  name: string
  path: string
  active: boolean
}

export interface CodeEditorEmit {
  (e: 'dirty', value: boolean): void
  (e: 'saved'): void
  (e: 'preview'): void
  (e: 'back'): void
}

interface ReadResult {
  ok: true
  text: string
  version: string
}

interface WriteResult {
  ok: true
  version: string
}

type Phase = 'loading' | 'ready' | 'error'
type CopyState = 'idle' | 'ok' | 'fail'

export const ZERO_WIDTH = '\u200b'
const FILE_LIMIT_LABEL = formatBytes(MAX_FILE_BYTES)
const PREVIEW_EXTENSIONS = new Set(['html', 'htm', 'md', 'markdown', 'txt', 'json'])

function keyOf(name: string, path: string): string {
  return JSON.stringify([name, path])
}

function messageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error) return error
  return fallback
}

function isConflictError(error: unknown): boolean {
  if (error instanceof ProjectError) return error.code === 'conflict'
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'conflict'
  )
}

function parseReadResult(raw: unknown): ReadResult | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '项目接口返回了无效数据'
  const data = raw as Record<string, unknown>
  if (data.ok !== true || typeof data.text !== 'string' || typeof data.version !== 'string') {
    return '项目接口返回了无效数据'
  }
  const issue = checkTextConstraints(data.text)
  if (issue === 'nul') return '文件包含 NUL 字符，无法在编辑器中打开'
  if (issue === 'too_large') return `文件超过 ${FILE_LIMIT_LABEL}，无法在编辑器中打开`
  return { ok: true, text: data.text, version: data.version }
}

function parseWriteResult(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const data = raw as Record<string, unknown>
  if (data.ok !== true || typeof data.version !== 'string') return null
  return data.version
}

function isSaveShortcut(event: KeyboardEvent): boolean {
  return (
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    (event.key === 's' || event.key === 'S' || event.code === 'KeyS')
  )
}

function routeInstanceName(raw: unknown): string {
  return Array.isArray(raw) ? String(raw[0] ?? '') : String(raw ?? '')
}

function legacyCopy(text: string): boolean {
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.setAttribute('aria-hidden', 'true')
  area.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0;pointer-events:none'
  document.body.appendChild(area)
  let ok = false
  try {
    area.select()
    ok = document.execCommand('copy')
  } catch {
    ok = false
  } finally {
    area.remove()
  }
  return ok
}

export function useCodeEditor(props: CodeEditorProps, emit: CodeEditorEmit) {
  const textareaRef = ref<HTMLTextAreaElement | null>(null)
  const cancelButtonRef = ref<HTMLButtonElement | null>(null)

  const phase = ref<Phase>('loading')
  const draft = ref('')
  const savedText = ref('')
  const version = ref('')
  const eol = ref<EolMode>('\n')
  const loadError = ref('')
  const conflict = ref(false)
  const actionError = ref('')
  const saving = ref(false)
  const reloading = ref(false)
  const confirmOpen = ref(false)
  const composing = ref(false)

  const cursorLine = ref(1)
  const cursorColumn = ref(1)
  const selectionCount = ref(0)
  const scrollTop = ref(0)
  const scrollLeft = ref(0)
  const liveMessage = ref('')

  const copyState = ref<CopyState>('idle')
  const copying = ref(false)
  const diskView = reactive({
    open: false,
    loading: false,
    text: '',
    version: '',
    error: ''
  })

  // One token per mounted editor instance so App.vue can guard logout across hidden tabs.
  const editorToken = Symbol('code-editor')

  let currentKey = ''
  let requestedKey = ''
  let alive = true
  let fileEpoch = 0
  let loadSeq = 0
  let saveSeq = 0
  let diskSeq = 0
  let copyTimer: number | undefined
  let liveTimer: number | undefined

  const fileName = computed(() => fileBaseName(props.path) || '未选择文件')
  const language = computed(() => languageForPath(props.path))
  const canPreview = computed(() => {
    const base = fileBaseName(props.path).toLowerCase()
    const dot = base.lastIndexOf('.')
    const extension = dot > 0 ? base.slice(dot + 1) : ''
    return PREVIEW_EXTENSIONS.has(extension)
  })
  const serializedDraft = computed(() => serializeText(draft.value, eol.value))
  const draftBytes = computed(() => utf8ByteLength(serializedDraft.value))
  const draftIssue = computed<TextConstraintIssue>(() => checkTextConstraints(serializedDraft.value))
  const byteLabel = computed(() => formatBytes(draftBytes.value))
  const eolName = computed(() => eolLabel(eol.value))
  const dirty = computed(() => phase.value === 'ready' && draft.value !== savedText.value)
  const showPreviewSavedHint = computed(() => canPreview.value && dirty.value)
  const lineCount = computed(() => {
    const text = draft.value
    let lines = 1
    for (let i = 0; i < text.length; i += 1) {
      if (text.charCodeAt(i) === 10) lines += 1
    }
    return lines
  })

  const draftProblemText = computed(() => {
    if (draftIssue.value === 'nul') return '草稿包含 NUL 字符，无法保存。'
    if (draftIssue.value === 'too_large') return `草稿超过 ${FILE_LIMIT_LABEL}（UTF-8），无法保存。`
    return ''
  })

  const highlighted = computed<CodeToken[] | null>(() => {
    if (phase.value !== 'ready') return null
    const id = language.value.id
    if (!id) return null
    return highlightCode(draft.value, id, false)
  })

  const gutterWidth = computed(() => `${Math.max(2, String(lineCount.value).length) * 8 + 20}px`)
  const gutterText = computed(() => {
    const total = lineCount.value
    const numbers = new Array<string>(total)
    for (let index = 0; index < total; index += 1) numbers[index] = String(index + 1)
    return numbers.join('\n')
  })
  const gutterStyle = computed(() => ({
    transform: `translateY(${-scrollTop.value}px)`
  }))
  const highlightStyle = computed(() => ({
    transform: `translate(${-scrollLeft.value}px, ${-scrollTop.value}px)`
  }))

  const canSave = computed(
    () =>
      phase.value === 'ready' &&
      !saving.value &&
      !reloading.value &&
      !confirmOpen.value &&
      !conflict.value &&
      !draftIssue.value &&
      dirty.value
  )

  const reloadBusy = computed(() => phase.value === 'loading' || reloading.value)
  const reloadBusyLabel = computed(() => (phase.value === 'loading' ? '加载中' : '重载中'))
  const reloadDisabled = computed(() => phase.value === 'loading' || reloading.value || saving.value)

  const statusTone = computed(() => {
    if (phase.value === 'error') return 'is-error'
    if (phase.value === 'loading' || saving.value || reloading.value) return 'is-busy'
    if (conflict.value || draftIssue.value) return 'is-error'
    if (dirty.value) return 'is-dirty'
    return 'is-saved'
  })

  const statusText = computed(() => {
    if (phase.value === 'loading') return '正在读取…'
    if (phase.value === 'error') return '加载失败'
    if (saving.value) return '正在保存…'
    if (reloading.value) return '正在重载…'
    if (conflict.value) return '保存冲突'
    if (draftIssue.value === 'nul') return '含 NUL 字符'
    if (draftIssue.value === 'too_large') return `超出 ${FILE_LIMIT_LABEL}`
    if (dirty.value) return '未保存'
    return '已保存'
  })

  const copyLabel = computed(() => {
    if (copying.value) return '复制中…'
    if (copyState.value === 'ok') return '已复制'
    if (copyState.value === 'fail') return '复制失败'
    return '复制草稿'
  })

  function announce(message: string): void {
    liveMessage.value = message
    if (liveTimer !== undefined) window.clearTimeout(liveTimer)
    liveTimer = window.setTimeout(() => {
      liveMessage.value = ''
      liveTimer = undefined
    }, 2600)
  }

  function resetCopyState(): void {
    if (copyTimer !== undefined) {
      window.clearTimeout(copyTimer)
      copyTimer = undefined
    }
    copyState.value = 'idle'
  }

  function closeDiskView(): void {
    diskSeq += 1
    diskView.open = false
    diskView.loading = false
    diskView.text = ''
    diskView.version = ''
    diskView.error = ''
  }

  function updateCursor(): void {
    const textarea = textareaRef.value
    if (!textarea) {
      cursorLine.value = 1
      cursorColumn.value = 1
      selectionCount.value = 0
      return
    }
    const position = cursorPosition(
      textarea.value,
      textarea.selectionStart ?? 0,
      textarea.selectionEnd ?? 0
    )
    cursorLine.value = position.line
    cursorColumn.value = position.column
    selectionCount.value = position.selected
  }

  function handleScroll(): void {
    const textarea = textareaRef.value
    if (!textarea) return
    scrollTop.value = textarea.scrollTop
    scrollLeft.value = textarea.scrollLeft
  }

  function handleCursorEvent(): void {
    updateCursor()
    handleScroll()
  }

  function focusEditor(): void {
    if (!props.active || confirmOpen.value || reloading.value) return
    if (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) return
    textareaRef.value?.focus({ preventScroll: true })
  }

  function resetEditorDom(start = 0, end = 0, top = 0, left = 0): void {
    const textarea = textareaRef.value
    if (!textarea) return
    const max = textarea.value.length
    const safeStart = Math.min(Math.max(0, Math.trunc(start) || 0), max)
    const safeEnd = Math.min(Math.max(safeStart, Math.trunc(end) || 0), max)
    textarea.setSelectionRange(safeStart, safeEnd)
    textarea.scrollTop = Math.max(0, top)
    textarea.scrollLeft = Math.max(0, left)
    handleScroll()
    updateCursor()
  }

  async function loadCurrent(): Promise<void> {
    const targetName = props.name
    const targetPath = props.path
    const myEpoch = fileEpoch
    const mySeq = ++loadSeq
    requestedKey = currentKey
    saving.value = false
    reloading.value = false
    confirmOpen.value = false
    closeDiskView()
    resetCopyState()
    conflict.value = false
    loadError.value = ''
    actionError.value = ''
    phase.value = 'loading'
    draft.value = ''
    savedText.value = ''
    version.value = ''
    eol.value = '\n'
    cursorLine.value = 1
    cursorColumn.value = 1
    selectionCount.value = 0
    scrollTop.value = 0
    scrollLeft.value = 0

    if (!targetPath || !targetPath.trim()) {
      loadError.value = '未选择文件'
      phase.value = 'error'
      return
    }

    try {
      const response = await project<ReadResult>(targetName, { op: 'read', path: targetPath })
      if (!alive || myEpoch !== fileEpoch || mySeq !== loadSeq) return
      const parsed = parseReadResult(response)
      if (typeof parsed === 'string') {
        loadError.value = parsed
        phase.value = 'error'
        return
      }
      const normalized = normalizeNewlines(parsed.text)
      draft.value = normalized
      savedText.value = normalized
      eol.value = detectEol(parsed.text)
      version.value = parsed.version
      conflict.value = false
      loadError.value = ''
      actionError.value = ''
      phase.value = 'ready'
      await nextTick()
      if (!alive || myEpoch !== fileEpoch || mySeq !== loadSeq) return
      resetEditorDom(0, 0, 0, 0)
      focusEditor()
    } catch (error) {
      if (!alive || myEpoch !== fileEpoch || mySeq !== loadSeq) return
      draft.value = ''
      savedText.value = ''
      version.value = ''
      phase.value = 'error'
      loadError.value = messageOf(error, '读取文件失败')
    }
  }

  function retryLoad(): void {
    if (phase.value !== 'error') return
    void loadCurrent()
  }

  async function save(): Promise<void> {
    if (!canSave.value) return
    if (checkTextConstraints(serializedDraft.value)) return

    const targetName = props.name
    const targetPath = props.path
    const myEpoch = fileEpoch
    const mySeq = saveSeq
    const draftSnapshot = draft.value
    const textSnapshot = serializeText(draftSnapshot, eol.value)
    const versionSnapshot = version.value

    saving.value = true
    actionError.value = ''
    try {
      const response = await project<WriteResult>(targetName, {
        op: 'write',
        path: targetPath,
        text: textSnapshot,
        version: versionSnapshot
      })
      if (!alive || myEpoch !== fileEpoch || mySeq !== saveSeq) return
      const nextVersion = parseWriteResult(response)
      if (nextVersion === null) {
        actionError.value = '保存失败：项目接口返回了无效数据'
        return
      }
      savedText.value = draftSnapshot
      version.value = nextVersion
      conflict.value = false
      actionError.value = ''
      emit('saved')
      if (dirty.value) emit('dirty', true)
      announce('已保存')
    } catch (error) {
      if (!alive || myEpoch !== fileEpoch || mySeq !== saveSeq) return
      if (isConflictError(error)) {
        conflict.value = true
        actionError.value = ''
        closeDiskView()
        announce('保存冲突，本地草稿已保留')
      } else {
        actionError.value = `保存失败：${messageOf(error, '请稍后重试')}`
        announce('保存失败')
      }
    } finally {
      if (alive && myEpoch === fileEpoch && mySeq === saveSeq) saving.value = false
    }
  }

  async function viewDisk(): Promise<void> {
    if (diskView.loading || reloading.value) return
    const targetName = props.name
    const targetPath = props.path
    const myEpoch = fileEpoch
    const seq = ++diskSeq
    diskView.open = true
    diskView.loading = true
    diskView.text = ''
    diskView.version = ''
    diskView.error = ''
    try {
      const response = await project<ReadResult>(targetName, { op: 'read', path: targetPath })
      if (!alive || myEpoch !== fileEpoch || seq !== diskSeq) return
      const parsed = parseReadResult(response)
      if (typeof parsed === 'string') {
        diskView.error = parsed
        diskView.loading = false
        return
      }
      diskView.text = parsed.text
      diskView.version = parsed.version
      diskView.loading = false
    } catch (error) {
      if (!alive || myEpoch !== fileEpoch || seq !== diskSeq) return
      diskView.loading = false
      diskView.error = messageOf(error, '读取磁盘文件失败')
    }
  }

  function reloadFromDisk(): void {
    if (phase.value !== 'ready' || reloading.value || saving.value) return
    const targetName = props.name
    const targetPath = props.path
    const myEpoch = fileEpoch
    const mySeq = ++loadSeq
    confirmOpen.value = false
    closeDiskView()
    resetCopyState()
    reloading.value = true
    actionError.value = ''
    void (async () => {
      try {
        const response = await project<ReadResult>(targetName, { op: 'read', path: targetPath })
        if (!alive || myEpoch !== fileEpoch || mySeq !== loadSeq) return
        const parsed = parseReadResult(response)
        if (typeof parsed === 'string') {
          actionError.value = `重新加载失败：${parsed}`
          return
        }
        const normalized = normalizeNewlines(parsed.text)
        draft.value = normalized
        savedText.value = normalized
        eol.value = detectEol(parsed.text)
        version.value = parsed.version
        conflict.value = false
        loadError.value = ''
        actionError.value = ''
        await nextTick()
        if (!alive || myEpoch !== fileEpoch || mySeq !== loadSeq) return
        resetEditorDom(0, 0, 0, 0)
        announce('已重新加载磁盘版本')
        focusEditor()
      } catch (error) {
        if (!alive || myEpoch !== fileEpoch || mySeq !== loadSeq) return
        actionError.value = `重新加载失败：${messageOf(error, '请稍后重试')}`
      } finally {
        if (alive && myEpoch === fileEpoch && mySeq === loadSeq) reloading.value = false
      }
    })()
  }

  function requestReload(): void {
    if (reloading.value) return
    if (phase.value === 'error') {
      retryLoad()
      return
    }
    if (phase.value !== 'ready' || saving.value) return
    if (dirty.value || conflict.value) {
      confirmOpen.value = true
      return
    }
    reloadFromDisk()
  }

  function confirmReload(): void {
    confirmOpen.value = false
    reloadFromDisk()
  }

  function cancelConfirm(): void {
    confirmOpen.value = false
  }

  async function copyDraft(): Promise<void> {
    if (copying.value) return
    const myEpoch = fileEpoch
    copying.value = true
    resetCopyState()
    const raw = serializedDraft.value
    let ok = false
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(raw)
        ok = true
      }
    } catch {
      ok = false
    }
    if (!alive || myEpoch !== fileEpoch) return
    if (!ok) ok = legacyCopy(raw)
    copying.value = false
    copyState.value = ok ? 'ok' : 'fail'
    announce(ok ? '草稿已复制' : '复制失败，请手动选择文本复制')
    copyTimer = window.setTimeout(() => {
      copyState.value = 'idle'
      copyTimer = undefined
    }, 1800)
  }

  function handleInput(): void {
    const textarea = textareaRef.value
    if (!textarea || phase.value !== 'ready' || reloading.value) return
    if (draft.value !== textarea.value) draft.value = textarea.value
    if (actionError.value) actionError.value = ''
    if (copyState.value !== 'idle') resetCopyState()
    updateCursor()
    handleScroll()
  }

  function applyIndent(outdent: boolean): void {
    const textarea = textareaRef.value
    if (!textarea || phase.value !== 'ready' || reloading.value || textarea.readOnly) return
    const edit = indentSelection(
      textarea.value,
      textarea.selectionStart ?? 0,
      textarea.selectionEnd ?? 0,
      outdent
    )
    if (!edit.changed) return

    let appliedByCommand = false
    try {
      textarea.setSelectionRange(edit.replaceStart, edit.replaceEnd)
      if (typeof document.execCommand === 'function') {
        appliedByCommand = document.execCommand('insertText', false, edit.insert)
      }
    } catch {
      appliedByCommand = false
    }

    if (!appliedByCommand || textarea.value !== edit.value) {
      textarea.value = edit.value
      if (draft.value !== edit.value) draft.value = edit.value
      if (actionError.value) actionError.value = ''
    } else if (draft.value !== textarea.value) {
      draft.value = textarea.value
      if (actionError.value) actionError.value = ''
    }
    if (copyState.value !== 'idle') resetCopyState()
    textarea.setSelectionRange(edit.start, edit.end)
    updateCursor()
    handleScroll()
  }

  function handleTextareaKeydown(event: KeyboardEvent): void {
    const composingNow = composing.value || event.isComposing || event.keyCode === 229
    if (isSaveShortcut(event)) {
      event.stopPropagation()
      event.preventDefault()
      if (props.active && !composingNow) void save()
      return
    }
    if (composingNow || event.defaultPrevented) return
    if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey) return
    if (!props.active || phase.value !== 'ready' || reloading.value) return
    event.preventDefault()
    applyIndent(event.shiftKey)
  }

  function handleCompositionStart(): void {
    composing.value = true
  }

  function handleCompositionEnd(): void {
    composing.value = false
    handleInput()
  }

  function handleSelectionChange(): void {
    if (document.activeElement === textareaRef.value) updateCursor()
  }

  function handleWindowKeydown(event: KeyboardEvent): void {
    if (confirmOpen.value) {
      if (event.key === 'Escape') {
        event.preventDefault()
        cancelConfirm()
      } else if (isSaveShortcut(event)) {
        event.preventDefault()
      }
      return
    }
    if (!props.active) return
    if (!isSaveShortcut(event)) return
    event.preventDefault()
    void save()
  }

  function handleBeforeUnload(event: BeforeUnloadEvent): void {
    if (!dirty.value) return
    event.preventDefault()
    event.returnValue = ''
  }

  function syncSource(): void {
    const key = keyOf(props.name, props.path)
    if (key !== currentKey) {
      fileEpoch += 1
      loadSeq += 1
      saveSeq += 1
      diskSeq += 1
      saving.value = false
      reloading.value = false
      copying.value = false
      confirmOpen.value = false
      requestedKey = ''
      currentKey = key
      closeDiskView()
      resetCopyState()
      phase.value = 'loading'
      draft.value = ''
      savedText.value = ''
      version.value = ''
      eol.value = '\n'
      conflict.value = false
      loadError.value = ''
      actionError.value = ''
      composing.value = false
      cursorLine.value = 1
      cursorColumn.value = 1
      selectionCount.value = 0
      scrollLeft.value = 0
      scrollTop.value = 0
      if (props.active) void loadCurrent()
      return
    }
    if (props.active && phase.value === 'loading' && requestedKey !== key) {
      void loadCurrent()
      return
    }
    if (props.active && phase.value === 'ready') {
      void nextTick(focusEditor)
    }
  }

  watch([() => props.name, () => props.path, () => props.active], syncSource, { immediate: true })

  watch(
    dirty,
    (value) => {
      markEditorUnsaved(editorToken, value)
      emit('dirty', value)
    },
    { flush: 'sync' }
  )

  watch(confirmOpen, (open) => {
    if (!open) return
    void nextTick(() => cancelButtonRef.value?.focus())
  })

  // Register route guards only when a router is installed so isolated mounts work.
  if (inject(routerKey, null)) {
    onBeforeRouteLeave(() => {
      if (!dirty.value) return true
      return window.confirm('当前文件有未保存的修改，确定离开吗？')
    })
    onBeforeRouteUpdate((to, from) => {
      if (routeInstanceName(to.params.name) === routeInstanceName(from.params.name)) return true
      if (!dirty.value) return true
      return window.confirm('切换实例将丢失当前文件未保存的修改，确定离开当前实例吗？')
    })
  }

  onMounted(() => {
    alive = true
    window.addEventListener('keydown', handleWindowKeydown)
    window.addEventListener('beforeunload', handleBeforeUnload)
    document.addEventListener('selectionchange', handleSelectionChange)
  })

  onBeforeUnmount(() => {
    alive = false
    fileEpoch += 1
    loadSeq += 1
    saveSeq += 1
    diskSeq += 1
    markEditorUnsaved(editorToken, false)
    window.removeEventListener('keydown', handleWindowKeydown)
    window.removeEventListener('beforeunload', handleBeforeUnload)
    document.removeEventListener('selectionchange', handleSelectionChange)
    if (copyTimer !== undefined) window.clearTimeout(copyTimer)
    if (liveTimer !== undefined) window.clearTimeout(liveTimer)
  })

  return {
    ZERO_WIDTH,
    FILE_LIMIT_LABEL,
    textareaRef,
    cancelButtonRef,
    phase,
    draft,
    loadError,
    conflict,
    actionError,
    saving,
    reloading,
    confirmOpen,
    composing,
    cursorLine,
    cursorColumn,
    selectionCount,
    liveMessage,
    copyState,
    copying,
    diskView,
    fileName,
    language,
    canPreview,
    draftIssue,
    byteLabel,
    eolName,
    dirty,
    showPreviewSavedHint,
    lineCount,
    draftProblemText,
    highlighted,
    gutterWidth,
    gutterText,
    gutterStyle,
    highlightStyle,
    canSave,
    reloadBusy,
    reloadBusyLabel,
    reloadDisabled,
    statusTone,
    statusText,
    copyLabel,
    closeDiskView,
    handleScroll,
    handleCursorEvent,
    retryLoad,
    save,
    viewDisk,
    requestReload,
    confirmReload,
    cancelConfirm,
    copyDraft,
    handleInput,
    handleTextareaKeydown,
    handleCompositionStart,
    handleCompositionEnd
  }
}
