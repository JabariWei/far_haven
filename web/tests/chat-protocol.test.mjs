import test from 'node:test'
import assert from 'node:assert/strict'
import {
  decisionPayload,
  parseMenuCommand,
  parseServerEvent,
  parseToolDecision,
  sendPayload
} from '../src/chat-protocol.ts'

// Real protocol token: 32 lowercase hex characters.
const TOKEN = '0123456789abcdef0123456789abcdef'
const OTHER_TOKEN = 'fedcba9876543210fedcba9876543210'
const INVALID_TOKENS = [
  '',
  'main',
  'Main',
  TOKEN.toUpperCase(),
  TOKEN.slice(0, 31),
  TOKEN + '0',
  'g' + TOKEN.slice(1),
  TOKEN.slice(0, 31) + 'G',
  ` ${TOKEN}`,
  `${TOKEN} `,
  '0123456789abcdef0123456789abcde\u0660'
]

function toolFrame(overrides = {}) {
  return {
    type: 'tool',
    id: TOKEN,
    name: 'Bash',
    status: 'pending',
    input: '{"command":"pwd"}',
    output: '',
    ...overrides
  }
}

test('chat/tool send only carries tools=true in tool mode', () => {
  const chat = sendPayload('问答消息\n第二行', false)
  assert.deepEqual(chat, { type: 'send', text: '问答消息\n第二行' })
  assert.deepEqual(Object.keys(chat).sort(), ['text', 'type'])
  assert.equal(Object.hasOwn(chat, 'tools'), false)
  assert.ok(!JSON.stringify(chat).includes('"tools"'))

  const tools = sendPayload('工具消息', true)
  assert.deepEqual(tools, { type: 'send', text: '工具消息', tools: true })
  assert.deepEqual(Object.keys(tools).sort(), ['text', 'tools', 'type'])
  assert.deepEqual(JSON.parse(JSON.stringify(tools)), { type: 'send', text: '工具消息', tools: true })
})

test('decision payloads cannot carry browser-tampered tool input', () => {
  assert.deepEqual(decisionPayload(TOKEN, true), { type: 'decision', id: TOKEN, allow: true })
  assert.deepEqual(decisionPayload(TOKEN, false), { type: 'decision', id: TOKEN, allow: false })
  assert.deepEqual(Object.keys(decisionPayload(TOKEN, true)).sort(), ['allow', 'id', 'type'])
  assert.equal(JSON.stringify(decisionPayload(TOKEN, true)), JSON.stringify({ type: 'decision', id: TOKEN, allow: true }))

  assert.deepEqual(parseToolDecision({ id: TOKEN, allow: true }), { id: TOKEN, allow: true })
  assert.deepEqual(parseToolDecision({ id: TOKEN, allow: false }), { id: TOKEN, allow: false })

  for (const extra of [
    { input: { command: 'rm -rf /' } },
    { input: '{"command":"rm -rf /"}' },
    { params: { file_path: '/etc/passwd' } },
    { tool_input: { command: 'id' } },
    { name: 'Bash' },
    { command: 'id' },
    { extra: true }
  ]) {
    assert.equal(parseToolDecision({ id: TOKEN, allow: true, ...extra }), null, JSON.stringify(extra))
  }
  for (const allow of ['true', 1, null, undefined]) {
    assert.equal(parseToolDecision({ id: TOKEN, allow }), null, String(allow))
  }
  assert.equal(parseToolDecision({ id: TOKEN }), null)
  assert.equal(parseToolDecision(null), null)
  assert.equal(parseToolDecision([]), null)

  for (const bad of INVALID_TOKENS) {
    assert.equal(parseToolDecision({ id: bad, allow: true }), null, `decision id ${JSON.stringify(bad)}`)
    assert.equal(parseToolDecision({ id: bad, allow: false }), null, `decision id ${JSON.stringify(bad)}`)
  }
})

