import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_DIFF_ROWS,
  MAX_EDIT_LINES,
  buildEditDiff,
  escapeCommandText,
  escapeUnsafeText,
  parseToolInput,
  resolveToolKind,
  validateToolArgs
} from '../src/tool-event.ts'

test('resolveToolKind is exact and case-sensitive', () => {
  assert.equal(resolveToolKind('Bash'), 'Bash')
  assert.equal(resolveToolKind('bash'), 'Other')
  assert.equal(resolveToolKind('toString'), 'Other')
})

test('validateToolArgs enforces required fields per tool', () => {
  assert.equal(validateToolArgs('Bash', parseToolInput('{"command":"echo ok"}')), '')
  assert.notEqual(validateToolArgs('Bash', parseToolInput('{"command":"  "}')), '')
  assert.equal(validateToolArgs('Write', parseToolInput('{"file_path":"a.txt","content":""}')), '')
  assert.notEqual(validateToolArgs('Write', parseToolInput('{"file_path":"a.txt"}')), '')
  assert.equal(validateToolArgs('Edit', parseToolInput('{"file_path":"a.txt","old_string":"","new_string":"x"}')), '')
  assert.notEqual(validateToolArgs('Edit', parseToolInput('{"file_path":"a.txt","old_string":"a"}')), '')
  assert.notEqual(validateToolArgs('Other', parseToolInput('{"command":"echo"}')), '')
  assert.notEqual(validateToolArgs('Read', parseToolInput('not-json')), '')
})

test('escaping neutralizes bidi, control and zero-width characters', () => {
  assert.equal(escapeUnsafeText('a\u202Eb\u0007c'), 'a\\u202Eb\\u0007c')
  assert.equal(escapeCommandText('rm\u200B-rf'), 'rm\\u200B-rf')
})

test('buildEditDiff computes LCS diff and truncates oversized inputs', () => {
  const diff = buildEditDiff('a\nb\nc', 'a\nx\nc')
  assert.equal(diff.truncated, false)
  assert.deepEqual(
    diff.rows.map((r) => [r.kind, r.text]),
    [
      ['ctx', 'a'],
      ['del', 'b'],
      ['add', 'x'],
      ['ctx', 'c']
    ]
  )
  const big = Array.from({ length: MAX_EDIT_LINES + 10 }, (_, i) => `line-${i}`).join('\n')
  const trunc = buildEditDiff(big, big)
  assert.equal(trunc.truncated, true)
  assert.ok(trunc.rows.length <= MAX_DIFF_ROWS)
})
