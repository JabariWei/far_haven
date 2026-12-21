/**
 * Lightweight frontend helpers for PreviewPane.
 *
 * Authoritative HTML/CSS allowlist sanitization and local asset inlining run
 * exclusively inside the container agent (`crates/agent/src/project/preview.rs`).
 * The frontend enforces lightweight input checks, image data-URI validation,
 * and wraps server-sanitized HTML in a sandbox="" srcdoc with strict CSP.
 */

export const PREVIEW_HTTP_PORTS = [
  3001, 4000, 4173, 5000, 5173, 5174, 8000, 8001, 8080, 8081, 8888
] as const
export type PreviewHttpPort = (typeof PREVIEW_HTTP_PORTS)[number]

export type PreviewKind = 'html' | 'markdown' | 'text' | 'image'
export type PreviewTheme = 'light' | 'dark'

/** CSP that must be the first element of every preview srcdoc. */
export const PREVIEW_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"

export const MAX_PREVIEW_TEXT = 2 * 1024 * 1024
export const MAX_PREVIEW_IMAGE_DATA_URI = 24 * 1024 * 1024

/** Source view is only offered for non-image file previews (never for binaries). */
export function canReturnToSource(source: 'file' | 'http', kind: PreviewKind | null): boolean {
  return source === 'file' && kind !== 'image'
}

export function parsePreviewPort(value: unknown): PreviewHttpPort | null {
  let port: number
  if (typeof value === 'number') port = value
  else if (typeof value === 'string' && /^[1-9]\d{0,4}$/.test(value.trim())) port = Number(value.trim())
  else return null
  if (!Number.isInteger(port)) return null
  return (PREVIEW_HTTP_PORTS as readonly number[]).includes(port) ? (port as PreviewHttpPort) : null
}

export type HttpPathResult = { ok: true; path: string } | { ok: false; error: string }

function decodedPathUnsafe(value: string): boolean {
  let probe = value
  for (let round = 0; round < 8; round += 1) {
    let decoded: string
    try {
      decoded = decodeURIComponent(probe)
    } catch {
      return true
    }
    if (
      /[\u0000-\u001f\u007f-\u009f]/.test(decoded) ||
      decoded.includes('\\') ||
      decoded.includes('..') ||
      decoded.includes('://') ||
      decoded.startsWith('//')
    ) {
      return true
    }
    if (decoded === probe) break
    probe = decoded
  }
  return false
}

/** Local service path: starts with "/", never a full URL, never protocol-relative. */
export function normalizePreviewHttpPath(raw: unknown): HttpPathResult {
  if (typeof raw !== 'string') return { ok: false, error: '请输入服务路径' }
  let value = raw.trim()
  if (!value) value = '/'
  if (value.length > 2048) return { ok: false, error: '服务路径过长' }
  if (/[\s\u0000-\u001f\u007f]/.test(value)) return { ok: false, error: '服务路径不能包含空白或控制字符' }
  if (value.includes('\\')) return { ok: false, error: '服务路径请使用 / 分隔' }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.includes('://')) {
    return { ok: false, error: '只填写路径（例如 /index.html），不要填写完整网址' }
  }
  if (!value.startsWith('/')) value = `/${value}`
  if (value.startsWith('//')) return { ok: false, error: '服务路径不能以 // 开头' }
  if (value.includes('..')) return { ok: false, error: '服务路径不能包含 ..' }
  if (/%(?![0-9A-Fa-f]{2})/.test(value)) return { ok: false, error: '服务路径包含无效的百分号编码' }
  if (decodedPathUnsafe(value)) return { ok: false, error: '服务路径包含不允许的编码或跳转' }
  try {
    const base = 'http://127.0.0.1'
    const url = new URL(value, base)
    if (url.origin !== base) return { ok: false, error: '只允许访问本机 127.0.0.1 上的服务' }
    return { ok: true, path: `${url.pathname}${url.search}${url.hash}` }
  } catch {
    return { ok: false, error: '服务路径格式无效' }
  }
}

const FILE_KINDS: Record<string, PreviewKind> = {
  html: 'html',
  htm: 'html',
  md: 'markdown',
  markdown: 'markdown',
  txt: 'text',
  json: 'text',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  webp: 'image',
  gif: 'image',
  avif: 'image'
}

export function previewFileKind(path: string): PreviewKind | null {
  if (typeof path !== 'string') return null
  const clean = path.split(/[?#]/)[0]
  const base = clean.slice(clean.lastIndexOf('/') + 1).toLowerCase()
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return null
  const ext = base.slice(dot + 1)
  return Object.hasOwn(FILE_KINDS, ext) ? FILE_KINDS[ext] : null
}

const IMAGE_DATA_URI_RE = /^data:image\/(png|jpeg|webp|gif|avif);base64,([A-Za-z0-9+/]+={0,2})$/

/** Strictly accepts only base64 png/jpeg/webp/gif/avif data URIs. */
export function isAllowedPreviewImage(content: unknown): content is string {
  if (typeof content !== 'string' || content.length > MAX_PREVIEW_IMAGE_DATA_URI) return false
  const match = IMAGE_DATA_URI_RE.exec(content)
  if (!match) return false
  const payload = match[2]
  return payload.length >= 4 && payload.length % 4 === 0
}

function previewBaseStyle(theme: PreviewTheme): string {
  return (
    `:root{color-scheme:${theme}}` +
    '*,*::before,*::after{box-sizing:border-box}' +
    'html,body{margin:0;padding:0}' +
    'body{padding:16px 20px;background:transparent;color:CanvasText;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;font-size:14px;line-height:1.6;overflow-wrap:anywhere;word-break:break-word}' +
    'h1,h2,h3,h4,h5,h6{margin:20px 0 8px;line-height:1.35;font-weight:600}' +
    'h1{font-size:24px}h2{font-size:20px}h3{font-size:16px}h4,h5,h6{font-size:14px}' +
    'p{margin:12px 0}' +
    'ul,ol{margin:12px 0;padding-left:24px}' +
    'li{margin:4px 0}' +
    'blockquote{margin:12px 0;padding:4px 0 4px 12px;border-left:3px solid GrayText}' +
    'pre{margin:12px 0;padding:12px;overflow-x:auto;border:1px solid GrayText;border-radius:8px}' +
    'code,kbd,samp,pre{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:14px}' +
    'table{margin:12px 0;border-collapse:collapse;max-width:100%}' +
    'caption{padding:4px 0;text-align:left}' +
    'th,td{padding:8px 12px;border:1px solid GrayText;vertical-align:top;text-align:left}' +
    'img{display:block;max-width:100%;height:auto}' +
    'hr{margin:16px 0;border:0;border-top:1px solid GrayText}' +
    'figure{margin:12px 0}' +
    'figcaption{margin-top:4px;font-size:12px}' +
    'details{margin:12px 0}' +
    'summary{cursor:default}'
  )
}

/**
 * Wraps server-sanitized HTML in a minimal document whose first element is
 * the strict CSP meta. Use with <iframe sandbox="" srcdoc="...">.
 */
export function buildPreviewDocument(safeHtml: string, theme: PreviewTheme = 'light'): string {
  const body = typeof safeHtml === 'string' ? safeHtml : ''
  const scheme: PreviewTheme = theme === 'dark' ? 'dark' : 'light'
  return (
    `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">` +
    '<meta charset="utf-8"><meta name="referrer" content="no-referrer">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<style>${previewBaseStyle(scheme)}</style><body>${body}`
  )
}
