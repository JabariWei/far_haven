import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  RiArrowLeftLine,
  RiCloseLine,
  RiEyeLine,
  RiFileCodeLine,
  RiLoader4Line,
  RiRefreshLine,
  RiSave3Line,
  RiSearchLine,
  RiTextWrap,
  RiAlertLine
} from '@remixicon/react'
import { CodeMirrorSurface, type CodeMirrorCursor, type CodeMirrorSurfaceHandle } from './CodeMirrorSurface'
import { cmLanguageForPath } from '@/project/codemirror/languages'
import { eolLabel, formatBytes, utf8ByteLength, type EolMode } from '@/project/code-editor'
import { previewFileKind } from '@/project/preview'
import { cn } from '@/lib/utils'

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
  dirtyToken: symbol
}

export interface DiskModalState {
  open: boolean
  loading: boolean
  path: string
  text: string
  error: string
}

export interface EditorTabsController {
  tabs: EditorTab[]
  activePath: string
  activeTab: EditorTab | null
  dirtyPaths: string[]
  pendingClosePath: string | null
  diskModal: DiskModalState
  setActivePath: (path: string) => void
  openTab: (path: string) => Promise<void>
  updateDraft: (path: string, text: string) => void
  saveTab: (path: string) => Promise<boolean>
  reloadTab: (path: string) => Promise<void>
  viewDisk: (path: string) => Promise<void>
  closeDiskModal: () => void
  requestCloseTab: (path: string, force?: boolean) => void
  confirmClosePending: () => void
  cancelClosePending: () => void
  onFileRenamed: (oldPath: string, newPath: string) => void
  onFileDeleted: (targetPath: string, kind: 'file' | 'dir') => void
}

interface CodeEditorProps {
  editor: EditorTabsController
  active: boolean
  showBack?: boolean
  onPreview: (path: string) => void
  onBack?: () => void
}

