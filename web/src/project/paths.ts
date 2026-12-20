/**
 * Single shared workspace path validation and normalization helpers for
 * FilesPane, CodeEditor, GitPane, and PreviewPane.
 * All relative paths are rooted at /workspace/code (root is "").
 * Leading/trailing spaces are significant filename characters and are never trimmed.
 */

export const WORKSPACE_ROOT = '/workspace/code'

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/
const INVISIBLE_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g
const FORBIDDEN_CHARS_RE = /[\\\p{Cc}]/u
const GIT_DIR_RE = /^\.git$/i

export function utf8Length(value: string): number {
  return new TextEncoder().encode(value).length
}

export function errorMessage(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const text = raw.replace(INVISIBLE_RE, '').trim()
  if (!text) return fallback
  return text.length > 300 ? `${text.slice(0, 300)}…` : text
}

/**
 * Mirrors the Rust protocol: a repo/workspace-relative path ("" allowed only
 * when `allowEmpty` is true) with no leading "/", no "\\", no control chars,
 * no Windows drive prefix, no empty/"."/".."/".git" segments, and <= 2048 bytes
 * (<= 255 bytes per segment).
 */
export function isValidRelativePath(value: unknown, allowEmpty = false): value is string {
  if (typeof value !== 'string') return false
  if (value === '') return allowEmpty
  if (utf8Length(value) > 2048) return false
  if (/[\u0000-\u001f\u007f-\u009f]/.test(value) || value.includes('\\') || value.startsWith('/')) {
    return false
  }
  if (/^[A-Za-z]:/.test(value)) return false
  return value
    .split('/')
    .every(
      (part) =>
        part !== '' &&
        part !== '.' &&
        part !== '..' &&
        !GIT_DIR_RE.test(part) &&
        utf8Length(part) <= 255
    )
}

export function isValidEntryName(value: string): boolean {
  return value.length > 0 && !value.includes('/') && isValidRelativePath(value, false)
}

export function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name
}

export function parentOf(path: string): string {
  const index = path.lastIndexOf('/')
  return index < 0 ? '' : path.slice(0, index)
}

export function coversPath(target: string, file: string): boolean {
  return file.length > 0 && (file === target || file.startsWith(`${target}/`))
}

export function validateEntryName(
  raw: string
): { ok: true; name: string } | { ok: false; error: string } {
  const name = raw.trim()
  if (!name) return { ok: false, error: '名称不能为空。' }
  if (name.includes('/')) return { ok: false, error: '名称不能包含 /。' }
  if (!isValidEntryName(name)) {
    return {
      ok: false,
      error: '名称无效：不能为 .、.. 或 .git，也不能包含反斜杠或控制字符。'
    }
  }
  return { ok: true, name }
}

export function validateMoveTarget(
  source: string,
  kind: 'file' | 'dir',
  raw: string
): { ok: true; target: string } | { ok: false; error: string } {
  const target = raw.trim()
  if (!target) return { ok: false, error: '目标路径不能为空。' }
  if (FORBIDDEN_CHARS_RE.test(target) || target.startsWith('/') || target.endsWith('/')) {
    return { ok: false, error: '目标路径需为工作区内的相对路径。' }
  }
  if (!isValidRelativePath(target, false)) {
    return { ok: false, error: '目标路径无效：不能包含 .、..、.git 或控制字符。' }
  }
  if (target === source) return { ok: false, error: '目标路径与原路径相同。' }
  if (kind === 'dir' && target.startsWith(`${source}/`)) {
    return { ok: false, error: '不能将目录移动到自身内部。' }
  }
  return { ok: true, target }
}

export type WorkspacePathResult =
  | { ok: true; rel: string; abs: string }
  | { ok: false; error: string }

export function normalizeWorkspacePath(raw: unknown): WorkspacePathResult {
  if (typeof raw !== 'string') return { ok: false, error: '请输入文件路径' }
  let value = raw
  if (!value || !value.trim()) return { ok: false, error: '请输入文件路径' }
  if (value.length > 1024) return { ok: false, error: '文件路径过长' }
  if (CONTROL_CHARS_RE.test(value)) return { ok: false, error: '路径包含不可见字符' }
  if (value.includes('\\')) return { ok: false, error: '路径请使用 / 分隔' }
  if (value === WORKSPACE_ROOT || value === `${WORKSPACE_ROOT}/`) {
    return { ok: false, error: '请输入工作区内的文件路径' }
  }
  if (value.startsWith(`${WORKSPACE_ROOT}/`)) value = value.slice(WORKSPACE_ROOT.length + 1)
  else if (value.startsWith('/')) return { ok: false, error: `只能使用 ${WORKSPACE_ROOT} 下的文件` }
  if (value.endsWith('/')) return { ok: false, error: '请输入完整文件路径，不要以 / 结尾' }

  const parts: string[] = []
  for (const part of value.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') return { ok: false, error: '路径不能包含 ..' }
    if (GIT_DIR_RE.test(part)) return { ok: false, error: '路径不能包含 .git' }
    parts.push(part)
  }
  if (!parts.length) return { ok: false, error: '请输入文件路径' }
  const rel = parts.join('/')
  return { ok: true, rel, abs: `${WORKSPACE_ROOT}/${rel}` }
}

export type RootDirResult =
  | { ok: true; rel: string; root: string }
  | { ok: false; error: string }

export function normalizeRootDir(raw: unknown): RootDirResult {
  if (raw !== undefined && raw !== null && typeof raw !== 'string') {
    return { ok: false, error: '根目录格式无效' }
  }
  let value = typeof raw === 'string' ? raw : ''
  if (value.length > 512) return { ok: false, error: '根目录路径过长' }
  if (CONTROL_CHARS_RE.test(value)) return { ok: false, error: '根目录包含不可见字符' }
  if (value.includes('\\')) return { ok: false, error: '根目录请使用 / 分隔' }
  if (value && !value.trim()) return { ok: false, error: '根目录无效' }
  if (!value || value === '/' || value === WORKSPACE_ROOT) value = ''
  else if (value.startsWith(`${WORKSPACE_ROOT}/`)) value = value.slice(WORKSPACE_ROOT.length + 1)
  else if (value.startsWith('/')) {
    return { ok: false, error: `根目录需为相对路径（例如 apps/web），留空代表 ${WORKSPACE_ROOT}` }
  }

  const parts: string[] = []
  for (const part of value.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') return { ok: false, error: '根目录不能包含 ..' }
    if (GIT_DIR_RE.test(part)) return { ok: false, error: '根目录不能包含 .git' }
    parts.push(part)
  }
  const rel = parts.join('/')
  return { ok: true, rel, root: rel ? `${WORKSPACE_ROOT}/${rel}` : WORKSPACE_ROOT }
}

/**
 * Joins a repository directory with a git entry path without repairing
 * traversal, absolute paths, empty segments, or `.git`.
 */
export function joinWorkspacePath(rootRel: string, entryPath: string): string | null {
  if (!isValidRelativePath(rootRel, true) || !isValidRelativePath(entryPath, false)) return null
  const segments = [...(rootRel ? rootRel.split('/') : []), ...entryPath.split('/')]
  if (segments.length > 256) return null
  return segments.join('/')
}
