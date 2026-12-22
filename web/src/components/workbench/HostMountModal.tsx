import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  RiAlertLine,
  RiArrowUpLine,
  RiCheckLine,
  RiCloseLine,
  RiFolder3Line,
  RiFolderOpenLine,
  RiHardDrive2Line,
  RiLoader4Line,
  RiLockLine,
  RiSearchLine
} from '@remixicon/react'
import { toast } from 'sonner'
import { useServerStore, type InstanceMountConfig } from '@/store/serverStore'
import { cn } from '@/lib/utils'

interface HostRoot {
  label: string
  path: string
}

interface HostDirEntry {
  name: string
  hidden: boolean
}

interface HostDirListing {
  path: string
  parent: string | null
  entries: HostDirEntry[]
  truncated: boolean
}

interface MountResponse {
  configured: InstanceMountConfig
  live: InstanceMountConfig | null
  containerPath: string
  status: 'unknown' | 'stopped' | 'partial' | 'ready'
  job: string | null
  pendingRestart: boolean
  canNativePick: boolean
  inContainer: boolean
}

export interface HostMountModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  instanceName: string
  onApplied?: (info: { enabled: boolean; hostPath: string; readOnly: boolean; applied: boolean }) => void
}

const RECENT_MOUNTS_KEY = 'farhaven-recent-mounts'
const MAX_RECENT_MOUNTS = 5

function loadRecentMounts(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_MOUNTS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((s): s is string => typeof s === 'string' && s.startsWith('/')).slice(0, MAX_RECENT_MOUNTS)
  } catch {
    return []
  }
}

function saveRecentMount(path: string): string[] {
  const next = [path, ...loadRecentMounts().filter((p) => p !== path)].slice(0, MAX_RECENT_MOUNTS)
  try {
    localStorage.setItem(RECENT_MOUNTS_KEY, JSON.stringify(next))
  } catch {
    // ignore storage errors
  }
  return next
}

function isBroadHomePath(path: string): boolean {
  const lower = path.trim().replace(/\/+$/, '').toLowerCase()
  for (const prefix of ['/users/', '/home/']) {
    if (lower.startsWith(prefix)) {
      const rest = lower.slice(prefix.length)
      return rest.length > 0 && !rest.includes('/')
    }
  }
  return false
}

function folderBaseName(path: string): string {
  const trimmed = path.trim().replace(/\/+$/, '')
  if (!trimmed || trimmed === '/') return trimmed
  const idx = trimmed.lastIndexOf('/')
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed
}

