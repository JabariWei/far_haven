import { useCallback, useEffect, useRef, useState } from 'react'
import { project } from '@/project/api'

interface ListEntry {
  name: string
  kind: 'dir' | 'file' | 'link' | 'other'
  size: number
}

interface ListResponse {
  ok: true
  entries: ListEntry[]
  truncated: boolean
}

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'target',
  '.next',
  'build',
  '__pycache__',
  '.venv',
  'venv'
])
const MAX_DEPTH = 3
const MAX_FILES = 400

export function useWorkspaceFilesIndex(instanceName: string) {
  const [files, setFiles] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const indexedForRef = useRef('')
  const runSeqRef = useRef(0)
  const instanceRef = useRef(instanceName)
  const loadingRef = useRef(false)
  const filesRef = useRef<string[]>([])

  instanceRef.current = instanceName
  loadingRef.current = loading
  filesRef.current = files

  const walk = useCallback(async () => {
    const target = instanceRef.current
    if (!target) return
    const currentSeq = ++runSeqRef.current
    loadingRef.current = true
    setLoading(true)
    const collected: string[] = []
    const queue: Array<{ path: string; depth: number }> = [{ path: '', depth: 0 }]

    try {
      while (queue.length > 0 && collected.length < MAX_FILES) {
        if (currentSeq !== runSeqRef.current || instanceRef.current !== target) return
        const node = queue.shift()!
        let res: ListResponse
        try {
          res = await project<ListResponse>(target, { op: 'list', path: node.path })
        } catch {
          continue
        }
        if (currentSeq !== runSeqRef.current || instanceRef.current !== target) return
        for (const entry of res.entries ?? []) {
          if (!entry?.name) continue
          const rel = node.path ? `${node.path}/${entry.name}` : entry.name
          if (entry.kind === 'file') {
            collected.push(rel)
            if (collected.length >= MAX_FILES) break
          } else if (
            entry.kind === 'dir' &&
            node.depth < MAX_DEPTH &&
            !SKIP_DIRS.has(entry.name)
          ) {
            queue.push({ path: rel, depth: node.depth + 1 })
          }
        }
      }
      collected.sort((a, b) => a.localeCompare(b))
      if (currentSeq === runSeqRef.current && instanceRef.current === target) {
        filesRef.current = collected
        setFiles(collected)
        indexedForRef.current = target
      }
    } finally {
      if (currentSeq === runSeqRef.current) {
        loadingRef.current = false
        setLoading(false)
      }
    }
  }, [])

  const ensureIndexed = useCallback(() => {
    const target = instanceRef.current
    if (!target || loadingRef.current) return
    if (indexedForRef.current === target && filesRef.current.length > 0) return
    void walk()
  }, [walk])

  const refreshIndex = useCallback(() => {
    indexedForRef.current = ''
    void walk()
  }, [walk])

  const searchFiles = useCallback((query: string, limit = 10): string[] => {
    const q = query.trim().toLowerCase()
    const list = filesRef.current
    if (!q) return list.slice(0, limit)
    const exactPrefix: string[] = []
    const baseMatch: string[] = []
    const subMatch: string[] = []
    for (const file of list) {
      const lower = file.toLowerCase()
      const base = lower.slice(lower.lastIndexOf('/') + 1)
      if (base.startsWith(q)) exactPrefix.push(file)
      else if (base.includes(q)) baseMatch.push(file)
      else if (lower.includes(q)) subMatch.push(file)
      if (exactPrefix.length >= limit) break
    }
    return [...exactPrefix, ...baseMatch, ...subMatch].slice(0, limit)
  }, [])

  useEffect(() => {
    runSeqRef.current += 1
    indexedForRef.current = ''
    filesRef.current = []
    setFiles([])
    loadingRef.current = false
    setLoading(false)
  }, [instanceName])

  return {
    files,
    loading,
    ensureIndexed,
    refreshIndex,
    searchFiles
  }
}
