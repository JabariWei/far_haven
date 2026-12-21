import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  RiCloseLine,
  RiContractUpDownLine,
  RiFileAddLine,
  RiFolderAddLine,
  RiGitBranchLine,
  RiRefreshLine,
  RiSearchLine
} from '@remixicon/react'
import { toast } from 'sonner'
import { project, ProjectError } from '@/project/api'
import {
  checkTextConstraints,
  detectEol,
  fileBaseName,
  normalizeNewlines,
  serializeText
} from '@/project/code-editor'
import {
  errorMessage,
  isValidEntryName,
  joinPath,
  normalizeWorkspacePath,
  parentOf,
  validateEntryName,
  validateMoveTarget
} from '@/project/paths'
import { previewFileKind } from '@/project/preview'
import { markEditorUnsaved } from '@/store/serverStore'
import { cn } from '@/lib/utils'
import { CodeEditor, type DiskModalState, type EditorTab, type EditorTabsController } from './CodeEditor'
import { FileTreeItem, type DirNodeState, type TreeEntry } from './FileTreeItem'

interface ListResponse {
  ok: true
  entries: Array<{ name: string; kind: 'dir' | 'file' | 'link' | 'other'; size: number }>
  truncated: boolean
}

interface ReadResponse {
  ok: true
  text: string
  version: string
}

interface WriteResponse {
  ok: true
  version: string
}

export interface FilesPaneProps {
  name: string
  active: boolean
  openFile: { path: string; seq: number } | null
  onGit: (path: string) => void
  onPreview: (path: string) => void
  onDirtyCount: (count: number) => void
}

const MAX_TABS = 12
const KIND_ORDER: Record<TreeEntry['kind'], number> = { dir: 0, file: 1, link: 2, other: 3 }
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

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

