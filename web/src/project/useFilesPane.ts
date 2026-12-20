import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { project } from './api'
import {
  coversPath,
  errorMessage,
  isValidEntryName,
  isValidRelativePath as isValidPath,
  joinPath,
  parentOf,
  validateEntryName,
  validateMoveTarget
} from './paths'

export type EntryKind = 'dir' | 'file' | 'link' | 'other'
export type OperableKind = 'file' | 'dir'
export type FormMode = 'file' | 'dir' | 'move'
export type MobileView = 'list' | 'editor'
export type DeletePhase = 'loading' | 'confirm' | 'deleting' | 'error'

export interface FileEntry {
  name: string
  kind: EntryKind
  size: number
}

interface ListResponse {
  ok: true
  entries: Array<{ name: string; kind: EntryKind; size: number }>
  truncated: boolean
}

interface ReadResponse {
  ok: true
  text: string
  version: string
}

interface OkResponse {
  ok: true
}

export interface DeleteState {
  open: boolean
  phase: DeletePhase
  kind: OperableKind
  path: string
  name: string
  version: string
  error: string
}

interface OpenRequestResult {
  kind: 'none' | 'invalid' | 'ok'
  path: string
}

export interface FilesPaneProps {
  name: string
  active: boolean
  openFile: { path: string; seq: number } | null
}

export interface FilesPaneEmit {
  (e: 'git', payload: string): void
  (e: 'preview', payload: string): void
}

