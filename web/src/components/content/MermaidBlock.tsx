import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import {
  RiCheckLine,
  RiCloseLine,
  RiCodeLine,
  RiDownloadLine,
  RiEyeLine,
  RiFileCopyLine,
  RiFullscreenLine,
  RiRestartLine,
  RiZoomInLine,
  RiZoomOutLine
} from '@remixicon/react'
import { CodeBlock } from './CodeBlock'

export interface MermaidBlockProps {
  source: string
  streaming?: boolean
}

const ZOOM_MIN = 0.5
const ZOOM_MAX = 3
const ZOOM_STEP = 0.25
const COPY_RESET_MS = 1800
const FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'

interface Rgb {
  r: number
  g: number
  b: number
}

function parseColor(value: string, fallback: Rgb): Rgb {
  const s = value.trim()
  const hex3 = /^#([0-9a-f]{3})$/i.exec(s)
  if (hex3) {
    const h = hex3[1]
    return {
      r: parseInt(h[0] + h[0], 16),
      g: parseInt(h[1] + h[1], 16),
      b: parseInt(h[2] + h[2], 16)
    }
  }
  const hex6 = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(s)
  if (hex6) {
    const h = hex6[1]
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16)
    }
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(s)
  if (rgb) {
    return {
      r: Math.max(0, Math.min(255, Math.round(Number(rgb[1])))),
      g: Math.max(0, Math.min(255, Math.round(Number(rgb[2])))),
      b: Math.max(0, Math.min(255, Math.round(Number(rgb[3]))))
    }
  }
  return fallback
}

function toHex({ r, g, b }: Rgb): string {
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  return `#${c(r)}${c(g)}${c(b)}`
}

function mixRgb(a: Rgb, b: Rgb, ratioA: number): string {
  const t = Math.max(0, Math.min(1, ratioA))
  return toHex({
    r: a.r * t + b.r * (1 - t),
    g: a.g * t + b.g * (1 - t),
    b: a.b * t + b.b * (1 - t)
  })
}

function readThemePalette() {
  const isDark =
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
  const cs =
    typeof document !== 'undefined' ? getComputedStyle(document.documentElement) : null
  const getVar = (name: string, fallback: string) => cs?.getPropertyValue(name).trim() || fallback

  const defaultBg: Rgb = isDark ? { r: 24, g: 24, b: 27 } : { r: 253, g: 252, b: 250 }
  const defaultFg: Rgb = isDark ? { r: 236, g: 235, b: 232 } : { r: 38, g: 37, b: 33 }

  const bgRgb = parseColor(getVar('--surface-elevated', getVar('--surface-background', '')), defaultBg)
  const fgRgb = parseColor(getVar('--surface-foreground', ''), defaultFg)
  const lineRgb = parseColor(
    getVar('--interactive-border-hover', getVar('--chat-divider', '')),
    parseColor(mixRgb(fgRgb, bgRgb, 0.35), defaultFg)
  )
  const accentRgb = parseColor(getVar('--primary-base', ''), parseColor('#b35017', defaultFg))
  const mutedRgb = parseColor(
    getVar('--surface-muted-foreground', ''),
    parseColor(mixRgb(fgRgb, bgRgb, 0.6), defaultFg)
  )
  const surfaceRgb = parseColor(
    getVar('--surface-muted', ''),
    parseColor(mixRgb(fgRgb, bgRgb, 0.05), bgRgb)
  )
  const borderRgb = parseColor(
    getVar('--interactive-border', ''),
    parseColor(mixRgb(fgRgb, bgRgb, 0.2), bgRgb)
  )

  return {
    bg: toHex(bgRgb),
    fg: toHex(fgRgb),
    line: toHex(lineRgb),
    accent: toHex(accentRgb),
    muted: toHex(mutedRgb),
    surface: toHex(surfaceRgb),
    border: toHex(borderRgb),
    derived: {
      '--bg': toHex(bgRgb),
      '--fg': toHex(fgRgb),
      '--line': toHex(lineRgb),
      '--accent': toHex(accentRgb),
      '--muted': toHex(mutedRgb),
      '--surface': toHex(surfaceRgb),
      '--border': toHex(borderRgb),
      '--_text': toHex(fgRgb),
      '--_text-sec': toHex(mutedRgb),
      '--_text-muted': toHex(mutedRgb),
      '--_text-faint': mixRgb(fgRgb, bgRgb, 0.28),
      '--_line': toHex(lineRgb),
      '--_arrow': toHex(accentRgb),
      '--_node-fill': toHex(surfaceRgb),
      '--_node-stroke': toHex(borderRgb),
      '--_group-fill': toHex(bgRgb),
      '--_group-hdr': mixRgb(fgRgb, bgRgb, 0.06),
      '--_inner-stroke': mixRgb(fgRgb, bgRgb, 0.14),
      '--_key-badge': mixRgb(fgRgb, bgRgb, 0.1)
    } as Record<string, string>
  }
}

