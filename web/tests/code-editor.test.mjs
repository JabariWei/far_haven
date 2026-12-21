import assert from 'node:assert/strict'
import {
  MAX_FILE_BYTES,
  checkTextConstraints,
  cursorPosition,
  detectEol,
  eolLabel,
  fileBaseName,
  formatBytes,
  indentSelection,
  languageForPath,
  normalizeNewlines,
  serializeText,
  utf8ByteLength
} from '../src/project/code-editor.ts'

// --- Line endings: CRLF files must stay CRLF after edits and new lines. ---
assert.equal(detectEol('a\nb\n'), '\n')
assert.equal(detectEol('a\r\nb\r\n'), '\r\n')
assert.equal(detectEol('a\rb\r'), '\r')
assert.equal(detectEol(''), '\n')
assert.equal(detectEol('one\r\ntwo\n'), '\r\n', 'CRLF wins ties to avoid accidental conversion')
assert.equal(detectEol('one\r\ntwo\nthree\n'), '\n')
assert.equal(detectEol('one\rtwo\r\n'), '\r\n')

const crlf = 'const a = 1;\r\nconst b = 2;\r\n'
const editable = normalizeNewlines(crlf)
assert.equal(editable, 'const a = 1;\nconst b = 2;\n')
assert.equal(serializeText(editable, detectEol(crlf)), crlf)
assert.equal(serializeText(editable + 'const c = 3;\n', detectEol(crlf)), 'const a = 1;\r\nconst b = 2;\r\nconst c = 3;\r\n')
assert.equal(serializeText('x\ny', '\n'), 'x\ny')
assert.equal(serializeText('x\ny', '\r\n'), 'x\r\ny')
assert.equal(serializeText('x\ny', '\r'), 'x\ry')
assert.equal(eolLabel('\n'), 'LF')
assert.equal(eolLabel('\r\n'), 'CRLF')
assert.equal(eolLabel('\r'), 'CR')
assert.equal(normalizeNewlines('a\r\nb\rc\n'), 'a\nb\nc\n')
// Mixed endings follow the dominant style (CRLF 2 vs CR 1 here).
assert.equal(detectEol('a\r\nb\rc\n'), '\r\n')
assert.equal(serializeText(normalizeNewlines('a\r\nb\rc\n'), detectEol('a\r\nb\rc\n')), 'a\r\nb\r\nc\r\n')

// --- UTF-8 / NUL limits: exactly 512 KiB is allowed, one byte more is not. ---
assert.equal(MAX_FILE_BYTES, 512 * 1024)
assert.equal(utf8ByteLength('abc'), 3)
assert.equal(utf8ByteLength('中文'), 6)
assert.equal(formatBytes(0), '0 B')
assert.equal(formatBytes(1023), '1023 B')
assert.equal(formatBytes(1024), '1 KiB')
assert.equal(formatBytes(1536), '1.5 KiB')
assert.equal(formatBytes(512 * 1024), '512 KiB')
assert.equal(formatBytes(1024 * 1024), '1 MiB')
assert.equal(checkTextConstraints('a'.repeat(MAX_FILE_BYTES)), null)
assert.equal(checkTextConstraints('a'.repeat(MAX_FILE_BYTES + 1)), 'too_large')
assert.equal(checkTextConstraints('中'.repeat(174762)), null, '174762 * 3 = 524286 bytes')
assert.equal(checkTextConstraints('中'.repeat(174763)), 'too_large', '174763 * 3 = 524289 bytes')
assert.equal(checkTextConstraints('a\u0000b'), 'nul')
assert.equal(checkTextConstraints('\u0000'), 'nul')

// A CRLF draft can cross the byte limit because of its line endings alone.
const half = 'a'.repeat(MAX_FILE_BYTES / 2)
assert.equal(checkTextConstraints(serializeText(half + '\n' + half, '\r\n')), 'too_large')
assert.equal(checkTextConstraints(serializeText('a'.repeat(262143) + '\n', '\r\n')), null)