const NARROW_QUERY = '(max-width: 768px)'
const MAX_NAV_WIDTH = 768
const IMAGE_PREVIEW_EXTENSIONS = new Set(['png', 'jpeg', 'jpg', 'webp'])
const KIND_ORDER: Record<EntryKind, number> = { dir: 0, file: 1, link: 2, other: 3 }
const entryCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function isImagePreviewPath(path: string): boolean {
  const base = path.slice(path.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return false
  return IMAGE_PREVIEW_EXTENSIONS.has(base.slice(dot + 1).toLowerCase())
}

export function formatSize(size: number): string {
  if (!Number.isFinite(size) || size < 0) return ''
  if (size < 1024) return `${Math.floor(size)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = size / 1024
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`
}

function normalizeEntries(raw: ListResponse['entries']): FileEntry[] {
  const result: FileEntry[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const name = typeof item.name === 'string' ? item.name : ''
    if (!name) continue
    let kind: EntryKind
    if (isValidEntryName(name) && (item.kind === 'dir' || item.kind === 'file')) {
      kind = item.kind
    } else if (item.kind === 'link') {
      kind = 'link'
    } else {
      kind = 'other'
    }
    const size =
      typeof item.size === 'number' && Number.isFinite(item.size) && item.size >= 0 ? item.size : 0
    result.push({ name, kind, size })
  }
  result.sort((a, b) => {
    const rank = KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    return rank !== 0 ? rank : entryCollator.compare(a.name, b.name)
  })
  return result
}

function readNarrow(): boolean {
  if (typeof window === 'undefined') return false
  try {
    if (typeof window.matchMedia === 'function') return window.matchMedia(NARROW_QUERY).matches
  } catch {
    // Fall through to innerWidth check below.
  }
  return window.innerWidth <= MAX_NAV_WIDTH
}

export function useFilesPane(props: FilesPaneProps, emit: FilesPaneEmit) {
  const isNarrow = ref(readNarrow())
  let mediaQuery: MediaQueryList | null = null

  function syncNarrow(): void {
    isNarrow.value = readNarrow()
  }

  let booted = false
  let generation = 0
  let listSeq = 0
  let openFlowSeq = 0
  let deleteFlow = 0
  let consumedOpenSeq: number | null = null

  const currentDir = ref('')
  const entries = ref<FileEntry[]>([])
  const truncated = ref(false)
  const listLoading = ref(false)
  const listError = ref('')
  const notice = ref('')

  const openPath = ref('')
  const dirty = ref(false)
  const mobileView = ref<MobileView>('list')

  const formOpen = ref(false)
  const formMode = ref<FormMode>('file')
  const formValue = ref('')
  const formTargetPath = ref('')
  const formTargetKind = ref<OperableKind>('file')
  const formParentDir = ref('')
  const formError = ref('')
  const formBusy = ref(false)
  const formInputRef = ref<{ focus: () => void; select?: () => void } | null>(null)

  const discardOpen = ref(false)
  const discardMessage = ref('')
  const discardConfirmText = ref('放弃修改')
  let discardResolver: ((ok: boolean) => void) | null = null

  const deleteState = reactive<DeleteState>({
    open: false,
    phase: 'confirm',
    kind: 'file',
    path: '',
    name: '',
    version: '',
    error: ''
  })

  const crumbs = computed(() => {
    if (!currentDir.value) return []
    let acc = ''
    return currentDir.value.split('/').map((name) => {
      acc = acc ? `${acc}/${name}` : name
      return { name, path: acc }
    })
  })

  const canCreate = computed(() => !listLoading.value && !listError.value)
  const hasOpenFile = computed(() => openPath.value.length > 0)
  const mobileEditorVisible = computed(() => mobileView.value === 'editor' && hasOpenFile.value)
  const listPaneHidden = computed(() => isNarrow.value && mobileEditorVisible.value)
  const editorPaneHidden = computed(() => isNarrow.value && !mobileEditorVisible.value)
  const editorActive = computed(() => props.active && (!isNarrow.value || mobileEditorVisible.value))
  const deleteBusy = computed(() => deleteState.phase === 'deleting')

  const formTitle = computed(() => {
    if (formMode.value === 'file') return '新建文件'
    if (formMode.value === 'dir') return '新建目录'
    return '重命名或移动'
  })

  const formLabel = computed(() => {
    if (formMode.value === 'file') return '文件名'
    if (formMode.value === 'dir') return '目录名'
    return '目标路径'
  })

  const formPlaceholder = computed(() => {
    if (formMode.value === 'file') return '例如 index.html'
    if (formMode.value === 'dir') return '例如 components'
    return '相对工作区根目录的新路径'
  })

  const formSubmitText = computed(() => {
    if (formMode.value === 'file') return '创建并打开'
    if (formMode.value === 'dir') return '创建目录'
    return '保存'
  })

  const formHint = computed(() => {
    const parentLabel = formParentDir.value ? `「${formParentDir.value}」` : '工作区根目录'
    if (formMode.value === 'file') {
      return `将在${parentLabel}下创建空文件，创建后自动打开。不能使用 .、..、.git、反斜杠或控制字符。`
    }
    if (formMode.value === 'dir') {
      return `将在${parentLabel}下创建目录。不能使用 .、..、.git、反斜杠或控制字符。`
    }
    return '路径相对工作区根目录；修改末尾名称可重命名，修改前面的目录可移动。'
  })

  const deleteTitle = computed(() => (deleteState.kind === 'dir' ? '删除空目录' : '删除文件'))

  function isOperable(item: FileEntry): boolean {
    return item.kind === 'dir' || item.kind === 'file'
  }

  function entryPath(item: FileEntry): string {
    return joinPath(currentDir.value, item.name)
  }

  function entryAriaLabel(item: FileEntry): string {
    if (item.kind === 'dir') return `进入目录 ${item.name}`
    if (item.kind === 'file') return `打开文件 ${item.name}`
    if (item.kind === 'link') return `符号链接 ${item.name}，不可操作`
    return `特殊文件 ${item.name}，不可操作`
  }

  function entryTitle(item: FileEntry): string {
    const path = entryPath(item)
    if (item.kind === 'dir') return `${path}/`
    if (item.kind === 'file') return `${path} · ${formatSize(item.size)}`
    if (item.kind === 'link') return `${path}（符号链接，不可操作）`
    return `${path}（特殊文件，不可操作）`
  }

  async function loadDir(dir: string): Promise<void> {
    if (!isValidPath(dir, true)) return
    const seq = ++listSeq
    const gen = generation
    const apiName = props.name
    const dirChanged = currentDir.value !== dir
    currentDir.value = dir
    if (dirChanged) {
      entries.value = []
      truncated.value = false
    }
    listLoading.value = true
    listError.value = ''
    try {
      const res = await project<ListResponse>(apiName, { op: 'list', path: dir })
      if (seq !== listSeq || gen !== generation) return
      if (!res || res.ok !== true || !Array.isArray(res.entries)) {
        throw new Error('目录列表数据无效。')
      }
      entries.value = normalizeEntries(res.entries)
      truncated.value = Boolean(res.truncated)
    } catch (error) {
      if (seq !== listSeq || gen !== generation) return
      entries.value = []
      truncated.value = false
      listError.value = errorMessage(error, '读取目录失败。')
    } finally {
      if (seq === listSeq && gen === generation) listLoading.value = false
    }
  }

  function navigateTo(dir: string): void {
    if (!isValidPath(dir, true)) return
    notice.value = ''
    void loadDir(dir)
  }

  function refreshDir(): void {
    if (listLoading.value) return
    navigateTo(currentDir.value)
  }

  function goParent(): void {
    if (!currentDir.value) return
    navigateTo(parentOf(currentDir.value))
  }

  function emitGit(): void {
    emit('git', currentDir.value)
  }

  function activateEntry(item: FileEntry): void {
    if (!isOperable(item)) return
    const path = entryPath(item)
    if (!isValidPath(path)) return
    if (item.kind === 'dir') {
      if (listLoading.value) return
      navigateTo(path)
      return
    }
    if (isImagePreviewPath(path)) {
      notice.value = ''
      emit('preview', path)
      return
    }
    void openRequestedPath(path)
  }

  function closeOpenEditor(): void {
    openPath.value = ''
    dirty.value = false
    mobileView.value = 'list'
  }

  function onEditorDirty(value: boolean): void {
    dirty.value = Boolean(value)
  }

  function onEditorSaved(): void {
    void loadDir(currentDir.value)
  }

  function onEditorPreview(): void {
    if (openPath.value) emit('preview', openPath.value)
  }

  async function onEditorBack(): Promise<void> {
    if (isNarrow.value) {
      await backToList()
      return
    }
    if (!openPath.value) return
    if (dirty.value) {
      const ok = await askDiscard('关闭当前文件将放弃未保存的修改。', '放弃并关闭')
      if (!ok) return
    }
    closeOpenEditor()
  }

  async function backToList(): Promise<void> {
    if (mobileView.value !== 'editor' && !hasOpenFile.value) return
    if (dirty.value) {
      const ok = await askDiscard('返回文件列表将放弃当前文件未保存的修改。', '放弃并返回')
      if (!ok) return
      closeOpenEditor()
      return
    }
    mobileView.value = 'list'
  }

  async function openRequestedPath(path: string): Promise<void> {
    if (!isValidPath(path)) {
      notice.value = '无法打开文件：路径无效。'
      return
    }
    if (discardResolver) resolveDiscard(false)
    const flow = ++openFlowSeq
    const targetDir = parentOf(path)

    if (path === openPath.value) {
      mobileView.value = 'editor'
      notice.value = ''
      if (currentDir.value !== targetDir) navigateTo(targetDir)
      return
    }

    if (dirty.value) {
      const ok = await askDiscard(
        `切换到「${path}」将放弃当前文件「${openPath.value}」未保存的修改。`,
        '放弃并切换'
      )
      if (!ok || flow !== openFlowSeq) return
    }
    if (flow !== openFlowSeq) return

    dirty.value = false
    openPath.value = path
    mobileView.value = 'editor'
    notice.value = ''
    navigateTo(targetDir)
  }

  function takeOpenRequest(): OpenRequestResult {
    const req = props.openFile
    if (!req) return { kind: 'none', path: '' }
    if (consumedOpenSeq === req.seq) return { kind: 'none', path: '' }
    consumedOpenSeq = req.seq
    const rawPath: unknown = req.path
    const path = typeof rawPath === 'string' ? rawPath : ''
    if (!isValidPath(rawPath)) return { kind: 'invalid', path }
    return { kind: 'ok', path: rawPath }
  }

  async function consumeOpenRequest(): Promise<void> {
    const req = takeOpenRequest()
    if (req.kind === 'none') return
    if (discardResolver) resolveDiscard(false)
    openFlowSeq += 1
    if (req.kind === 'invalid') {
      notice.value = '无法打开文件：路径无效。'
      return
    }
    await openRequestedPath(req.path)
  }

  function bootstrapWorkspace(): void {
    const req = takeOpenRequest()
    if (req.kind === 'ok') {
      void openRequestedPath(req.path)
      return
    }
    if (req.kind === 'invalid') notice.value = '无法打开文件：路径无效。'
    void loadDir('')
  }

  function resetWorkspace(): void {
    generation += 1
    listSeq += 1
    openFlowSeq += 1
    deleteFlow += 1
    consumedOpenSeq = null
    if (discardResolver) resolveDiscard(false)
    discardOpen.value = false
    formOpen.value = false
    formBusy.value = false
    formError.value = ''
    formValue.value = ''
    formTargetPath.value = ''
    deleteState.open = false
    deleteState.phase = 'confirm'
    deleteState.kind = 'file'
    deleteState.path = ''
    deleteState.name = ''
    deleteState.version = ''
    deleteState.error = ''
    currentDir.value = ''
    entries.value = []
    truncated.value = false
    listLoading.value = false
    listError.value = ''
    notice.value = ''
    openPath.value = ''
    dirty.value = false
    mobileView.value = 'list'
  }

  function askDiscard(message: string, confirmText: string): Promise<boolean> {
    if (discardResolver) {
      const previous = discardResolver
      discardResolver = null
      previous(false)
    }
    discardMessage.value = message
    discardConfirmText.value = confirmText
    discardOpen.value = true
    return new Promise<boolean>((resolve) => {
      discardResolver = resolve
    })
  }

  function resolveDiscard(ok: boolean): void {
    const resolve = discardResolver
    discardResolver = null
    discardOpen.value = false
    resolve?.(ok)
  }

  function onDiscardVisibility(value: boolean): void {
    if (!value && discardResolver) resolveDiscard(false)
  }

  function onDiscardClosed(): void {
    if (discardResolver && !discardOpen.value) resolveDiscard(false)
  }

  function openCreateDialog(mode: 'file' | 'dir'): void {
    if (!canCreate.value) return
    formMode.value = mode
    formValue.value = ''
    formTargetPath.value = ''
    formParentDir.value = currentDir.value
    formError.value = ''
    formBusy.value = false
    formOpen.value = true
  }

  function openMoveDialog(item: FileEntry): void {
    if (!canCreate.value || !isOperable(item)) return
    const path = entryPath(item)
    if (!isValidPath(path)) return
    formMode.value = 'move'
    formTargetPath.value = path
    formTargetKind.value = item.kind === 'dir' ? 'dir' : 'file'
    formValue.value = path
    formParentDir.value = currentDir.value
    formError.value = ''
    formBusy.value = false
    formOpen.value = true
  }

  function closeFormDialog(): void {
    if (formBusy.value) return
    formOpen.value = false
  }

  function onFormClosed(): void {
    if (formOpen.value) return
    formBusy.value = false
    formError.value = ''
    formValue.value = ''
    formTargetPath.value = ''
  }

  function focusFormInput(): void {
    void nextTick(() => {
      const input = formInputRef.value
      input?.focus()
      if (formMode.value === 'move') input?.select?.()
    })
  }

  function onFormEnter(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return
    void submitForm()
  }

  async function submitForm(): Promise<void> {
    if (formBusy.value || !formOpen.value) return
    formError.value = ''
    const mode = formMode.value
    const gen = generation
    const apiName = props.name

    if (mode === 'file' || mode === 'dir') {
      const check = validateEntryName(formValue.value)
      if (!check.ok) {
        formError.value = check.error
        return
      }
      const parent = formParentDir.value
      const path = joinPath(parent, check.name)
      if (!isValidPath(path)) {
        formError.value = '生成的路径无效，请检查名称。'
        return
      }

      if (mode === 'file' && dirty.value) {
        formBusy.value = true
        const ok = await askDiscard(
          `新建并打开文件「${path}」将放弃当前文件「${openPath.value}」未保存的修改。`,
          '放弃并新建'
        )
        if (gen !== generation) return
        if (!ok || !formOpen.value) {
          formBusy.value = false
          return
        }
      }

      formBusy.value = true
      try {
        if (mode === 'file') await project<OkResponse>(apiName, { op: 'create', path })
        else await project<OkResponse>(apiName, { op: 'mkdir', path })
        if (gen !== generation) return
        formOpen.value = false
        formBusy.value = false
        formError.value = ''
        notice.value = ''
        if (mode === 'file') {
          dirty.value = false
          openPath.value = path
          mobileView.value = 'editor'
        }
        if (currentDir.value === parent) void loadDir(parent)
        else navigateTo(parent)
      } catch (error) {
        if (gen !== generation) return
        formBusy.value = false
        formError.value = errorMessage(error, mode === 'file' ? '新建文件失败。' : '新建目录失败。')
      }
      return
    }

    const source = formTargetPath.value
    const targetCheck = validateMoveTarget(source, formTargetKind.value, formValue.value)
    if (!targetCheck.ok) {
      formError.value = targetCheck.error
      return
    }
    const target = targetCheck.target

    if (dirty.value && coversPath(source, openPath.value)) {
      formBusy.value = true
      const ok = await askDiscard(
        `重命名或移动「${source}」将放弃当前文件未保存的修改。`,
        '放弃并继续'
      )
      if (gen !== generation) return
      if (!ok || !formOpen.value) {
        formBusy.value = false
        return
      }
    }

    formBusy.value = true
    try {
      await project<OkResponse>(apiName, { op: 'rename', path: source, to: target })
      if (gen !== generation) return
      formOpen.value = false
      formBusy.value = false
      formError.value = ''
      notice.value = ''
      if (openPath.value && coversPath(source, openPath.value)) {
        if (dirty.value) {
          closeOpenEditor()
        } else {
          openPath.value = target + openPath.value.slice(source.length)
        }
      }
      void loadDir(currentDir.value)
    } catch (error) {
      if (gen !== generation) return
      formBusy.value = false
      formError.value = errorMessage(error, '重命名或移动失败。')
    }
  }

  async function startDelete(item: FileEntry): Promise<void> {
    if (!isOperable(item) || !canCreate.value || deleteState.open) return
    const path = entryPath(item)
    if (!isValidPath(path)) return
    const kind: OperableKind = item.kind === 'dir' ? 'dir' : 'file'
    const flow = ++deleteFlow
    if (dirty.value && coversPath(path, openPath.value)) {
      const ok = await askDiscard(
        `删除「${path}」将放弃当前文件未保存的修改。`,
        '放弃并继续删除'
      )
      if (!ok || flow !== deleteFlow) return
    }
    if (flow !== deleteFlow) return
    deleteState.open = true
    deleteState.kind = kind
    deleteState.path = path
    deleteState.name = item.name
    deleteState.version = ''
    deleteState.error = ''
    deleteState.phase = 'loading'
    void prepareDelete(flow)
  }

  async function prepareDelete(flow: number): Promise<void> {
    const gen = generation
    const apiName = props.name
    const kind = deleteState.kind
    const path = deleteState.path
    deleteState.phase = 'loading'
    deleteState.error = ''
    deleteState.version = ''
    try {
      if (kind === 'dir') {
        const res = await project<ListResponse>(apiName, { op: 'list', path })
        if (flow !== deleteFlow || gen !== generation) return
        if (!res || res.ok !== true || !Array.isArray(res.entries)) {
          throw new Error('目录列表数据无效。')
        }
        if (res.entries.length > 0 || res.truncated) {
          throw new Error('目录不为空，不能删除。仅支持删除空目录，不会递归删除其中的内容。')
        }
        deleteState.version = ''
      } else {
        const res = await project<ReadResponse>(apiName, { op: 'read', path })
        if (flow !== deleteFlow || gen !== generation) return
        if (!res || res.ok !== true || typeof res.version !== 'string') {
          throw new Error('读取文件版本失败。')
        }
        deleteState.version = res.version
      }
      if (flow !== deleteFlow || gen !== generation) return
      deleteState.phase = 'confirm'
    } catch (error) {
      if (flow !== deleteFlow || gen !== generation) return
      deleteState.phase = 'error'
      deleteState.error = errorMessage(error, kind === 'dir' ? '检查目录失败。' : '读取文件版本失败。')
    }
  }

  function retryDelete(): void {
    if (deleteState.phase !== 'error') return
    const flow = ++deleteFlow
    void prepareDelete(flow)
  }

  async function confirmDelete(): Promise<void> {
    if (deleteState.phase !== 'confirm') return
    const gen = generation
    const apiName = props.name
    const kind = deleteState.kind
    const path = deleteState.path
    const version = kind === 'dir' ? '' : deleteState.version
    const flow = ++deleteFlow
    deleteState.phase = 'deleting'
    deleteState.error = ''
    try {
      await project<OkResponse>(apiName, { op: 'delete', path, version })
      if (flow !== deleteFlow || gen !== generation) return
      deleteState.open = false
      if (openPath.value && coversPath(path, openPath.value)) closeOpenEditor()
      notice.value = ''
      void loadDir(currentDir.value)
    } catch (error) {
      if (flow !== deleteFlow || gen !== generation) return
      deleteState.phase = 'error'
      deleteState.error = errorMessage(error, '删除失败。')
    }
  }

  function closeDeleteDialog(): void {
    if (deleteState.phase === 'deleting') return
    deleteFlow += 1
    deleteState.open = false
    deleteState.error = ''
  }

  function onDeleteVisibility(value: boolean): void {
    if (!value) closeDeleteDialog()
  }

  function onDeleteClosed(): void {
    if (deleteState.open) return
    deleteState.phase = 'confirm'
    deleteState.error = ''
    deleteState.version = ''
    deleteState.path = ''
    deleteState.name = ''
  }

  watch(
    () => [props.name, props.openFile?.seq ?? 0, props.openFile?.path ?? '', props.openFile ? 1 : 0] as const,
    (value, oldValue) => {
      if (!booted) {
        booted = true
        bootstrapWorkspace()
        return
      }
      if (oldValue && oldValue[0] !== value[0]) {
        resetWorkspace()
        bootstrapWorkspace()
        return
      }
      if (
        oldValue &&
        (oldValue[1] !== value[1] || oldValue[2] !== value[2] || oldValue[3] !== value[3])
      ) {
        void consumeOpenRequest()
      }
    },
    { immediate: true }
  )

  watch(isNarrow, (narrow) => {
    if (narrow && !hasOpenFile.value) mobileView.value = 'list'
  })

  onMounted(() => {
    if (typeof window === 'undefined') return
    if (typeof window.matchMedia === 'function') {
      try {
        mediaQuery = window.matchMedia(NARROW_QUERY)
        if (typeof mediaQuery.addEventListener === 'function') {
          mediaQuery.addEventListener('change', syncNarrow)
        } else if (typeof mediaQuery.addListener === 'function') {
          mediaQuery.addListener(syncNarrow)
        }
      } catch {
        mediaQuery = null
      }
    }
    window.addEventListener('resize', syncNarrow)
    syncNarrow()
  })

  onBeforeUnmount(() => {
    generation += 1
    listSeq += 1
    openFlowSeq += 1
    deleteFlow += 1
    if (discardResolver) resolveDiscard(false)
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', syncNarrow)
      if (mediaQuery) {
        if (typeof mediaQuery.removeEventListener === 'function') {
          mediaQuery.removeEventListener('change', syncNarrow)
        } else if (typeof mediaQuery.removeListener === 'function') {
          mediaQuery.removeListener(syncNarrow)
        }
      }
    }
    mediaQuery = null
  })

  return {
    isNarrow,
    currentDir,
    entries,
    truncated,
    listLoading,
    listError,
    notice,
    openPath,
    formOpen,
    formMode,
    formValue,
    formTargetPath,
    formError,
    formBusy,
    formInputRef,
    discardOpen,
    discardMessage,
    discardConfirmText,
    deleteState,
    crumbs,
    canCreate,
    hasOpenFile,
    listPaneHidden,
    editorPaneHidden,
    editorActive,
    deleteBusy,
    formTitle,
    formLabel,
    formPlaceholder,
    formSubmitText,
    formHint,
    deleteTitle,
    formatSize,
    isOperable,
    entryPath,
    entryAriaLabel,
    entryTitle,
    navigateTo,
    refreshDir,
    goParent,
    emitGit,
    activateEntry,
    onEditorDirty,
    onEditorSaved,
    onEditorPreview,
    onEditorBack,
    resolveDiscard,
    onDiscardVisibility,
    onDiscardClosed,
    openCreateDialog,
    openMoveDialog,
    closeFormDialog,
    onFormClosed,
    focusFormInput,
    onFormEnter,
    submitForm,
    startDelete,
    retryDelete,
    confirmDelete,
    closeDeleteDialog,
    onDeleteVisibility,
    onDeleteClosed
  }
}
