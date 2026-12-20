/**
 * Pure Git request builders and shared types for GitPane.
 */
import { isValidRelativePath } from './paths.ts'

export interface GitEntry {
  path: string
  x: string
  y: string
  original?: string
}

export interface GitStatusResponse {
  ok: true
  branch: string
  entries: GitEntry[]
  truncated: boolean
}

export interface GitDiffResponse {
  ok: true
  diff: string
  truncated: boolean
}

export function isValidGitRelative(value: unknown, allowEmpty = false): value is string {
  return isValidRelativePath(value, allowEmpty)
}

export function isValidGitEntryPath(value: unknown): value is string {
  return isValidRelativePath(value, false)
}

export type GitRequestPayload =
  | { op: 'git_status'; root: string }
  | { op: 'git_diff'; root: string; path: string; staged: boolean }
  | { op: 'git_stage'; root: string; path: string }
  | { op: 'git_unstage'; root: string; path: string }

export function buildGitRequest(
  op: 'git_status' | 'git_diff' | 'git_stage' | 'git_unstage',
  rootRel: unknown,
  path?: unknown,
  staged?: unknown
): GitRequestPayload | null {
  if (!isValidGitRelative(rootRel, true)) return null
  if (op === 'git_status') return { op: 'git_status', root: rootRel }
  if (!isValidGitEntryPath(path)) return null
  if (op === 'git_diff') {
    if (typeof staged !== 'boolean') return null
    return { op: 'git_diff', root: rootRel, path, staged }
  }
  if (op === 'git_stage' || op === 'git_unstage') return { op, root: rootRel, path }
  return null
}

export const MAX_COMMIT_MESSAGE_BYTES = 4096
const COMMIT_CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/
const commitEncoder = new TextEncoder()

export function buildGitCommitRequest(
  rootRel: unknown,
  message: unknown
): { op: 'git_commit'; root: string; message: string } | null {
  if (!isValidGitRelative(rootRel, true)) return null
  if (typeof message !== 'string') return null
  const trimmed = message.trim()
  if (!trimmed || COMMIT_CONTROL_RE.test(trimmed)) return null
  if (commitEncoder.encode(trimmed).byteLength > MAX_COMMIT_MESSAGE_BYTES) return null
  return { op: 'git_commit', root: rootRel, message: trimmed }
}