// --- Language inference stays in sync with highlight.ts' registered names. ---
assert.deepEqual(languageForPath('src/app.ts'), { id: 'typescript', label: 'TypeScript', plain: false })
assert.deepEqual(languageForPath('src/App.TSX'), { id: 'typescript', label: 'TypeScript', plain: false })
assert.deepEqual(languageForPath('index.html'), { id: 'xml', label: 'HTML', plain: false })
assert.deepEqual(languageForPath('icon.svg'), { id: 'xml', label: 'SVG', plain: false })
assert.deepEqual(languageForPath('data.json'), { id: 'json', label: 'JSON', plain: false })
assert.deepEqual(languageForPath('scripts/run.sh'), { id: 'bash', label: 'Shell', plain: false })
assert.deepEqual(languageForPath('styles/site.css'), { id: 'css', label: 'CSS', plain: false })
assert.deepEqual(languageForPath('README.md'), { id: null, label: '纯文本', plain: true })
assert.deepEqual(languageForPath('Makefile'), { id: null, label: '纯文本', plain: true })
assert.deepEqual(languageForPath('.bashrc'), { id: null, label: '纯文本', plain: true })
assert.deepEqual(languageForPath('notes.txt'), { id: null, label: '纯文本', plain: true })
assert.deepEqual(languageForPath('src\\win\\main.rs'), { id: 'rust', label: 'Rust', plain: false })

// Every language inferred here must be a grammar registered in highlight.ts.
const { resolveLanguage } = await import('../src/content/highlight.ts')
for (const ext of ['js', 'jsx', 'mjs', 'cjs', 'node', 'ts', 'tsx', 'mts', 'cts', 'py', 'json', 'sh', 'bash', 'zsh', 'rs', 'html', 'htm', 'xhtml', 'xml', 'svg', 'css', 'sql']) {
  const info = languageForPath(`file.${ext}`)
  assert.equal(info.id, resolveLanguage(ext), ext)
  assert.equal(info.plain, false, ext)
}

// --- Basenames and cursor positions ---
assert.equal(fileBaseName('src/project/CodeEditor.vue'), 'CodeEditor.vue')
assert.equal(fileBaseName('src\\project\\api.ts'), 'api.ts')
assert.equal(fileBaseName('README'), 'README')
assert.equal(fileBaseName(''), '')

assert.deepEqual(cursorPosition('abc\ndef\n', 0, 0), { line: 1, column: 1, selected: 0 })
assert.deepEqual(cursorPosition('abc\ndef\n', 4, 4), { line: 2, column: 1, selected: 0 })
assert.deepEqual(cursorPosition('abc\ndef', 6, 6), { line: 2, column: 3, selected: 0 })
assert.deepEqual(cursorPosition('abc\ndef', 1, 5), { line: 1, column: 2, selected: 4 })
assert.deepEqual(cursorPosition('', 0, 0), { line: 1, column: 1, selected: 0 })
assert.deepEqual(cursorPosition('abc', 99, 0), { line: 1, column: 4, selected: 0 })

function applyEdit(text, edit) {
  assert.equal(edit.changed, true)
  assert.equal(edit.value, text.slice(0, edit.replaceStart) + edit.insert + text.slice(edit.replaceEnd))
  assert.equal(edit.value.slice(edit.start, edit.end), edit.value.slice(edit.start, edit.end))
  return edit
}

// --- Tab indentation: collapsed caret inserts two spaces. ---
let edit = applyEdit('abc', indentSelection('abc', 1, 1, false))
assert.equal(edit.value, 'a  bc')
assert.deepEqual([edit.start, edit.end, edit.replaceStart, edit.replaceEnd, edit.insert], [3, 3, 1, 1, '  '])

// Shift+Tab with collapsed caret removes up to two leading spaces or one tab.
edit = applyEdit('    foo', indentSelection('    foo', 6, 6, true))
assert.equal(edit.value, '  foo')
assert.deepEqual([edit.start, edit.end, edit.replaceStart, edit.replaceEnd], [4, 4, 0, 2])

