import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { project, ProjectError } from './api'
import {
  WORKSPACE_ROOT,
  errorMessage,
  joinWorkspacePath,
  normalizeRootDir
} from './paths'
import {
  buildGitCommitRequest,
  buildGitRequest,
  isValidGitEntryPath,
  type GitDiffResponse as GitDiffResult,
  type GitEntry,
  type GitStatusResponse as GitStatusResult
} from './git'

export type GitSide = 'unstaged' | 'staged'
export type OpenRoot = { path: string; seq: number }
export interface GitRow {
  key: string
  side: GitSide
  entry: GitEntry
  code: string
  /** Validated repo-relative path for git_diff/stage/unstage, or null when unsafe. */
  repoPath: string | null
  /** Workspace-relative open target, or null when the entry path is unsafe (.., \, etc.). */
  openPath: string | null
}

export interface GitPaneProps {
  name: string
  active: boolean
  openRoot?: OpenRoot | null
}

export type GitPaneEmit = (e: 'open', path: string) => void

const WIDE_BREAKPOINT = 680

const STATUS_LABELS: Record<string, string> = {
  M: '修改',
  A: '新增',
  D: '删除',
  R: '重命名',
  C: '复制',
  T: '类型变更',
  U: '冲突',
  '?': '未跟踪',
  '!': '忽略',
  '??': '未跟踪'
}

export function statusLabel(code: string): string {
  return STATUS_LABELS[code] ?? '变更'
}

export function statusGlyph(code: string): string {
  return code === '??' ? '?' : code
}

export function statusTone(code: string): 'add' | 'del' | 'mod' | 'move' | 'conflict' | 'plain' {
  switch (code) {
    case 'A':
    case '?':
    case '??':
      return 'add'
    case 'D':
      return 'del'
    case 'M':
    case 'T':
      return 'mod'
    case 'R':
    case 'C':
      return 'move'
    case 'U':
      return 'conflict'
    default:
      return 'plain'
  }
}

function normalizeEntries(raw: unknown): GitEntry[] {
  if (!Array.isArray(raw)) return []
  const out: GitEntry[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (typeof record.path !== 'string' || !record.path) continue
    const x = typeof record.x === 'string' && record.x ? record.x.charAt(0) : ' '
    const y = typeof record.y === 'string' && record.y ? record.y.charAt(0) : ' '
    const entry: GitEntry = { path: record.path, x, y }
    if (typeof record.original === 'string' && record.original) entry.original = record.original
    out.push(entry)
  }
  return out
}