test('titles count Chinese characters and reject control characters', () => {
  assert.deepEqual(parseMenuCommand({ type: 'create', title: '  新会话  ' }), { type: 'create', title: '新会话' })
  assert.deepEqual(parseMenuCommand({ type: 'create', title: '\tgood \n' }), { type: 'create', title: 'good' })
  assert.deepEqual(parseMenuCommand({ type: 'create', title: '\u3000全角空白\u3000' }), { type: 'create', title: '全角空白' })

  const sixtyChinese = '汉'.repeat(60)
  assert.deepEqual(parseMenuCommand({ type: 'create', title: sixtyChinese }), { type: 'create', title: sixtyChinese })
  assert.deepEqual(parseMenuCommand({ type: 'create', title: `  ${sixtyChinese}  ` }), { type: 'create', title: sixtyChinese })
  assert.equal(parseMenuCommand({ type: 'create', title: '汉'.repeat(61) }), null)
  assert.deepEqual(parseMenuCommand({ type: 'rename', id: TOKEN, title: sixtyChinese }), {
    type: 'rename',
    id: TOKEN,
    title: sixtyChinese
  })
  assert.equal(parseMenuCommand({ type: 'rename', id: TOKEN, title: '汉'.repeat(61) }), null)
  assert.deepEqual(parseMenuCommand({ type: 'create', title: '😀'.repeat(60) }), {
    type: 'create',
    title: '😀'.repeat(60)
  })
  assert.equal(parseMenuCommand({ type: 'create', title: '😀'.repeat(61) }), null)

  for (const title of ['', '   ', '   \u3000', 'bad\ntitle', 'bad\ttitle', 'bad\u0000title', 'bad\u0001title', 'bad\u007ftitle', 'bad\u0085title', 123]) {
    assert.equal(parseMenuCommand({ type: 'create', title }), null, JSON.stringify(title))
    assert.equal(parseMenuCommand({ type: 'rename', id: 'main', title }), null, JSON.stringify(title))
  }
})

test('history tool summaries keep only terminal statuses', () => {
  const finalTools = [
    { name: 'Read', status: 'success' },
    { name: 'Edit', status: 'failed' },
    { name: 'Bash', status: 'denied' }
  ]
  const history = parseServerEvent({ type: 'history', role: 'assistant', text: '结果', tools: finalTools })
  assert.ok(history && history.type === 'history', 'valid history with terminal tools should parse')
  assert.equal(history.role, 'assistant')
  assert.equal(history.text, '结果')
  assert.deepEqual(history.tools, finalTools)

  const mixed = parseServerEvent({
    type: 'history',
    role: 'assistant',
    text: '包含非终态',
    tools: [
      { name: 'Bash', status: 'pending' },
      { name: 'Read', status: 'success' },
      { name: 'Edit', status: 'running' },
      { name: 'Write', status: 'failed' },
      { name: 'Grep', status: 'denied' }
    ]
  })
  assert.ok(mixed && mixed.type === 'history', 'history itself should not expose non-terminal tools')
  assert.deepEqual(mixed.tools, [
    { name: 'Read', status: 'success' },
    { name: 'Write', status: 'failed' },
    { name: 'Grep', status: 'denied' }
  ])

  const onlyLive = parseServerEvent({
    type: 'history',
    role: 'assistant',
    text: '只有进行中',
    tools: [
      { name: 'Bash', status: 'pending' },
      { name: 'Bash', status: 'running' }
    ]
  })
  assert.ok(onlyLive && onlyLive.type === 'history')
  assert.equal(onlyLive.tools, undefined)
})

test('text events and tool events stay separate', () => {
  assert.deepEqual(parseServerEvent({ type: 'delta', text: '普通文本' }), { type: 'delta', text: '普通文本' })
  assert.deepEqual(parseServerEvent({ type: 'user', text: '你的问题' }), { type: 'user', text: '你的问题' })
  assert.deepEqual(parseServerEvent({ type: 'done' }), { type: 'done' })

  const embedded = JSON.stringify(toolFrame())
  assert.deepEqual(parseServerEvent(JSON.stringify({ type: 'delta', text: embedded })), {
    type: 'delta',
    text: embedded
  }, 'a tool-shaped JSON string inside delta text must remain plain text')

  assert.deepEqual(parseServerEvent(toolFrame()), {
    type: 'tool',
    tool: {
      id: TOKEN,
      name: 'Bash',
      status: 'pending',
      input: '{"command":"pwd"}',
      output: ''
    }
  })
  assert.equal(Object.hasOwn(parseServerEvent({ type: 'delta', text: 'x' }), 'tool'), false)

  const extraTool = {
    id: TOKEN,
    name: 'Bash',
    status: 'pending',
    input: '{}',
    output: ''
  }
  for (const mixed of [
    { type: 'delta', text: 'x', tool: extraTool },
    { type: 'user', text: 'x', tool: extraTool },
    { type: 'done', tool: extraTool },
    toolFrame({ text: 'mixed text' })
  ]) {
    assert.equal(parseServerEvent(mixed), null, `mixed frame must be rejected: ${JSON.stringify(mixed)}`)
  }
})

