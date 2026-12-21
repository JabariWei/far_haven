import {
  RiArrowRightSLine,
  RiDeleteBinLine,
  RiEditLine,
  RiFileAddLine,
  RiFileCodeLine,
  RiFileLine,
  RiFolder3Line,
  RiFolderAddLine,
  RiFolderOpenLine
} from '@remixicon/react'
import { cn } from '@/lib/utils'

export interface TreeEntry {
  name: string
  kind: 'dir' | 'file' | 'link' | 'other'
  size: number
  path: string
}

export interface DirNodeState {
  loaded: boolean
  loading: boolean
  error: string
  truncated: boolean
  entries: TreeEntry[]
}

interface FileTreeItemProps {
  entry: TreeEntry
  depth: number
  dirMap: Record<string, DirNodeState>
  expanded: Set<string>
  activePath: string
  dirtyPaths: Set<string>
  filter: string
  onToggle: (path: string) => void
  onOpen: (path: string) => void
  onNewFile: (dir: string) => void
  onNewDir: (dir: string) => void
  onRename: (entry: TreeEntry) => void
  onDelete: (entry: TreeEntry) => void
}

const CODE_EXTS = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'rs', 'py', 'vue', 'html', 'css', 'json', 'sql', 'yaml', 'yml', 'md'])

function isCodeFile(name: string): boolean {
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return false
  return CODE_EXTS.has(name.slice(dot + 1).toLowerCase())
}

