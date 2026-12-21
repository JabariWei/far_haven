import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  RiAddLine,
  RiAlertLine,
  RiArrowLeftLine,
  RiCheckLine,
  RiFileTextLine,
  RiGitBranchLine,
  RiLoader4Line,
  RiRefreshLine,
  RiSubtractLine
} from '@remixicon/react'
import { toast } from 'sonner'
import { project, ProjectError } from '@/project/api'
import {
  buildGitCommitRequest,
  buildGitRequest,
  isValidGitEntryPath,
  type GitDiffResponse,
  type GitEntry,
  type GitStatusResponse
} from '@/project/git'
import {
  errorMessage,
  joinWorkspacePath,
  normalizeRootDir,
  WORKSPACE_ROOT
} from '@/project/paths'
import { cn } from '@/lib/utils'

type GitSide = 'unstaged' | 'staged'

interface GitRow {
  key: string
  side: GitSide
  entry: GitEntry
  code: string
  repoPath: string | null
  openPath: string | null
}

export interface GitPaneProps {
  name: string
  active: boolean
  openRoot?: { path: string; seq: number } | null
  onOpen: (path: string) => void
}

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

function statusLabel(code: string): string {
  return STATUS_LABELS[code] ?? '变更'
}

function statusGlyph(code: string): string {
  return code === '??' ? '?' : code
}