export function useGitPane(props: GitPaneProps, emit: GitPaneEmit) {
  const rootEl = ref<HTMLElement | null>(null)
  const wide = ref(true)
  const rootInput = ref('')
  const appliedRel = ref('')
  const rootError = ref('')

  const status = ref<GitStatusResult | null>(null)
  const statusLoading = ref(false)
  const statusError = ref('')

  const selection = ref<{ key: string; side: GitSide; path: string } | null>(null)
  const mobileDiff = ref(false)
  const diffText = ref('')
  const diffTruncated = ref(false)
  const diffLoading = ref(false)
  const diffError = ref('')

  const acting = ref<string | null>(null)
  const actionError = ref('')
  const batchBusy = ref(false)

  const commitMessage = ref('')
  const committing = ref(false)
  const commitError = ref('')
  const commitNotice = ref('')
  const commitUnsupported = ref(false)

  let appliedOpenSeq = 0
  let mountedFlag = false
  let disposed = false
  let statusSeq = 0
  let diffSeq = 0
  let actionSeq = 0
  let refreshScheduled = false
  let resizeObserver: ResizeObserver | null = null

  // Display-only absolute path; every Git request/stale check uses appliedRel.
  const appliedRoot = computed(() => (appliedRel.value ? `${WORKSPACE_ROOT}/${appliedRel.value}` : WORKSPACE_ROOT))
  const branchLabel = computed(() => {
    if (!status.value) return 'Git'
    const branch = status.value.branch.trim()
    return branch || '未知分支'
  })

  const rows = computed<{ unstaged: GitRow[]; staged: GitRow[] }>(() => {
    const unstaged: GitRow[] = []
    const staged: GitRow[] = []
    const entries = status.value?.entries ?? []
    const makeRow = (entry: GitEntry, side: GitSide, code: string): GitRow => ({
      key: `${side}\u0000${entry.path}`,
      side,
      entry,
      code,
      repoPath: isValidGitEntryPath(entry.path) ? entry.path : null,
      openPath: joinWorkspacePath(appliedRel.value, entry.path)
    })
    for (const entry of entries) {
      const x = entry.x || ' '
      const y = entry.y || ' '
      if (x === '??' || y === '??' || (x === '?' && y === '?')) {
        unstaged.push(makeRow(entry, 'unstaged', '??'))
        continue
      }
      if (x === '!' && y === '!') continue
      if (y !== ' ' && y !== '!') unstaged.push(makeRow(entry, 'unstaged', y))
      if (x !== ' ' && x !== '?' && x !== '!') staged.push(makeRow(entry, 'staged', x))
    }
    return { unstaged, staged }
  })

  const selectedRow = computed(() => {
    const current = selection.value
    if (!current) return null
    const list = current.side === 'staged' ? rows.value.staged : rows.value.unstaged
    return list.find((row) => row.key === current.key) ?? null
  })

  function resetDiff() {
    diffSeq += 1
    diffLoading.value = false
    diffText.value = ''
    diffTruncated.value = false
    diffError.value = ''
  }

  function clearSelection() {
    selection.value = null
    mobileDiff.value = false
    resetDiff()
  }

  function resetAll() {
    statusSeq += 1
    diffSeq += 1
    actionSeq += 1
    status.value = null
    statusLoading.value = false
    statusError.value = ''
    selection.value = null
    mobileDiff.value = false
    diffText.value = ''
    diffTruncated.value = false
    diffLoading.value = false
    diffError.value = ''
    acting.value = null
    actionError.value = ''
  }

  function resetForInstance() {
    resetAll()
    appliedOpenSeq = 0
    appliedRel.value = ''
    rootInput.value = ''
    rootError.value = ''
  }

  async function loadStatus() {
    const token = ++statusSeq
    const name = props.name
    // Protocol root is the repo-relative directory ("demo" or ""), never appliedRoot.
    const root = appliedRel.value
    const payload = buildGitRequest('git_status', root)
    if (!payload) {
      statusLoading.value = false
      status.value = null
      statusError.value = '仓库根路径无效，无法读取 Git 状态。'
      clearSelection()
      return
    }
    statusLoading.value = true
    statusError.value = ''
    actionError.value = ''
    try {
      const res = await project<GitStatusResult>(name, payload)
      if (disposed || token !== statusSeq || name !== props.name || root !== appliedRel.value) return
      if (!res || res.ok !== true) throw new Error('返回数据格式无效')
      status.value = {
        ok: true,
        branch: typeof res.branch === 'string' ? res.branch : '',
        entries: normalizeEntries(res.entries),
        truncated: !!res.truncated
      }
      reconcileSelection()
    } catch (err) {
      if (disposed || token !== statusSeq || name !== props.name || root !== appliedRel.value) return
      status.value = null
      statusError.value = errorMessage(err, '读取 Git 状态失败')
      clearSelection()
    } finally {
      if (!disposed && token === statusSeq && name === props.name) statusLoading.value = false
    }
  }

  function reconcileSelection() {
    const current = selection.value
    if (!current) return
    const list = current.side === 'staged' ? rows.value.staged : rows.value.unstaged
    if (!list.some((row) => row.key === current.key)) {
      clearSelection()
      return
    }
    void loadDiff()
  }

  async function loadDiff() {
    const current = selection.value
    const token = ++diffSeq
    if (!current) {
      diffText.value = ''
      diffTruncated.value = false
      diffLoading.value = false
      diffError.value = ''
      return
    }
    const name = props.name
    const root = appliedRel.value
    // git_diff always carries a real boolean `staged` and a validated repo-relative path.
    const payload = buildGitRequest('git_diff', root, current.path, current.side === 'staged' ? true : false)
    diffError.value = ''
    diffText.value = ''
    diffTruncated.value = false
    if (!payload) {
      diffLoading.value = false
      diffError.value = '该条目的路径无效，无法读取差异。'
      return
    }
    diffLoading.value = true
    try {
      const res = await project<GitDiffResult>(name, payload)
      if (disposed || token !== diffSeq || name !== props.name || root !== appliedRel.value) return
      if (!res || res.ok !== true || typeof res.diff !== 'string') throw new Error('返回数据格式无效')
      diffText.value = res.diff
      diffTruncated.value = !!res.truncated
    } catch (err) {
      if (disposed || token !== diffSeq || name !== props.name || root !== appliedRel.value) return
      diffText.value = ''
      diffError.value = errorMessage(err, '读取差异失败')
    } finally {
      if (!disposed && token === diffSeq && name === props.name) diffLoading.value = false
    }
  }

  function selectRow(row: GitRow) {
    const same = selection.value?.key === row.key
    if (!same) {
      selection.value = { key: row.key, side: row.side, path: row.entry.path }
      mobileDiff.value = true
      void loadDiff()
    } else {
      mobileDiff.value = true
      if (!diffLoading.value && !diffText.value && !diffError.value) void loadDiff()
    }
    if (wide.value) mobileDiff.value = false
  }

  function backToList() {
    mobileDiff.value = false
  }

  function refresh() {
    void loadStatus()
  }

  /**
   * Coalesces "became active" and "openRoot changed" watcher bursts into one
   * status request after the current watcher flush has settled.
   */
  function scheduleRefresh() {
    if (refreshScheduled || disposed) return
    refreshScheduled = true
    void Promise.resolve().then(() => {
      refreshScheduled = false
      if (disposed || !mountedFlag || !props.active) return
      void loadStatus()
    })
  }

  function applyRoot(raw: string, reload: boolean) {
    const result = normalizeRootDir(raw)
    if (!result.ok) {
      rootError.value = result.error
      return
    }
    rootError.value = ''
    const changed = result.rel !== appliedRel.value
    appliedRel.value = result.rel
    rootInput.value = result.rel
    if (changed) {
      statusSeq += 1
      statusLoading.value = false
      status.value = null
      statusError.value = ''
      actionSeq += 1
      acting.value = null
      actionError.value = ''
      clearSelection()
    }
    if (reload) void loadStatus()
  }

  function submitRoot() {
    applyRoot(rootInput.value, true)
  }

  function openRow(row: GitRow) {
    if (!row.openPath) {
      actionError.value = '该条目的路径包含不支持的字符（如 .. 或反斜杠），无法打开。'
      return
    }
    emit('open', row.openPath)
  }

  async function toggleStage(row: GitRow) {
    if (acting.value) return
    const token = ++actionSeq
    const name = props.name
    const root = appliedRel.value
    const key = row.key
    const op = row.side === 'unstaged' ? 'git_stage' : 'git_unstage'
    const label = row.side === 'unstaged' ? '暂存' : '取消暂存'
    const payload = buildGitRequest(op, root, row.repoPath)
    if (!payload) {
      actionError.value = '该条目的路径无效，无法暂存或取消暂存。'
      return
    }
    acting.value = key
    actionError.value = ''
    try {
      const res = await project<{ ok: true }>(name, payload)
      if (disposed || token !== actionSeq || name !== props.name || root !== appliedRel.value) return
      if (!res || res.ok !== true) throw new Error(`${label}未成功`)
      await loadStatus()
    } catch (err) {
      if (disposed || token !== actionSeq || name !== props.name || root !== appliedRel.value) return
      actionError.value = errorMessage(err, `${label}失败`)
    } finally {
      if (!disposed && token === actionSeq) acting.value = null
    }
  }

  function toggleSelected() {
    const row = selectedRow.value
    if (row) void toggleStage(row)
  }

  async function stageAll() {
    if (batchBusy.value || acting.value) return
    const targets = rows.value.unstaged.filter((r) => r.repoPath)
    if (targets.length === 0) return
    batchBusy.value = true
    actionError.value = ''
    try {
      for (const row of targets) {
        const payload = buildGitRequest('git_stage', appliedRel.value, row.repoPath)
        if (!payload) continue
        await project<{ ok: true }>(props.name, payload)
      }
      await loadStatus()
    } catch (err) {
      actionError.value = errorMessage(err, '全部暂存失败')
    } finally {
      batchBusy.value = false
    }
  }

  async function unstageAll() {
    if (batchBusy.value || acting.value) return
    const targets = rows.value.staged.filter((r) => r.repoPath)
    if (targets.length === 0) return
    batchBusy.value = true
    actionError.value = ''
    try {
      for (const row of targets) {
        const payload = buildGitRequest('git_unstage', appliedRel.value, row.repoPath)
        if (!payload) continue
        await project<{ ok: true }>(props.name, payload)
      }
      await loadStatus()
    } catch (err) {
      actionError.value = errorMessage(err, '全部取消暂存失败')
    } finally {
      batchBusy.value = false
    }
  }

  async function submitCommit() {
    if (committing.value || rows.value.staged.length === 0) return
    commitError.value = ''
    commitNotice.value = ''
    commitUnsupported.value = false
    const payload = buildGitCommitRequest(appliedRel.value, commitMessage.value)
    if (!payload) {
      commitError.value = '请输入有效的提交说明（非空、不含控制字符且不超过 4096 字节）。'
      return
    }
    committing.value = true
    try {
      const res = await project<{ ok: true; commit?: string }>(props.name, payload)
      commitMessage.value = ''
      commitNotice.value = res?.commit ? `已提交变更（${res.commit}）。` : '已成功提交暂存区变更。'
      await loadStatus()
    } catch (err) {
      if (err instanceof ProjectError && err.code === 'invalid_request') {
        commitUnsupported.value = true
        commitError.value = '当前实例内 Agent 暂未升级至阶段二（未启用 git_commit），提交说明已保留。'
      } else {
        commitError.value = errorMessage(err, '提交失败')
      }
    } finally {
      committing.value = false
    }
  }

  function syncWidth(width: number) {
    if (!Number.isFinite(width) || width <= 0) return
    wide.value = width >= WIDE_BREAKPOINT
  }

  watch(
    () => props.openRoot,
    (value) => {
      if (!value || value.seq === appliedOpenSeq) return
      appliedOpenSeq = value.seq
      // openRoot.path comes from the file tree verbatim: normalizeRootDir never trims.
      const result = normalizeRootDir(value.path)
      if (result.ok) {
        applyRoot(result.rel, false)
      } else {
        applyRoot('', false)
        rootError.value = result.error
      }
      if (mountedFlag && props.active) scheduleRefresh()
    },
    { immediate: true }
  )

  watch(
    () => props.active,
    (on) => {
      if (on && mountedFlag) scheduleRefresh()
    }
  )

  watch(
    () => props.name,
    () => {
      resetForInstance()
      if (props.active && mountedFlag) scheduleRefresh()
    }
  )

  onMounted(() => {
    mountedFlag = true
    const width = rootEl.value?.clientWidth ?? 0
    syncWidth(width > 0 ? width : window.innerWidth)
    if (typeof ResizeObserver !== 'undefined' && rootEl.value) {
      resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0]
        if (entry) syncWidth(entry.contentRect.width)
      })
      resizeObserver.observe(rootEl.value)
    }
    if (props.active) void loadStatus()
  })

  onBeforeUnmount(() => {
    disposed = true
    mountedFlag = false
    statusSeq += 1
    diffSeq += 1
    actionSeq += 1
    resizeObserver?.disconnect()
    resizeObserver = null
  })

  return {
    rootEl,
    wide,
    rootInput,
    rootError,
    appliedRoot,
    status,
    statusLoading,
    statusError,
    branchLabel,
    rows,
    selection,
    selectedRow,
    mobileDiff,
    diffText,
    diffTruncated,
    diffLoading,
    diffError,
    acting,
    actionError,
    batchBusy,
    commitMessage,
    committing,
    commitError,
    commitNotice,
    commitUnsupported,
    statusLabel,
    statusGlyph,
    statusTone,
    selectRow,
    backToList,
    refresh,
    loadDiff,
    submitRoot,
    openRow,
    toggleStage,
    toggleSelected,
    stageAll,
    unstageAll,
    submitCommit
  }
}
