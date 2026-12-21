import React, { useCallback, useMemo, useState } from 'react'
import { RiCodeLine, RiDownloadLine, RiEyeLine } from '@remixicon/react'
import { CodeBlock } from './CodeBlock'

export interface SvgBlockProps {
  source: string
  streaming?: boolean
}

function sanitizeSvgMarkup(raw: string): string | null {
  const trimmed = raw.trim()
  const startIdx = trimmed.search(/<svg\b/i)
  if (startIdx === -1) return null
  let svg = trimmed.slice(startIdx)
  // Defense-in-depth before embedding as data URI inside <img>
  svg = svg
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/@import\s+(?:url\([^)]*\)|"[^"]*"|'[^']*')[^;]*;/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\b(?:xlink:)?href\s*=\s*(?:"\s*(?:javascript:|https?:|\/\/)[^"]*"|'\s*(?:javascript:|https?:|\/\/)[^']*')/gi, '')
  if (!/\bxmlns\s*=/.test(svg.slice(0, svg.indexOf('>') + 1))) {
    svg = svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"')
  }
  return svg
}

export const SvgBlock: React.FC<SvgBlockProps> = React.memo(function SvgBlock({
  source,
  streaming = false
}) {
  const [showSource, setShowSource] = useState(false)

  const sanitized = useMemo(
    () => (streaming ? null : sanitizeSvgMarkup(source)),
    [source, streaming]
  )

  const dataUrl = useMemo(() => {
    if (!sanitized) return null
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sanitized)}`
  }, [sanitized])

  const handleDownload = useCallback(() => {
    if (!sanitized) return
    const blob = new Blob([sanitized], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'image.svg'
    document.body.appendChild(a)
    a.click()
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }, [sanitized])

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
        <span>正在渲染 SVG 图像…</span>
      </div>
    )
  }

  if (!dataUrl) {
    return <CodeBlock code={source} language="svg" streaming={false} />
  }

  const btnCls =
    'inline-flex h-7 items-center gap-1 rounded-md px-2 transition-colors hover:bg-[var(--interactive-hover)] cursor-pointer'

  return (
    <section
      className="my-2 w-full min-w-0 max-w-full overflow-hidden rounded-xl border"
      style={{
        borderColor: 'var(--interactive-border)',
        backgroundColor: 'var(--surface-elevated)'
      }}
      aria-label="SVG 图像"
    >
      <header
        className="flex min-h-9 items-center justify-between gap-2 border-b px-3 py-1.5"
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
          svg
        </span>
        <div
          className="flex items-center gap-0.5"
          style={{ fontSize: 'var(--text-meta, 12px)', color: 'var(--surface-muted-foreground)' }}
        >
          <button
            type="button"
            className={btnCls}
            onClick={handleDownload}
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
          <CodeBlock code={source} language="svg" streaming={false} />
        </div>
      ) : (
        <div className="flex max-w-full justify-center overflow-auto p-4">
          <img
            src={dataUrl}
            alt="SVG 图像"
            className="block max-h-96 max-w-full rounded-md object-contain"
          />
        </div>
      )}
    </section>
  )
})

export default SvgBlock