export function CodeEditor({ editor, active, showBack = false, onPreview, onBack }: CodeEditorProps) {
  const cmRef = useRef<CodeMirrorSurfaceHandle | null>(null)
  const [wordWrap, setWordWrap] = useState(false)
  const [cursor, setCursor] = useState<CodeMirrorCursor>({ line: 1, column: 1, selected: 0 })
  const [reloadDialogOpen, setReloadDialogOpen] = useState(false)

  const currentTab = editor.activeTab
  const currentLang = useMemo(
    () => (currentTab ? cmLanguageForPath(currentTab.path).label : ''),
    [currentTab?.path]
  )
  const canPreview = useMemo(
    () => Boolean(currentTab && previewFileKind(currentTab.path)),
    [currentTab?.path]
  )
  const byteLabel = useMemo(
    () => (currentTab ? formatBytes(utf8ByteLength(currentTab.draft)) : '0 B'),
    [currentTab?.draft]
  )

  useEffect(() => {
    setCursor({ line: 1, column: 1, selected: 0 })
  }, [editor.activePath])

  const handleSave = useCallback(() => {
    if (currentTab) void editor.saveTab(currentTab.path)
  }, [currentTab, editor])

  const handleRequestReload = () => {
    if (!currentTab || currentTab.reloading) return
    if (currentTab.dirty) {
      setReloadDialogOpen(true)
      return
    }
    void editor.reloadTab(currentTab.path)
  }

  const handleConfirmReload = () => {
    setReloadDialogOpen(false)
    if (currentTab) void editor.reloadTab(currentTab.path)
  }

  return (
    <section className="flex flex-col w-full h-full min-w-0 min-h-0 overflow-hidden bg-[var(--syntax-background)]" aria-label="代码编辑器">
      {/* Tab Strip */}
      {editor.tabs.length > 0 && (
        <header
          className="flex items-stretch shrink-0 h-8 gap-0.5 px-1 overflow-x-auto border-b border-[var(--oc-edge)] bg-[var(--surface-muted)]"
          role="tablist"
          aria-label="打开的文件标签"
        >
          {showBack && onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label="返回文件树"
              title="返回文件树"
              className="inline-flex items-center justify-center w-7 shrink-0 text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] cursor-pointer"
            >
              <RiArrowLeftLine className="w-4 h-4" />
            </button>
          )}
          {editor.tabs.map((tab) => {
            const isActive = tab.path === editor.activePath
            return (
              <div
                key={tab.path}
                role="tab"
                aria-selected={isActive}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault()
                    editor.requestCloseTab(tab.path)
                  }
                }}
                className={cn(
                  'group inline-flex items-center shrink-0 max-w-[180px] border-b-2 transition-colors',
                  isActive
                    ? 'border-[var(--primary-base)] bg-[var(--syntax-background)] text-[var(--surface-foreground)]'
                    : 'border-transparent text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] hover:bg-[var(--interactive-hover)]'
                )}
              >
                <button
                  type="button"
                  title={tab.path}
                  onClick={() => editor.setActivePath(tab.path)}
                  className={cn(
                    'inline-flex items-center gap-1.5 min-w-0 h-full pl-2.5 pr-1 text-xs cursor-pointer bg-transparent border-0',
                    isActive && 'font-medium'
                  )}
                >
                  {tab.dirty && (
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0 bg-[var(--status-warning)]"
                      aria-label="未保存"
                    />
                  )}
                  <span className="truncate">{tab.name}</span>
                </button>
                <button
                  type="button"
                  aria-label={`关闭 ${tab.name}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    editor.requestCloseTab(tab.path)
                  }}
                  className="inline-flex items-center justify-center w-5 h-5 mr-1 rounded text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] hover:bg-[var(--interactive-hover)] cursor-pointer opacity-70 group-hover:opacity-100"
                >
                  <RiCloseLine className="w-3.5 h-3.5" />
                </button>
              </div>
            )
          })}
        </header>
      )}

      {/* Toolbar */}
      {currentTab && (
        <div className="flex items-center gap-2 shrink-0 min-h-[34px] px-2.5 py-1 border-b border-[var(--oc-edge-muted)] bg-[var(--surface-background)]">
          <span
            className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--surface-muted-foreground)]"
            title={currentTab.path}
          >
            {currentTab.path}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setWordWrap((v) => !v)}
              title="切换自动换行"
              className={cn(
                'inline-flex items-center gap-1 h-6 px-2 rounded text-[11px] border cursor-pointer transition-colors',
                wordWrap
                  ? 'border-[var(--primary-base)] text-[var(--primary-base)] bg-[color-mix(in_srgb,var(--primary-base)_10%,transparent)]'
                  : 'border-[var(--oc-edge)] text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] hover:bg-[var(--interactive-hover)]'
              )}
            >
              <RiTextWrap className="w-3 h-3" />
              <span className="hidden sm:inline">换行</span>
            </button>
            <button
              type="button"
              onClick={() => cmRef.current?.openSearch()}
              title="查找与替换 (Ctrl/Cmd+F)"
              className="inline-flex items-center gap-1 h-6 px-2 rounded text-[11px] border border-[var(--oc-edge)] text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] hover:bg-[var(--interactive-hover)] cursor-pointer transition-colors"
            >
              <RiSearchLine className="w-3 h-3" />
              <span className="hidden sm:inline">查找</span>
            </button>
            {canPreview && (
              <button
                type="button"
                onClick={() => onPreview(currentTab.path)}
                title="预览已保存版本"
                className="inline-flex items-center gap-1 h-6 px-2 rounded text-[11px] border border-[var(--oc-edge)] text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] hover:bg-[var(--interactive-hover)] cursor-pointer transition-colors"
              >
                <RiEyeLine className="w-3 h-3" />
                <span className="hidden sm:inline">预览</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleRequestReload}
              disabled={currentTab.reloading || currentTab.saving}
              className="inline-flex items-center gap-1 h-6 px-2 rounded text-[11px] border border-[var(--oc-edge)] text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] hover:bg-[var(--interactive-hover)] disabled:opacity-45 cursor-pointer transition-colors"
            >
              <RiRefreshLine className={cn('w-3 h-3', currentTab.reloading && 'animate-spin')} />
              <span className="hidden sm:inline">{currentTab.reloading ? '加载中' : '重载'}</span>
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={currentTab.phase !== 'ready' || currentTab.saving || (!currentTab.dirty && !currentTab.conflict)}
              className="inline-flex items-center gap-1 h-6 px-2.5 rounded text-[11px] font-medium bg-[var(--primary-base)] text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] disabled:opacity-40 cursor-pointer transition-colors"
            >
              <RiSave3Line className="w-3 h-3" />
              <span>{currentTab.saving ? '保存中' : '保存'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Alerts */}
      {currentTab?.conflict ? (
        <div className="flex flex-col gap-2 shrink-0 px-3 py-2 border-b border-[var(--oc-edge)] bg-[color-mix(in_srgb,var(--status-warning)_10%,transparent)]">
          <div className="flex items-center gap-2 text-xs text-[var(--status-warning)]">
            <RiAlertLine className="w-4 h-4 shrink-0" />
            <span>磁盘上的文件已被外部修改，为避免覆盖请先对比或重载。</span>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => void editor.viewDisk(currentTab.path)} className="oc-button h-6 text-[11px]">
              查看磁盘版本
            </button>
            <button type="button" onClick={() => void editor.reloadTab(currentTab.path)} className="oc-button h-6 text-[11px]">
              重载磁盘版本
            </button>
          </div>
        </div>
      ) : currentTab?.actionError ? (
        <div className="flex items-center gap-2 shrink-0 px-3 py-2 border-b border-[var(--oc-edge)] bg-[color-mix(in_srgb,var(--status-error)_10%,transparent)] text-xs text-[var(--status-error)]">
          <RiAlertLine className="w-4 h-4 shrink-0" />
          <span className="min-w-0 break-words">{currentTab.actionError}</span>
        </div>
      ) : null}

      {/* Body */}
      <div className="relative flex-1 min-h-0 min-w-0 overflow-hidden">
        {!currentTab ? (
          <div className="flex flex-col items-center justify-center gap-2.5 h-full p-6 text-center text-[var(--surface-muted-foreground)]">
            <RiFileCodeLine className="w-8 h-8 opacity-40" />
            <p className="m-0 text-xs">从左侧文件树选择文件开始编辑</p>
            <p className="m-0 text-[11px] opacity-70">支持 Ctrl/Cmd+S 保存 · Ctrl/Cmd+F 查找替换</p>
          </div>
        ) : currentTab.phase === 'loading' ? (
          <div className="flex flex-col items-center justify-center gap-2 h-full text-xs text-[var(--surface-muted-foreground)]" role="status">
            <RiLoader4Line className="w-5 h-5 animate-spin text-[var(--primary-base)]" />
            <span>正在读取 {currentTab.name}…</span>
          </div>
        ) : currentTab.phase === 'error' ? (
          <div className="flex flex-col items-center justify-center gap-2 h-full p-6 text-center" role="alert">
            <p className="m-0 text-sm font-medium text-[var(--status-error)]">无法打开文件</p>
            <p className="m-0 text-xs text-[var(--surface-muted-foreground)] max-w-sm break-words">
              {currentTab.loadError}
            </p>
            <button type="button" onClick={() => void editor.reloadTab(currentTab.path)} className="oc-button mt-1">
              重试
            </button>
          </div>
        ) : (
          <CodeMirrorSurface
            ref={cmRef}
            value={currentTab.draft}
            path={currentTab.path}
            wordWrap={wordWrap}
            active={active}
            onChange={(text) => editor.updateDraft(currentTab.path, text)}
            onCursor={setCursor}
            onSave={handleSave}
          />
        )}
      </div>

      {/* Status Bar */}
      {currentTab && currentTab.phase === 'ready' && (
        <footer className="flex items-center gap-3 shrink-0 h-6 px-3 border-t border-[var(--oc-edge-muted)] bg-[var(--surface-muted)] text-[11px] font-mono text-[var(--surface-muted-foreground)] whitespace-nowrap overflow-x-auto">
          <span>
            行 {cursor.line}, 列 {cursor.column}
            {cursor.selected > 0 ? `（已选 ${cursor.selected}）` : ''}
          </span>
          <span className="flex-1" />
          <span>{currentLang}</span>
          <span>{eolLabel(currentTab.eol)}</span>
          <span>{byteLabel}</span>
          <span className={cn(currentTab.dirty && 'text-[var(--status-warning)] font-medium')}>
            {currentTab.saving ? '保存中…' : currentTab.dirty ? '未保存' : '已保存'}
          </span>
        </footer>
      )}

      {/* Close Dirty Tab Dialog */}
      <Dialog.Root
        open={editor.pendingClosePath !== null}
        onOpenChange={(open) => {
          if (!open) editor.cancelClosePending()
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]" />
          <Dialog.Content className="oc-glass-popover fixed left-1/2 top-1/2 z-50 w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 p-5 border border-[var(--oc-edge)]">
            <Dialog.Title className="text-sm font-semibold text-[var(--surface-foreground)] m-0">
              关闭未保存文件
            </Dialog.Title>
            <Dialog.Description className="mt-2 text-xs text-[var(--surface-muted-foreground)] leading-relaxed">
              当前标签有未保存修改，确定丢弃修改并关闭吗？
            </Dialog.Description>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={editor.cancelClosePending} className="oc-button">
                取消
              </button>
              <button type="button" onClick={editor.confirmClosePending} className="oc-button oc-button-danger">
                丢弃并关闭
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Reload Confirm Dialog */}
      <Dialog.Root open={reloadDialogOpen} onOpenChange={setReloadDialogOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]" />
          <Dialog.Content className="oc-glass-popover fixed left-1/2 top-1/2 z-50 w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 p-5 border border-[var(--oc-edge)]">
            <Dialog.Title className="text-sm font-semibold text-[var(--surface-foreground)] m-0">
              重新加载文件
            </Dialog.Title>
            <Dialog.Description className="mt-2 text-xs text-[var(--surface-muted-foreground)] leading-relaxed">
              重新加载将丢弃当前未保存的修改，确定继续吗？
            </Dialog.Description>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setReloadDialogOpen(false)} className="oc-button">
                取消
              </button>
              <button type="button" onClick={handleConfirmReload} className="oc-button oc-button-primary">
                确定重载
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Disk Version Modal */}
      <Dialog.Root
        open={editor.diskModal.open}
        onOpenChange={(open) => {
          if (!open) editor.closeDiskModal()
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]" />
          <Dialog.Content className="oc-glass-popover fixed left-1/2 top-1/2 z-50 w-[min(720px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 p-5 border border-[var(--oc-edge)]">
            <Dialog.Title className="text-sm font-semibold text-[var(--surface-foreground)] m-0 truncate">
              磁盘版本 · {editor.diskModal.path}
            </Dialog.Title>
            <div className="mt-3">
              {editor.diskModal.loading ? (
                <p className="text-xs text-[var(--surface-muted-foreground)]">正在读取磁盘内容…</p>
              ) : editor.diskModal.error ? (
                <p className="text-xs text-[var(--status-error)]">{editor.diskModal.error}</p>
              ) : (
                <pre className="oc-scroll max-h-[60vh] overflow-auto m-0 p-3 rounded-[calc(0.5rem*var(--oc-corners,1))] border border-[var(--oc-edge)] bg-[var(--syntax-background)] text-[var(--surface-foreground)] font-mono text-xs leading-relaxed">
                  {editor.diskModal.text}
                </pre>
              )}
            </div>
            <div className="mt-4 flex justify-end">
              <button type="button" onClick={editor.closeDiskModal} className="oc-button">
                关闭
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  )
}