test('malformed tokens are rejected across tool, session and menu frames', () => {
  // Tool event id must be 32 lowercase hex.
  assert.equal(parseServerEvent(toolFrame({ id: TOKEN }))?.type, 'tool')
  for (const bad of INVALID_TOKENS) {
    assert.equal(parseServerEvent(toolFrame({ id: bad })), null, `tool id ${JSON.stringify(bad)}`)
  }

  // Sessions / selected allow "main" or a 32-char lowercase hex token.
  const sessions = {
    type: 'sessions',
    active: 'main',
    items: [
      { id: 'main', title: '主会话' },
      { id: TOKEN, title: '任务' }
    ]
  }
  assert.deepEqual(parseServerEvent(sessions), sessions)
  assert.deepEqual(parseServerEvent({ ...sessions, active: OTHER_TOKEN, items: [{ id: OTHER_TOKEN, title: '任务' }] }), {
    type: 'sessions',
    active: OTHER_TOKEN,
    items: [{ id: OTHER_TOKEN, title: '任务' }]
  })
  for (const bad of INVALID_TOKENS.filter((value) => value !== 'main')) {
    assert.equal(parseServerEvent({ ...sessions, active: bad }), null, `active ${JSON.stringify(bad)}`)
    assert.equal(
      parseServerEvent({ ...sessions, items: [{ id: 'main', title: '主会话' }, { id: bad, title: '坏' }] }),
      null,
      `item id ${JSON.stringify(bad)}`
    )
  }
  assert.deepEqual(parseServerEvent({ type: 'selected', id: 'main' }), { type: 'selected', id: 'main' })
  assert.deepEqual(parseServerEvent({ type: 'selected', id: TOKEN }), { type: 'selected', id: TOKEN })
  for (const bad of INVALID_TOKENS.filter((value) => value !== 'main')) {
    assert.equal(parseServerEvent({ type: 'selected', id: bad }), null, `selected ${JSON.stringify(bad)}`)
  }

  // Menu commands: select/rename allow main or hex token; delete only hex token.
  assert.deepEqual(parseMenuCommand({ type: 'select', id: 'main' }), { type: 'select', id: 'main' })
  assert.deepEqual(parseMenuCommand({ type: 'select', id: TOKEN }), { type: 'select', id: TOKEN })
  assert.deepEqual(parseMenuCommand({ type: 'rename', id: 'main', title: '标题' }), {
    type: 'rename',
    id: 'main',
    title: '标题'
  })
  assert.deepEqual(parseMenuCommand({ type: 'rename', id: TOKEN, title: '标题' }), {
    type: 'rename',
    id: TOKEN,
    title: '标题'
  })
  assert.deepEqual(parseMenuCommand({ type: 'delete', id: TOKEN }), { type: 'delete', id: TOKEN })
  assert.equal(parseMenuCommand({ type: 'delete', id: 'main' }), null, 'main cannot be deleted')
  for (const bad of INVALID_TOKENS.filter((value) => value !== 'main')) {
    assert.equal(parseMenuCommand({ type: 'select', id: bad }), null, `select ${JSON.stringify(bad)}`)
    assert.equal(parseMenuCommand({ type: 'rename', id: bad, title: '标题' }), null, `rename ${JSON.stringify(bad)}`)
  }
  for (const bad of INVALID_TOKENS) {
    assert.equal(parseMenuCommand({ type: 'delete', id: bad }), null, `delete ${JSON.stringify(bad)}`)
  }
})