function finalizeMermaidSvg(raw: string, palette: ReturnType<typeof readThemePalette>): string {
  // Strip any external @import rules so CSP `default-src 'self'; img-src 'self' data:` is 100% honored.
  let svg = raw.replace(/@import\s+(?:url\([^)]*\)|"[^"]*"|'[^']*')[^;]*;/gi, '')
  svg = svg.replace(/'Inter',\s*system-ui,\s*sans-serif/g, FONT_STACK)
  // Resolve every CSS custom property to a concrete hex color so standalone <img> SVG renders cleanly.
  svg = svg.replace(/var\(\s*(--[A-Za-z0-9_-]+)(?:\s*,\s*[^()]*(?:\([^()]*\)[^()]*)*)?\)/g, (_, name: string) => {
    return palette.derived[name] ?? palette.fg
  })
  // Drop leftover inline CSS custom property definitions that are no longer needed.
  svg = svg.replace(/--[A-Za-z0-9_-]+\s*:\s*[^;"}]+;?\s*/g, '')
  // Ensure explicit xmlns exists for <img> data URI rendering.
  if (!/\bxmlns=/.test(svg)) {
    svg = svg.replace(/<svg\b/, '<svg xmlns="http://www.w3.org/2000/svg"')
  }
  // Remove any script or foreignObject defensively.
  svg = svg
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
  return svg
}

function legacyCopy(text: string): boolean {
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.setAttribute('aria-hidden', 'true')
  area.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0;pointer-events:none'
  document.body.appendChild(area)
  let ok = false
  try {
    area.select()
    ok = document.execCommand('copy')
  } catch {
    ok = false
  } finally {
    area.remove()
  }
  return ok
}

export const MermaidBlock: React.FC<MermaidBlockProps> = React.memo(function MermaidBlock({
  source,
  streaming = false
}) {
  const [svgMarkup, setSvgMarkup] = useState<string | null>(null)
  const [renderError, setRenderError] = useState<string | null>(null)
  const [showSource, setShowSource] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [fullscreen, setFullscreen] = useState(false)
  const [copyState, setCopyState] = useState<'idle' | 'ok' | 'fail'>('idle')
  const [themeTick, setThemeTick] = useState(0)
  const copyTimerRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(() => {
      setThemeTick((t) => t + 1)
    })
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style']
    })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (streaming) return
    let cancelled = false
    const palette = readThemePalette()

    void import('beautiful-mermaid')
      .then((mod) => {
        if (cancelled) return
        const raw = mod.renderMermaidSVG(source.trim(), {
          bg: palette.bg,
          fg: palette.fg,
          line: palette.line,
          accent: palette.accent,
          muted: palette.muted,
          surface: palette.surface,
          border: palette.border,
          font: FONT_STACK,
          padding: 28
        })
        const cleaned = finalizeMermaidSvg(raw, palette)
        setSvgMarkup(cleaned)
        setRenderError(null)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setSvgMarkup(null)
        setRenderError(err instanceof Error ? err.message : 'Mermaid 图表渲染失败')
      })

    return () => {
      cancelled = true
    }
  }, [source, streaming, themeTick])

  const dataUrl = useMemo(() => {
    if (!svgMarkup) return null
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`
  }, [svgMarkup])

  const naturalWidth = useMemo(() => {
    if (!svgMarkup) return null
    const m = /\bwidth="([\d.]+)"/.exec(svgMarkup)
    const w = m ? Number(m[1]) : NaN
    return Number.isFinite(w) && w > 0 ? w : null
  }, [svgMarkup])

  const handleCopy = useCallback(async () => {
    if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current)
    let ok = false
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(source)
        ok = true
      }
    } catch {
      ok = false
    }
    if (!ok) ok = legacyCopy(source)
    setCopyState(ok ? 'ok' : 'fail')
    copyTimerRef.current = window.setTimeout(() => setCopyState('idle'), COPY_RESET_MS)
  }, [source])

  const handleDownload = useCallback(() => {
    if (!svgMarkup) return
    const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'diagram.svg'
    document.body.appendChild(a)
    a.click()
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }, [svgMarkup])

  if (streaming) {
    return (
      <div
        className="my-2 flex items-center gap-2 rounded-xl border border-dashed px-4 py-3"
        style={{
          borderColor: 'var(--interactive-border)',
          backgroundColor: 'var(--surface-muted)',
          fontSize: 'var(--text-meta, 12px)',
          color: 'var(--surface-muted-foreground)'
        }}
        role="status"
        aria-busy="true"
      >
        <span
          className="h-2 w-2 animate-pulse rounded-full"
          style={{ backgroundColor: 'var(--primary-base)' }}
        />
        <span>正在绘制 Mermaid 图表…</span>
      </div>
    )
  }

  if (renderError && !showSource) {
    return (
      <div className="my-2 min-w-0">
        <div
          className="mb-1.5 rounded-lg border px-3 py-1.5"
          style={{
            borderColor: 'color-mix(in srgb, var(--status-warning) 35%, transparent)',
            backgroundColor: 'color-mix(in srgb, var(--status-warning) 10%, transparent)',
            color: 'var(--status-warning)',
            fontSize: 'var(--text-meta, 12px)'
          }}
        >
          Mermaid 解析失败：{renderError}
        </div>
        <CodeBlock code={source} language="mermaid" streaming={false} />
      </div>
    )
  }

  const btnCls =
    'inline-flex h-7 items-center gap-1 rounded-md px-2 transition-colors hover:bg-[var(--interactive-hover)] cursor-pointer disabled:opacity-40 disabled:pointer-events-none'

  return (
    <section
      className="my-2 w-full min-w-0 max-w-full overflow-hidden rounded-xl border"
      style={{
        borderColor: 'var(--interactive-border)',
        backgroundColor: 'var(--surface-elevated)'
      }}
      aria-label="Mermaid 图表"
    >
      <header
        className="flex min-h-9 flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5"
        style={{
          borderColor: 'var(--interactive-border)',
          backgroundColor: 'var(--surface-muted)'
        }}
      >
        <span
          className="font-mono font-medium"
          style={{
            fontSize: 'var(--text-meta, 12px)',
            color: 'var(--surface-muted-foreground)'
          }}
        >
          mermaid
        </span>
        <div
          className="flex flex-wrap items-center gap-0.5"
          style={{ fontSize: 'var(--text-meta, 12px)', color: 'var(--surface-muted-foreground)' }}
        >
          {!showSource && dataUrl && (
            <>
              <button
                type="button"
                className={btnCls}
                onClick={() => setZoom((z) => Math.max(ZOOM_MIN, Number((z - ZOOM_STEP).toFixed(2))))}
                disabled={zoom <= ZOOM_MIN}
                aria-label="缩小"
                title="缩小"
              >
                <RiZoomOutLine className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                className={btnCls}
                onClick={() => setZoom(1)}
                aria-label="重置缩放"
                title="重置缩放"
              >
                <RiRestartLine className="h-3.5 w-3.5" />
                <span className="tabular-nums">{Math.round(zoom * 100)}%</span>
              </button>
              <button
                type="button"
                className={btnCls}
                onClick={() => setZoom((z) => Math.min(ZOOM_MAX, Number((z + ZOOM_STEP).toFixed(2))))}
                disabled={zoom >= ZOOM_MAX}
                aria-label="放大"
                title="放大"
              >
                <RiZoomInLine className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                className={btnCls}
                onClick={() => setFullscreen(true)}
                aria-label="全屏查看"
                title="全屏查看"
              >
                <RiFullscreenLine className="h-3.5 w-3.5" />
              </button>
            </>
          )}
          <button
            type="button"
            className={btnCls}
            onClick={handleCopy}
            style={{
              color:
                copyState === 'ok'
                  ? 'var(--primary-base)'
                  : copyState === 'fail'
                    ? 'var(--status-error)'
                    : 'var(--surface-muted-foreground)'
            }}
            aria-label={copyState === 'ok' ? '已复制' : '复制源码'}
            title="复制源码"
          >
            {copyState === 'ok' ? (
              <RiCheckLine className="h-3.5 w-3.5" />
            ) : (
              <RiFileCopyLine className="h-3.5 w-3.5" />
            )}
            <span>{copyState === 'ok' ? '已复制' : '复制'}</span>
          </button>
          <button
            type="button"
            className={btnCls}
            onClick={handleDownload}
            disabled={!svgMarkup}
            aria-label="下载 SVG"
            title="下载 .svg"
          >
            <RiDownloadLine className="h-3.5 w-3.5" />
            <span>SVG</span>
          </button>
          <button
            type="button"
            className={btnCls}
            onClick={() => setShowSource((v) => !v)}
            aria-pressed={showSource}
            aria-label={showSource ? '查看视图' : '查看源码'}
          >
            {showSource ? <RiEyeLine className="h-3.5 w-3.5" /> : <RiCodeLine className="h-3.5 w-3.5" />}
            <span>{showSource ? '视图' : '源码'}</span>
          </button>
        </div>
      </header>

      {showSource ? (
        <div className="p-2">
          <CodeBlock code={source} language="mermaid" streaming={false} />
        </div>
      ) : dataUrl ? (
        <div className="max-w-full overflow-auto p-4">
          <div
            className="mx-auto flex justify-center"
            style={{
              width: naturalWidth ? `${Math.round(naturalWidth * zoom)}px` : undefined,
              minWidth: 'min-content'
            }}
          >
            <img
              src={dataUrl}
              alt="Mermaid 图表"
              className="block h-auto max-w-none select-none rounded-lg"
              style={{
                width: naturalWidth ? `${Math.round(naturalWidth * zoom)}px` : `${Math.round(zoom * 100)}%`
              }}
            />
          </div>
        </div>
      ) : (
        <div
          className="flex items-center justify-center gap-2 px-4 py-8"
          style={{ fontSize: 'var(--text-meta, 12px)', color: 'var(--surface-muted-foreground)' }}
        >
          <span
            className="h-2 w-2 animate-pulse rounded-full"
            style={{ backgroundColor: 'var(--primary-base)' }}
          />
          <span>正在加载图表引擎…</span>
        </div>
      )}

      <Dialog.Root open={fullscreen} onOpenChange={setFullscreen}>
        <Dialog.Portal>
          <Dialog.Overlay
            className="fixed inset-0 z-50 backdrop-blur-sm"
            style={{ backgroundColor: 'var(--surface-overlay, rgb(0 0 0 / 0.5))' }}
          />
          <Dialog.Content
            className="fixed inset-4 z-50 flex flex-col overflow-hidden rounded-2xl border shadow-xl outline-none"
            style={{
              borderColor: 'var(--interactive-border)',
              backgroundColor: 'var(--surface-elevated)',
              color: 'var(--surface-foreground)'
            }}
          >
            <div
              className="flex items-center justify-between border-b px-4 py-2.5"
              style={{ borderColor: 'var(--interactive-border)' }}
            >
              <Dialog.Title className="font-medium" style={{ fontSize: '14px' }}>
                Mermaid 图表预览
              </Dialog.Title>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  className={btnCls}
                  onClick={handleDownload}
                  disabled={!svgMarkup}
                >
                  <RiDownloadLine className="h-3.5 w-3.5" />
                  <span>下载 SVG</span>
                </button>
                <Dialog.Close asChild>
                  <button
                    type="button"
                    className={btnCls}
                    aria-label="关闭全屏预览"
                  >
                    <RiCloseLine className="h-4 w-4" />
                  </button>
                </Dialog.Close>
              </div>
            </div>
            <div className="flex flex-1 items-center justify-center overflow-auto p-6">
              {dataUrl && (
                <img
                  src={dataUrl}
                  alt="Mermaid 图表大图预览"
                  className="max-h-full max-w-full rounded-lg object-contain"
                />
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  )
})

export default MermaidBlock
