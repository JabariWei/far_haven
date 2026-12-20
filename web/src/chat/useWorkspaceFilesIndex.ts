import { ref, watch, type Ref } from 'vue'
import { project } from '../project/api'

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

export function useWorkspaceFilesIndex(instanceName: Ref<string>) {
  const files = ref<string[]>([])
  const loading = ref(false)
  let indexedFor = ''
  let runSeq = 0

  const reset = () => {
    runSeq += 1
    indexedFor = ''
    files.value = []
    loading.value = false
  }

  const walk = async () => {
    const target = instanceName.value
    if (!target) return
    const currentSeq = ++runSeq
    loading.value = true
    const collected: string[] = []
    const queue: Array<{ path: string; depth: number }> = [{ path: '', depth: 0 }]

    try {
      while (queue.length > 0 && collected.length < MAX_FILES) {
        if (currentSeq !== runSeq || instanceName.value !== target) return
        const node = queue.shift()!
        let res: ListResponse
        try {
          res = await project<ListResponse>(target, { op: 'list', path: node.path })
        } catch {
          continue
        }
        if (currentSeq !== runSeq || instanceName.value !== target) return
        for (const entry of res.entries ?? []) {
          if (!entry?.name) continue
          const rel = node.path ? `${node.path}/${entry.name}` : entry.name
          if (entry.kind === 'file') {
            collected.push(rel)
            if (collected.length >= MAX_FILES) break
          } else if (entry.kind === 'dir' && node.depth < MAX_DEPTH && !SKIP_DIRS.has(entry.name)) {
            queue.push({ path: rel, depth: node.depth + 1 })
          }
        }
      }
      collected.sort((a, b) => a.localeCompare(b))
      if (currentSeq === runSeq && instanceName.value === target) {
        files.value = collected
        indexedFor = target
      }
    } finally {
      if (currentSeq === runSeq) {
        loading.value = false
      }
    }
  }

  const ensureIndexed = () => {
    if (!instanceName.value || loading.value) return
    if (indexedFor === instanceName.value && files.value.length > 0) return
    void walk()
  }

  const refreshIndex = () => {
    indexedFor = ''
    void walk()
  }

  const searchFiles = (query: string, limit = 10): string[] => {
    const q = query.trim().toLowerCase()
    if (!q) return files.value.slice(0, limit)
    const exactPrefix: string[] = []
    const baseMatch: string[] = []
    const subMatch: string[] = []
    for (const file of files.value) {
      const lower = file.toLowerCase()
      const base = lower.slice(lower.lastIndexOf('/') + 1)
      if (base.startsWith(q)) exactPrefix.push(file)
      else if (base.includes(q)) baseMatch.push(file)
      else if (lower.includes(q)) subMatch.push(file)
      if (exactPrefix.length >= limit) break
    }
    return [...exactPrefix, ...baseMatch, ...subMatch].slice(0, limit)
  }

  watch(instanceName, reset)

  return {
    files,
    loading,
    ensureIndexed,
    refreshIndex,
    searchFiles
  }
}
