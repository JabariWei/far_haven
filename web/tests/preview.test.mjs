import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  errorMessage,
  isValidRelativePath,
  joinWorkspacePath,
  normalizeRootDir,
  normalizeWorkspacePath,
  validateEntryName,
  validateMoveTarget
} from '../src/project/paths.ts'
import {
  buildGitRequest,
  isValidGitEntryPath,
  isValidGitRelative
} from '../src/project/git.ts'
import {
  PREVIEW_CSP,
  PREVIEW_HTTP_PORTS,
  buildPreviewDocument,
  canReturnToSource,
  isAllowedPreviewImage,
  normalizePreviewHttpPath,
  parsePreviewPort,
  previewFileKind
} from '../src/project/preview.ts'

const PNG = 'data:image/png;base64,iVBORw0KGgo='
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='
const WEBP = 'data:image/webp;base64,UklGRh4AAABXRUJQ'

test('normalizeWorkspacePath accepts relative and /workspace/code paths', () => {
  assert.deepEqual(normalizeWorkspacePath('src/App.vue'), {
    ok: true,
    rel: 'src/App.vue',
    abs: '/workspace/code/src/App.vue'
  })
  assert.deepEqual(normalizeWorkspacePath(' notes.md '), {
    ok: true,
    rel: ' notes.md ',
    abs: '/workspace/code/ notes.md '
  })
  assert.deepEqual(normalizeWorkspacePath('/workspace/code/ repo /a.md'), {
    ok: true,
    rel: ' repo /a.md',
    abs: '/workspace/code/ repo /a.md'
  })
  assert.equal(normalizeWorkspacePath('./src//a/./b.md').rel, 'src/a/b.md')
})

test('normalizeWorkspacePath rejects escapes, controls and directories', () => {
  for (const bad of [
    '', '   ', null, undefined, 42,
    '/etc/passwd', '/workspace/code', '/workspace/code/', '/workspace/code2/a.txt',
    '../secret', 'src/../../etc/passwd', 'src\\App.vue', 'src/', 'src/\u0000a.txt'
  ]) {
    const result = normalizeWorkspacePath(bad)
    assert.equal(result.ok, false, `expected rejection for ${String(bad)}`)
  }
})

test('entry name and move validation enforce workspace boundaries', () => {
  assert.deepEqual(validateEntryName('notes.md'), { ok: true, name: 'notes.md' })
  assert.equal(validateEntryName('.git').ok, false)
  assert.equal(validateEntryName('a/b').ok, false)
  assert.equal(validateMoveTarget('src', 'dir', 'src/sub').ok, false)
  assert.equal(validateMoveTarget('a.txt', 'file', 'a.txt').ok, false)
  assert.deepEqual(validateMoveTarget('a.txt', 'file', 'dir/b.txt'), { ok: true, target: 'dir/b.txt' })
  assert.equal(isValidRelativePath('C:/x', false), false)
})

test('joinWorkspacePath refuses entries that would escape or rewrite the target', () => {
  assert.equal(joinWorkspacePath('', 'src/a.ts'), 'src/a.ts')
  assert.equal(joinWorkspacePath('tools/web', 'src/a.ts'), 'tools/web/src/a.ts')
  assert.equal(joinWorkspacePath(' repo ', ' notes.md '), ' repo / notes.md ')
  for (const [root, entry] of [
    ['tools', '../outside.ts'],
    ['repo', 'src/../secret.txt'],
    ['repo', 'a\\b.ts'],
    ['repo', '/etc/passwd'],
    ['repo', 'src//a.ts'],
    ['repo', './a.ts'],
    ['repo', '.git/config'],
    ['repo', '.GIT/HEAD'],
    ['repo', 'a.ts\u0000']
  ]) {
    assert.equal(joinWorkspacePath(root, entry), null)
  }
})

