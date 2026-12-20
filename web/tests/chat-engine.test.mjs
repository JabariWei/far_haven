import test from 'node:test'
import assert from 'node:assert/strict'
import {
  commitStreamedText,
  hasShownStreamedText,
  splitMarkdownBlocks
} from '../src/chat/stream-text-commit.ts'
import {
  boundLiveActivity,
  classifyToolPhase,
  extractToolFilePath,
  formatActivitySummary,
  groupTurnActivity,
  summarizeActivity
} from '../src/chat/activity-groups.ts'
import {
  MAX_COMMIT_MESSAGE_BYTES,
  buildGitCommitRequest
} from '../src/project/git.ts'

test('commitStreamedText holds open fences and dangling titles', () => {
  assert.equal(commitStreamedText(''), '')
  assert.equal(commitStreamedText('# Title\n'), '')
  assert.equal(commitStreamedText('**Section**\n'), '')
  assert.equal(commitStreamedText('First paragraph.\n\n# Next Heading\n'), 'First paragraph.\n\n')
  assert.equal(commitStreamedText('```ts\nconst a = 1\n'), '')
  assert.equal(commitStreamedText('```ts\nconst a = 1\n```\n'), '```ts\nconst a = 1\n```\n')
  assert.equal(hasShownStreamedText('```ts\nconst a = 1\n'), false)
  assert.equal(hasShownStreamedText('Done.\n\n'), true)
})

test('commitStreamedText commits long CJK and English paragraphs cleanly', () => {
  const longCjk = '这是一段很长的中文输出内容。'.repeat(130) + '还有未说完的半句'
  const committedCjk = commitStreamedText(longCjk)
  assert.ok(committedCjk.length > 0 && committedCjk.length < longCjk.length)
  assert.ok(committedCjk.endsWith('。'))

  const longEn = 'This is a long streaming sentence without newlines. '.repeat(35) + 'trailing fragment'
  const committedEn = commitStreamedText(longEn)
  assert.ok(committedEn.length > 0 && committedEn.length < longEn.length)
})

test('splitMarkdownBlocks keeps fenced code blocks intact across blank lines', () => {
  const src = [
    '# Heading',
    '',
    'Paragraph one.',
    '',
    '```js',
    'const x = 1',
    '',
    'const y = 2',
    '```',
    '',
    'Trailing line.'
  ].join('\n')
  const blocks = splitMarkdownBlocks(src)
  assert.equal(blocks.length, 4)
  assert.equal(blocks[0], '# Heading')
  assert.equal(blocks[1], 'Paragraph one.')
  assert.ok(blocks[2].includes('const x = 1\n\nconst y = 2'))
  assert.equal(blocks[3], 'Trailing line.')
})

test('activity grouping merges phases and absorbs small explore runs', () => {
  assert.equal(classifyToolPhase('Read'), 'explore')
  assert.equal(classifyToolPhase('Edit'), 'edit')
  assert.equal(classifyToolPhase('Bash'), 'run')

  const makePart = (id, name, status = 'success', input = '{}') => ({
    kind: 'tool',
    key: id,
    tool: { id, name, status, input, output: '' },
    live: true,
    aborted: false,
    receivedAt: 0
  })

  const parts = [
    makePart('a', 'Read', 'success', '{"file_path":"/workspace/code/src/a.ts"}'),
    makePart('b', 'Grep', 'success', '{"pattern":"foo"}'),
    makePart('c', 'Edit', 'success', '{"file_path":"/workspace/code/src/a.ts"}'),
    makePart('d', 'Bash', 'failed', '{"command":"npm test"}')
  ]
  const segments = groupTurnActivity(parts, false)
  assert.equal(segments.length, 2)
  assert.equal(segments[0].phase, 'edit')
  assert.equal(segments[0].parts.length, 3)
  assert.equal(segments[1].phase, 'run')

  const summary = summarizeActivity(parts)
  assert.equal(summary.explore, 2)
  assert.equal(summary.edit, 1)
  assert.equal(summary.run, 1)
  assert.equal(summary.failed, 1)
  assert.deepEqual(summary.files, ['src/a.ts'])
  assert.equal(formatActivitySummary(summary), '修改 1 个文件 · 运行 1 条命令 · 探索 2 次 · 失败 1')

  const bounded = boundLiveActivity([1, 2, 3, 4, 5, 6, 7, 8], 6)
  assert.deepEqual(bounded.visible, [3, 4, 5, 6, 7, 8])
  assert.equal(bounded.hiddenCount, 2)
})

test('extractToolFilePath validates workspace boundaries', () => {
  assert.equal(
    extractToolFilePath({ id: '1', name: 'Edit', status: 'pending', input: '{"file_path":"/workspace/code/web/src/App.vue"}', output: '' }),
    'web/src/App.vue'
  )
  assert.equal(
    extractToolFilePath({ id: '2', name: 'Read', status: 'pending', input: '{"file_path":"/etc/passwd"}', output: '' }),
    null
  )
  assert.equal(
    extractToolFilePath({ id: '3', name: 'Write', status: 'pending', input: '{"file_path":"../escape.txt"}', output: '' }),
    null
  )
  assert.equal(
    extractToolFilePath({ id: '4', name: 'Bash', status: 'pending', input: '{"command":"cat /workspace/code/README.md"}', output: '' }),
    null
  )
})

test('buildGitCommitRequest validates root, emptiness, controls, and byte limits', () => {
  assert.deepEqual(buildGitCommitRequest('', 'feat: update workbench\n\nDetails'), {
    op: 'git_commit',
    root: '',
    message: 'feat: update workbench\n\nDetails'
  })
  assert.deepEqual(buildGitCommitRequest('sub/repo', '  fix bug  '), {
    op: 'git_commit',
    root: 'sub/repo',
    message: 'fix bug'
  })
  assert.equal(buildGitCommitRequest('', '   '), null)
  assert.equal(buildGitCommitRequest('', 'bad\u0000msg'), null)
  assert.equal(buildGitCommitRequest('../evil', 'ok'), null)
  assert.equal(buildGitCommitRequest('', 'a'.repeat(MAX_COMMIT_MESSAGE_BYTES + 1)), null)
})
