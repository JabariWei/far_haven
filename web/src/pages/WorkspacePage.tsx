import { useEffect, useMemo, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  RiAddLine,
  RiAlertLine,
  RiArrowRightLine,
  RiComputerLine,
  RiExternalLinkLine,
  RiFileList3Line,
  RiFolderOpenLine,
  RiLoader4Line,
  RiLogoutBoxRLine,
  RiPlayLine,
  RiRefreshLine,
  RiStopLine
} from '@remixicon/react'
import { toast } from 'sonner'
import brandIcon from '../../../docs/assets/farhaven.png'
import { ThemePicker } from '@/components/ui/ThemePicker'
import { HostMountModal } from '@/components/workbench/HostMountModal'
import { useServerStore, type Instance } from '@/store/serverStore'
import { cn } from '@/lib/utils'

interface WorkspacePageProps {
  onOpenWorkbench: (name: string) => void
  onRequestLogout: () => void
}

type DialogKind = 'new' | 'logs' | 'connect' | 'stop'

const STATUS_LABELS: Record<Instance['status'], string> = {
  ready: '桌面就绪',
  stopped: '已停止',
  partial: '未就绪',
  unknown: '状态未知'
}

const DIALOG_TITLES: Record<DialogKind, string> = {
  new: '新建实例',
  logs: '容器日志',
  connect: '连接桌面',
  stop: '停止实例'
}

