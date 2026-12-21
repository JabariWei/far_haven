import * as Dialog from '@radix-ui/react-dialog'
import { RiArrowDownSLine, RiArrowUpSLine, RiCloseLine } from '@remixicon/react'
import {
  useWorkbenchUiStore,
  type WorkStatusSectionId
} from '@/store/workbenchUiStore'

const SECTION_LABELS: Record<WorkStatusSectionId, string> = {
  session: '会话',
  repository: '项目',
  usage: '用量',
  sources: '上下文来源',
  mcp: 'MCP',
  plugins: '插件',
  telemetry: '轮次统计',
  activities: '工具与活动',
  engines: 'CLI 引擎',
  files: '涉及文件'
}

export interface WorkStatusSectionsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function WorkStatusSectionsDialog({
  open,
  onOpenChange
}: WorkStatusSectionsDialogProps) {
  const sectionOrder = useWorkbenchUiStore((s) => s.workStatusSectionOrder)
  const hiddenSections = useWorkbenchUiStore((s) => s.workStatusHiddenSections)
  const setSectionVisible = useWorkbenchUiStore((s) => s.setWorkStatusSectionVisible)
  const setHiddenSections = useWorkbenchUiStore((s) => s.setWorkStatusHiddenSections)
  const moveSection = useWorkbenchUiStore((s) => s.moveWorkStatusSection)

  const hiddenSet = new Set(hiddenSections)
  const allVisible = sectionOrder.every((id) => !hiddenSet.has(id))
  const noneVisible = sectionOrder.every((id) => hiddenSet.has(id))

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30 backdrop-blur-[2px]" />
        <Dialog.Content
          aria-label="工作状态栏显示项"
          className="oc-glass-popover fixed left-1/2 top-1/2 z-50 flex w-[min(420px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden border border-[var(--oc-edge)] p-5 text-[var(--surface-foreground)] outline-none"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title className="m-0 text-[15px] font-semibold">
                工作状态栏显示项
              </Dialog.Title>
              <Dialog.Description className="m-0 mt-1 text-xs text-[var(--surface-muted-foreground)]">
                自定义右侧工作状态栏展示的模块与排列顺序
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="关闭"
                className="oc-quiet-icon inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md"
              >
                <RiCloseLine className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>

          <div className="mt-4 flex flex-col gap-1">
            {sectionOrder.map((id, index) => {
              const visible = !hiddenSet.has(id)
              const label = SECTION_LABELS[id]
              return (
                <div
                  key={id}
                  className="flex h-9 items-center justify-between gap-2 rounded-lg px-2 transition-colors hover:bg-[var(--interactive-hover)]"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        disabled={index === 0}
                        onClick={() => moveSection(id, 'up')}
                        aria-label={`上移${label}`}
                        title={`上移${label}`}
                        className="oc-quiet-icon inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded disabled:cursor-not-allowed disabled:opacity-30"
                      >
                        <RiArrowUpSLine className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        disabled={index === sectionOrder.length - 1}
                        onClick={() => moveSection(id, 'down')}
                        aria-label={`下移${label}`}
                        title={`下移${label}`}
                        className="oc-quiet-icon inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded disabled:cursor-not-allowed disabled:opacity-30"
                      >
                        <RiArrowDownSLine className="h-4 w-4" />
                      </button>
                    </div>
                    <span className="truncate text-[13px] text-[var(--surface-foreground)]">
                      {label}
                    </span>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={visible}
                    aria-label={`显示${label}`}
                    data-checked={visible ? 'true' : 'false'}
                    onClick={() => setSectionVisible(id, !visible)}
                    className="oc-switch"
                  >
                    <span className="oc-switch-thumb" />
                  </button>
                </div>
              )
            })}
          </div>

          {!allVisible && (
            <div className="mt-4 flex items-center justify-between border-t border-[var(--oc-edge-muted)] pt-3">
              {noneVisible ? (
                <span className="text-xs text-[var(--status-error)]">
                  至少保留一个显示项以查看状态信息
                </span>
              ) : (
                <span className="text-xs text-[var(--surface-muted-foreground)]">
                  已隐藏 {hiddenSections.length} 项
                </span>
              )}
              <button
                type="button"
                onClick={() => setHiddenSections([])}
                className="cursor-pointer rounded-md px-2 py-1 text-xs font-medium text-[var(--primary-base)] transition-colors hover:bg-[var(--interactive-hover)]"
              >
                全部显示
              </button>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export default WorkStatusSectionsDialog