export const HostMountModal: React.FC<HostMountModalProps> = ({
  open,
  onOpenChange,
  instanceName,
  onApplied
}) => {
  const request = useServerStore((s) => s.request)
  const patchInstanceJob = useServerStore((s) => s.patchInstanceJob)
  const refresh = useServerStore((s) => s.refresh)

  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [remounting, setRemounting] = useState(false)
  const [error, setError] = useState('')

  const [mountState, setMountState] = useState<MountResponse | null>(null)
  const [enabled, setEnabled] = useState(false)
  const [hostPath, setHostPath] = useState('')
  const [readOnly, setReadOnly] = useState(false)
  const [recentMounts, setRecentMounts] = useState<string[]>([])

  const [browserOpen, setBrowserOpen] = useState(false)
  const [browserLoading, setBrowserLoading] = useState(false)
  const [browserError, setBrowserError] = useState('')
  const [roots, setRoots] = useState<HostRoot[]>([])
  const [listing, setListing] = useState<HostDirListing | null>(null)
  const [showHidden, setShowHidden] = useState(false)
  const [dirFilter, setDirFilter] = useState('')
  const [pickingNative, setPickingNative] = useState(false)

  const pollTimerRef = useRef<number | null>(null)
  const activeInstanceRef = useRef(instanceName)
  activeInstanceRef.current = instanceName
  const onAppliedRef = useRef(onApplied)
  onAppliedRef.current = onApplied
  const onOpenChangeRef = useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [])

  const syncFromResponse = useCallback((data: MountResponse, syncDraft: boolean) => {
    setMountState(data)
    if (syncDraft) {
      setEnabled(data.configured.enabled)
      setHostPath(data.configured.hostPath)
      setReadOnly(data.configured.readOnly)
    }
    setRemounting(data.job === 'remounting')
  }, [])

  const loadMountState = useCallback(
    async (syncDraft: boolean) => {
      if (!instanceName) return null
      const res = await request(`instances/${encodeURIComponent(instanceName)}/mount`)
      const data = (await res.json()) as MountResponse
      if (activeInstanceRef.current !== instanceName) return null
      syncFromResponse(data, syncDraft)
      return data
    },
    [instanceName, request, syncFromResponse]
  )

  const loadDirs = useCallback(
    async (targetPath?: string, hidden = showHidden) => {
      setBrowserLoading(true)
      setBrowserError('')
      try {
        const params = new URLSearchParams()
        if (targetPath && targetPath.trim()) {
          params.set('path', targetPath.trim())
        }
        if (hidden) {
          params.set('hidden', 'true')
        }
        const qs = params.toString()
        const res = await request(qs ? `host/dirs?${qs}` : 'host/dirs')
        const data = (await res.json()) as {
          roots: HostRoot[]
          listing: HostDirListing | null
          canNativePick: boolean
          inContainer: boolean
        }
        setRoots(Array.isArray(data.roots) ? data.roots : [])
        if (data.listing) {
          setListing(data.listing)
          setDirFilter('')
        } else if (!targetPath && data.roots?.length) {
          const first = data.roots[0].path
          const nextRes = await request(
            `host/dirs?${new URLSearchParams({ path: first, ...(hidden ? { hidden: 'true' } : {}) }).toString()}`
          )
          const nextData = (await nextRes.json()) as { listing: HostDirListing | null }
          setListing(nextData.listing)
          setDirFilter('')
        }
      } catch (e) {
        setBrowserError((e as Error).message)
      } finally {
        setBrowserLoading(false)
      }
    },
    [request, showHidden]
  )

  const startPolling = useCallback(
    (appliedInfo: { enabled: boolean; hostPath: string; readOnly: boolean }) => {
      stopPolling()
      setRemounting(true)
      pollTimerRef.current = window.setInterval(() => {
        void (async () => {
          try {
            const data = await loadMountState(false)
            if (!data) return
            if (data.job === 'remounting' || data.job === 'starting' || data.job === 'stopping') {
              return
            }
            stopPolling()
            setRemounting(false)
            patchInstanceJob(instanceName, data.job)
            await refresh()
            if (data.job) {
              setError(data.job)
              return
            }
            toast.success(
              appliedInfo.enabled
                ? `已动态挂载本机目录：${folderBaseName(appliedInfo.hostPath)}`
                : '已关闭本机挂载，恢复为容器独立工作区'
            )
            onAppliedRef.current?.({ ...appliedInfo, applied: true })
            onOpenChangeRef.current(false)
          } catch (e) {
            stopPolling()
            setRemounting(false)
            setError((e as Error).message)
          }
        })()
      }, 1500)
    },
    [instanceName, loadMountState, patchInstanceJob, refresh, stopPolling]
  )

  const loadMountStateRef = useRef(loadMountState)
  loadMountStateRef.current = loadMountState
  const startPollingRef = useRef(startPolling)
  startPollingRef.current = startPolling

  useEffect(() => {
    if (!open) {
      stopPolling()
      return
    }
    setError('')
    setBrowserError('')
    setBrowserOpen(false)
    setRecentMounts(loadRecentMounts())
    setLoading(true)
    void (async () => {
      try {
        const data = await loadMountStateRef.current(true)
        if (data?.job === 'remounting') {
          startPollingRef.current({
            enabled: data.configured.enabled,
            hostPath: data.configured.hostPath,
            readOnly: data.configured.readOnly
          })
        }
      } catch (e) {
        setError((e as Error).message)
      } finally {
        setLoading(false)
      }
    })()
    return () => {
      stopPolling()
    }
  }, [open, instanceName, stopPolling])

  const filteredEntries = useMemo(() => {
    const entries = listing?.entries ?? []
    const q = dirFilter.trim().toLowerCase()
    if (!q) return entries
    return entries.filter((item) => item.name.toLowerCase().includes(q))
  }, [dirFilter, listing])

  const handleToggleBrowser = () => {
    const next = !browserOpen
    setBrowserOpen(next)
    if (next) {
      const initial = hostPath.trim().startsWith('/') ? hostPath.trim() : undefined
      void loadDirs(initial, showHidden)
    }
  }

  const handleNativePick = async () => {
    if (pickingNative) return
    setPickingNative(true)
    setError('')
    try {
      const res = await request('host/pick-folder', {
        initialPath: hostPath.trim() || undefined
      })
      const data = (await res.json()) as { cancelled: boolean; path: string | null }
      if (!data.cancelled && data.path) {
        setHostPath(data.path)
        setEnabled(true)
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPickingNative(false)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (submitting || remounting) return
    const trimmedPath = hostPath.trim()
    if (enabled && !trimmedPath) {
      setError('请选择或填写要挂载的本机文件夹路径')
      return
    }
    setSubmitting(true)
    setError('')
    try {
      const payload = {
        enabled,
        hostPath: enabled ? trimmedPath : '',
        readOnly: enabled ? readOnly : false,
        applyNow: true
      }
      const res = await request(`instances/${encodeURIComponent(instanceName)}/mount`, payload)
      const data = (await res.json()) as {
        applied: boolean
        job?: string
        status: string
        configured: InstanceMountConfig
      }
      if (data.configured.enabled && data.configured.hostPath) {
        setRecentMounts(saveRecentMount(data.configured.hostPath))
      }
      const appliedInfo = {
        enabled: data.configured.enabled,
        hostPath: data.configured.hostPath,
        readOnly: data.configured.readOnly
      }
      if (data.applied) {
        patchInstanceJob(instanceName, 'remounting')
        startPolling(appliedInfo)
      } else {
        await refresh()
        toast.success(
          appliedInfo.enabled
            ? `已保存挂载配置，启动实例后生效：${folderBaseName(appliedInfo.hostPath)}`
            : '已关闭本机挂载，下次启动后恢复为容器独立工作区'
        )
        onApplied?.({ ...appliedInfo, applied: false })
        onOpenChange(false)
      }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSubmitting(false)
    }
  }

  const busy = loading || submitting || remounting
  const showBroadWarning = enabled && hostPath.trim().length > 0 && isBroadHomePath(hostPath)
  const live = mountState?.live ?? null
  const isRunning = mountState?.status === 'ready' || mountState?.status === 'partial'

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && remounting) return
        onOpenChange(next)
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/35 backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          onEscapeKeyDown={(e) => {
            if (remounting) e.preventDefault()
          }}
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[88vh] w-[min(620px,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[var(--oc-edge)] bg-[var(--surface-background)] text-[var(--surface-foreground)] shadow-[var(--oc-elevation-floating)] outline-none"
        >
          {/* Header */}
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--oc-edge-muted)] px-5 py-4">
            <div className="min-w-0">
              <Dialog.Title className="m-0 flex items-center gap-2 text-[15px] font-semibold tracking-tight">
                <RiFolderOpenLine className="h-4 w-4 text-[var(--primary-base)]" />
                <span>本机目录挂载</span>
                <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[11px] font-normal text-[var(--surface-muted-foreground)]">
                  {instanceName}
                </span>
              </Dialog.Title>
              <p className="m-0 mt-1 text-xs text-[var(--surface-muted-foreground)]">
                将本机文件夹动态映射到容器的 <code className="font-mono text-[var(--surface-foreground)]">/workspace/code</code>，容器内的 AI 与文件面板可同步访问。
              </p>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                disabled={remounting}
                aria-label="关闭"
                className="oc-quiet-icon inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md disabled:opacity-40"
              >
                <RiCloseLine className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>

          {/* Body */}
          <form id="fh-mount-form" onSubmit={(e) => void handleSubmit(e)} className="oc-scroll flex-1 overflow-y-auto px-5 py-4">
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-[var(--surface-muted-foreground)]">
                <RiLoader4Line className="h-4 w-4 animate-spin" />
                <span>正在读取当前挂载状态…</span>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {/* Live status banner */}
                <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--oc-edge-muted)] bg-[var(--surface-muted)] px-3.5 py-2.5 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={cn(
                        'h-2 w-2 shrink-0 rounded-full',
                        remounting
                          ? 'animate-pulse bg-[var(--primary-base)]'
                          : live?.enabled
                            ? 'bg-[var(--status-success)]'
                            : isRunning
                              ? 'bg-[var(--surface-muted-foreground)]'
                              : 'bg-[var(--status-warning)]'
                      )}
                    />
                    <div className="min-w-0">
                      {remounting ? (
                        <span className="font-medium text-[var(--surface-foreground)]">
                          正在重建桌面容器以应用挂载变更，请稍候…
                        </span>
                      ) : live ? (
                        live.enabled ? (
                          <span className="block truncate font-mono text-[var(--surface-foreground)]" title={live.hostPath}>
                            生效中：{live.hostPath}（{live.readOnly ? '只读' : '读写'}）
                          </span>
                        ) : (
                          <span className="text-[var(--surface-muted-foreground)]">
                            生效中：容器独立工作区（未挂载本机目录）
                          </span>
                        )
                      ) : (
                        <span className="text-[var(--surface-muted-foreground)]">
                          实例当前已停止，保存后将在下次启动时生效
                        </span>
                      )}
                    </div>
                  </div>
                  {mountState?.pendingRestart && !remounting && (
                    <span className="shrink-0 rounded bg-[color-mix(in_srgb,var(--status-warning)_16%,transparent)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--status-warning)]">
                      待应用
                    </span>
                  )}
                </div>

                {/* Toggle switch */}
                <div className="flex items-start justify-between gap-6 border-b border-[var(--oc-edge-muted)] pb-4">
                  <div className="min-w-0 flex-1">
                    <div className="text-[13.5px] font-medium text-[var(--surface-foreground)]">
                      启用本机文件夹挂载
                    </div>
                    <p className="m-0 mt-0.5 text-xs leading-relaxed text-[var(--surface-muted-foreground)]">
                      开启后，容器里的 AI、终端和文件面板将直接操作所选本机目录；关闭则切回容器独立占位卷（不会删除你的本机文件）。
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    data-checked={enabled ? 'true' : 'false'}
                    disabled={busy}
                    onClick={() => {
                      setEnabled((prev) => !prev)
                      setError('')
                    }}
                    className="oc-switch mt-0.5 shrink-0"
                  >
                    <span className="oc-switch-thumb" aria-hidden="true" />
                  </button>
                </div>

                {/* Folder path + access mode */}
                {enabled && (
                  <>
                    <div className="flex flex-col gap-2">
                      <label htmlFor="fh-mount-path-input" className="text-xs font-medium text-[var(--surface-foreground)]">
                        本机文件夹路径
                      </label>
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="flex h-9 min-w-[220px] flex-1 items-center gap-1.5 rounded-lg border border-[var(--interactive-border)] bg-[var(--surface-background)] px-2.5 focus-within:border-[var(--primary-base)]">
                          <RiFolder3Line className="h-3.5 w-3.5 shrink-0 text-[var(--surface-muted-foreground)]" />
                          <input
                            id="fh-mount-path-input"
                            type="text"
                            value={hostPath}
                            disabled={busy}
                            onChange={(e) => {
                              setHostPath(e.target.value)
                              setError('')
                            }}
                            placeholder="/Users/你的用户名/projects/demo"
                            className="min-w-0 flex-1 border-0 bg-transparent font-mono text-xs text-[var(--surface-foreground)] outline-none placeholder:text-[var(--surface-muted-foreground)]"
                          />
                          {hostPath && !busy && (
                            <button
                              type="button"
                              onClick={() => setHostPath('')}
                              aria-label="清空路径"
                              className="text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)]"
                            >
                              <RiCloseLine className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={handleToggleBrowser}
                          className={cn('oc-button h-9 shrink-0', browserOpen && 'oc-button-primary')}
                        >
                          <RiHardDrive2Line className="h-3.5 w-3.5" />
                          <span>{browserOpen ? '收起浏览器' : '浏览目录'}</span>
                        </button>
                        {mountState?.canNativePick && (
                          <button
                            type="button"
                            disabled={busy || pickingNative}
                            onClick={() => void handleNativePick()}
                            className="oc-button h-9 shrink-0"
                          >
                            {pickingNative ? (
                              <RiLoader4Line className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <RiFolderOpenLine className="h-3.5 w-3.5" />
                            )}
                            <span>系统选择</span>
                          </button>
                        )}
                      </div>

                      {/* Recent mounts */}
                      {recentMounts.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <span className="text-[11px] text-[var(--surface-muted-foreground)]">最近：</span>
                          {recentMounts.map((item) => (
                            <button
                              key={item}
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setHostPath(item)
                                setError('')
                              }}
                              title={item}
                              className="max-w-[200px] cursor-pointer truncate rounded-md border border-[var(--oc-edge-muted)] bg-[var(--surface-muted)] px-2 py-0.5 font-mono text-[11px] text-[var(--surface-muted-foreground)] transition-colors hover:border-[var(--interactive-border-hover)] hover:text-[var(--surface-foreground)]"
                            >
                              {folderBaseName(item)}
                            </button>
                          ))}
                        </div>
                      )}

                      {/* Broad home dir warning */}
                      {showBroadWarning && (
                        <div className="flex items-start gap-2 rounded-lg border border-[color-mix(in_srgb,var(--status-warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--status-warning)_10%,transparent)] px-3 py-2 text-[11.5px] leading-relaxed text-[var(--status-warning)]">
                          <RiAlertLine className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>
                            不建议直接挂载整个用户主目录（包含 .ssh、钥匙串与个人数据）。建议选择具体的项目或专用工作子目录。
                          </span>
                        </div>
                      )}

                      {/* Embedded Host Directory Browser */}
                      {browserOpen && (
                        <div className="mt-1 flex flex-col overflow-hidden rounded-xl border border-[var(--oc-edge)] bg-[var(--surface-muted)]">
                          {/* Quick roots */}
                          <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--oc-edge-muted)] px-3 py-2">
                            {roots.map((root) => (
                              <button
                                key={root.path}
                                type="button"
                                disabled={browserLoading}
                                onClick={() => void loadDirs(root.path, showHidden)}
                                className={cn(
                                  'cursor-pointer rounded-md px-2 py-0.5 text-[11px] transition-colors',
                                  listing?.path === root.path
                                    ? 'bg-[var(--surface-background)] font-medium text-[var(--surface-foreground)] shadow-[var(--oc-elevation-button)]'
                                    : 'text-[var(--surface-muted-foreground)] hover:bg-[var(--interactive-hover)] hover:text-[var(--surface-foreground)]'
                                )}
                              >
                                {root.label}
                              </button>
                            ))}
                          </div>

                          {/* Breadcrumb & search bar */}
                          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--oc-edge-muted)] px-3 py-2">
                            <button
                              type="button"
                              disabled={browserLoading || !listing?.parent}
                              onClick={() => listing?.parent && void loadDirs(listing.parent, showHidden)}
                              title="返回上级目录"
                              className="oc-button h-7 px-2 text-xs disabled:opacity-40"
                            >
                              <RiArrowUpLine className="h-3.5 w-3.5" />
                            </button>
                            <code
                              className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--surface-foreground)]"
                              title={listing?.path || ''}
                            >
                              {listing?.path || '请选择起点'}
                            </code>
                            <div className="flex h-7 w-32 items-center gap-1 rounded-md border border-[var(--oc-edge-muted)] bg-[var(--surface-background)] px-2">
                              <RiSearchLine className="h-3 w-3 shrink-0 text-[var(--surface-muted-foreground)]" />
                              <input
                                type="text"
                                value={dirFilter}
                                onChange={(e) => setDirFilter(e.target.value)}
                                placeholder="筛选"
                                aria-label="筛选目录"
                                className="min-w-0 flex-1 border-0 bg-transparent text-[11px] text-[var(--surface-foreground)] outline-none placeholder:text-[var(--surface-muted-foreground)]"
                              />
                            </div>
                          </div>

                          {/* Directory list */}
                          <div className="oc-scroll max-h-52 min-h-[120px] overflow-y-auto p-1.5">
                            {browserLoading ? (
                              <div className="flex items-center justify-center gap-2 py-8 text-xs text-[var(--surface-muted-foreground)]">
                                <RiLoader4Line className="h-3.5 w-3.5 animate-spin" />
                                <span>正在读取目录…</span>
                              </div>
                            ) : browserError ? (
                              <div className="px-3 py-6 text-center text-xs text-[var(--status-error)]">
                                {browserError}
                              </div>
                            ) : filteredEntries.length === 0 ? (
                              <div className="px-3 py-6 text-center text-xs text-[var(--surface-muted-foreground)]">
                                {dirFilter ? '没有匹配的子目录' : '此目录下没有子文件夹'}
                              </div>
                            ) : (
                              <div className="flex flex-col gap-0.5">
                                {filteredEntries.map((entry) => {
                                  const nextPath =
                                    listing?.path === '/'
                                      ? `/${entry.name}`
                                      : `${listing?.path ?? ''}/${entry.name}`
                                  return (
                                    <button
                                      key={entry.name}
                                      type="button"
                                      onClick={() => void loadDirs(nextPath, showHidden)}
                                      className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--surface-foreground)] transition-colors hover:bg-[var(--interactive-hover)]"
                                    >
                                      <RiFolder3Line
                                        className={cn(
                                          'h-3.5 w-3.5 shrink-0',
                                          entry.hidden
                                            ? 'text-[var(--surface-muted-foreground)] opacity-60'
                                            : 'text-[var(--primary-base)]'
                                        )}
                                      />
                                      <span className={cn('truncate font-mono', entry.hidden && 'opacity-70')}>
                                        {entry.name}
                                      </span>
                                    </button>
                                  )
                                })}
                                {listing?.truncated && (
                                  <div className="px-2.5 py-1 text-[11px] text-[var(--surface-muted-foreground)]">
                                    仅显示前 300 个子目录，请直接输入完整路径定位。
                                  </div>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Browser footer */}
                          <div className="flex items-center justify-between gap-2 border-t border-[var(--oc-edge-muted)] px-3 py-2">
                            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--surface-muted-foreground)]">
                              <input
                                type="checkbox"
                                checked={showHidden}
                                onChange={(e) => {
                                  const checked = e.target.checked
                                  setShowHidden(checked)
                                  if (listing?.path) {
                                    void loadDirs(listing.path, checked)
                                  }
                                }}
                                className="accent-[var(--primary-base)]"
                              />
                              <span>显示隐藏目录</span>
                            </label>
                            <button
                              type="button"
                              disabled={!listing?.path || listing.path === '/' || browserLoading}
                              onClick={() => {
                                if (!listing?.path) return
                                setHostPath(listing.path)
                                setBrowserOpen(false)
                                setError('')
                              }}
                              className="oc-button oc-button-primary h-7 px-2.5 text-xs"
                            >
                              <RiCheckLine className="h-3.5 w-3.5" />
                              <span>选择当前目录</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Access mode */}
                    <div className="flex flex-col gap-1.5">
                      <div className="text-xs font-medium text-[var(--surface-foreground)]">访问权限</div>
                      <div className="inline-flex self-start rounded-lg bg-[var(--surface-muted)] p-0.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setReadOnly(false)}
                          className={cn(
                            'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-3 text-xs transition-colors',
                            !readOnly
                              ? 'bg-[var(--surface-background)] font-medium text-[var(--surface-foreground)] shadow-[var(--oc-elevation-button)]'
                              : 'text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)]'
                          )}
                        >
                          <RiFolderOpenLine className="h-3.5 w-3.5" />
                          <span>读写（可修改文件）</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setReadOnly(true)}
                          className={cn(
                            'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-3 text-xs transition-colors',
                            readOnly
                              ? 'bg-[var(--surface-background)] font-medium text-[var(--surface-foreground)] shadow-[var(--oc-elevation-button)]'
                              : 'text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)]'
                          )}
                        >
                          <RiLockLine className="h-3.5 w-3.5" />
                          <span>只读（仅允许读取）</span>
                        </button>
                      </div>
                    </div>
                  </>
                )}

                {/* Impact notice */}
                <p className="m-0 rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-[11.5px] leading-relaxed text-[var(--surface-muted-foreground)]">
                  {isRunning
                    ? '应用变更会热重建 desktop 容器（约 5–15 秒）。代理网关、AI 登录态、Chrome 数据和对话历史都会保留，完成后工作台会自动重连。'
                    : '保存后不会立即启动容器；下次启动实例时会自动按此挂载配置运行。'}
                </p>

                {error && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-lg border border-[color-mix(in_srgb,var(--status-error)_35%,transparent)] bg-[color-mix(in_srgb,var(--status-error)_10%,transparent)] px-3 py-2 text-xs text-[var(--status-error)]"
                  >
                    <RiAlertLine className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{error}</span>
                  </div>
                )}
              </div>
            )}
          </form>

          {/* Footer */}
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--oc-edge-muted)] px-5 py-3.5">
            <button
              type="button"
              disabled={remounting || submitting}
              onClick={() => onOpenChange(false)}
              className="oc-button"
            >
              取消
            </button>
            <button
              type="submit"
              form="fh-mount-form"
              disabled={busy}
              className="oc-button oc-button-primary"
            >
              {(submitting || remounting) && <RiLoader4Line className="h-3.5 w-3.5 animate-spin" />}
              <span>
                {remounting
                  ? '正在重新挂载…'
                  : submitting
                    ? '正在提交…'
                    : isRunning
                      ? '应用并动态挂载'
                      : '保存配置'}
              </span>
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