export function FilesPane({ name, active, openFile, onGit, onPreview, onDirtyCount }: FilesPaneProps) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const nameRef = useRef(name)
  nameRef.current = name

  const [dirMap, setDirMap] = useState<Record<string, DirNodeState>>({})
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [filterQuery, setFilterQuery] = useState('')
  const [isNarrow, setIsNarrow] = useState(false)
  const [mobileView, setMobileView] = useState<'tree' | 'editor'>('tree')

  // Editor tabs state
  const [tabs, setTabs] = useState<EditorTab[]>([])
  const [activePath, setActivePath] = useState('')
  const [pendingClosePath, setPendingClosePath] = useState<string | null>(null)
  const [diskModal, setDiskModal] = useState<DiskModalState>({
    open: false,
    loading: false,
    path: '',
    text: '',
    error: ''
  })
  const tabsRef = useRef<EditorTab[]>([])
  tabsRef.current = tabs
  const activePathRef = useRef('')
  activePathRef.current = activePath
  const loadSeqRef = useRef<Map<string, number>>(new Map())

  // Form dialog (create file / dir / rename)
  const [formOpen, setFormOpen] = useState(false)
  const [formMode, setFormMode] = useState<'file' | 'dir' | 'rename'>('file')
  const [formBaseDir, setFormBaseDir] = useState('')
  const [formTarget, setFormTarget] = useState<TreeEntry | null>(null)
  const [formValue, setFormValue] = useState('')
  const [formError, setFormError] = useState('')
  const [formBusy, setFormBusy] = useState(false)

  // Delete dialog
  const [deleteState, setDeleteState] = useState<{
    open: boolean
    loading: boolean
    deleting: boolean
    target: TreeEntry | null
    version: string
    error: string
  }>({
    open: false,
    loading: false,
    deleting: false,
    target: null,
    version: '',
    error: ''
  })

  const lastOpenSeqRef = useRef(0)

  const cleanupTab = useCallback((tab: EditorTab) => {
    markEditorUnsaved(tab.dirtyToken, false)
    loadSeqRef.current.delete(tab.path)
  }, [])

  const clearAllTabs = useCallback(() => {
    for (const tab of tabsRef.current) {
      cleanupTab(tab)
    }
    setTabs([])
    setActivePath('')
    setPendingClosePath(null)
    setDiskModal({ open: false, loading: false, path: '', text: '', error: '' })
  }, [cleanupTab])

  const loadTab = useCallback(async (path: string) => {
    const targetName = nameRef.current
    if (!targetName) return
    const nextSeq = (loadSeqRef.current.get(path) ?? 0) + 1
    loadSeqRef.current.set(path, nextSeq)

    setTabs((prev) =>
      prev.map((t) =>
        t.path === path
          ? {
              ...t,
              phase: t.baseText ? t.phase : 'loading',
              reloading: true,
              loadError: '',
              actionError: '',
              conflict: false
            }
          : t
      )
    )

    try {
      const res = await project<ReadResponse>(targetName, { op: 'read', path })
      if (loadSeqRef.current.get(path) !== nextSeq || nameRef.current !== targetName) return
      const raw = typeof res.text === 'string' ? res.text : ''
      const eol = detectEol(raw)
      const normalized = normalizeNewlines(raw)
      const version = typeof res.version === 'string' ? res.version : ''
      setTabs((prev) =>
        prev.map((t) => {
          if (t.path !== path) return t
          markEditorUnsaved(t.dirtyToken, false)
          return {
            ...t,
            eol,
            baseText: normalized,
            draft: normalized,
            version,
            phase: 'ready',
            dirty: false,
            reloading: false
          }
        })
      )
    } catch (err) {
      if (loadSeqRef.current.get(path) !== nextSeq || nameRef.current !== targetName) return
      setTabs((prev) =>
        prev.map((t) =>
          t.path === path
            ? { ...t, phase: 'error', reloading: false, loadError: errorMessage(err, '读取文件失败') }
            : t
        )
      )
    }
  }, [])

  const openTab = useCallback(
    async (path: string) => {
      if (!path) return
      if (tabsRef.current.some((t) => t.path === path)) {
        setActivePath(path)
        return
      }
      const nextTabs = [...tabsRef.current]
      if (nextTabs.length >= MAX_TABS) {
        const evictIdx = nextTabs.findIndex((t) => !t.dirty && t.path !== activePathRef.current)
        if (evictIdx >= 0) {
          const [evicted] = nextTabs.splice(evictIdx, 1)
          cleanupTab(evicted)
        }
      }
      const newTab: EditorTab = {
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
        dirtyToken: Symbol(`editor:${path}`)
      }
      nextTabs.push(newTab)
      tabsRef.current = nextTabs
      setTabs(nextTabs)
      setActivePath(path)
      await loadTab(path)
    },
    [cleanupTab, loadTab]
  )

  const updateDraft = useCallback((path: string, text: string) => {
    setTabs((prev) =>
      prev.map((t) => {
        if (t.path !== path || t.phase !== 'ready') return t
        const dirty = text !== t.baseText
        markEditorUnsaved(t.dirtyToken, dirty)
        return { ...t, draft: text, dirty, actionError: '' }
      })
    )
  }, [])

  const saveTab = useCallback(async (path: string): Promise<boolean> => {
    const tab = tabsRef.current.find((t) => t.path === path)
    const targetName = nameRef.current
    if (!tab || !targetName || tab.phase !== 'ready' || tab.saving) return false

    const serialized = serializeText(tab.draft, tab.eol)
    const issue = checkTextConstraints(serialized)
    if (issue === 'too_large') {
      setTabs((prev) =>
        prev.map((t) => (t.path === path ? { ...t, actionError: '文件超过 512 KiB 保存上限，请精简后再试。' } : t))
      )
      return false
    }
    if (issue === 'nul') {
      setTabs((prev) =>
        prev.map((t) => (t.path === path ? { ...t, actionError: '内容包含 NUL 空字节，无法保存为文本文件。' } : t))
      )
      return false
    }

    const savedDraft = tab.draft
    setTabs((prev) => prev.map((t) => (t.path === path ? { ...t, saving: true, actionError: '' } : t)))

    try {
      const res = await project<WriteResponse>(targetName, {
        op: 'write',
        path,
        text: serialized,
        version: tab.version
      })
      if (nameRef.current !== targetName) return false
      const version = typeof res.version === 'string' ? res.version : tab.version
      setTabs((prev) =>
        prev.map((t) => {
          if (t.path !== path) return t
          const dirty = t.draft !== savedDraft
          markEditorUnsaved(t.dirtyToken, dirty)
          return { ...t, version, baseText: savedDraft, dirty, conflict: false, saving: false }
        })
      )
      toast.success(`已保存 ${tab.name}`)
      return true
    } catch (err) {
      if (nameRef.current !== targetName) return false
      setTabs((prev) =>
        prev.map((t) => {
          if (t.path !== path) return t
          if (err instanceof ProjectError && err.code === 'conflict') {
            return {
              ...t,
              saving: false,
              conflict: true,
              actionError: '磁盘上的文件已被修改，请先查看磁盘版本或重新加载。'
            }
          }
          return { ...t, saving: false, actionError: errorMessage(err, '保存文件失败') }
        })
      )
      return false
    }
  }, [])

  const viewDisk = useCallback(async (path: string) => {
    const targetName = nameRef.current
    if (!targetName || !path) return
    setDiskModal({ open: true, loading: true, path, text: '', error: '' })
    try {
      const res = await project<ReadResponse>(targetName, { op: 'read', path })
      setDiskModal({
        open: true,
        loading: false,
        path,
        text: typeof res.text === 'string' ? res.text : '',
        error: ''
      })
    } catch (err) {
      setDiskModal({
        open: true,
        loading: false,
        path,
        text: '',
        error: errorMessage(err, '读取磁盘版本失败')
      })
    }
  }, [])

  const removeTab = useCallback(
    (path: string) => {
      const idx = tabsRef.current.findIndex((t) => t.path === path)
      if (idx < 0) return
      const removed = tabsRef.current[idx]
      cleanupTab(removed)
      const next = tabsRef.current.filter((t) => t.path !== path)
      setTabs(next)
      if (activePathRef.current === path) {
        const fallback = next[idx] ?? next[idx - 1] ?? null
        setActivePath(fallback ? fallback.path : '')
      }
    },
    [cleanupTab]
  )

  const requestCloseTab = useCallback(
    (path: string, force = false) => {
      const tab = tabsRef.current.find((t) => t.path === path)
      if (!tab) return
      if (tab.dirty && !force) {
        setPendingClosePath(path)
        return
      }
      removeTab(path)
    },
    [removeTab]
  )

  const confirmClosePending = useCallback(() => {
    if (pendingClosePath) {
      removeTab(pendingClosePath)
      setPendingClosePath(null)
    }
  }, [pendingClosePath, removeTab])

  const onFileRenamed = useCallback((oldPath: string, newPath: string) => {
    setTabs((prev) =>
      prev.map((tab) => {
        if (tab.path === oldPath) {
          return { ...tab, path: newPath, name: fileBaseName(newPath) }
        }
        if (tab.path.startsWith(`${oldPath}/`)) {
          const nextPath = `${newPath}${tab.path.slice(oldPath.length)}`
          return { ...tab, path: nextPath, name: fileBaseName(nextPath) }
        }
        return tab
      })
    )
    setActivePath((prev) => {
      if (prev === oldPath) return newPath
      if (prev.startsWith(`${oldPath}/`)) return `${newPath}${prev.slice(oldPath.length)}`
      return prev
    })
  }, [])

  const onFileDeleted = useCallback(
    (targetPath: string, kind: 'file' | 'dir') => {
      const toRemove = tabsRef.current.filter((t) =>
        kind === 'dir' ? t.path === targetPath || t.path.startsWith(`${targetPath}/`) : t.path === targetPath
      )
      for (const tab of toRemove) removeTab(tab.path)
    },
    [removeTab]
  )

  const dirtyPaths = useMemo(() => tabs.filter((t) => t.dirty).map((t) => t.path), [tabs])
  const dirtySet = useMemo(() => new Set(dirtyPaths), [dirtyPaths])
  const activeTab = useMemo(() => tabs.find((t) => t.path === activePath) ?? null, [tabs, activePath])

  useEffect(() => {
    onDirtyCount(dirtyPaths.length)
  }, [dirtyPaths.length, onDirtyCount])

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (dirtyPaths.length > 0) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirtyPaths.length])

  useEffect(() => {
    return () => {
      clearAllTabs()
    }
  }, [clearAllTabs])

  const loadDir = useCallback(async (dir: string, force = false) => {
    const target = nameRef.current
    if (!target) return
    let skip = false
    setDirMap((prev) => {
      if (!force && prev[dir]?.loaded) {
        skip = true
        return prev
      }
      const existing = prev[dir]
      return {
        ...prev,
        [dir]: existing
          ? { ...existing, loading: true, error: '' }
          : { loaded: false, loading: true, error: '', truncated: false, entries: [] }
      }
    })
    if (skip) return

    try {
      const res = await project<ListResponse>(target, { op: 'list', path: dir })
      if (nameRef.current !== target) return
      setDirMap((prev) => ({
        ...prev,
        [dir]: {
          loaded: true,
          loading: false,
          error: '',
          truncated: Boolean(res.truncated),
          entries: normalizeEntries(dir, res.entries)
        }
      }))
    } catch (err) {
      if (nameRef.current !== target) return
      setDirMap((prev) => ({
        ...prev,
        [dir]: {
          ...(prev[dir] ?? { loaded: false, truncated: false, entries: [] }),
          loading: false,
          error: errorMessage(err, '无法读取目录')
        }
      }))
    }
  }, [])

  const toggleDir = useCallback(
    async (dir: string) => {
      let opening = false
      setExpanded((prev) => {
        const next = new Set(prev)
        if (next.has(dir)) {
          next.delete(dir)
        } else {
          next.add(dir)
          opening = true
        }
        return next
      })
      if (opening) await loadDir(dir, false)
    },
    [loadDir]
  )

  const expandToPath = useCallback(
    async (relPath: string) => {
      const parts = relPath.split('/').filter(Boolean)
      parts.pop()
      if (parts.length === 0) return
      const dirs: string[] = []
      let acc = ''
      for (const part of parts) {
        acc = acc ? `${acc}/${part}` : part
        dirs.push(acc)
      }
      setExpanded((prev) => {
        const next = new Set(prev)
        for (const d of dirs) next.add(d)
        return next
      })
      for (const d of dirs) {
        await loadDir(d, false)
      }
    },
    [loadDir]
  )

  const openFilePath = useCallback(
    async (rawPath: string) => {
      const normalized = normalizeWorkspacePath(rawPath)
      const rel = normalized.ok ? normalized.rel : rawPath
      if (previewFileKind(rel) === 'image') {
        onPreview(rel)
        return
      }
      await expandToPath(rel)
      await openTab(rel)
      if (isNarrow) setMobileView('editor')
    },
    [expandToPath, isNarrow, onPreview, openTab]
  )

  const refreshAll = useCallback(async () => {
    await loadDir('', true)
    const dirs = Array.from(expanded)
    await Promise.all(dirs.map((d) => loadDir(d, true)))
  }, [expanded, loadDir])

  // Watch openFile requests
  useEffect(() => {
    if (!openFile || openFile.seq === lastOpenSeqRef.current) return
    lastOpenSeqRef.current = openFile.seq
    void openFilePath(openFile.path)
  }, [openFile, openFilePath])

  // Reset on instance change
  useEffect(() => {
    setDirMap({})
    setExpanded(new Set())
    clearAllTabs()
    if (active) void loadDir('', true)
  }, [name])

  // Load root dir when becoming active
  useEffect(() => {
    if (active && !dirMap['']?.loaded && !dirMap['']?.loading) {
      void loadDir('', false)
    }
  }, [active])

  // Container width observer for split vs narrow mode
  useEffect(() => {
    const el = rootRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? el.clientWidth
      setIsNarrow(width > 0 && width < 620)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const openCreate = (mode: 'file' | 'dir', dir = '') => {
    setFormMode(mode)
    setFormBaseDir(dir)
    setFormTarget(null)
    setFormValue('')
    setFormError('')
    setFormOpen(true)
  }

  const openRename = (entry: TreeEntry) => {
    setFormMode('rename')
    setFormBaseDir(parentOf(entry.path))
    setFormTarget(entry)
    setFormValue(entry.path)
    setFormError('')
    setFormOpen(true)
  }

  const submitForm = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (formBusy) return
    setFormError('')
    const targetInstance = nameRef.current

    if (formMode === 'rename' && formTarget) {
      const check = validateMoveTarget(
        formTarget.path,
        formTarget.kind === 'dir' ? 'dir' : 'file',
        formValue
      )
      if (!check.ok) {
        setFormError(check.error)
        return
      }
      setFormBusy(true)
      try {
        await project(targetInstance, { op: 'rename', path: formTarget.path, to: check.target })
        onFileRenamed(formTarget.path, check.target)
        setFormOpen(false)
        await loadDir(parentOf(formTarget.path), true)
        await loadDir(parentOf(check.target), true)
        toast.success('已更新路径')
      } catch (err) {
        setFormError(errorMessage(err, '重命名/移动失败'))
      } finally {
        setFormBusy(false)
      }
      return
    }

    const check = validateEntryName(formValue)
    if (!check.ok) {
      setFormError(check.error)
      return
    }
    const dest = joinPath(formBaseDir, check.name)
    setFormBusy(true)
    try {
      await project(targetInstance, { op: formMode === 'dir' ? 'mkdir' : 'create', path: dest })
      setFormOpen(false)
      if (formBaseDir) {
        setExpanded((prev) => new Set(prev).add(formBaseDir))
      }
      await loadDir(formBaseDir, true)
      if (formMode === 'file') {
        await openTab(dest)
        if (isNarrow) setMobileView('editor')
      }
    } catch (err) {
      setFormError(errorMessage(err, formMode === 'dir' ? '新建目录失败' : '新建文件失败'))
    } finally {
      setFormBusy(false)
    }
  }

  const startDelete = async (entry: TreeEntry) => {
    setDeleteState({
      open: true,
      loading: entry.kind !== 'dir',
      deleting: false,
      target: entry,
      version: '',
      error: ''
    })
    if (entry.kind === 'dir') return
    try {
      const res = await project<{ ok: true; version: string }>(nameRef.current, {
        op: 'read',
        path: entry.path
      })
      setDeleteState((prev) => ({
        ...prev,
        loading: false,
        version: typeof res.version === 'string' ? res.version : ''
      }))
    } catch (err) {
      setDeleteState((prev) => ({
        ...prev,
        loading: false,
        error:
          err instanceof ProjectError && (err.code === 'binary' || err.code === 'limit')
            ? '该文件为二进制文件或超过 512 KiB，暂不支持在 Web 面板直接删除，请在终端中操作。'
            : errorMessage(err, '无法校验文件版本，请重试。')
      }))
    }
  }

  const confirmDelete = async () => {
    const entry = deleteState.target
    if (!entry || deleteState.deleting || deleteState.loading || deleteState.error) return
    setDeleteState((prev) => ({ ...prev, deleting: true }))
    try {
      await project(nameRef.current, {
        op: 'delete',
        path: entry.path,
        version: entry.kind === 'dir' ? '' : deleteState.version
      })
      onFileDeleted(entry.path, entry.kind === 'dir' ? 'dir' : 'file')
      setDeleteState((prev) => ({ ...prev, open: false, deleting: false }))
      await loadDir(parentOf(entry.path), true)
      toast.success(`已删除 ${entry.name}`)
    } catch (err) {
      setDeleteState((prev) => ({ ...prev, deleting: false, error: errorMessage(err, '删除失败') }))
    }
  }

  const rootState = dirMap['']
  const filteredRootEntries = useMemo(() => {
    const list = rootState?.entries ?? []
    const q = filterQuery.trim().toLowerCase()
    if (!q) return list
    return list.filter((item) => {
      if (item.name.toLowerCase().includes(q)) return true
      if (item.kind === 'dir') {
        const sub = dirMap[item.path]
        return Boolean(sub?.entries.some((e) => e.name.toLowerCase().includes(q) || e.path.toLowerCase().includes(q)))
      }
      return false
    })
  }, [rootState?.entries, filterQuery, dirMap])

  const editorController: EditorTabsController = {
    tabs,
    activePath,
    activeTab,
    dirtyPaths,
    pendingClosePath,
    diskModal,
    setActivePath,
    openTab,
    updateDraft,
    saveTab,
    reloadTab: loadTab,
    viewDisk,
    closeDiskModal: () => setDiskModal((prev) => ({ ...prev, open: false })),
    requestCloseTab,
    confirmClosePending,
    cancelClosePending: () => setPendingClosePath(null),
    onFileRenamed,
    onFileDeleted
  }

  const formTitle = formMode === 'file' ? '新建文件' : formMode === 'dir' ? '新建目录' : '重命名或移动'

  return (
    <div ref={rootRef} className="flex w-full h-full min-w-0 min-h-0 overflow-hidden bg-[var(--surface-background)]">
      {/* File Tree */}
      <aside
        className={cn(
          'flex flex-col shrink-0 min-h-0 bg-[var(--surface-muted)]',
          isNarrow ? (mobileView === 'tree' ? 'w-full' : 'hidden') : 'w-[220px] min-w-[176px] border-r border-[var(--oc-edge)]'
        )}
        aria-label="项目文件树"
      >
        <div className="flex items-center justify-between gap-1 h-8 px-2.5 border-b border-[var(--oc-edge-muted)] shrink-0">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--surface-muted-foreground)]">
            工作区
          </span>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              title="新建文件"
              aria-label="新建文件"
              onClick={() => openCreate('file', '')}
              className="inline-flex items-center justify-center w-6 h-6 rounded text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] hover:bg-[var(--interactive-hover)] cursor-pointer"
            >
              <RiFileAddLine className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title="新建目录"
              aria-label="新建目录"
              onClick={() => openCreate('dir', '')}
              className="inline-flex items-center justify-center w-6 h-6 rounded text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] hover:bg-[var(--interactive-hover)] cursor-pointer"
            >
              <RiFolderAddLine className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title="全部折叠"
              aria-label="全部折叠"
              onClick={() => setExpanded(new Set())}
              className="inline-flex items-center justify-center w-6 h-6 rounded text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] hover:bg-[var(--interactive-hover)] cursor-pointer"
            >
              <RiContractUpDownLine className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title="打开 Git"
              aria-label="打开 Git"
              onClick={() => onGit('')}
              className="inline-flex items-center justify-center w-6 h-6 rounded text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] hover:bg-[var(--interactive-hover)] cursor-pointer"
            >
              <RiGitBranchLine className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title="刷新文件树"
              aria-label="刷新文件树"
              onClick={() => void refreshAll()}
              className="inline-flex items-center justify-center w-6 h-6 rounded text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] hover:bg-[var(--interactive-hover)] cursor-pointer"
            >
              <RiRefreshLine className={cn('w-3.5 h-3.5', rootState?.loading && 'animate-spin')} />
            </button>
          </div>
        </div>

        <div className="p-1.5 border-b border-[var(--oc-edge-muted)] shrink-0">
          <div className="flex items-center gap-1.5 h-7 px-2 rounded-[calc(0.4375rem*var(--oc-corners,1))] border border-[var(--oc-edge)] bg-[var(--surface-background)]">
            <RiSearchLine className="w-3.5 h-3.5 shrink-0 text-[var(--surface-muted-foreground)]" />
            <input
              type="text"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              placeholder="筛选文件…"
              aria-label="筛选文件"
              className="flex-1 min-w-0 bg-transparent text-xs text-[var(--surface-foreground)] placeholder:text-[var(--surface-muted-foreground)] outline-none"
            />
            {filterQuery && (
              <button
                type="button"
                aria-label="清除筛选"
                onClick={() => setFilterQuery('')}
                className="text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] cursor-pointer"
              >
                <RiCloseLine className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="oc-scroll flex-1 min-h-0 overflow-auto p-1">
          {rootState?.loading && !rootState.entries.length ? (
            <p className="py-6 text-center text-xs text-[var(--surface-muted-foreground)]">正在加载目录…</p>
          ) : rootState?.error ? (
            <div className="flex flex-col items-center gap-2 py-6 px-3 text-center">
              <p className="m-0 text-xs text-[var(--status-error)]">{rootState.error}</p>
              <button type="button" onClick={() => void loadDir('', true)} className="oc-button h-7 text-xs">
                重试
              </button>
            </div>
          ) : rootState?.loaded && filteredRootEntries.length === 0 ? (
            <p className="py-6 text-center text-xs text-[var(--surface-muted-foreground)]">暂无匹配文件</p>
          ) : (
            <ul className="m-0 p-0" role="tree" aria-label="工作区文件">
              {filteredRootEntries.map((entry) => (
                <FileTreeItem
                  key={entry.path}
                  entry={entry}
                  depth={0}
                  dirMap={dirMap}
                  expanded={expanded}
                  activePath={activePath}
                  dirtyPaths={dirtySet}
                  filter={filterQuery}
                  onToggle={(p) => void toggleDir(p)}
                  onOpen={(p) => void openFilePath(p)}
                  onNewFile={(d) => openCreate('file', d)}
                  onNewDir={(d) => openCreate('dir', d)}
                  onRename={openRename}
                  onDelete={(e) => void startDelete(e)}
                />
              ))}
            </ul>
          )}
        </div>
      </aside>

      {/* Code Editor Area */}
      <div className={cn('flex-1 min-w-0 min-h-0 overflow-hidden', isNarrow && mobileView === 'tree' && 'hidden')}>
        <CodeEditor
          editor={editorController}
          active={active && (!isNarrow || mobileView === 'editor')}
          showBack={isNarrow}
          onPreview={onPreview}
          onBack={() => setMobileView('tree')}
        />
      </div>

      {/* Create / Rename Dialog */}
      <Dialog.Root open={formOpen} onOpenChange={setFormOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]" />
          <Dialog.Content className="oc-glass-popover fixed left-1/2 top-1/2 z-50 w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 p-5 border border-[var(--oc-edge)]">
            <Dialog.Title className="text-sm font-semibold text-[var(--surface-foreground)] m-0">
              {formTitle}
            </Dialog.Title>
            <form onSubmit={(e) => void submitForm(e)} className="mt-3 flex flex-col gap-3">
              <label htmlFor="fh-file-form" className="text-xs text-[var(--surface-muted-foreground)]">
                {formMode === 'rename'
                  ? '新的工作区相对路径'
                  : `名称（位于 ${formBaseDir || '/workspace/code'}）`}
              </label>
              <input
                id="fh-file-form"
                autoFocus
                value={formValue}
                onChange={(e) => setFormValue(e.target.value)}
                placeholder={formMode === 'rename' ? '例如 src/new-name.ts' : '输入名称'}
                className="h-9 px-3 rounded-[calc(0.4375rem*var(--oc-corners,1))] border border-[var(--oc-edge-strong)] bg-[var(--surface-background)] text-sm text-[var(--surface-foreground)] outline-none focus:border-[var(--primary-base)]"
              />
              {formError && <p className="m-0 text-xs text-[var(--status-error)]">{formError}</p>}
              <div className="flex justify-end gap-2 mt-1">
                <button type="button" onClick={() => setFormOpen(false)} className="oc-button">
                  取消
                </button>
                <button type="submit" disabled={formBusy} className="oc-button oc-button-primary">
                  {formBusy ? '处理中…' : '确定'}
                </button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Delete Confirm Dialog */}
      <Dialog.Root
        open={deleteState.open}
        onOpenChange={(open) => {
          if (!open && !deleteState.deleting) setDeleteState((prev) => ({ ...prev, open: false }))
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]" />
          <Dialog.Content className="oc-glass-popover fixed left-1/2 top-1/2 z-50 w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 p-5 border border-[var(--oc-edge)]">
            <Dialog.Title className="text-sm font-semibold text-[var(--surface-foreground)] m-0">
              删除确认
            </Dialog.Title>
            <div className="mt-2.5 text-xs leading-relaxed">
              {deleteState.loading ? (
                <p className="m-0 text-[var(--surface-muted-foreground)]">正在校验文件版本…</p>
              ) : deleteState.error ? (
                <p className="m-0 text-[var(--status-error)]">{deleteState.error}</p>
              ) : (
                <p className="m-0 text-[var(--surface-foreground)]">
                  确定删除「{deleteState.target?.path}」吗？
                  {deleteState.target?.kind === 'dir' && '（目录须为空或由后端安全校验）'}
                </p>
              )}
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={deleteState.deleting}
                onClick={() => setDeleteState((prev) => ({ ...prev, open: false }))}
                className="oc-button"
              >
                取消
              </button>
              <button
                type="button"
                disabled={deleteState.loading || deleteState.deleting || Boolean(deleteState.error)}
                onClick={() => void confirmDelete()}
                className="oc-button oc-button-danger"
              >
                {deleteState.deleting ? '删除中…' : '删除'}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  )
}
