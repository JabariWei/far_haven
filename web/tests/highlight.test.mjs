import assert from 'node:assert/strict'
import {
  highlightCode,
  looksLikeDiff,
  parseDiff,
  parseHighlightHtml,
  resolveLanguage
} from '../src/content/highlight.ts'

// Hunkless model replies still count real +/- lines.
const simple = parseDiff('-a\n+b\n')
assert.equal(simple.additions, 1)
assert.equal(simple.deletions, 1)
assert.deepEqual(simple.lines.map((line) => [line.kind, line.text]), [
  ['del', 'a'],
  ['add', 'b']
])
assert.equal(looksLikeDiff('-a\n+b'), true)
assert.equal(looksLikeDiff('- list item\n- another item'), false)

// Git / file metadata stays excluded from stats whether or not a hunk is present.
const noHunk = parseDiff(
  'diff --git a/x b/x\nindex 123..456 100644\nnew file mode 100644\n--- /dev/null\n+++ b/x\n-old\n+new\n'
)
assert.equal(noHunk.additions, 1)
assert.equal(noHunk.deletions, 1)
assert.deepEqual(noHunk.lines.filter((line) => line.kind === 'meta').map((line) => line.text), [
  'diff --git a/x b/x',
  'index 123..456 100644',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/x'
])
const headersOnly = parseDiff('diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n')
assert.equal(headersOnly.additions, 0)
assert.equal(headersOnly.deletions, 0)
assert.ok(headersOnly.lines.every((line) => line.kind === 'meta'))

// Inside a hunk, real content beginning with -- / ++ is not mistaken for file headers.
const hunk = parseDiff(
  'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,3 @@\n context\n--- old comment\n+++ new comment\n tail\n' +
    'diff --git a/b.txt b/b.txt\n--- a/b.txt\n+++ b/b.txt\n@@ -1 +1 @@\n-gone\n+fresh\n'
)
assert.equal(hunk.additions, 2)
assert.equal(hunk.deletions, 2)
assert.deepEqual(hunk.lines.filter((line) => line.kind === 'del').map((line) => line.text), ['-- old comment', 'gone'])
assert.deepEqual(hunk.lines.filter((line) => line.kind === 'add').map((line) => line.text), ['++ new comment', 'fresh'])
assert.equal(hunk.lines.filter((line) => line.kind === 'meta').length, 6)

// apply_patch style: headers excluded, added file lines and update hunks counted.
const patch = parseDiff(
  '*** Begin Patch\n*** Update File: a.ts\n@@\n-const a = 1\n+const a = 2\n*** Add File: b.ts\n+export const b = 3\n*** End Patch\n'
)
assert.equal(patch.additions, 2)
assert.equal(patch.deletions, 1)
assert.deepEqual(patch.lines.filter((line) => line.kind === 'meta').map((line) => line.text), [
  '*** Begin Patch',
  '*** Update File: a.ts',
  '*** Add File: b.ts',
  '*** End Patch'
])

// Prototype keys must never leak through language or entity tables.
for (const key of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
  assert.equal(resolveLanguage(key), null, key)
  assert.equal(parseHighlightHtml(`<span class="hljs-x">a &${key}; b</span>`, `a &${key}; b`), null, key)
}
assert.equal(resolveLanguage('ts'), 'typescript')
assert.equal(
  parseHighlightHtml('<span class="hljs-x">a &amp; b</span>', 'a & b')?.[0].text,
  'a & b'
)

// Syntax highlighting preserves the exact source bytes as tokens.
const samples = {
  js: 'const x = 1; // comment\nfunction add(a, b) { return a + b }\n',
  ts: 'interface User { id: number }\nconst user: User = { id: 1 }\n',
  python: 'def f(x):\n    return x + 1\n',
  html: '<div class="a">Hi &amp; <span>you</span></div>',
  css: '.a { color: red; margin: 0 4px; }',
  sql: 'SELECT id FROM users WHERE id = 1;'
}
for (const [language, code] of Object.entries(samples)) {
  const tokens = highlightCode(code, language, false)
  assert.ok(tokens && tokens.length > 1, language)
  assert.equal(tokens.map((token) => token.text).join(''), code, language)
  for (const token of tokens) {
    for (const cls of token.cls.split(' ')) {
      if (cls) assert.match(cls, /^[a-z][a-z0-9_-]*$/)
    }
  }
}
assert.equal(highlightCode('const x = 1', 'unknown-lang', false), null)
assert.equal(highlightCode('const x = 1', 'js', true), null)
assert.equal(highlightCode('const x = 1;'.repeat(4000), 'js', false), null)

// Whitelist parser rejects anything outside the finite span/entity grammar.
const rejected = [
  ['<img src=x onerror="window.__xss=1">', ''],
  ['<span class="evil">a</span>', 'a'],
  ['<span class="hljs-x" onclick="x">a</span>', 'a'],
  ['<span class="hljs-x"><b>a</b></span>', 'a'],
  ['<span class="hljs-x">a &nbsp; b</span>', 'a \u00a0 b'],
  ['<span class="hljs-x">a', 'a'],
  ['</span>', ''],
  ['<span class="hljs-x">a</span>', 'b']
]
for (const [html, original] of rejected) assert.equal(parseHighlightHtml(html, original), null, html)
const evil = `const a = '</span><img src=x onerror="window.__xss=1">' // <script>alert(1)</script> &amp; &#x27;`
const evilTokens = highlightCode(evil, 'js', false)
assert.ok(evilTokens)
assert.equal(evilTokens.map((token) => token.text).join(''), evil)
assert.ok(evilTokens.every((token) => token.cls.split(' ').every((cls) => !/[^a-z0-9_-]/.test(cls))))

console.log('highlight.test.mjs passed')