test('Git requests always use a repo-relative root and validated repo-relative paths', () => {
  assert.deepEqual(buildGitRequest('git_status', ''), { op: 'git_status', root: '' })
  assert.deepEqual(buildGitRequest('git_diff', 'demo', 'src/a.ts', true), {
    op: 'git_diff', root: 'demo', path: 'src/a.ts', staged: true
  })
  assert.deepEqual(buildGitRequest('git_stage', 'demo', 'src/a.ts'), { op: 'git_stage', root: 'demo', path: 'src/a.ts' })
  assert.deepEqual(buildGitRequest('git_unstage', '', ' notes.md '), { op: 'git_unstage', root: '', path: ' notes.md ' })
  assert.equal(buildGitRequest('git_diff', '/workspace/code/demo', 'a.txt', true), null)
  assert.equal(buildGitRequest('git_diff', 'demo', 'a.txt', 'true'), null)
  assert.equal(isValidGitRelative('', true), true)
  assert.equal(isValidGitRelative('', false), false)
  assert.equal(isValidGitEntryPath('demo/a..b.txt'), true)
  assert.equal(isValidGitRelative('a'.repeat(256), false), false)
  assert.equal(isValidGitRelative('a'.repeat(255), false), true)
})

test('normalizeRootDir rejects .git and preserves spaces', () => {
  assert.deepEqual(normalizeRootDir(' repo '), { ok: true, rel: ' repo ', root: '/workspace/code/ repo ' })
  assert.equal(normalizeRootDir('repo/.GIT').ok, false)
  assert.equal(normalizeRootDir('   ').ok, false)
})

test('preview helpers enforce ports, paths, kinds, images and CSP wrapper', () => {
  assert.equal(canReturnToSource('file', 'html'), true)
  assert.equal(canReturnToSource('file', 'image'), false)
  assert.equal(canReturnToSource('http', 'html'), false)
  for (const port of PREVIEW_HTTP_PORTS) assert.equal(parsePreviewPort(port), port)
  assert.equal(parsePreviewPort(3000), null)
  assert.equal(normalizePreviewHttpPath('/index.html').ok, true)
  assert.equal(normalizePreviewHttpPath('//evil.example/').ok, false)
  assert.equal(normalizePreviewHttpPath('/%2e%2e/secret').ok, false)
  assert.equal(previewFileKind('page.html'), 'html')
  assert.equal(previewFileKind('icon.svg'), null)
  assert.equal(isAllowedPreviewImage(PNG), true)
  assert.equal(isAllowedPreviewImage(JPEG), true)
  assert.equal(isAllowedPreviewImage(WEBP), true)
  assert.equal(isAllowedPreviewImage('data:image/svg+xml;base64,PHN2Zz4='), false)

  const doc = buildPreviewDocument('<p>ok</p>', 'dark')
  assert.ok(doc.startsWith(`<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`))
  assert.ok(doc.includes('color-scheme:dark'))
  assert.ok(!doc.includes('url('))
})

test('panes never inject raw HTML and keep sandbox="" and design scale', () => {
  const previewPane = readFileSync(new URL('../src/project/PreviewPane.vue', import.meta.url), 'utf8')
  const gitPane = readFileSync(new URL('../src/project/GitPane.vue', import.meta.url), 'utf8')
  const useGitPane = readFileSync(new URL('../src/project/useGitPane.ts', import.meta.url), 'utf8')
  const previewTs = readFileSync(new URL('../src/project/preview.ts', import.meta.url), 'utf8')
  for (const src of [previewPane, gitPane, useGitPane, previewTs]) {
    assert.ok(!src.includes('v-html'))
    assert.ok(!src.includes('innerHTML'))
    assert.ok(!src.includes('DOMParser'))
  }
  assert.ok(previewPane.includes('sandbox=""'))
  assert.ok(useGitPane.includes('buildGitRequest'))
  assert.ok(!/\b13px\b/.test(previewPane))
  assert.ok(!/\b999px\b/.test(previewPane))
  assert.equal(errorMessage(new Error('  ok\u0000text  '), 'fallback'), 'oktext')
})