edit = applyEdit('  foo', indentSelection('  foo', 5, 5, true))
assert.equal(edit.value, 'foo')
assert.deepEqual([edit.start, edit.end], [3, 3])

edit = applyEdit('\tfoo', indentSelection('\tfoo', 2, 2, true))
assert.equal(edit.value, 'foo')
assert.deepEqual([edit.start, edit.end], [1, 1])

edit = indentSelection('foo', 2, 2, true)
assert.equal(edit.changed, false)
assert.equal(edit.value, 'foo')

// Caret inside indentation collapses toward line start without going negative.
edit = applyEdit('    foo', indentSelection('    foo', 1, 1, true))
assert.equal(edit.value, '  foo')
assert.equal(edit.start, 0)
assert.equal(edit.end, 0)

// Shift+Tab only touches the current line.
edit = applyEdit('  a\n  b', indentSelection('  a\n  b', 2, 2, true))
assert.equal(edit.value, 'a\n  b')
assert.deepEqual([edit.start, edit.end], [0, 0])

// Multi-line Tab prefixes every line in the selection and keeps full-line selection.
edit = applyEdit('a\nb\nc', indentSelection('a\nb\nc', 0, 3, false))
assert.equal(edit.value, '  a\n  b\nc')
assert.deepEqual([edit.start, edit.end], [0, 7])

// Selection ending right after a newline must not indent the next line.
edit = applyEdit('a\nb\nc', indentSelection('a\nb\nc', 0, 4, false))
assert.equal(edit.value, '  a\n  b\nc')
assert.deepEqual([edit.start, edit.end], [0, 8])

// Selection starting mid-line expands to include the line's new indentation.
edit = applyEdit('let a\nlet b\nlet c', indentSelection('let a\nlet b\nlet c', 2, 11, false))
assert.equal(edit.value, '  let a\n  let b\nlet c')
assert.deepEqual([edit.start, edit.end], [0, 15])
assert.equal(edit.value.slice(edit.start, edit.end), '  let a\n  let b')

// Multi-line Shift+Tab removes up to two spaces / one tab per line.
const outdentSource = '  a\n    b\n\tc\n'
edit = applyEdit(outdentSource, indentSelection(outdentSource, 0, outdentSource.length, true))
assert.equal(edit.value, 'a\n  b\nc\n')
assert.deepEqual([edit.start, edit.end], [0, 8])
assert.equal(edit.value.slice(edit.start, edit.end), 'a\n  b\nc\n')

// Lines without leading indentation are left alone; selection is unchanged if nothing changes.
edit = applyEdit('a\n  b', indentSelection('a\n  b', 0, 4, true))
assert.equal(edit.value, 'a\nb')
edit = indentSelection('a\nb', 0, 3, true)
assert.equal(edit.changed, false)
assert.deepEqual([edit.start, edit.end, edit.value], [0, 3, 'a\nb'])

// Single-character and full-document edge cases.
edit = applyEdit('\n', indentSelection('\n', 0, 1, false))
assert.equal(edit.value, '  \n')
assert.deepEqual([edit.start, edit.end], [0, 3])
edit = applyEdit('  ', indentSelection('  ', 0, 0, true))
assert.equal(edit.value, '')
assert.equal(edit.start, 0)

// --- Store dirty registry used by App.tsx logout confirmation ---
const { hasUnsavedEditors, markEditorUnsaved } = await import('../src/store/serverStore.ts')
assert.equal(typeof markEditorUnsaved, 'function')
assert.equal(typeof hasUnsavedEditors, 'function')
const tokenA = Symbol('editor-a')
const tokenB = Symbol('editor-b')
const before = hasUnsavedEditors()
markEditorUnsaved(tokenA, true)
assert.equal(hasUnsavedEditors(), true)
markEditorUnsaved(tokenB, true)
markEditorUnsaved(tokenA, false)
assert.equal(hasUnsavedEditors(), true, 'another hidden tab is still dirty')
markEditorUnsaved(tokenB, false)
assert.equal(hasUnsavedEditors(), before)

console.log('code-editor.test.mjs passed')