function statusToneClass(code: string): string {
  switch (code) {
    case 'A':
    case '?':
    case '??':
      return 'bg-[color-mix(in_srgb,var(--syntax-diff-added)_16%,transparent)] text-[var(--syntax-diff-added)]'
    case 'D':
      return 'bg-[color-mix(in_srgb,var(--syntax-diff-removed)_16%,transparent)] text-[var(--syntax-diff-removed)]'
    case 'M':
    case 'T':
      return 'bg-[color-mix(in_srgb,var(--primary-base)_16%,transparent)] text-[var(--primary-base)]'
    case 'R':
    case 'C':
      return 'bg-[color-mix(in_srgb,var(--status-info)_16%,transparent)] text-[var(--status-info)]'
    case 'U':
      return 'bg-[color-mix(in_srgb,var(--status-warning)_18%,transparent)] text-[var(--status-warning)]'
    default:
      return 'bg-[var(--surface-elevated)] text-[var(--surface-muted-foreground)]'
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

function UnifiedDiffView({ diff }: { diff: string }) {
  const lines = useMemo(() => diff.split('\n'), [diff])

  return (
    <div className="overflow-auto rounded-[calc(0.5rem*var(--oc-corners,1))] border border-[var(--oc-edge)] bg-[var(--syntax-background)] font-mono text-[12px] leading-[1.6]">
      {lines.map((line, idx) => {
        const isMeta =
          line.startsWith('diff --git') ||
          line.startsWith('index ') ||
          line.startsWith('--- ') ||
          line.startsWith('+++ ') ||
          line.startsWith('new file mode') ||
          line.startsWith('deleted file mode')
        const isHunk = line.startsWith('@@')
        const isAdd = !isMeta && !isHunk && line.startsWith('+')
        const isRemove = !isMeta && !isHunk && line.startsWith('-')

        return (
          <div
            key={idx}
            className={cn(
              'flex min-w-max px-2.5 whitespace-pre',
              isAdd && 'oc-diff-line-add',
              isRemove && 'oc-diff-line-remove',
              isHunk && 'oc-diff-line-hunk font-medium py-0.5',
              isMeta && 'oc-diff-line-meta text-[11px]'
            )}
          >
            <span className="w-8 pr-2 text-right select-none text-[var(--surface-muted-foreground)]/60 shrink-0">
              {idx + 1}
            </span>
            <span className={cn('oc-diff-sign flex-1', !isAdd && !isRemove && !isHunk && !isMeta && 'text-[var(--surface-foreground)]')}>
              {line || ' '}
            </span>
          </div>
        )
      })}
    </div>
  )
}

export function GitPane({ name, active, openRoot = null, onOpen }: GitPaneProps) {
  const rootElRef = useRef<HTMLDivElement | null>(null)
  const nameRef = useRef(name)
  nameRef.current = name
  const appliedRelRef = useRef('')
  const appliedOpenSeqRef = useRef(0)
  const statusSeqRef = useRef(0)
  const diffSeqRef = useRef(0)
  const actionSeqRef = useRef(0)

  const [wide, setWide] = useState(true)
  const [rootInput, setRootInput] = useState('')
  const [appliedRel, setAppliedRel] = useState('')
  const [rootError, setRootError] = useState('')

  const [status, setStatus] = useState<GitStatusResponse | null>(null)
  const [statusLoading, setStatusLoading] = useState(false)
  const [statusError, setStatusError] = useState('')

  const [selection, setSelection] = useState<{ key: string; side: GitSide; path: string } | null>(null)
  const [mobileDiff, setMobileDiff] = useState(false)
  const [diffText, setDiffText] = useState('')
  const [diffTruncated, setDiffTruncated] = useState(false)
  const [diffLoading, setDiffLoading] = useState(false)
  const [diffError, setDiffError] = useState('')

  const [acting, setActing] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')
  const [batchBusy, setBatchBusy] = useState(false)

  const [commitMessage, setCommitMessage] = useState('')
  const [committing, setCommitting] = useState(false)
  const [commitError, setCommitError] = useState('')
  const [commitNotice, setCommitNotice] = useState('')

  appliedRelRef.current = appliedRel

  const appliedRoot = appliedRel ? `${WORKSPACE_ROOT}/${appliedRel}` : WORKSPACE_ROOT
  const branchLabel = status ? status.branch.trim() || '未知分支' : 'Git'

  const rows = useMemo<{ unstaged: GitRow[]; staged: GitRow[] }>(() => {
    const unstaged: GitRow[] = []
    const staged: GitRow[] = []
    const entries = status?.entries ?? []
    const makeRow = (entry: GitEntry, side: GitSide, code: string): GitRow => ({
      key: `${side}\u0000${entry.path}`,
      side,
      entry,
      code,
      repoPath: isValidGitEntryPath(entry.path) ? entry.path : null,
      openPath: joinWorkspacePath(appliedRel, entry.path)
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
  }, [status, appliedRel])

  const selectedRow = useMemo(() => {
    if (!selection) return null
    const list = selection.side === 'staged' ? rows.staged : rows.unstaged
    return list.find((row) => row.key === selection.key) ?? null
  }, [selection, rows])

  const loadDiff = useCallback(async (targetSel: { key: string; side: GitSide; path: string } | null) => {
    const token = ++diffSeqRef.current
    if (!targetSel) {
      setDiffText('')
      setDiffTruncated(false)
      setDiffLoading(false)
      setDiffError('')
      return
    }
    const targetName = nameRef.current
    const root = appliedRelRef.current
    const payload = buildGitRequest('git_diff', root, targetSel.path, targetSel.side === 'staged')
    setDiffError('')
    setDiffText('')
    setDiffTruncated(false)
    if (!payload) {
      setDiffLoading(false)
      setDiffError('该条目的路径无效，无法读取差异。')
      return
    }
    setDiffLoading(true)
    try {
      const res = await project<GitDiffResponse>(targetName, payload)
      if (token !== diffSeqRef.current || targetName !== nameRef.current || root !== appliedRelRef.current) return
      if (!res || res.ok !== true || typeof res.diff !== 'string') throw new Error('返回数据格式无效')
      setDiffText(res.diff)
      setDiffTruncated(Boolean(res.truncated))
    } catch (err) {
      if (token !== diffSeqRef.current || targetName !== nameRef.current || root !== appliedRelRef.current) return
      setDiffText('')
      setDiffError(errorMessage(err, '读取差异失败'))
    } finally {
      if (token === diffSeqRef.current && targetName === nameRef.current) setDiffLoading(false)
    }
  }, [])

  const loadStatus = useCallback(async (rootOverride?: string) => {
    const token = ++statusSeqRef.current
    const targetName = nameRef.current
    const root = rootOverride !== undefined ? rootOverride : appliedRelRef.current
    const payload = buildGitRequest('git_status', root)
    if (!payload) {
      setStatusLoading(false)
      setStatus(null)
      setStatusError('仓库根路径无效，无法读取 Git 状态。')
      setSelection(null)
      setMobileDiff(false)
      void loadDiff(null)
      return
    }
    setStatusLoading(true)
    setStatusError('')
    setActionError('')
    try {
      const res = await project<GitStatusResponse>(targetName, payload)
      if (token !== statusSeqRef.current || targetName !== nameRef.current || root !== appliedRelRef.current) return
      if (!res || res.ok !== true) throw new Error('返回数据格式无效')
      setStatus({
        ok: true,
        branch: typeof res.branch === 'string' ? res.branch : '',
        entries: normalizeEntries(res.entries),
        truncated: Boolean(res.truncated)
      })
    } catch (err) {
      if (token !== statusSeqRef.current || targetName !== nameRef.current || root !== appliedRelRef.current) return
      setStatus(null)
      setStatusError(errorMessage(err, '读取 Git 状态失败'))
      setSelection(null)
      setMobileDiff(false)
      void loadDiff(null)
    } finally {
      if (token === statusSeqRef.current && targetName === nameRef.current) setStatusLoading(false)
    }
  }, [loadDiff])

  // Reconcile selection when rows change
  useEffect(() => {
    if (!selection) return
    const list = selection.side === 'staged' ? rows.staged : rows.unstaged
    if (!list.some((r) => r.key === selection.key)) {
      setSelection(null)
      setMobileDiff(false)
      void loadDiff(null)
    }
  }, [rows, selection, loadDiff])

  // Resize observer
  useEffect(() => {
    const el = rootElRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? el.clientWidth
      if (w > 0) setWide(w >= 640)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Reset on instance change
  useEffect(() => {
    statusSeqRef.current += 1
    diffSeqRef.current += 1
    actionSeqRef.current += 1
    appliedOpenSeqRef.current = 0
    setAppliedRel('')
    appliedRelRef.current = ''
    setRootInput('')
    setRootError('')
    setStatus(null)
    setStatusError('')
    setSelection(null)
    setMobileDiff(false)
    setDiffText('')
    setDiffError('')
    setActionError('')
    setCommitError('')
    setCommitNotice('')
    if (active) void loadStatus('')
  }, [name])

  // Load when tab becomes active
  useEffect(() => {
    if (active && !status && !statusLoading) {
      void loadStatus()
    }
  }, [active])

  // Handle openRoot
  useEffect(() => {
    if (!openRoot || openRoot.seq === appliedOpenSeqRef.current) return
    appliedOpenSeqRef.current = openRoot.seq
    const result = normalizeRootDir(openRoot.path)
    if (result.ok) {
      setAppliedRel(result.rel)
      appliedRelRef.current = result.rel
      setRootInput(result.rel)
      setRootError('')
      setSelection(null)
      if (active) void loadStatus(result.rel)
    } else {
      setRootError(result.error)
    }
  }, [openRoot, active, loadStatus])

  const submitRoot = (e: React.FormEvent) => {
    e.preventDefault()
    const result = normalizeRootDir(rootInput)
    if (!result.ok) {
      setRootError(result.error)
      return
    }
    setRootError('')
    setAppliedRel(result.rel)
    appliedRelRef.current = result.rel
    setRootInput(result.rel)
    setSelection(null)
    setMobileDiff(false)
    void loadDiff(null)
    void loadStatus(result.rel)
  }

  const selectRow = (row: GitRow) => {
    const next = { key: row.key, side: row.side, path: row.entry.path }
    setSelection(next)
    if (!wide) setMobileDiff(true)
    void loadDiff(next)
  }

  const toggleStage = async (row: GitRow) => {
    if (acting) return
    const token = ++actionSeqRef.current
    const targetName = nameRef.current
    const root = appliedRelRef.current
    const op = row.side === 'unstaged' ? 'git_stage' : 'git_unstage'
    const label = row.side === 'unstaged' ? '暂存' : '取消暂存'
    const payload = buildGitRequest(op, root, row.repoPath)
    if (!payload) {
      setActionError('该条目的路径无效，无法暂存或取消暂存。')
      return
    }
    setActing(row.key)
    setActionError('')
    try {
      await project<{ ok: true }>(targetName, payload)
      if (token !== actionSeqRef.current) return
      await loadStatus(root)
    } catch (err) {
      if (token !== actionSeqRef.current) return
      setActionError(errorMessage(err, `${label}失败`))
    } finally {
      if (token === actionSeqRef.current) setActing(null)
    }
  }

  const batchStage = async (side: GitSide) => {
    if (batchBusy || acting) return
    const targets = (side === 'unstaged' ? rows.unstaged : rows.staged).filter((r) => r.repoPath)
    if (targets.length === 0) return
    setBatchBusy(true)
    setActionError('')
    const op = side === 'unstaged' ? 'git_stage' : 'git_unstage'
    try {
      for (const row of targets) {
        const payload = buildGitRequest(op, appliedRelRef.current, row.repoPath)
        if (!payload) continue
        await project<{ ok: true }>(nameRef.current, payload)
      }
      await loadStatus()
    } catch (err) {
      setActionError(errorMessage(err, side === 'unstaged' ? '全部暂存失败' : '全部取消暂存失败'))
    } finally {
      setBatchBusy(false)
    }
  }

  const submitCommit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (committing || rows.staged.length === 0) return
    setCommitError('')
    setCommitNotice('')
    const payload = buildGitCommitRequest(appliedRelRef.current, commitMessage)
    if (!payload) {
      setCommitError('请输入有效的提交说明（非空、不含控制字符且不超过 4096 字节）。')
      return
    }
    setCommitting(true)
    try {
      const res = await project<{ ok: true; commit?: string }>(nameRef.current, payload)
      setCommitMessage('')
      const msg = res?.commit ? `已提交变更（${res.commit}）。` : '已成功提交暂存区变更。'
      setCommitNotice(msg)
      toast.success(msg)
      await loadStatus()
    } catch (err) {
      if (err instanceof ProjectError && err.code === 'invalid_request') {
        setCommitError('当前实例内 Agent 暂未启用 git_commit，提交说明已保留。')
      } else {
        setCommitError(errorMessage(err, '提交失败'))
      }
    } finally {
      setCommitting(false)
    }
  }

  const renderGroup = (title: string, side: GitSide, list: GitRow[]) => (
    <div className="mb-4">
      <div className="flex items-center gap-2 px-1 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--surface-muted-foreground)]">
        <span>{title}</span>
        <span className="inline-flex items-center justify-center min-w-[20px] h-4 px-1.5 rounded-full bg-[var(--surface-elevated)] text-[10px] font-mono text-[var(--surface-foreground)]">
          {list.length}
        </span>
        {list.length > 0 && (
          <button
            type="button"
            disabled={batchBusy || Boolean(acting)}
            onClick={() => void batchStage(side)}
            className="ml-auto text-[11px] font-normal normal-case tracking-normal text-[var(--primary-base)] hover:underline disabled:opacity-45 cursor-pointer"
          >
            {batchBusy ? '处理中…' : side === 'unstaged' ? '全部暂存' : '全部取消'}
          </button>
        )}
      </div>

      {list.length === 0 ? (
        <p className="m-0 px-1 py-1.5 text-xs text-[var(--surface-muted-foreground)]/75">
          {side === 'unstaged' ? '没有未暂存的变更' : '没有已暂存的变更'}
        </p>
      ) : (
        <ul className="m-0 p-0 list-none flex flex-col gap-0.5">
          {list.map((row) => {
            const isSelected = selection?.key === row.key
            return (
              <li
                key={row.key}
                className={cn(
                  'group flex items-center gap-1 pr-1 rounded-[calc(0.4375rem*var(--oc-corners,1))] border transition-colors',
                  isSelected
                    ? 'border-[color-mix(in_srgb,var(--primary-base)_40%,transparent)] bg-[color-mix(in_srgb,var(--primary-base)_8%,transparent)]'
                    : 'border-transparent hover:bg-[var(--interactive-hover)]'
                )}
              >
                <button
                  type="button"
                  onClick={() => selectRow(row)}
                  className="flex items-center gap-2 min-w-0 flex-1 py-1.5 pl-1.5 pr-1 border-0 bg-transparent text-left cursor-pointer"
                >
                  <span
                    className={cn(
                      'inline-flex items-center justify-center w-5 h-5 rounded text-[11px] font-mono font-semibold shrink-0',
                      statusToneClass(row.code)
                    )}
                    title={statusLabel(row.code)}
                  >
                    {statusGlyph(row.code)}
                  </span>
                  <span className="flex flex-col min-w-0 flex-1">
                    <span className="font-mono text-xs text-[var(--surface-foreground)] truncate" title={row.entry.path}>
                      {row.entry.path}
                    </span>
                    <span className="text-[10px] text-[var(--surface-muted-foreground)] truncate">
                      {statusLabel(row.code)}
                      {row.entry.original ? ` · 来自 ${row.entry.original}` : ''}
                    </span>
                  </span>
                </button>
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    disabled={Boolean(acting) || !row.repoPath}
                    title={side === 'unstaged' ? '暂存' : '取消暂存'}
                    aria-label={`${side === 'unstaged' ? '暂存' : '取消暂存'} ${row.entry.path}`}
                    onClick={() => void toggleStage(row)}
                    className="inline-flex items-center justify-center w-6 h-6 rounded text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] hover:bg-[var(--surface-background)] disabled:opacity-40 cursor-pointer"
                  >
                    {side === 'unstaged' ? <RiAddLine className="w-3.5 h-3.5" /> : <RiSubtractLine className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    type="button"
                    disabled={!row.openPath}
                    title="打开文件"
                    aria-label={`打开 ${row.entry.path}`}
                    onClick={() => row.openPath && onOpen(row.openPath)}
                    className="inline-flex items-center justify-center w-6 h-6 rounded text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] hover:bg-[var(--surface-background)] disabled:opacity-40 cursor-pointer"
                  >
                    <RiFileTextLine className="w-3.5 h-3.5" />
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )

  return (
    <div ref={rootElRef} className="flex flex-col w-full h-full min-w-0 min-h-0 bg-[var(--surface-background)] text-[var(--surface-foreground)]">
      {/* Header */}
      <header className="flex flex-col gap-2 shrink-0 px-3 py-2.5 border-b border-[var(--oc-edge)] bg-[var(--surface-muted)]/60">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1 px-2 h-6 rounded-full bg-[color-mix(in_srgb,var(--primary-base)_12%,transparent)] text-[var(--primary-base)] text-xs font-medium shrink-0 max-w-[160px]">
            <RiGitBranchLine className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{branchLabel}</span>
          </span>
          <span className="flex-1 min-w-0 truncate font-mono text-[11px] text-[var(--surface-muted-foreground)]" title={appliedRoot}>
            {appliedRoot}
          </span>
          <button
            type="button"
            disabled={statusLoading}
            onClick={() => void loadStatus()}
            className="oc-button h-6 px-2 text-[11px] shrink-0"
          >
            <RiRefreshLine className={cn('w-3 h-3', statusLoading && 'animate-spin')} />
            <span>刷新</span>
          </button>
        </div>

        <form onSubmit={submitRoot} className="flex items-center gap-1.5">
          <input
            type="text"
            value={rootInput}
            onChange={(e) => setRootInput(e.target.value)}
            placeholder="相对根目录（留空代表 /workspace/code）"
            aria-label="Git 仓库相对根目录"
            className="flex-1 min-w-0 h-7 px-2.5 rounded-[calc(0.4375rem*var(--oc-corners,1))] border border-[var(--oc-edge)] bg-[var(--surface-background)] text-xs text-[var(--surface-foreground)] placeholder:text-[var(--surface-muted-foreground)] outline-none focus:border-[var(--primary-base)] font-mono"
          />
          <button type="submit" className="oc-button h-7 text-xs shrink-0">
            切换
          </button>
        </form>

        {(rootError || actionError) && (
          <div className="flex items-center gap-1.5 text-xs text-[var(--status-error)]">
            <RiAlertLine className="w-3.5 h-3.5 shrink-0" />
            <span className="min-w-0 break-words">{rootError || actionError}</span>
          </div>
        )}
      </header>

      {/* Body */}
      <div className={cn('flex-1 min-h-0 flex', wide && 'grid grid-cols-[minmax(220px,300px)_minmax(0,1fr)]')}>
        {/* Change List Side */}
        <section
          className={cn(
            'oc-scroll flex flex-col min-w-0 min-h-0 overflow-y-auto p-2.5',
            !wide && selection && mobileDiff && 'hidden'
          )}
          aria-label="Git 变更列表"
        >
          {statusError ? (
            <div className="flex flex-col items-center justify-center gap-2 py-10 px-4 text-center">
              <p className="m-0 text-xs text-[var(--status-error)]">{statusError}</p>
              <button type="button" onClick={() => void loadStatus()} className="oc-button h-7 text-xs">
                重试
              </button>
            </div>
          ) : statusLoading && !status ? (
            <div className="flex flex-col items-center justify-center gap-2 py-10 text-xs text-[var(--surface-muted-foreground)]">
              <RiLoader4Line className="w-5 h-5 animate-spin text-[var(--primary-base)]" />
              <span>正在读取 Git 状态…</span>
            </div>
          ) : status && rows.unstaged.length === 0 && rows.staged.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-10 text-center text-[var(--surface-muted-foreground)]">
              <RiCheckLine className="w-6 h-6 text-[var(--status-success)]" />
              <p className="m-0 text-xs">工作区干净，暂无变更</p>
            </div>
          ) : status ? (
            <div className="flex-1">
              {status.truncated && (
                <p className="mb-2 px-2 py-1 rounded bg-[color-mix(in_srgb,var(--status-warning)_12%,transparent)] text-[11px] text-[var(--status-warning)]">
                  变更条目较多，仅显示部分内容。
                </p>
              )}
              {renderGroup('未暂存', 'unstaged', rows.unstaged)}
              {renderGroup('已暂存', 'staged', rows.staged)}
            </div>
          ) : null}

          {status && (
            <form onSubmit={(e) => void submitCommit(e)} className="mt-auto pt-3 border-t border-[var(--oc-edge-muted)] flex flex-col gap-2">
              <div className="flex items-center justify-between text-[11px] font-medium text-[var(--surface-muted-foreground)]">
                <span>提交变更</span>
                <span>{rows.staged.length} 已暂存</span>
              </div>
              <textarea
                rows={2}
                value={commitMessage}
                onChange={(e) => setCommitMessage(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault()
                    void submitCommit()
                  }
                }}
                placeholder="输入提交说明（Cmd/Ctrl+Enter 提交）"
                aria-label="Git 提交说明"
                className="w-full p-2 rounded-[calc(0.4375rem*var(--oc-corners,1))] border border-[var(--oc-edge)] bg-[var(--surface-background)] text-xs text-[var(--surface-foreground)] placeholder:text-[var(--surface-muted-foreground)] outline-none focus:border-[var(--primary-base)] resize-none"
              />
              {commitError && <p className="m-0 text-[11px] text-[var(--status-error)]">{commitError}</p>}
              {commitNotice && <p className="m-0 text-[11px] text-[var(--status-success)]">{commitNotice}</p>}
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={rows.staged.length === 0 || !commitMessage.trim() || committing}
                  className="oc-button oc-button-primary h-7 text-xs"
                >
                  {committing ? '提交中…' : '提交'}
                </button>
              </div>
            </form>
          )}
        </section>

        {/* Diff Side */}
        <section
          className={cn(
            'oc-scroll flex flex-col flex-1 min-w-0 min-h-0 overflow-y-auto',
            wide && 'border-l border-[var(--oc-edge)]',
            !wide && !(selection && mobileDiff) && 'hidden'
          )}
          aria-label="差异内容"
        >
          {selection ? (
            <>
              <header className="sticky top-0 z-10 flex items-center gap-2 px-3 py-2 border-b border-[var(--oc-edge-muted)] bg-[var(--surface-background)]/95 backdrop-blur-sm">
                {!wide && (
                  <button
                    type="button"
                    onClick={() => setMobileDiff(false)}
                    className="inline-flex items-center gap-1 h-6 px-1.5 rounded text-xs text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] hover:bg-[var(--interactive-hover)] cursor-pointer"
                  >
                    <RiArrowLeftLine className="w-3.5 h-3.5" />
                    返回
                  </button>
                )}
                <span
                  className={cn(
                    'px-1.5 h-5 inline-flex items-center rounded-full text-[10px] font-medium shrink-0',
                    selection.side === 'staged'
                      ? 'bg-[color-mix(in_srgb,var(--syntax-diff-added)_15%,transparent)] text-[var(--syntax-diff-added)]'
                      : 'bg-[color-mix(in_srgb,var(--primary-base)_14%,transparent)] text-[var(--primary-base)]'
                  )}
                >
                  {selection.side === 'staged' ? '已暂存' : '未暂存'}
                </span>
                <span className="flex-1 min-w-0 truncate font-mono text-xs text-[var(--surface-foreground)]" title={selection.path}>
                  {selection.path}
                </span>
                <button
                  type="button"
                  disabled={Boolean(acting) || !selectedRow?.repoPath}
                  onClick={() => selectedRow && void toggleStage(selectedRow)}
                  className="oc-button h-6 px-2 text-[11px] shrink-0"
                >
                  {selection.side === 'unstaged' ? '暂存' : '取消暂存'}
                </button>
              </header>

              <div className="p-3 flex-1 min-h-0">
                {diffLoading ? (
                  <div className="flex items-center justify-center gap-2 py-12 text-xs text-[var(--surface-muted-foreground)]">
                    <RiLoader4Line className="w-4 h-4 animate-spin text-[var(--primary-base)]" />
                    <span>正在读取差异…</span>
                  </div>
                ) : diffError ? (
                  <div className="flex flex-col items-center gap-2 py-10 text-center">
                    <p className="m-0 text-xs text-[var(--status-error)]">{diffError}</p>
                    <button type="button" onClick={() => void loadDiff(selection)} className="oc-button h-7 text-xs">
                      重试
                    </button>
                  </div>
                ) : (
                  <>
                    {diffTruncated && (
                      <p className="mb-2 px-2.5 py-1.5 rounded bg-[color-mix(in_srgb,var(--status-warning)_12%,transparent)] text-[11px] text-[var(--status-warning)]">
                        差异内容较长，仅显示部分内容。
                      </p>
                    )}
                    {diffText ? (
                      <UnifiedDiffView diff={diffText} />
                    ) : (
                      <p className="m-0 py-8 text-center text-xs text-[var(--surface-muted-foreground)]">
                        该文件没有可显示的文本差异（可能是二进制文件、空变更或仅重命名）。
                      </p>
                    )}
                  </>
                )}
              </div>
            </>
          ) : (
            <div className="flex flex-col items-center justify-center gap-2 h-full p-6 text-center text-[var(--surface-muted-foreground)]">
              <RiGitBranchLine className="w-7 h-7 opacity-35" />
              <span className="text-xs">选择一项变更查看差异</span>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