export function FileTreeItem({
  entry,
  depth,
  dirMap,
  expanded,
  activePath,
  dirtyPaths,
  filter,
  onToggle,
  onOpen,
  onNewFile,
  onNewDir,
  onRename,
  onDelete
}: FileTreeItemProps) {
  const isDir = entry.kind === 'dir'
  const isExpanded = isDir && expanded.has(entry.path)
  const isOpen = !isDir && activePath === entry.path
  const isDirty = entry.kind === 'file' && dirtyPaths.has(entry.path)
  const operable = entry.kind === 'dir' || entry.kind === 'file'
  const childState = isDir ? dirMap[entry.path] : undefined

  const q = filter.trim().toLowerCase()
  const filteredChildren = (childState?.entries ?? []).filter((child) => {
    if (!q) return true
    if (child.name.toLowerCase().includes(q)) return true
    if (child.kind === 'dir') {
      const sub = dirMap[child.path]
      return Boolean(sub?.entries.some((e) => e.name.toLowerCase().includes(q) || e.path.toLowerCase().includes(q)))
    }
    return false
  })

  const handleClick = () => {
    if (entry.kind === 'dir') onToggle(entry.path)
    else if (entry.kind === 'file') onOpen(entry.path)
  }

  return (
    <li className="list-none" role="treeitem" aria-expanded={isDir ? isExpanded : undefined}>
      <div
        className={cn(
          'group flex items-center gap-0.5 min-h-[27px] pr-1 rounded-[calc(0.375rem*var(--oc-corners,1))] transition-colors',
          isOpen
            ? 'bg-[var(--interactive-selection)] text-[var(--surface-foreground)]'
            : 'hover:bg-[var(--interactive-hover)] text-[var(--surface-foreground)]/90',
          !operable && 'opacity-50'
        )}
        style={{ paddingLeft: `${depth * 12 + 6}px` }}
      >
        <button
          type="button"
          disabled={!operable}
          title={entry.path}
          onClick={handleClick}
          className={cn(
            'flex items-center gap-1.5 min-w-0 flex-1 h-[27px] p-0 border-0 bg-transparent text-left text-xs cursor-pointer',
            isOpen && 'font-medium text-[var(--surface-foreground)]',
            !operable && 'cursor-not-allowed'
          )}
        >
          {isDir ? (
            <RiArrowRightSLine
              className={cn(
                'w-3.5 h-3.5 shrink-0 text-[var(--surface-muted-foreground)] transition-transform duration-150',
                isExpanded && 'rotate-90'
              )}
            />
          ) : (
            <span className="w-3.5 shrink-0" aria-hidden="true" />
          )}

          {isDir ? (
            isExpanded ? (
              <RiFolderOpenLine className="w-3.5 h-3.5 shrink-0 text-[var(--primary-base)]" />
            ) : (
              <RiFolder3Line className="w-3.5 h-3.5 shrink-0 text-[var(--primary-base)]/85" />
            )
          ) : isCodeFile(entry.name) ? (
            <RiFileCodeLine className="w-3.5 h-3.5 shrink-0 text-[var(--syntax-type)]" />
          ) : (
            <RiFileLine className="w-3.5 h-3.5 shrink-0 text-[var(--surface-muted-foreground)]" />
          )}

          <span className="min-w-0 flex-1 truncate">{entry.name}</span>

          {isDirty && (
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0 mr-1 bg-[var(--status-warning)]"
              title="有未保存修改"
              aria-label="未保存"
            />
          )}
        </button>

        {operable && (
          <div className="hidden group-hover:inline-flex group-focus-within:inline-flex items-center gap-0.5 shrink-0">
            {isDir && (
              <>
                <button
                  type="button"
                  title="新建文件"
                  aria-label="在此目录新建文件"
                  onClick={(e) => {
                    e.stopPropagation()
                    onNewFile(entry.path)
                  }}
                  className="inline-flex items-center justify-center w-5 h-5 rounded text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] hover:bg-[var(--surface-background)] cursor-pointer"
                >
                  <RiFileAddLine className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  title="新建目录"
                  aria-label="在此目录新建目录"
                  onClick={(e) => {
                    e.stopPropagation()
                    onNewDir(entry.path)
                  }}
                  className="inline-flex items-center justify-center w-5 h-5 rounded text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] hover:bg-[var(--surface-background)] cursor-pointer"
                >
                  <RiFolderAddLine className="w-3 h-3" />
                </button>
              </>
            )}
            <button
              type="button"
              title="重命名或移动"
              aria-label="重命名或移动"
              onClick={(e) => {
                e.stopPropagation()
                onRename(entry)
              }}
              className="inline-flex items-center justify-center w-5 h-5 rounded text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] hover:bg-[var(--surface-background)] cursor-pointer"
            >
              <RiEditLine className="w-3 h-3" />
            </button>
            <button
              type="button"
              title="删除"
              aria-label="删除"
              onClick={(e) => {
                e.stopPropagation()
                onDelete(entry)
              }}
              className="inline-flex items-center justify-center w-5 h-5 rounded text-[var(--surface-muted-foreground)] hover:text-[var(--status-error)] hover:bg-[var(--surface-background)] cursor-pointer"
            >
              <RiDeleteBinLine className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>

      {isExpanded && (
        <ul className="m-0 p-0" role="group">
          {childState?.loading && !childState.entries.length ? (
            <li
              className="py-1 text-xs text-[var(--surface-muted-foreground)] list-none"
              style={{ paddingLeft: `${(depth + 1) * 12 + 24}px` }}
            >
              加载中…
            </li>
          ) : childState?.error ? (
            <li
              className="py-1 text-xs text-[var(--status-error)] list-none"
              style={{ paddingLeft: `${(depth + 1) * 12 + 24}px` }}
            >
              {childState.error}
            </li>
          ) : childState?.loaded && filteredChildren.length === 0 ? (
            <li
              className="py-1 text-xs text-[var(--surface-muted-foreground)] list-none"
              style={{ paddingLeft: `${(depth + 1) * 12 + 24}px` }}
            >
              空目录
            </li>
          ) : (
            filteredChildren.map((child) => (
              <FileTreeItem
                key={child.path}
                entry={child}
                depth={depth + 1}
                dirMap={dirMap}
                expanded={expanded}
                activePath={activePath}
                dirtyPaths={dirtyPaths}
                filter={filter}
                onToggle={onToggle}
                onOpen={onOpen}
                onNewFile={onNewFile}
                onNewDir={onNewDir}
                onRename={onRename}
                onDelete={onDelete}
              />
            ))
          )}
        </ul>
      )}
    </li>
  )
}
