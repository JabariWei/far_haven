import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import MarkdownIt from 'markdown-it'
import {
  RiAlertLine,
  RiArrowLeftLine,
  RiCodeSSlashLine,
  RiDownload2Line,
  RiEyeLine,
  RiFileTextLine,
  RiGlobalLine,
  RiLoader4Line,
  RiRefreshLine,
  RiShieldCheckLine,
  RiZoomInLine,
  RiZoomOutLine
} from '@remixicon/react'
import { project } from '@/project/api'
import { errorMessage, normalizeWorkspacePath } from '@/project/paths'
import {
  buildPreviewDocument,
  canReturnToSource,
  isAllowedPreviewImage,
  MAX_PREVIEW_TEXT,
  normalizePreviewHttpPath,
  parsePreviewPort,
  PREVIEW_HTTP_PORTS,
  previewFileKind,
  type PreviewHttpPort,
  type PreviewKind
} from '@/project/preview'
import { useThemeStore } from '@/lib/theme/themeStore'
import { cn } from '@/lib/utils'

interface PreviewResponse {
  ok: true
  kind: PreviewKind
  content: string
}

type PreviewTarget =
  | { source: 'file'; path: string; label: string; kind: PreviewKind }
  | { source: 'http'; port: PreviewHttpPort; path: string; label: string }

export interface PreviewPaneProps {
  name: string
  active: boolean
  openFile?: { path: string; seq: number } | null
  onOpen: (path: string) => void
}

const DEFAULT_HTTP_PORT: PreviewHttpPort = 5173
const IMAGE_ZOOM_MIN = 25
const IMAGE_ZOOM_MAX = 400
const IMAGE_ZOOM_STEP = 25
const KIND_LABELS: Record<PreviewKind, string> = {
  html: 'HTML',
  markdown: 'Markdown',
  text: '文本',
  image: '图片'
}

const mdRenderer = new MarkdownIt({ html: false, linkify: false, breaks: true })