test('stage 2 supports auto_read send, thinking events, usage, and rich history', () => {
  assert.deepEqual(sendPayload('hi', true, true), {
    type: 'send',
    text: 'hi',
    tools: true,
    auto_read: true
  })
  assert.deepEqual(sendPayload('hi', false, true), {
    type: 'send',
    text: 'hi'
  })

  assert.deepEqual(parseServerEvent({ type: 'thinking', text: '分析中' }), {
    type: 'thinking',
    text: '分析中'
  })
  assert.equal(parseServerEvent({ type: 'thinking', text: 'x', extra: 1 }), null)

  const usage = { duration_ms: 1234, input_tokens: 100, output_tokens: 50, cache_read_tokens: 20, cost_usd: 0.015 }
  assert.deepEqual(parseServerEvent({ type: 'done', usage }), { type: 'done', usage })
  assert.equal(parseServerEvent({ type: 'done', usage: {} }), null)
  assert.equal(parseServerEvent({ type: 'done', usage: { cost_usd: -0.1 } }), null)

  const rich = parseServerEvent({
    type: 'history',
    role: 'assistant',
    text: 'First\n\nSecond',
    thinking: '先读取文件',
    usage,
    tools: [
      { name: 'Read', status: 'success', input: '{"file_path":"a.ts"}', output: 'ok' },
      { name: 'Bash', status: 'denied' }
    ]
  })
  assert.equal(rich?.type, 'history')
  if (rich?.type === 'history') {
    assert.equal(rich.thinking, '先读取文件')
    assert.deepEqual(rich.usage, usage)
    assert.deepEqual(rich.tools, [
      { name: 'Read', status: 'success', input: '{"file_path":"a.ts"}', output: 'ok' },
      { name: 'Bash', status: 'denied' }
    ])
  }

  assert.equal(
    parseServerEvent({ type: 'history', role: 'user', text: 'hi', thinking: 'nope' }),
    null
  )
})

test('multi-provider protocol supports providers, session metadata, and dynamic tool names', () => {
  assert.deepEqual(parseMenuCommand({ type: 'providers' }), { type: 'providers' })
  assert.deepEqual(
    parseMenuCommand({ type: 'create', title: 'Codex 会话', provider: 'codex', model: 'o4-mini' }),
    { type: 'create', title: 'Codex 会话', provider: 'codex', model: 'o4-mini' }
  )
  assert.equal(parseMenuCommand({ type: 'create', title: 'bad', provider: 'unknown' }), null)
  assert.deepEqual(
    sendPayload('hello', true, false, 'opencode', 'anthropic/claude-sonnet-4'),
    { type: 'send', text: 'hello', tools: true, provider: 'opencode', model: 'anthropic/claude-sonnet-4' }
  )
  assert.deepEqual(
    parseServerEvent({ type: 'ready', busy: false, provider: 'antigravity', model: 'gemini-4-neon' }),
    { type: 'ready', busy: false, provider: 'antigravity', model: 'gemini-4-neon' }
  )
  assert.equal(parseServerEvent({ type: 'ready', busy: false, provider: 'invalid' }), null)
  const providersEvent = {
    type: 'providers',
    items: [
      {
        id: 'claude',
        label: 'Claude Code',
        available: true,
        version: '2.1.0',
        capabilities: { tools: true, approval: true, thinking: true, resume: true }
      },
      {
        id: 'codex',
        label: 'Codex',
        available: true,
        capabilities: { tools: true, approval: false, thinking: true, resume: true }
      }
    ]
  }
  assert.deepEqual(parseServerEvent(providersEvent), providersEvent)
  const sessionsWithProvider = {
    type: 'sessions',
    active: 'main',
    items: [{ id: 'main', title: '主会话', provider: 'claude', model: 'sonnet' }]
  }
  assert.deepEqual(parseServerEvent(sessionsWithProvider), sessionsWithProvider)
  const customToolHist = parseServerEvent({
    type: 'history',
    role: 'assistant',
    text: 'ok',
    tools: [{ name: 'mcp.fs/read_file', status: 'success' }]
  })
  assert.equal(customToolHist?.type, 'history')
  if (customToolHist?.type === 'history') {
    assert.deepEqual(customToolHist.tools, [{ name: 'mcp.fs/read_file', status: 'success' }])
  }
})