export function WorkspacePage({ onOpenWorkbench, onRequestLogout }: WorkspacePageProps) {
  const instances = useServerStore((s) => s.instances)
  const platform = useServerStore((s) => s.platform)
  const refreshing = useServerStore((s) => s.refreshing)
  const serverError = useServerStore((s) => s.error)
  const refresh = useServerStore((s) => s.refresh)
  const request = useServerStore((s) => s.request)
  const patchInstanceJob = useServerStore((s) => s.patchInstanceJob)

  const [dialogOpen, setDialogOpen] = useState(false)
  const [dialogKind, setDialogKind] = useState<DialogKind>('new')
  const [selected, setSelected] = useState<Instance | null>(null)
  const [draft, setDraft] = useState({ name: '', host: 'host.docker.internal', socks: '7890', http: '' })
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [logs, setLogs] = useState('')
  const [mountTarget, setMountTarget] = useState<string | null>(null)

  const readyCount = useMemo(() => instances.filter((i) => i.status === 'ready').length, [instances])
  const busy = useMemo(
    () => instances.some((i) => i.job === 'starting' || i.job === 'stopping' || i.job === 'remounting'),
    [instances]
  )

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh()
    }, 5000)
    return () => window.clearInterval(timer)
  }, [refresh])

  const perform = async (fn: () => Promise<void>) => {
    if (pending) return
    setPending(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPending(false)
    }
  }

  const loadLogs = async (item: Instance | null) => {
    if (!item) return
    setLogs('')
    await perform(async () => {
      const response = await request(`instances/${item.name}/logs`)
      setLogs((await response.text()) || '暂无容器日志')
    })
  }

  const openDialog = (kind: DialogKind, item: Instance | null = null) => {
    setSelected(item)
    setError('')
    setDialogKind(kind)
    setDialogOpen(true)
    if (kind === 'logs') void loadLogs(item)
  }

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault()
    void perform(async () => {
      await request('instances', {
        name: draft.name.trim(),
        host: draft.host.trim(),
        socks: Number(draft.socks),
        http: draft.http ? Number(draft.http) : null
      })
      toast.success(`已创建实例 ${draft.name.trim()}`)
      setDraft((prev) => ({ ...prev, name: '' }))
      setDialogOpen(false)
      await refresh()
    })
  }

  const handleAction = (item: Instance, op: 'start' | 'stop') => {
    void perform(async () => {
      await request(`instances/${item.name}/${op}`, {})
      setDialogOpen(false)
      patchInstanceJob(item.name, op === 'start' ? 'starting' : 'stopping')
      toast.success(op === 'start' ? `正在启动 ${item.name}` : `正在停止 ${item.name}`)
      await refresh()
    })
  }

  return (
    <div className="oc-workspace flex h-dvh w-full flex-col overflow-hidden text-[var(--surface-foreground)]">
      {/* Sleek borderless header sitting directly on the recessed tray */}
      <header className="flex h-11 shrink-0 items-center justify-between gap-4 px-5">
        <div className="flex items-center gap-2.5 min-w-0">
          <img
            src={brandIcon}
            width={22}
            height={22}
            alt=""
            draggable={false}
            className="w-[22px] h-[22px] rounded-[6px] object-cover shrink-0"
          />
          <span className="font-semibold text-sm tracking-tight truncate">FarHaven（远栖）</span>
          <span className="hidden sm:inline text-xs text-[var(--surface-muted-foreground)] opacity-60" aria-hidden="true">
            /
          </span>
          <span className="hidden sm:inline text-xs text-[var(--surface-muted-foreground)]">
            开发工作站
          </span>
        </div>

        <div className="flex items-center gap-1">
          <ThemePicker compact />
          <button
            type="button"
            onClick={onRequestLogout}
            className="oc-quiet-icon inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs hover:!text-[var(--status-error)]"
          >
            <RiLogoutBoxRLine className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">退出登录</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="oc-scroll flex-1 min-h-0 overflow-y-auto">
        <div className="mx-auto max-w-6xl px-5 py-7">
          {/* Page Header */}
          <div className="flex items-end justify-between flex-wrap gap-4 mb-6">
            <div>
              <h1 className="m-0 text-xl font-semibold tracking-tight text-[var(--surface-foreground)]">
                开发实例
              </h1>
              <p className="m-0 mt-1 text-xs text-[var(--surface-muted-foreground)]" aria-live="polite">
                {platform || '连接中'} · {instances.length} 个实例 · {readyCount} 个就绪
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button type="button" disabled={refreshing} onClick={() => void refresh()} className="oc-button">
                <RiRefreshLine className={cn('w-3.5 h-3.5', refreshing && 'animate-spin')} />
                <span>刷新</span>
              </button>
              <button
                type="button"
                disabled={busy || pending || Boolean(serverError)}
                onClick={() => openDialog('new')}
                className="oc-button oc-button-primary"
              >
                <RiAddLine className="w-3.5 h-3.5" />
                <span>新建实例</span>
              </button>
            </div>
          </div>

          {serverError && (
            <div className="mb-5 flex items-center gap-2 p-3 rounded-[calc(0.5rem*var(--oc-corners,1))] border border-[color-mix(in_srgb,var(--status-warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--status-warning)_10%,transparent)] text-xs text-[var(--status-warning)]">
              <RiAlertLine className="w-4 h-4 shrink-0" />
              <span>{serverError}</span>
            </div>
          )}

          {!dialogOpen && error && (
            <div className="mb-5 flex items-center justify-between gap-2 p-3 rounded-[calc(0.5rem*var(--oc-corners,1))] border border-[color-mix(in_srgb,var(--status-error)_35%,transparent)] bg-[color-mix(in_srgb,var(--status-error)_10%,transparent)] text-xs text-[var(--status-error)]">
              <span>{error}</span>
              <button type="button" onClick={() => setError('')} className="underline cursor-pointer">
                忽略
              </button>
            </div>
          )}

          {/* Instances Grid */}
          {instances.length === 0 ? (
            <div className="oc-panel-edge oc-workspace-panel flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
              <RiComputerLine className="w-10 h-10 text-[var(--surface-muted-foreground)] opacity-45" />
              <p className="m-0 text-sm text-[var(--surface-muted-foreground)]">
                {refreshing
                  ? '正在获取实例…'
                  : serverError
                    ? '无法获取实例状态'
                    : '还没有实例。新建后，启动你的第一个开发桌面。'}
              </p>
            </div>
          ) : (
            <section className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
              {instances.map((item) => {
                const statusText =
                  item.job === 'starting'
                    ? '启动中'
                    : item.job === 'stopping'
                      ? '停止中'
                      : item.job === 'remounting'
                        ? '挂载中'
                        : STATUS_LABELS[item.status]
                const dotColor =
                  item.status === 'ready'
                    ? 'bg-[var(--status-success)]'
                    : item.status === 'partial'
                      ? 'bg-[var(--status-warning)]'
                      : 'bg-[var(--surface-muted-foreground)]'

                return (
                  <article
                    key={item.name}
                    className="oc-panel-edge oc-workspace-panel flex flex-col gap-4 p-5 transition-shadow hover:shadow-[var(--oc-elevation-floating)]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="inline-flex items-center justify-center w-8 h-8 rounded-[calc(0.5rem*var(--oc-corners,1))] bg-[color-mix(in_srgb,var(--primary-base)_12%,transparent)] text-[var(--primary-base)] shrink-0">
                          <RiComputerLine className="w-4 h-4" />
                        </span>
                        <h2 className="m-0 text-base font-semibold truncate text-[var(--surface-foreground)]" title={item.name}>
                          {item.name}
                        </h2>
                      </div>

                      <span className="inline-flex items-center gap-1.5 px-2 h-5 rounded-full bg-[var(--surface-muted)] border border-[var(--oc-edge-muted)] text-[11px] text-[var(--surface-muted-foreground)] shrink-0">
                        <span className={cn('w-1.5 h-1.5 rounded-full', dotColor)} />
                        <span>{statusText}</span>
                      </span>
                    </div>

                    <div className="flex items-center justify-between px-3 py-2 rounded-[calc(0.4375rem*var(--oc-corners,1))] bg-[var(--surface-muted)] border border-[var(--oc-edge-muted)] text-xs">
                      <span className="text-[var(--surface-muted-foreground)]">桌面地址</span>
                      <code className="font-mono text-[var(--surface-foreground)]">127.0.0.1:{item.port}</code>
                    </div>

                    <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-[calc(0.4375rem*var(--oc-corners,1))] bg-[var(--surface-muted)] border border-[var(--oc-edge-muted)] text-xs">
                      <span className="shrink-0 text-[var(--surface-muted-foreground)]">本机挂载</span>
                      {item.mount?.enabled && item.mount.hostPath ? (
                        <code
                          className="truncate font-mono text-[var(--surface-foreground)]"
                          title={`${item.mount.hostPath}（${item.mount.readOnly ? '只读' : '读写'}）`}
                        >
                          {item.mount.hostPath.replace(/\/+$/, '').split('/').pop() || item.mount.hostPath}
                          {item.mount.readOnly ? '（只读）' : ''}
                        </code>
                      ) : (
                        <span className="text-[var(--surface-muted-foreground)]">未开启</span>
                      )}
                    </div>

                    <div className="min-h-[34px] text-xs leading-relaxed">
                      {item.job === 'starting' ? (
                        <p className="m-0 text-[var(--surface-muted-foreground)]">
                          首次构建镜像可能需要数十分钟，可稍后回来查看。
                        </p>
                      ) : item.job === 'remounting' ? (
                        <p className="m-0 text-[var(--surface-muted-foreground)]">
                          正在热重建桌面容器以应用本机目录挂载…
                        </p>
                      ) : item.job && item.job !== 'stopping' ? (
                        <p className="m-0 text-[var(--status-error)]" role="alert">
                          {item.job}
                        </p>
                      ) : item.status === 'ready' ? (
                        <p className="m-0 text-[var(--surface-muted-foreground)]">
                          出口校验与断流保护已启用 · 非代理或中国出口自动断网
                        </p>
                      ) : item.status === 'partial' ? (
                        <p className="m-0 text-[var(--surface-muted-foreground)]">
                          请检查网关和桌面日志。旧版实例需停止再启动以加载断流保护。
                        </p>
                      ) : null}
                    </div>

                    <div className="mt-auto flex flex-col gap-2.5 pt-2 border-t border-[var(--oc-edge-muted)]">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() => openDialog('logs', item)}
                            className="inline-flex items-center gap-1 text-xs text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] cursor-pointer transition-colors"
                          >
                            <RiFileList3Line className="w-3.5 h-3.5" />
                            <span>查看日志</span>
                          </button>
                          <button
                            type="button"
                            disabled={pending || Boolean(serverError)}
                            onClick={() => setMountTarget(item.name)}
                            className="inline-flex items-center gap-1 text-xs text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] cursor-pointer transition-colors"
                          >
                            <RiFolderOpenLine className="w-3.5 h-3.5" />
                            <span>本机挂载</span>
                          </button>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {(item.status === 'ready' || item.status === 'partial') && (
                            <button
                              type="button"
                              disabled={busy || pending || Boolean(serverError)}
                              onClick={() => openDialog('stop', item)}
                              className="oc-button h-7 px-2.5 text-xs"
                            >
                              <RiStopLine className="w-3.5 h-3.5" />
                              <span>停止</span>
                            </button>
                          )}
                          {item.status !== 'ready' && (
                            <button
                              type="button"
                              disabled={busy || pending || Boolean(serverError)}
                              onClick={() => handleAction(item, 'start')}
                              className="oc-button oc-button-primary h-7 px-2.5 text-xs"
                            >
                              {item.job === 'starting' ? (
                                <RiLoader4Line className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <RiPlayLine className="w-3.5 h-3.5" />
                              )}
                              <span>{item.status === 'partial' ? '重试启动' : '启动'}</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {item.status === 'ready' && (
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            disabled={Boolean(serverError)}
                            onClick={() => openDialog('connect', item)}
                            className="oc-button h-8 text-xs"
                          >
                            <RiExternalLinkLine className="w-3.5 h-3.5" />
                            <span>连接桌面</span>
                          </button>
                          <button
                            type="button"
                            disabled={item.job === 'stopping' || Boolean(serverError)}
                            onClick={() => onOpenWorkbench(item.name)}
                            className="oc-button oc-button-primary h-8 text-xs"
                          >
                            <span>进入工作台</span>
                            <RiArrowRightLine className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  </article>
                )
              })}
            </section>
          )}
        </div>
      </main>

      {/* Shared Radix Dialog */}
      <Dialog.Root
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!open && !pending) {
            setDialogOpen(false)
            setError('')
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]" />
          <Dialog.Content
            onEscapeKeyDown={(e) => {
              if (pending) e.preventDefault()
            }}
            className={cn(
              'oc-glass-popover fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 p-5 border border-[var(--oc-edge)] outline-none focus:outline-none',
              dialogKind === 'logs'
                ? 'w-[min(860px,calc(100vw-32px))]'
                : 'w-[min(500px,calc(100vw-32px))]'
            )}
          >
            <Dialog.Title className="m-0 text-sm font-semibold text-[var(--surface-foreground)]">
              {DIALOG_TITLES[dialogKind]}
              {selected ? ` · ${selected.name}` : ''}
            </Dialog.Title>

            <div className="mt-4">
              {dialogKind === 'new' && (
                <form id="fh-new-instance" onSubmit={handleCreate} className="grid gap-3.5">
                  <label className="grid gap-1.5 text-xs font-medium text-[var(--surface-foreground)]">
                    实例名称
                    <input
                      value={draft.name}
                      onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
                      maxLength={20}
                      required
                      placeholder="例如 work，限小写字母、数字和连字符"
                      className="h-9 px-3 rounded-[calc(0.4375rem*var(--oc-corners,1))] border border-[var(--oc-edge-strong)] bg-[var(--surface-background)] text-sm font-normal outline-none focus:border-[var(--primary-base)]"
                    />
                  </label>
                  <label className="grid gap-1.5 text-xs font-medium text-[var(--surface-foreground)]">
                    代理主机
                    <input
                      value={draft.host}
                      onChange={(e) => setDraft((prev) => ({ ...prev, host: e.target.value }))}
                      required
                      placeholder="host.docker.internal 或代理 IPv4"
                      className="h-9 px-3 rounded-[calc(0.4375rem*var(--oc-corners,1))] border border-[var(--oc-edge-strong)] bg-[var(--surface-background)] text-sm font-normal outline-none focus:border-[var(--primary-base)]"
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-3">
                    <label className="grid gap-1.5 text-xs font-medium text-[var(--surface-foreground)]">
                      SOCKS5 端口
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        required
                        value={draft.socks}
                        onChange={(e) => setDraft((prev) => ({ ...prev, socks: e.target.value }))}
                        className="h-9 px-3 rounded-[calc(0.4375rem*var(--oc-corners,1))] border border-[var(--oc-edge-strong)] bg-[var(--surface-background)] text-sm font-normal font-mono outline-none focus:border-[var(--primary-base)]"
                      />
                    </label>
                    <label className="grid gap-1.5 text-xs font-medium text-[var(--surface-foreground)]">
                      构建 HTTP 端口
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        value={draft.http}
                        onChange={(e) => setDraft((prev) => ({ ...prev, http: e.target.value }))}
                        placeholder="留空直连"
                        className="h-9 px-3 rounded-[calc(0.4375rem*var(--oc-corners,1))] border border-[var(--oc-edge-strong)] bg-[var(--surface-background)] text-sm font-normal font-mono outline-none focus:border-[var(--primary-base)]"
                      />
                    </label>
                  </div>
                  <p className="m-0 text-xs leading-relaxed text-[var(--surface-muted-foreground)]">
                    桌面仅通过已验证的海外全局 SOCKS5 代理联网；检测到直连、分流、中国出口或代理中断时自动断网。构建代理仅用于镜像构建。
                  </p>
                </form>
              )}

              {dialogKind === 'logs' && (
                <div className="grid gap-2.5">
                  <p className="m-0 text-xs text-[var(--surface-muted-foreground)]">net 和 desktop 各最近 100 行</p>
                  {(pending || logs || !error) && (
                    <pre className="oc-scroll m-0 p-3.5 max-h-[55vh] overflow-auto rounded-[calc(0.5rem*var(--oc-corners,1))] border border-[var(--oc-edge)] bg-[var(--syntax-background)] text-xs font-mono text-[var(--surface-foreground)] leading-relaxed">
                      {pending ? '正在读取…' : logs}
                    </pre>
                  )}
                </div>
              )}

              {dialogKind === 'connect' && selected && (
                <div className="grid gap-3 text-xs leading-relaxed text-[var(--surface-foreground)]">
                  <p className="m-0">本机部署或已转发桌面端口时，直接打开桌面即可。</p>
                  <p className="m-0 text-[var(--surface-muted-foreground)]">
                    远程部署时，在本地终端执行以下命令。将 <code className="font-mono">user@server</code> 替换为你的 SSH 地址，保持连接。
                  </p>
                  <pre className="m-0 p-3 rounded-[calc(0.5rem*var(--oc-corners,1))] border border-[var(--oc-edge)] bg-[var(--syntax-background)] font-mono text-[11px] whitespace-pre-wrap break-all">
                    {`ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:${selected.port}:127.0.0.1:${selected.port} user@server`}
                  </pre>
                  <a
                    href={`http://127.0.0.1:${selected.port}/`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[var(--markdown-link)] underline underline-offset-2 font-medium"
                  >
                    打开桌面 · 127.0.0.1:{selected.port}
                    <RiExternalLinkLine className="w-3.5 h-3.5" />
                  </a>
                </div>
              )}

              {dialogKind === 'stop' && (
                <p className="m-0 text-xs leading-relaxed text-[var(--surface-muted-foreground)]">
                  停止后，桌面里的任务将中断。请先保存工作。实例配置和数据卷会保留。
                </p>
              )}

              {error && (
                <p role="alert" className="m-0 mt-3 text-xs text-[var(--status-error)]">
                  {error}
                </p>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button type="button" disabled={pending} onClick={() => setDialogOpen(false)} className="oc-button">
                关闭
              </button>
              {dialogKind === 'new' && (
                <button type="submit" form="fh-new-instance" disabled={pending} className="oc-button oc-button-primary">
                  {pending ? '创建中…' : '创建实例'}
                </button>
              )}
              {dialogKind === 'stop' && selected && (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => handleAction(selected, 'stop')}
                  className="oc-button oc-button-danger"
                >
                  {pending ? '停止中…' : '确认停止'}
                </button>
              )}
              {dialogKind === 'logs' && (
                <button type="button" disabled={pending} onClick={() => void loadLogs(selected)} className="oc-button oc-button-primary">
                  刷新日志
                </button>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <HostMountModal
        open={mountTarget !== null}
        onOpenChange={(open) => {
          if (!open) setMountTarget(null)
        }}
        instanceName={mountTarget ?? ''}
        onApplied={() => {
          void refresh()
        }}
      />
    </div>
  )
}