export function PreviewPane({ name, active, openFile = null, onOpen }: PreviewPaneProps) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const nameRef = useRef(name)
  nameRef.current = name
  const reqSeqRef = useRef(0)
  const appliedOpenSeqRef = useRef(0)

  const mode = useThemeStore((s) => s.mode)
  const [wide, setWide] = useState(true)
  const [sourceTab, setSourceTab] = useState<'file' | 'http'>('file')
  const [fileInput, setFileInput] = useState('')
  const [httpPort, setHttpPort] = useState<PreviewHttpPort>(DEFAULT_HTTP_PORT)
  const [httpPath, setHttpPath] = useState('/')
  const [formError, setFormError] = useState('')

  const [current, setCurrent] = useState<PreviewTarget | null>(null)
  const [result, setResult] = useState<{ kind: PreviewKind; content: string } | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [mobileView, setMobileView] = useState<'setup' | 'preview'>('setup')
  const [imageZoom, setImageZoom] = useState<'fit' | number>('fit')
  const [imageNaturalSize, setImageNaturalSize] = useState<{ w: number; h: number } | null>(null)

  const canBackToSource = useMemo(() => {
    if (!current || current.source !== 'file') return false
    return canReturnToSource('file', result?.kind ?? current.kind)
  }, [current, result?.kind])

  const frameSrcdoc = useMemo(() => {
    if (!result) return ''
    if (result.kind === 'html') {
      return buildPreviewDocument(result.content, mode)
    }
    if (result.kind === 'markdown') {
      return buildPreviewDocument(mdRenderer.render(result.content), mode)
    }
    return ''
  }, [result, mode])

  const imageSrc = useMemo(() => {
    if (!result || result.kind !== 'image') return ''
    return isAllowedPreviewImage(result.content) ? result.content : ''
  }, [result])

  const zoomInImage = useCallback(() => {
    setImageZoom((prev) => Math.min(IMAGE_ZOOM_MAX, (prev === 'fit' ? 100 : prev) + IMAGE_ZOOM_STEP))
  }, [])

  const zoomOutImage = useCallback(() => {
    setImageZoom((prev) => Math.max(IMAGE_ZOOM_MIN, (prev === 'fit' ? 100 : prev) - IMAGE_ZOOM_STEP))
  }, [])

  const downloadImage = useCallback(() => {
    if (!imageSrc) return
    const rawLabel = current?.label ?? 'image'
    const clean = rawLabel.split(/[?#]/)[0]
    const base = clean.slice(clean.lastIndexOf('/') + 1).trim()
    const a = document.createElement('a')
    a.href = imageSrc
    a.download = base || 'image'
    a.rel = 'noopener'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
  }, [imageSrc, current?.label])

  const runRequest = useCallback(async (target: PreviewTarget) => {
    const token = ++reqSeqRef.current
    const targetName = nameRef.current
    setCurrent(target)
    setLoading(true)
    setError('')
    setResult(null)
    setImageZoom('fit')
    setImageNaturalSize(null)
    setMobileView('preview')
    try {
      const res =
        target.source === 'file'
          ? await project<PreviewResponse>(targetName, { op: 'preview_file', path: target.path })
          : await project<PreviewResponse>(targetName, {
              op: 'preview_http',
              port: target.port,
              path: target.path
            })
      if (token !== reqSeqRef.current || targetName !== nameRef.current) return
      if (!res || res.ok !== true) throw new Error('返回数据格式无效')
      if (res.kind !== 'html' && res.kind !== 'markdown' && res.kind !== 'text' && res.kind !== 'image') {
        throw new Error('预览响应格式无效')
      }
      if (typeof res.content !== 'string') throw new Error('预览响应格式无效')
      if (res.kind !== 'image' && res.content.length > MAX_PREVIEW_TEXT) {
        throw new Error('内容过大，无法在预览中显示')
      }
      setResult({ kind: res.kind, content: res.content })
    } catch (err) {
      if (token !== reqSeqRef.current || targetName !== nameRef.current) return
      setResult(null)
      setError(errorMessage(err, '加载预览失败'))
    } finally {
      if (token === reqSeqRef.current && targetName === nameRef.current) setLoading(false)
    }
  }, [])

  const loadFile = useCallback(
    (raw: string) => {
      setFormError('')
      setSourceTab('file')
      const path = normalizeWorkspacePath(raw)
      if (!path.ok) {
        setFileInput(raw)
        setCurrent(null)
        setResult(null)
        setError(path.error)
        setMobileView('preview')
        return
      }
      setFileInput(path.rel)
      const kind = previewFileKind(path.rel)
      if (!kind) {
        setCurrent(null)
        setResult(null)
        setError(`不支持预览该文件类型（仅支持 html、md、txt、json、png、jpeg、webp、gif、avif）：${path.rel}`)
        setMobileView('preview')
        return
      }
      void runRequest({ source: 'file', path: path.rel, label: path.rel, kind })
    },
    [runRequest]
  )

  const submitFile = (e: React.FormEvent) => {
    e.preventDefault()
    loadFile(fileInput)
  }

  const submitHttp = (e: React.FormEvent) => {
    e.preventDefault()
    setFormError('')
    const port = parsePreviewPort(httpPort)
    if (port === null) {
      setFormError(`仅允许 127.0.0.1 上的白名单端口：${PREVIEW_HTTP_PORTS.join('、')}`)
      return
    }
    const path = normalizePreviewHttpPath(httpPath)
    if (!path.ok) {
      setFormError(path.error)
      return
    }
    setHttpPort(port)
    setHttpPath(path.path)
    void runRequest({
      source: 'http',
      port,
      path: path.path,
      label: `http://127.0.0.1:${port}${path.path}`
    })
  }

  useEffect(() => {
    const el = rootRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? el.clientWidth
      if (w > 0) setWide(w >= 620)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    reqSeqRef.current += 1
    appliedOpenSeqRef.current = 0
    setCurrent(null)
    setResult(null)
    setLoading(false)
    setError('')
    setFormError('')
    setFileInput('')
    setHttpPath('/')
    setImageZoom('fit')
    setImageNaturalSize(null)
    setMobileView('setup')
  }, [name])

  useEffect(() => {
    if (!openFile || openFile.seq === appliedOpenSeqRef.current || !active) return
    appliedOpenSeqRef.current = openFile.seq
    loadFile(openFile.path)
  }, [openFile, active, loadFile])

  return (
    <div ref={rootRef} className="flex w-full h-full min-w-0 min-h-0 bg-[var(--surface-background)] text-[var(--surface-foreground)]">
      {/* Setup Side */}
      <aside
        className={cn(
          'oc-scroll flex flex-col min-w-0 min-h-0 overflow-y-auto p-3 gap-3 bg-[var(--surface-muted)]/60',
          wide ? 'w-[260px] shrink-0 border-r border-[var(--oc-edge)]' : mobileView === 'setup' ? 'w-full' : 'hidden'
        )}
        aria-label="预览来源"
      >
        <div className="grid grid-cols-2 gap-1 p-0.5 rounded-[calc(0.5rem*var(--oc-corners,1))] bg-[var(--surface-elevated)] border border-[var(--oc-edge-muted)]">
          <button
            type="button"
            onClick={() => {
              setSourceTab('file')
              setFormError('')
            }}
            className={cn(
              'inline-flex items-center justify-center gap-1 h-7 rounded-[calc(0.375rem*var(--oc-corners,1))] text-xs cursor-pointer transition-colors',
              sourceTab === 'file'
                ? 'bg-[var(--surface-background)] text-[var(--surface-foreground)] font-medium shadow-[var(--oc-elevation-button)]'
                : 'text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)]'
            )}
          >
            <RiFileTextLine className="w-3.5 h-3.5" />
            文件
          </button>
          <button
            type="button"
            onClick={() => {
              setSourceTab('http')
              setFormError('')
            }}
            className={cn(
              'inline-flex items-center justify-center gap-1 h-7 rounded-[calc(0.375rem*var(--oc-corners,1))] text-xs cursor-pointer transition-colors',
              sourceTab === 'http'
                ? 'bg-[var(--surface-background)] text-[var(--surface-foreground)] font-medium shadow-[var(--oc-elevation-button)]'
                : 'text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)]'
            )}
          >
            <RiGlobalLine className="w-3.5 h-3.5" />
            本地服务
          </button>
        </div>

        {sourceTab === 'file' ? (
          <form onSubmit={submitFile} className="flex flex-col gap-2">
            <label htmlFor="preview-file-path" className="text-[11px] font-medium text-[var(--surface-muted-foreground)]">
              文件路径（相对 /workspace/code）
            </label>
            <input
              id="preview-file-path"
              value={fileInput}
              onChange={(e) => setFileInput(e.target.value)}
              placeholder="例如 index.html、README.md"
              className="h-8 px-2.5 rounded-[calc(0.4375rem*var(--oc-corners,1))] border border-[var(--oc-edge)] bg-[var(--surface-background)] text-xs font-mono text-[var(--surface-foreground)] outline-none focus:border-[var(--primary-base)]"
            />
            <p className="m-0 text-[11px] leading-relaxed text-[var(--surface-muted-foreground)]">
              支持 html、md、txt、json、png、jpeg、webp、gif、avif；仅生成静态快照，脚本不运行。
            </p>
            <button type="submit" disabled={!fileInput.trim()} className="oc-button oc-button-primary h-7 text-xs mt-1 self-end">
              预览文件
            </button>
          </form>
        ) : (
          <form onSubmit={submitHttp} className="flex flex-col gap-2">
            <label htmlFor="preview-http-port" className="text-[11px] font-medium text-[var(--surface-muted-foreground)]">
              白名单端口（实例 127.0.0.1）
            </label>
            <select
              id="preview-http-port"
              value={httpPort}
              onChange={(e) => setHttpPort(Number(e.target.value) as PreviewHttpPort)}
              className="h-8 px-2.5 rounded-[calc(0.4375rem*var(--oc-corners,1))] border border-[var(--oc-edge)] bg-[var(--surface-background)] text-xs font-mono text-[var(--surface-foreground)] outline-none focus:border-[var(--primary-base)]"
            >
              {PREVIEW_HTTP_PORTS.map((port) => (
                <option key={port} value={port}>
                  {port}
                </option>
              ))}
            </select>
            <label htmlFor="preview-http-path" className="text-[11px] font-medium text-[var(--surface-muted-foreground)] mt-1">
              服务路径
            </label>
            <input
              id="preview-http-path"
              value={httpPath}
              onChange={(e) => setHttpPath(e.target.value)}
              placeholder="/"
              className="h-8 px-2.5 rounded-[calc(0.4375rem*var(--oc-corners,1))] border border-[var(--oc-edge)] bg-[var(--surface-background)] text-xs font-mono text-[var(--surface-foreground)] outline-none focus:border-[var(--primary-base)]"
            />
            <p className="m-0 text-[11px] leading-relaxed text-[var(--surface-muted-foreground)]">
              仅允许白名单端口，由实例代理访问 127.0.0.1。
            </p>
            <button type="submit" className="oc-button oc-button-primary h-7 text-xs mt-1 self-end">
              加载本地服务
            </button>
          </form>
        )}

        {formError && <p className="m-0 text-xs text-[var(--status-error)]">{formError}</p>}

        <div className="oc-tile p-2.5 flex flex-col gap-1.5 mt-1">
          <span className="text-[11px] font-medium text-[var(--surface-muted-foreground)]">当前预览</span>
          <p className="m-0 font-mono text-[11px] text-[var(--surface-foreground)] break-all">
            {current ? current.label : '尚未选择预览内容'}
          </p>
          {current && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {!wide && (
                <button type="button" onClick={() => setMobileView('preview')} className="oc-button h-6 text-[11px]">
                  查看
                </button>
              )}
              <button
                type="button"
                disabled={loading}
                onClick={() => void runRequest(current)}
                className="oc-button h-6 text-[11px]"
              >
                刷新
              </button>
              {canBackToSource && current.source === 'file' && (
                <button type="button" onClick={() => onOpen(current.path)} className="oc-button h-6 text-[11px]">
                  回到源码
                </button>
              )}
            </div>
          )}
        </div>
      </aside>

      {/* Preview Side */}
      <section
        className={cn(
          'flex flex-col flex-1 min-w-0 min-h-0 bg-[var(--surface-background)]',
          !wide && mobileView === 'setup' && 'hidden'
        )}
        aria-label="预览内容"
      >
        <header className="flex items-center gap-2 shrink-0 h-10 px-3 border-b border-[var(--oc-edge-muted)]">
          {!wide && (
            <button
              type="button"
              onClick={() => setMobileView('setup')}
              className="inline-flex items-center gap-1 h-6 px-1.5 rounded text-xs text-[var(--surface-muted-foreground)] hover:text-[var(--surface-foreground)] cursor-pointer"
            >
              <RiArrowLeftLine className="w-3.5 h-3.5" />
              返回
            </button>
          )}
          <span className="flex-1 min-w-0 truncate text-xs font-medium text-[var(--surface-foreground)]" title={current?.label}>
            {current?.label ?? '预览'}
          </span>
          {result && (
            <span className="px-1.5 h-5 inline-flex items-center rounded-full bg-[var(--surface-elevated)] text-[10px] font-medium text-[var(--surface-muted-foreground)] shrink-0">
              {KIND_LABELS[result.kind]}
            </span>
          )}
          {current && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void runRequest(current)}
              className="oc-button h-6 px-2 text-[11px] shrink-0"
            >
              <RiRefreshLine className={cn('w-3 h-3', loading && 'animate-spin')} />
              {wide && <span>刷新</span>}
            </button>
          )}
          {canBackToSource && current?.source === 'file' && (
            <button type="button" onClick={() => onOpen(current.path)} className="oc-button h-6 px-2 text-[11px] shrink-0">
              <RiCodeSSlashLine className="w-3 h-3" />
              {wide && <span>源码</span>}
            </button>
          )}
        </header>

        <div className="relative flex-1 min-h-0 overflow-hidden">
          {loading ? (
            <div className="flex flex-col items-center justify-center gap-2 h-full text-xs text-[var(--surface-muted-foreground)]">
              <RiLoader4Line className="w-5 h-5 animate-spin text-[var(--primary-base)]" />
              <span>正在加载预览…</span>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center gap-2 h-full p-6 text-center">
              <RiAlertLine className="w-6 h-6 text-[var(--status-error)]" />
              <p className="m-0 text-xs text-[var(--status-error)] max-w-md break-words">{error}</p>
              {current && (
                <button type="button" onClick={() => void runRequest(current)} className="oc-button h-7 text-xs">
                  重试
                </button>
              )}
            </div>
          ) : !result ? (
            <div className="flex flex-col items-center justify-center gap-2 h-full p-6 text-center text-[var(--surface-muted-foreground)]">
              <RiEyeLine className="w-8 h-8 opacity-35" />
              <p className="m-0 text-xs">选择文件或本地服务后开始预览</p>
            </div>
          ) : result.kind === 'html' || result.kind === 'markdown' ? (
            <iframe
              className="w-full h-full border-0 bg-[var(--surface-background)]"
              srcDoc={frameSrcdoc}
              sandbox=""
              referrerPolicy="no-referrer"
              title={`预览：${current?.label ?? ''}`}
            />
          ) : result.kind === 'text' ? (
            <pre className="oc-scroll w-full h-full m-0 p-4 overflow-auto font-mono text-xs leading-relaxed text-[var(--surface-foreground)] whitespace-pre-wrap break-words">
              {result.content}
            </pre>
          ) : result.kind === 'image' ? (
            imageSrc ? (
              <div className="flex flex-col w-full h-full min-h-0 bg-[var(--surface-muted)]">
                <div
                  className="flex flex-wrap items-center gap-1.5 shrink-0 px-3 py-1.5 border-b border-[var(--oc-edge-muted)] bg-[var(--surface-background)]"
                  role="toolbar"
                  aria-label="图片缩放工具栏"
                >
                  <button
                    type="button"
                    aria-pressed={imageZoom === 'fit'}
                    onClick={() => setImageZoom('fit')}
                    className={cn('oc-button h-6 px-2 text-[11px]', imageZoom === 'fit' && 'bg-[var(--interactive-selection)] font-medium')}
                  >
                    适应窗口
                  </button>
                  <button
                    type="button"
                    aria-pressed={imageZoom === 100}
                    onClick={() => setImageZoom(100)}
                    className={cn('oc-button h-6 px-2 text-[11px]', imageZoom === 100 && 'bg-[var(--interactive-selection)] font-medium')}
                  >
                    100%
                  </button>
                  <button
                    type="button"
                    disabled={imageZoom !== 'fit' && imageZoom <= IMAGE_ZOOM_MIN}
                    onClick={zoomOutImage}
                    aria-label="缩小"
                    title="缩小 (-25%)"
                    className="oc-button h-6 px-2 text-[11px]"
                  >
                    <RiZoomOutLine className="w-3 h-3" />
                    <span>缩小</span>
                  </button>
                  <button
                    type="button"
                    disabled={imageZoom !== 'fit' && imageZoom >= IMAGE_ZOOM_MAX}
                    onClick={zoomInImage}
                    aria-label="放大"
                    title="放大 (+25%)"
                    className="oc-button h-6 px-2 text-[11px]"
                  >
                    <RiZoomInLine className="w-3 h-3" />
                    <span>放大</span>
                  </button>
                  {imageZoom !== 'fit' && (
                    <span className="px-1.5 font-mono text-[11px] text-[var(--surface-muted-foreground)]" aria-live="polite">
                      {imageZoom}%
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={downloadImage}
                    className="oc-button h-6 px-2 text-[11px] ml-auto"
                  >
                    <RiDownload2Line className="w-3 h-3" />
                    <span>下载</span>
                  </button>
                </div>
                <div
                  className={cn(
                    'oc-scroll flex-1 min-h-0 overflow-auto flex p-4',
                    imageZoom === 'fit' && 'items-center justify-center'
                  )}
                >
                  <img
                    src={imageSrc}
                    alt={current?.label ?? ''}
                    onLoad={(e) => {
                      const img = e.currentTarget
                      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                        setImageNaturalSize({ w: img.naturalWidth, h: img.naturalHeight })
                      }
                    }}
                    className={cn(
                      'rounded',
                      imageZoom === 'fit' ? 'max-w-full max-h-full object-contain' : 'm-auto shrink-0 max-w-none h-auto'
                    )}
                    style={
                      imageZoom !== 'fit' && imageNaturalSize
                        ? { width: `${Math.round((imageNaturalSize.w * imageZoom) / 100)}px` }
                        : undefined
                    }
                  />
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-center h-full p-6 text-xs text-[var(--status-warning)]">
                图片内容不是允许的 png、jpeg、webp、gif 或 avif base64 数据，已拒绝显示。
              </div>
            )
          ) : null}
        </div>

        <footer className="flex items-center gap-1.5 shrink-0 h-6 px-3 border-t border-[var(--oc-edge-muted)] bg-[var(--surface-muted)] text-[11px] text-[var(--surface-muted-foreground)]">
          <RiShieldCheckLine className="w-3.5 h-3.5 text-[var(--status-success)]" />
          <span>静态快照 · 脚本不运行</span>
        </footer>
      </section>
    </div>
  )
}
